import { randomUUID } from "node:crypto";
import { Prisma, type AnalysisJob } from "@prisma/client";
import { analysisPrisma as prisma, analysisTransaction, databaseFailure, isPrismaValidationError, prismaValidationDetails, validationPauseMessage } from "@/lib/analysis-database";
import { stableId, retryDatabase } from "@/lib/request-policy";
import { type readGuest } from "@/lib/anonymousUsage";
import { getVideo } from "@/lib/youtube/getVideo";
import { getCommentPage } from "@/lib/youtube/getComments";
import { YouTubeRequestError } from "@/lib/youtube/errors";
import { ensureVideoRecord } from "./youtube.service";
import { analyzeComments, encodedSize, modelLimits, planCommentBatches, summarizeComments, summarizeEvidence } from "@/lib/ai/analyzeComments";
import { getAvailableModels } from "@/lib/openrouter/chat";
import { getOpenRouterConfig, OpenRouterError } from "@/lib/openrouter/client";
import { sentiments, type AnalysisRetry, type AnalysisStatus, type JobProgress } from "@/lib/analysis-contract";
import { lockWallet, reserveAnalysisToken, settleAnalysisToken } from "./token-wallet";

import { assertFeature, assertOperational, getPlatformRecord, getPlatform } from "./platform";
import { publishedStatuses } from "./report.service";
import { analysisDebug } from "@/lib/ai/diagnostics";
import { finalizeProviderUsage, providerJob } from "@/lib/ai/provider-usage";
import { platformDefaults, type Platform } from "@/lib/platform-contract";
import { calculateTokens, modeDetails, rateForMode, type AnalysisMode, type TokenRateSnapshot } from "@/lib/token-contract";

const configuration = (job: AnalysisJob) => job.configuration ? job.configuration as Platform : platformDefaults();
function modeConfiguration(settings: Platform, mode: AnalysisMode): Platform {
  return { ...settings, features: { ...settings.features, summary: mode === "deep" && settings.features.summary },
    categories: mode === "basic" ? settings.categories.filter(({ id }) => ["positive", "negative", "neutral", "other", "unclassified"].includes(id)) : settings.categories };
}
function analysisCachePolicy(settings: Platform) {
  return JSON.stringify({ sentiment: settings.features.sentiment, categorization: settings.features.categorization,
    summary: settings.features.summary, categories: settings.categories, ai: settings.ai }, (_key, value: unknown) => {
    return value && typeof value === "object" && !Array.isArray(value) ?
      Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value;
  });
}
function actualCost(job: AnalysisJob, legacySuccess: boolean) {
  return job.tokenRateSnapshot ? Math.max(0, calculateTokens(job.classified, job.tokenRateSnapshot as TokenRateSnapshot) - (job.billingBaseTokens ?? 0)) : legacySuccess;
}
const day = 86_400_000;
const validationPausePrefix = "PRISMA_VALIDATION_ERROR:";
const commentOrder = [{ position: "asc" }, { id: "asc" }] satisfies Prisma.CommentOrderByWithRelationInput[];
const storedLabels = { category: true, sentiment: true, classificationStatus: true } as const;
type StoredLabels = { category: string | null; sentiment: string | null; classificationStatus: string | null };
async function groupedLabels(tx: Prisma.TransactionClient, analysisId: string) {
  const rows = await tx.comment.aggregateRaw({ pipeline: [
    { $match: { analysisId: { $oid: analysisId } } },
    { $group: { _id: {
      category: { $ifNull: ["$category", null] }, sentiment: { $ifNull: ["$sentiment", null] },
      classificationStatus: { $ifNull: ["$classificationStatus", null] },
    }, count: { $sum: 1 } } },
  ] });
  return (rows as unknown as { _id: StoredLabels; count: number }[]).map((row) => ({ ...row._id, _count: { _all: row.count } }));
}
type SummaryWork = { cursor: number; covered: number; evidence: { count: number; notes: string[] }[] };
const summaryWork = (job: AnalysisJob) => job.summaryWork as SummaryWork | null ?? { cursor: 0, covered: 0, evidence: [] };

function categoryOf(value: string | null) {
  const name = value?.trim().toLowerCase();
  return name && name !== "unclassified" ? name : null;
}

function sentimentOf(value: string | null) {
  return sentiments.find((sentiment) => sentiment.toLowerCase() === value?.trim().toLowerCase());
}

function wasClassified(row: StoredLabels, settings: Platform, historical = false) {
  if (row.classificationStatus === "unclassified" || row.classificationStatus === "pending") return false;
  if (historical) return Boolean(categoryOf(row.category) || sentimentOf(row.sentiment));
  const { categorization, sentiment } = settings.features;
  return (categorization || sentiment) && (!categorization || !!categoryOf(row.category)) && (!sentiment || !!sentimentOf(row.sentiment));
}
type Guest = NonNullable<ReturnType<typeof readGuest>>;
export type Owner = { userId: string; guest?: never } | { userId?: never; guest: Guest };
type Transaction = Prisma.TransactionClient;
type JobUpdate = Prisma.AnalysisJobUncheckedUpdateManyInput;

export class AnalysisProblem extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

export class AnalysisStepFailure extends Error {
  constructor(readonly jobId: string, readonly stage: string, readonly retryInMs: number, cause: unknown, readonly paused = false) {
    super("Analysis step failed", { cause });
  }
}

export function jobOwner(owner: Owner) {
  return "userId" in owner && owner.userId !== undefined ? { userId: owner.userId } : { guestId: owner.guest.id, userId: null };
}

export function jobProgress(job: AnalysisJob): JobProgress {
  const cancelled = job.stage === "cancelled" || (job.stage === "failed" && job.error === "Analysis cancelled.");
  const stage = cancelled ? "cancelled" : job.stage as JobProgress["stage"];
  const resumeAvailable = !job.finishedAt && Boolean(job.error?.startsWith(validationPausePrefix));
  const retryInMs = job.finishedAt || resumeAvailable ? 0 : Math.max(0, job.nextRunAt.getTime() - Date.now());
  const retryIssue = !job.finishedAt && !resumeAvailable ? job.retryIssue as AnalysisRetry | null ?? null : null;
  const phase: Record<JobProgress["stage"], AnalysisStatus> = {
    validating: "PENDING", video: "FETCHING_COMMENTS", comments: "FETCHING_COMMENTS",
    preparing: "CLASSIFYING", analyzing: "CLASSIFYING", categorizing: "CLASSIFYING", validatingResults: "VALIDATING",
    summary: "GENERATING_SUMMARY", saving: "GENERATING_SUMMARY",
    completed: "COMPLETED", partial: "PARTIALLY_COMPLETED", failed: "FAILED", cancelled: "CANCELLED",
  };
  const coverage = summaryWork(job).covered;
  const fraction = (count: number, total: number) => total ? Math.min(1, count / total) : 0;
  const progress: Record<JobProgress["stage"], number> = {
    validating: 0, video: 0, comments: 25 * fraction(job.fetched, job.maxResults), preparing: 25,
    analyzing: 25 + 60 * fraction(job.processed, job.fetched), categorizing: 85, validatingResults: 85,
    summary: 85 + 10 * fraction(coverage, job.classified || job.fetched), saving: 98,
    completed: 100, partial: 100, failed: 0, cancelled: 0,
  };
  return {
    id: job.id, stage, status: resumeAvailable ? "FAILED" : retryIssue ? "RETRYING" : phase[stage] ?? "FAILED",
    progress: Math.floor(progress[stage] ?? 0), fetched: job.fetched,
    processed: job.processed, classified: job.classified,
    batch: Math.min(job.batch + (job.stage === "analyzing" ? 1 : 0), job.batches.length),
    totalBatches: job.batches.length, createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
    analysisId: job.analysisId, error: resumeAvailable ? validationPauseMessage : job.error,
    recoveryMode: job.recoveryMode, summaryCovered: coverage, retryInMs,
    retryIssue, retryAttempts: (stage === "summary" ? job.summaryAttempt : job.attempt) + (job.databaseAttempts ?? 0),
    lastProcessedAt: job.lastProcessedAt?.toISOString() ?? null,
    resumeAvailable,
    analysisMode: job.analysisMode ?? null, requestedComments: job.maxResults,
    estimatedTokens: job.estimatedTokens ?? 0, reservedTokens: job.reservedTokens ?? 0,
    consumedTokens: job.consumedTokens ?? null, releasedTokens: job.releasedTokens ?? null,
    providerRequests: job.providerRequests ?? null,
    failedComments: Math.max(0, (job.finishedAt ? job.fetched : job.processed) - job.classified),
    remainingComments: job.finishedAt ? 0 : Math.max(0, job.maxResults - Math.max(job.processed, job.classified)),
    estimatedConsumption: job.tokenRateSnapshot ? Math.max(0, calculateTokens(job.classified, job.tokenRateSnapshot as TokenRateSnapshot) - (job.billingBaseTokens ?? 0)) : 0,
  };
}

export async function expireJobs(where: Prisma.AnalysisJobWhereInput, limit = 30) {
  const now = new Date();
  const expired = await prisma.analysisJob.findMany({
    where: { ...where, finishedAt: null, OR: [{ expiresAt: { lte: now } }, { deadlineAt: { lte: now } }], nextRunAt: { lte: now } },
    take: limit,
  });
  for (const job of expired) {
    await retryDatabase(() => analysisTransaction(async (tx) => {
      const claimed = await tx.analysisJob.updateMany({
        where: { id: job.id, finishedAt: null, nextRunAt: { lte: now }, OR: [{ expiresAt: { lte: now } }, { deadlineAt: { lte: now } }] },
        data: {
          stage: job.fetched && !job.recoveryMode && job.analysisId ? "partial" : "failed",
          finishedAt: now, lease: null,
          error: job.recoveryMode ? "The retry timed out. You can try again from the report." :
            job.fetched ? "The analysis timed out. Your saved comments are available in the report." : "This analysis timed out. Start a new analysis.",
        },
      });
      if (!claimed.count) return;
      const current = await tx.analysisJob.findUniqueOrThrow({ where: { id: job.id } });
      await releaseAnalysisResources(tx, current, current.stage === "partial");
    }));
  }
}

async function releaseAnalysisResources(tx: Transaction, job: AnalysisJob, publishPartial = false) {
  await finalizeProviderUsage(tx, job.id);
  if (job.recoveryMode) {
    if (job.analysisId) {
      const unlocked = await tx.analysis.updateMany({ where: { id: job.analysisId, recoveryJobId: job.id }, data: { recoveryJobId: null } });
      if (unlocked.count && job.recoveryMode === "classification") {
        const rows = await groupedLabels(tx, job.analysisId);
        const totals = measureClassifications(rows, configuration(job), false);
        await persistTotals(tx, job, job.analysisId, totals);
      }
    }
    if (job.tokenWalletId) await settleAnalysisToken(tx, job, actualCost(job, false));
    return;
  }
  if (job.guestId) await tx.guestUsage.update({ where: { id: job.guestId }, data: { reserved: { decrement: 1 } } });
  await settleAnalysisToken(tx, job, publishPartial ? actualCost(job, false) : false);
  if (job.analysisId) {
    if (publishPartial) {
      const rows = await groupedLabels(tx, job.analysisId);
      await persistTotals(tx, job, job.analysisId, measureClassifications(rows, configuration(job), false));
    }
    const analysis = await tx.analysis.update({ where: { id: job.analysisId }, data: { status: publishPartial ? "incomplete" : "failed" } });
    if (publishPartial && analysis.userId) {
      await tx.history.create({ data: { userId: analysis.userId, analysisId: analysis.id, videoId: analysis.videoId } });
    }
  }
}

export async function cancelAnalysis(id: string, owner: Owner) {
  return retryDatabase(() => analysisTransaction(async (tx) => {
    const where = { id, ...jobOwner(owner) };
    const cancelled = await tx.analysisJob.updateMany({
      where: { ...where, finishedAt: null },
      data: { stage: "cancelled", finishedAt: new Date(), lease: null, error: "Analysis cancelled." },
    });
    const job = await tx.analysisJob.findFirst({ where });
    if (cancelled.count && job) {
      await releaseAnalysisResources(tx, job, !!job.analysisId && job.classified > 0 && !!job.tokenRateSnapshot);
      return tx.analysisJob.findFirst({ where });
    }
    return job;
  }));
}

function resetDue(usage: { windowStartedAt: Date | null; createdAt: Date; reserved: number }, days: number, reserved = 0) {
  return days > 0 && usage.reserved === reserved && Date.now() - (usage.windowStartedAt ?? usage.createdAt).getTime() >= days * day;
}

export async function guestUsage(guest: Guest, settings?: Platform) {
  settings ??= await getPlatform();
  await expireJobs({ guestId: guest.id });
  const stored = await prisma.guestUsage.findUnique({ where: { id: guest.id } });
  const completed = stored && resetDue(stored, settings.guest.resetDays) ? 0 : stored?.completed ?? guest.legacyCount;
  return { remaining: Math.max(0, settings.guest.attempts - completed), reserved: stored?.reserved ?? 0 };
}

export async function enqueueAnalysis(owner: Owner, request: {
  key: string;
  videoId: string;
  maxResults?: number;
  options: string[];
  includeReplies: boolean;
  videoKind?: string;
  mode?: AnalysisMode;
  fresh?: boolean;
  maxApprovedTokens?: number;
}) {
  const mode = request.mode ?? "deep";
  const options = request.mode ? [...modeDetails[mode].options].sort() : request.options;
  await expireJobs(jobOwner(owner));
  return retryDatabase(() => analysisTransaction(async (tx) => {
    const existing = await tx.analysisJob.findUnique({ where: { id: request.key } });
    if (existing) {
      const owned = owner.guest ? !existing.userId && owner.guest.id === existing.guestId : owner.userId === existing.userId;
      if (!owned || existing.videoId !== request.videoId || (request.maxResults !== undefined && existing.maxResults !== request.maxResults) ||
          existing.includeReplies !== request.includeReplies || (existing.analysisMode ?? "deep") !== mode ||
          !!existing.freshAnalysis !== !!request.fresh || JSON.stringify(existing.options) !== JSON.stringify(options)) {
        throw new AnalysisProblem("This request key is already in use.", 409);
      }
      return existing;
    }

    const { settings: currentSettings, version } = await getPlatformRecord(tx);
    const settings = modeConfiguration(currentSettings, mode);
    assertOperational(settings);
    assertFeature(settings, "analysis");
    if (owner.guest && !settings.features.guest) throw new AnalysisProblem("Sign in to analyze a video.", 403, "GUEST_DISABLED");
    const maximum = owner.guest ? Math.min(settings.analysis.max, settings.guest.maxComments) : settings.analysis.max;
    const minimum = Math.min(settings.analysis.min, maximum);
    const limit = request.maxResults ?? Math.min(settings.analysis.default, maximum);
    if (limit < minimum || limit > maximum) throw new AnalysisProblem("Choose a comment limit from " + minimum + " to " + maximum + ".", 400);
    if (request.includeReplies && !settings.analysis.replies) throw new AnalysisProblem("Reply analysis is currently disabled.", 403);
    if (request.videoKind === "shorts" && !settings.analysis.shorts) throw new AnalysisProblem("Shorts analysis is currently disabled.", 403);
    if (request.videoKind === "live" && !settings.analysis.live) throw new AnalysisProblem("Live video analysis is currently disabled.", 403);
    const wallet = owner.userId ? await lockWallet(tx, owner.userId) : undefined;
    if (owner.userId) {
      const account = await tx.user.findUnique({ where: { id: owner.userId }, select: { suspendedAt: true, analysisRestricted: true } });
      if (!account || account.suspendedAt || account.analysisRestricted) throw new AnalysisProblem("Analysis is restricted for this account.", 403);
      const recent = request.fresh ? [] : await tx.analysis.findMany({
        where: {
          userId: owner.userId, status: "completed", video: { youtubeId: request.videoId },
          requestedLimit: limit, createdAt: { gte: new Date(Date.now() - day) },
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, totalComments: true, classifiedCount: true, requestOptions: true },
      });
      const cached = recent.find((report) => {
        const prior = report.requestOptions as { options?: string[]; includeReplies?: boolean; version?: number; mode?: AnalysisMode; policy?: string } | null;
        if ((settings.features.categorization || settings.features.sentiment) && report.classifiedCount !== report.totalComments) return false;
        const samePolicy = prior?.policy ? prior.policy === analysisCachePolicy(settings) : (prior?.version ?? 0) === version;
        return samePolicy && (prior?.mode ?? "deep") === mode && prior?.includeReplies === request.includeReplies && JSON.stringify(prior.options) === JSON.stringify(options);
      });
      if (cached) return tx.analysisJob.create({
        data: {
          id: request.key, userId: owner.userId, videoId: request.videoId, options, analysisMode: mode, estimatedTokens: 0, consumedTokens: 0,
          maxResults: limit, includeReplies: request.includeReplies, stage: "completed", analysisId: cached.id,
          fetched: cached.totalComments, processed: cached.totalComments, classified: cached.classifiedCount ?? 0,
          seenTokens: [], replyParents: [], batches: [], expiresAt: new Date(Date.now() + day), finishedAt: new Date(),
        },
      });
    }

    if (owner.userId) {
      const now = new Date();
      const period = (monthly: boolean) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), monthly ? 1 : now.getUTCDate()));
      const rules = settings.analysis;
      const counts = await Promise.all([
        tx.analysisJob.count({ where: { userId: owner.userId, finishedAt: null } }),
        rules.daily ? tx.analysisJob.count({ where: { userId: owner.userId, createdAt: { gte: period(false) } } }) : 0,
        rules.monthly ? tx.analysisJob.count({ where: { userId: owner.userId, createdAt: { gte: period(true) } } }) : 0,
      ]);
      if (counts[0] >= rules.concurrent || (rules.daily && counts[1] >= rules.daily) || (rules.monthly && counts[2] >= rules.monthly)) {
        throw new AnalysisProblem("The account has reached its analysis limit.", 429);
      }
    }
    if (owner.guest) {
      const { id, legacyCount } = owner.guest;
      let usage = await tx.guestUsage.upsert({
        where: { id }, update: { reserved: { increment: 1 } }, create: { id, reserved: 1, completed: legacyCount, windowStartedAt: new Date() },
      });
      if (resetDue(usage, settings.guest.resetDays, 1)) {
        usage = await tx.guestUsage.update({ where: { id }, data: { completed: 0, windowStartedAt: new Date() } });
      }
      if (usage.completed >= settings.guest.attempts) {
        throw new AnalysisProblem("You've used your " + settings.guest.attempts + " free analyses.", 403, "ANONYMOUS_LIMIT_REACHED");
      }
      if (usage.completed + usage.reserved > settings.guest.attempts) {
        throw new AnalysisProblem("Your remaining attempts are reserved by analyses in progress.", 409, "ATTEMPTS_RESERVED");
      }
    }
    const rate = rateForMode(settings.tokens, mode);
    const estimate = owner.userId ? calculateTokens(limit, rate) : 0;
    if (request.maxApprovedTokens !== undefined && estimate > request.maxApprovedTokens)
      throw new AnalysisProblem("The token rate changed. Review the updated estimate before starting.", 409, "PRICE_CHANGED");
    const reservation = owner.userId ? await reserveAnalysisToken(tx, owner.userId, request.key, estimate, wallet) : {};
    return tx.analysisJob.create({
      data: {
        ...reservation, id: request.key, userId: owner.userId ?? null, guestId: owner.guest?.id ?? null,
        videoId: request.videoId, maxResults: limit, options, analysisMode: mode, freshAnalysis: request.fresh ?? false,
        tokenRateSnapshot: owner.userId ? rate : undefined, estimatedTokens: estimate, reservedTokens: estimate,
        configuration: settings, configurationVersion: version, deadlineAt: new Date(Date.now() + Math.min(settings.analysis.timeoutMinutes, settings.tokens.reservationExpirationMinutes) * 60_000),
        includeReplies: request.includeReplies, stage: "validating", expiresAt: new Date(Date.now() + day),
        seenTokens: [], replyParents: [], batches: [], finishedAt: null,
      },
    });
  }));
}

export async function enqueueAnalysisRecovery(owner: Owner, analysisId: string, mode: "classification" | "summary") {
  await expireJobs({ analysisId, ...jobOwner(owner) });
  return retryDatabase(() => analysisTransaction(async (tx) => {
    const { settings: current, version } = await getPlatformRecord(tx);
    assertOperational(current);
    assertFeature(current, "analysis");
    const report = await tx.analysis.findFirst({ where: { id: analysisId, ...jobOwner(owner), status: { in: publishedStatuses } },
      include: { video: { select: { youtubeId: true } } } });
    if (!report || (owner.guest && !current.guest.reports)) throw new AnalysisProblem("Analysis not found.", 404);
    const priorMode = (report.requestOptions as { mode?: AnalysisMode } | null)?.mode ?? "deep";
    const settings = modeConfiguration(current, priorMode);
    if (owner.userId) {
      const user = await tx.user.findUnique({ where: { id: owner.userId }, select: { suspendedAt: true, analysisRestricted: true } });
      if (!user || user.suspendedAt || user.analysisRestricted) throw new AnalysisProblem("Analysis is restricted for this account.", 403);
    }
    if (mode === "summary" && (!settings.features.summary || (owner.guest && !settings.guest.summary))) {
      throw new AnalysisProblem("Summary generation is unavailable.", 403);
    }
    if (mode === "classification" && (!settings.features.sentiment && !settings.features.categorization ||
        owner.guest && !settings.guest.categories && !settings.features.sentiment)) {
      throw new AnalysisProblem("Classification is unavailable.", 403);
    }
    if (report.recoveryJobId) {
      const active = await tx.analysisJob.findFirst({ where: { id: report.recoveryJobId, finishedAt: null, ...jobOwner(owner) } });
      if (active) return active;
    }
    const rows = await groupedLabels(tx, analysisId);
    const { total, classified } = measureClassifications(rows, settings, mode === "summary");
    if (!total) throw new AnalysisProblem("There are no stored comments to retry.", 409);
    const metadata = report.aiMetadata as Prisma.JsonObject | null;
    if (mode === "classification" && classified === total) throw new AnalysisProblem("All stored comments are already classified.", 409);
    const rawOnly = !settings.features.categorization && !settings.features.sentiment;
    if (mode === "summary" && !classified && !rawOnly) throw new AnalysisProblem("Retry classification before generating a summary.", 409);
    if (mode === "summary" && report.summary && metadata?.summaryEvidenceCount === (rawOnly ? total : classified) && !metadata.summaryIssue) {
      throw new AnalysisProblem("The summary already covers the stored classifications.", 409);
    }
    const id = randomUUID();
    const options = (report.requestOptions as { options?: string[] } | null)?.options ?? ["keywords", "questions", "feature", "bugs", "spam"];
    const collectionIssue = typeof metadata?.collectionIssue === "string" ? metadata.collectionIssue : null;
    const original = owner.userId && mode === "classification" ? await tx.analysisJob.findFirst({
      where: { analysisId, userId: owner.userId, OR: [{ recoveryMode: null }, { recoveryMode: { isSet: false } }], tokenWalletId: { not: null } }, orderBy: { createdAt: "asc" },
    }) : null;
    const rate = original?.tokenRateSnapshot as TokenRateSnapshot | null;
    const billingBaseTokens = rate ? (await tx.analysisJob.aggregate({ where: { analysisId, userId: owner.userId }, _sum: { consumedTokens: true } }))._sum.consumedTokens ?? 0 : 0;
    const estimate = rate ? Math.max(0, calculateTokens(total, rate) - billingBaseTokens) : 0;
    const reservation = estimate && owner.userId ? await reserveAnalysisToken(tx, owner.userId, id, estimate) : {};
    await tx.analysis.update({ where: { id: analysisId }, data: { recoveryJobId: id } });
    return tx.analysisJob.create({ data: {
      ...reservation, id, ...jobOwner(owner), analysisId, analysisMode: priorMode, recoveryMode: mode, videoId: report.video.youtubeId, maxResults: total,
      tokenRateSnapshot: rate ?? undefined, billingBaseTokens, estimatedTokens: estimate, reservedTokens: estimate,
      fetched: total, classified, options, includeReplies: false, configuration: settings,
      configurationVersion: version, collectionIssue, stage: mode === "summary" ? "summary" : "preparing",
      seenTokens: [], replyParents: [], batches: [], finishedAt: null, expiresAt: new Date(Date.now() + day),
      deadlineAt: new Date(Date.now() + Math.min(settings.analysis.timeoutMinutes, settings.tokens.reservationExpirationMinutes) * 60_000),
    } });
  }));
}

async function checkpoint(job: AnalysisJob, data: JobUpdate, write?: (tx: Transaction) => Promise<unknown>, delay = 0) {
  const started = Date.now();
  const committed = await analysisTransaction(async (tx) => {
    const updated = await tx.analysisJob.updateMany({
      where: { id: job.id, lease: job.lease, finishedAt: null },
      data: {
        retryIssue: null, databaseAttempts: null, ...data, lease: null, lastProcessedAt: new Date(),
        expiresAt: new Date(Date.now() + day), nextRunAt: new Date(Math.min(Date.now() + delay, job.deadlineAt?.getTime() ?? Infinity)),
      },
    });
    if (updated.count && write) await write(tx);
    return Boolean(updated.count);
  });
  analysisDebug("database checkpoint", { job: job.id, stage: job.stage, committed, nextStage: data.stage, durationMs: Date.now() - started, retryInMs: delay });
}

async function finish(job: AnalysisJob, reportStatus: "completed" | "incomplete" | "failed", message?: string) {
  await checkpoint(job, {
    stage: reportStatus === "incomplete" ? "partial" : reportStatus, finishedAt: new Date(), error: message ?? null,
  }, async (tx) => {
    const current = await tx.analysisJob.findUniqueOrThrow({ where: { id: job.id } });
    await finalizeProviderUsage(tx, job.id);
    if (!current.recoveryMode && current.guestId) await tx.guestUsage.update({
      where: { id: current.guestId },
      data: { reserved: { decrement: 1 }, completed: { increment: reportStatus === "completed" ? 1 : 0 } },
    });
    if (!current.recoveryMode || current.tokenWalletId) await settleAnalysisToken(tx, current,
      reportStatus === "failed" ? false : actualCost(current, reportStatus === "completed"));
    if (!job.analysisId) return;
    if (current.recoveryMode) {
      if (reportStatus === "failed") return releaseAnalysisResources(tx, { ...current, tokenWalletId: null });
      await tx.analysis.updateMany({ where: { id: job.analysisId, recoveryJobId: job.id },
        data: { recoveryJobId: null, ...(current.recoveryMode === "classification" && { status: reportStatus }) } });
      return;
    }
    const analysis = await tx.analysis.update({ where: { id: job.analysisId }, data: { status: reportStatus } });
    if (analysis.userId && reportStatus !== "failed") {
      await tx.history.create({ data: { userId: analysis.userId, analysisId: analysis.id, videoId: analysis.videoId } });
      const settings = await tx.settings.findUnique({ where: { userId: analysis.userId }, select: { notifications: true } });
      if (settings?.notifications !== false) await tx.notification.create({ data: {
        userId: analysis.userId, analysisId: analysis.id, title: "Analysis ready", message: analysis.title ?? "A YouTube report is ready.",
      } });
    }
  });
}

async function startVideo(job: AnalysisJob) {
  const video = await getVideo(job.videoId);
  const settings = configuration(job);
  if (!settings.analysis.live && (video.live === "live" || video.live === "upcoming")) {
    throw new AnalysisProblem("Live video analysis is currently disabled.", 403);
  }
  const duration = /^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(video.duration);
  if (duration && settings.analysis.maxMinutes) {
    const minutes = Number(duration[1] ?? 0) * 1440 + Number(duration[2] ?? 0) * 60 + Number(duration[3] ?? 0) + Number(duration[4] ?? 0) / 60;
    if (minutes > settings.analysis.maxMinutes) throw new AnalysisProblem("This video exceeds the video length limit.", 400);
  }
  const record = await retryDatabase(() => ensureVideoRecord(video));
  const id = stableId("analysis", job.id);
  await checkpoint(job, { stage: "comments", analysisId: id, attempt: 0 }, async (tx) => {
    const current = await tx.analysisJob.findUniqueOrThrow({ where: { id: job.id } });
    await tx.analysis.create({
      data: {
        id, userId: current.userId, guestId: current.userId ? null : current.guestId, videoId: record.id,
        title: video.title, status: "processing", requestedLimit: job.maxResults,
        requestOptions: { options: job.options, includeReplies: job.includeReplies, version: job.configurationVersion ?? 0, categories: settings.categories, mode: job.analysisMode ?? "deep", policy: analysisCachePolicy(settings) },
        videoSnapshot: video,
      },
    });
  });
}

async function collectPage(job: AnalysisJob, analysisId: string) {
  const [parentId, ...otherParents] = job.replyParents;
  const token = parentId ? job.replyToken : job.pageToken;
  const size = Math.min(job.maxResults - job.fetched, job.includeReplies && !parentId ? 20 : 100);
  const page = await getCommentPage(job.videoId, size, token ?? undefined, parentId).catch((error) => {
    if (parentId && error instanceof YouTubeRequestError && error.status === 404) return { comments: [], nextPageToken: undefined };
    throw error;
  });
  const nextToken = page.nextPageToken;
  const tokenKey = nextToken ? (parentId ?? "threads") + ":" + nextToken : null;
  if (tokenKey && job.seenTokens.includes(tokenKey)) {
    throw new YouTubeRequestError("YOUTUBE_API_ERROR", "YouTube stopped paginating this video's comments.", 502);
  }
  const unique = [...new Map(page.comments.map((comment) => [comment.id, comment])).values()];
  const ids = unique.map((comment) => stableId(analysisId, comment.id));
  const existing = ids.length ? await prisma.comment.findMany({ where: { id: { in: ids } }, select: { id: true } }) : [];
  const known = new Set(existing.map(({ id }) => id));
  const fresh = unique.filter((comment) => !known.has(stableId(analysisId, comment.id))).slice(0, size);
  const fetched = job.fetched + fresh.length;
  const replyParents = parentId ? (nextToken ? job.replyParents : otherParents) :
    job.includeReplies ? fresh.filter((comment) => (comment.replyCount ?? 0) > 0).map((comment) => comment.id) : [];
  const pageToken = parentId ? job.pageToken : nextToken ?? null;
  const done = fetched >= job.maxResults || (!pageToken && replyParents.length === 0);
  if (done && fetched === 0) return finish(job, "failed", "No public comments were found for this video.");
  await checkpoint(job, {
    stage: done ? "preparing" : "comments", fetched, pageToken, replyParents,
    replyToken: parentId ? nextToken ?? null : null, attempt: 0,
    seenTokens: tokenKey ? [...job.seenTokens, tokenKey] : job.seenTokens,
  }, async (tx) => {
    if (!fresh.length) return;
    const { videoId } = await tx.analysis.findUniqueOrThrow({ where: { id: analysisId }, select: { videoId: true } });
    await tx.comment.createMany({ data: fresh.map((comment, index) => ({
      id: stableId(analysisId, comment.id), youtubeId: comment.id, analysisId, videoId,
      position: job.fetched + index, author: comment.author, text: comment.text,
      authorImage: comment.authorProfileImage, authorChannelId: comment.authorChannelId, parentId: comment.parentId,
      replyCount: comment.replyCount, likeCount: comment.likeCount,
      publishedAt: comment.publishedAt ? new Date(comment.publishedAt) : null,
      sourceUpdatedAt: comment.updatedAt ? new Date(comment.updatedAt) : null, classificationStatus: "unclassified",
    })) });
  });
}

async function prepare(job: AnalysisJob, analysisId: string) {
  const settings = configuration(job);
  if (!settings.features.sentiment && !settings.features.categorization) return checkpoint(job, { stage: "categorizing" });
  const models = await getAvailableModels(getOpenRouterConfig(settings.ai));
  const cursor = job.batchPlanCursor ?? 0;
  const rows = await prisma.comment.findMany({ where: { analysisId }, orderBy: commentOrder, skip: cursor, take: 500, select: { text: true } });
  const batches = planCommentBatches(rows.map(({ text }) => text), settings, models, job.options.includes("language"), job.options.includes("keywords"));
  const next = cursor + rows.length;
  if (!rows.length && next < job.fetched) throw new AnalysisProblem("Stored comment count changed during batch planning.", 500);
  await checkpoint(job, { batches: [...(cursor ? job.batches : []), ...batches], batchPlanCursor: next, stage: next >= job.fetched ? "analyzing" : "preparing", attempt: 0 });
}

function retryDelay(attempt: number, error?: OpenRouterError) {
  const base = error?.status === 429 && !error.retryMs ? 5000 : 800;
  return Math.max(base * 2 ** attempt, error?.retryMs ?? 0);
}

function retryIssue(error?: OpenRouterError): AnalysisRetry {
  if (!error) return { code: "AI_INVALID_RESPONSE", message: "OpenRouter returned incomplete or invalid data.", httpStatus: 502 };
  const code = error.status === 429 ? "AI_RATE_LIMITED" : error.status === 504 ? "AI_TIMEOUT" :
    error.status === 502 ? "AI_INVALID_RESPONSE" : "AI_UNAVAILABLE";
  return { code, message: error.message, httpStatus: error.status };
}

function canRetry(job: AnalysisJob, attempts: number, limit: number, delay: number) {
  return attempts < limit && Date.now() + delay < (job.deadlineAt?.getTime() ?? job.expiresAt.getTime());
}

function terminalProviderError(error?: OpenRouterError) {
  return error?.status === 401 && error.kind !== "provider_auth";
}

async function classifyBatch(job: AnalysisJob, analysisId: string) {
  const settings = configuration(job);
  const batchSize = job.batches[job.batch];
  if (!batchSize) throw new AnalysisProblem("The stored classification batch could not be found.", 500);
  const rows = await prisma.comment.findMany({
    where: { analysisId }, orderBy: commentOrder, skip: job.batchOffset, take: batchSize,
    select: { id: true, text: true, youtubeId: true, ...storedLabels },
  });
  const comments = rows.filter((row) => !wasClassified(row, settings));
  const frequencies = new Map<string, number>();
  for (const row of comments) if (row.youtubeId) frequencies.set(row.youtubeId, (frequencies.get(row.youtubeId) ?? 0) + 1);
  const input = comments.map((row) => ({ id: row.youtubeId && frequencies.get(row.youtubeId) === 1 ? row.youtubeId : row.id, text: row.text }));
  const { matches, issue, model } = await analyzeComments(input, job.attempt, job.options.includes("language"), job.options.includes("keywords"),
    settings, job.aiModelOffset ?? 0);
  const missing = comments.length - matches.size;
  const delay = retryDelay(job.attempt, issue);
  const retry = missing > 0 && canRetry(job, job.attempt, settings.ai.retries, delay) && !terminalProviderError(issue);
  const split = retry && batchSize > 1 && (issue?.kind === "truncated" || issue?.kind === "empty_answer" || issue?.kind === "response_timeout");
  const half = Math.ceil(batchSize / 2);
  const abort = terminalProviderError(issue) || (!retry && issue && (issue.status === 429 ||
    (job.classified + matches.size === 0 && [401, 402, 403, 404, 503].includes(issue.status))));
  const update = abort ? { stage: "categorizing" } : retry ? { attempt: job.attempt + 1,
    ...(split && { batches: [...job.batches.slice(0, job.batch), half, batchSize - half, ...job.batches.slice(job.batch + 1)] }) } :
    advanceBatch(job, batchSize);
  analysisDebug("classification checkpoint", { job: job.id, batch: job.batch + 1, attempt: job.attempt + 1, input: input.length,
    accepted: matches.size, missing, retry, split, failure: issue?.kind, status: issue?.status });
  const now = new Date().toISOString();
  const updates = comments.flatMap((row, index) => {
    const result = matches.get(input[index].id);
    if (!result) return [];
    return [{
      q: { _id: { $oid: row.id }, analysisId: { $oid: analysisId } },
      u: { $set: {
        category: settings.features.categorization ? job.analysisMode === "basic" && settings.features.sentiment ? result.sentiment.toLowerCase() : result.category : row.category,
        sentiment: settings.features.sentiment ? result.sentiment : row.sentiment, tags: result.tags,
        ...(job.options.includes("language") && { language: result.language || null }),
        classificationStatus: "completed", updatedAt: { $date: now },
      } },
      multi: false,
    }];
  });
  await checkpoint(job, {
    ...update, ...(!retry && model !== undefined && { aiModelOffset: model }), classified: job.classified + matches.size,
    providerIssue: missing ? issue?.message ?? "OpenRouter omitted or returned invalid classifications." : job.providerIssue,
    ...(retry && { retryIssue: retryIssue(issue) }),
  }, async (tx) => {
    if (!updates.length) return;
    // Keep the classifications and lease-guarded job cursor in the same MongoDB transaction.
    const result = await tx.$runCommandRaw({ update: "comment", updates, ordered: true }) as Prisma.JsonObject;
    if (result.ok !== 1 || result.n !== updates.length || result.writeErrors || result.writeConcernError) {
      throw new AnalysisProblem("The database could not store every classification in the batch.", 500, "CLASSIFICATION_WRITE_FAILED");
    }
  }, retry ? delay : 0);
}

function advanceBatch(job: AnalysisJob, size: number): JobUpdate {
  const batch = job.batch + 1;
  return {
    batch, attempt: 0, batchOffset: job.batchOffset + size, processed: job.processed + size,
    stage: batch < job.batches.length ? "analyzing" : "categorizing",
  };
}

function measureClassifications(rows: (StoredLabels & { _count?: { _all: number } })[], settings: Platform, historical: boolean) {
  const categoryCounts = new Map<string, number>();
  const sentimentCounts = { Positive: 0, Negative: 0, Neutral: 0 };
  const total = rows.reduce((sum, row) => sum + (row._count?._all ?? 1), 0);
  const classifiedRows = rows.filter((row) => wasClassified(row, settings, historical));
  const classified = classifiedRows.reduce((sum, row) => sum + (row._count?._all ?? 1), 0);
  for (const row of classifiedRows) {
    const category = categoryOf(row.category), sentiment = sentimentOf(row.sentiment);
    if (category) categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + (row._count?._all ?? 1));
    if (sentiment) sentimentCounts[sentiment] += row._count?._all ?? 1;
  }
  const ranked = [...sentiments].sort((a, b) => sentimentCounts[b] - sentimentCounts[a]);
  const overallSentiment = !sentimentCounts[ranked[0]] ? null :
    sentimentCounts[ranked[0]] === sentimentCounts[ranked[1]] ? "Mixed" : ranked[0];
  const noClassification = !settings.features.categorization && !settings.features.sentiment;
  return { total, classified, categoryCounts, sentimentCounts, overallSentiment, noClassification };
}

async function persistTotals(tx: Transaction, job: AnalysisJob, analysisId: string, totals: ReturnType<typeof measureClassifications>) {
  const { total, classified, categoryCounts, sentimentCounts, overallSentiment, noClassification } = totals;
  const previous = await tx.analysis.findUniqueOrThrow({ where: { id: analysisId }, select: { aiMetadata: true, requestOptions: true, classifiedCount: true } });
  const oldMetadata = previous.aiMetadata as Prisma.JsonObject | null;
  const oldOptions = previous.requestOptions as Prisma.JsonObject | null;
  const classificationChanged = job.recoveryMode === "classification" && previous.classifiedCount !== classified;
  const definitions = oldOptions?.categories as Platform["categories"] | undefined;
  const topics = job.analysisMode === "advanced" && configuration(job).ai.topics ?
    (await tx.comment.aggregateRaw({ pipeline: [
      { $match: { analysisId: { $oid: analysisId }, classificationStatus: "completed" } },
      { $unwind: "$tags" }, { $group: { _id: "$tags", count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } }, { $limit: 20 },
    ] }) as unknown as { _id: string; count: number }[]).map(({ _id }) => _id) : null;
  await tx.analysis.update({ where: { id: analysisId }, data: {
    totalComments: total, classifiedCount: classified, ...(job.batches.length > 0 && { analyzedChunks: job.batch }),
    overallSentiment, aiMetadata: {
      ...(classificationChanged ? {} : oldMetadata), statistics: { positive: sentimentCounts.Positive, negative: sentimentCounts.Negative, neutral: sentimentCounts.Neutral },
      unclassified: total - classified, collectionIssue: job.collectionIssue,
      classificationIssue: !noClassification && total !== classified ? job.providerIssue ?? oldMetadata?.classificationIssue ?? "Some comments could not be classified." : null,
      ...(job.recoveryMode === "classification" && { summaryIssue: null }),
      ...(topics && { trendingTopics: topics }),
    },
    ...(job.recoveryMode === "classification" && { requestOptions: { ...oldOptions, categories: [
      ...new Map([...(Array.isArray(definitions) ? definitions : []), ...configuration(job).categories].map((category) => [category.id, category])).values(),
    ] } }),
    ...(classificationChanged && { summary: null, keywords: null, questions: null, featureRequests: null,
      complaints: null, bugReports: null, spam: null, recommendations: null }),
  } });
  await tx.category.deleteMany({ where: { analysisId } });
  if (categoryCounts.size) await tx.category.createMany({
    data: [...categoryCounts].map(([name, count]) => ({ analysisId, name, count })),
  });
}

async function storeTotals(job: AnalysisJob, analysisId: string) {
  const settings = configuration(job);
  const rows = await groupedLabels(prisma as unknown as Prisma.TransactionClient, analysisId);
  const totals = measureClassifications(rows, settings, job.recoveryMode === "summary");
  const { total, classified, noClassification, categoryCounts, sentimentCounts } = totals;
  if (total !== job.fetched || classified !== job.classified) throw new AnalysisProblem("The stored comment totals failed validation.", 500);
  const summaryAllowed = settings.features.summary && (classified > 0 || noClassification);
  analysisDebug("classification totals", { job: job.id, fetched: total, classified, unclassified: total - classified,
    coverage: total ? classified / total : 0, categoryCounts: Object.fromEntries(categoryCounts), sentimentCounts });
  await checkpoint(job, { stage: summaryAllowed ? "summary" : "saving", processed: total },
    (tx) => persistTotals(tx, job, analysisId, totals));
}

async function generateSummary(job: AnalysisJob, analysisId: string) {
  const settings = configuration(job);
  const limits = modelLimits(await getAvailableModels(getOpenRouterConfig(settings.ai)), settings.ai.output);
  const budget = Math.max(1500, Math.min(28_000, limits.context - limits.completion - 4200));
  const work = summaryWork(job);
  const noClassification = !settings.features.categorization && !settings.features.sentiment && !job.classified;
  if (encodedSize(work.evidence) > budget && work.evidence.length > 1) {
    let size = 2;
    while (size < work.evidence.length && encodedSize(work.evidence.slice(0, size + 1)) < budget) size++;
    const section = work.evidence.slice(0, size);
    const notes = await summarizeEvidence({ task: "combine", evidence: section }, job.summaryAttempt, settings.ai, limits.completion, job.aiModelOffset ?? 0);
    const combined = { count: section.reduce((sum, entry) => sum + entry.count, 0), notes };
    return checkpoint(job, { summaryWork: { ...work, evidence: [...work.evidence.slice(size), combined] }, summaryAttempt: 0 });
  }
  let walked = 0;
  const comments = [];
  if (work.cursor < job.fetched) {
    const rows = await prisma.comment.findMany({ where: { analysisId }, orderBy: commentOrder, skip: work.cursor, take: 100,
      select: { text: true, ...storedLabels } });
    if (!rows.length) throw new AnalysisProblem("Stored comments changed while building the summary.", 409);
    let bytes = 0;
    for (const row of rows) {
      if (noClassification || wasClassified(row, settings, job.recoveryMode === "summary")) {
        const entry = { text: row.text, category: row.category, sentiment: row.sentiment };
        const length = encodedSize(entry);
        if (comments.length && bytes + length > budget) break;
        comments.push(entry); bytes += length;
      }
      walked++;
    }
    if (work.cursor + walked < job.fetched || work.evidence.length) {
      const notes = comments.length ? await summarizeEvidence({ task: "collect", comments }, job.summaryAttempt, settings.ai,
        limits.completion, job.aiModelOffset ?? 0) : [];
      const next = { cursor: work.cursor + walked, covered: work.covered + comments.length,
        evidence: notes.length ? [...work.evidence, { count: comments.length, notes }] : work.evidence };
      analysisDebug("summary evidence", { job: job.id, covered: next.covered, scanned: next.cursor, fetched: job.fetched });
      return checkpoint(job, { summaryWork: next, summaryAttempt: 0 });
    }
  }
  const report = await prisma.analysis.findUniqueOrThrow({ where: { id: analysisId }, include: { categories: true } });
  const covered = work.covered + comments.length;
  if (covered !== (noClassification ? job.fetched : job.classified) ||
      work.evidence.reduce((sum, entry) => sum + entry.count, 0) !== work.covered) {
    throw new AnalysisProblem("Summary evidence did not match the stored classifications.", 500);
  }
  const metadata = (report.aiMetadata ?? {}) as Prisma.JsonObject;
  const summary = await summarizeComments({
    task: "summary", title: report.title, fetched: job.fetched, classified: job.classified, evidenceCount: covered,
    classificationEnabled: !noClassification, collectionIncomplete: Boolean(job.collectionIssue), selectedModules: job.options,
    categoryCounts: report.categories.map(({ name, count }) => ({ name, count })), sentimentCounts: metadata.statistics,
    ...(comments.length ? { comments } : { evidence: work.evidence }),
  }, job.summaryAttempt, settings.ai, limits.completion, job.aiModelOffset ?? 0);
  if (!noClassification && covered < job.fetched) {
    summary.summary += "\n\nCoverage: this summary uses " + covered + " of " + job.fetched + " fetched comments.";
  }
  const optionalSections = {
    trendingTopics: "keywords", keywords: "keywords", questions: "questions", suggestions: "feature",
    featureRequests: "feature", bugReports: "bugs", spam: "spam",
  } as const;
  for (const field of Object.keys(optionalSections) as (keyof typeof optionalSections)[]) {
    if (!job.options.includes(optionalSections[field])) summary[field] = [];
  }
  if (!settings.ai.keywords) summary.keywords = [];
  if (!settings.ai.topics) summary.trendingTopics = [];
  if (!settings.ai.insights) summary.actionableInsights = [];
  analysisDebug("summary completed", { job: job.id, evidenceCount: covered, fetched: job.fetched, batches: work.evidence.length });
  await checkpoint(job, { stage: "saving", summaryWork: { cursor: job.fetched, covered, evidence: [] } }, (tx) => tx.analysis.update({
    where: { id: analysisId }, data: {
      summary: summary.summary, keywords: summary.keywords, questions: summary.questions, featureRequests: summary.featureRequests,
      complaints: summary.complaints, bugReports: summary.bugReports, spam: summary.spam, recommendations: summary.actionableInsights,
      aiMetadata: { ...metadata, ...summary, summarySampleSize: null, summaryEvidenceCount: covered, summaryIssue: null },
    },
  }));
}

async function step(job: AnalysisJob) {
  const analysisId = job.analysisId;
  const settings = configuration(job);
  try {
    if (job.stage === "validating") return await checkpoint(job, { stage: "video" });
    if (job.stage === "video") return await startVideo(job);
    if (!analysisId) throw new AnalysisProblem("The job has no analysis record.", 500);
    switch (job.stage) {
      case "comments": return await collectPage(job, analysisId);
      case "preparing": return await prepare(job, analysisId);
      case "analyzing": return await classifyBatch(job, analysisId);
      case "categorizing": return await checkpoint(job, { stage: "validatingResults" });
      case "validatingResults": return await storeTotals(job, analysisId);
      case "summary": return await generateSummary(job, analysisId);
      case "saving": {
        if (job.recoveryMode === "summary") return await finish(job, job.error ? "incomplete" : "completed", job.error ?? undefined);
        const status = (job.classified === job.fetched || (!settings.features.categorization && !settings.features.sentiment)) && !job.collectionIssue ? "completed" : "incomplete";
        return await finish(job, status, status === "incomplete" && job.recoveryMode !== "summary" ?
          job.collectionIssue ?? job.providerIssue ?? "Some comments could not be classified." : undefined);
      }
      default: throw new AnalysisProblem("The job has an unsupported processing stage.", 500, "INVALID_JOB_STAGE");
    }
  } catch (error) {
    if (error instanceof YouTubeRequestError) {
      const delay = retryDelay(job.attempt);
      if (error.status >= 500 && canRetry(job, job.attempt, settings.ai.retries, delay)) {
        return checkpoint(job, { attempt: job.attempt + 1, retryIssue: { code: error.code, message: error.message, httpStatus: error.status } }, undefined, delay);
      }
      return job.fetched ? checkpoint(job, { stage: "preparing", attempt: 0, collectionIssue: error.message }) : finish(job, "failed", error.message);
    }
    if ((job.stage === "preparing" || job.stage === "analyzing") && error instanceof OpenRouterError) {
      analysisDebug("classification provider failure", { job: job.id, batch: job.batch + 1, attempt: job.attempt + 1, status: error.status, kind: error.kind });
      const delay = retryDelay(job.attempt, error);
      if (!terminalProviderError(error) && canRetry(job, job.attempt, settings.ai.retries, delay)) {
        return checkpoint(job, { attempt: job.attempt + 1, providerIssue: error.message, retryIssue: retryIssue(error) }, undefined, delay);
      }
      return checkpoint(job, { stage: "categorizing", providerIssue: error.message });
    }
    if (job.stage === "summary" && analysisId && (error instanceof OpenRouterError || error instanceof AnalysisProblem || error instanceof Error && error.name === "ZodError")) {
      const issue = error instanceof OpenRouterError || error instanceof AnalysisProblem ? error.message : "OpenRouter returned an invalid summary response.";
      analysisDebug("summary failure", { job: job.id, covered: summaryWork(job).covered, attempt: job.summaryAttempt + 1,
        kind: error instanceof OpenRouterError ? error.kind : "validation", reason: issue });
      const provider = error instanceof OpenRouterError ? error : undefined;
      const delay = retryDelay(job.summaryAttempt, provider);
      if (!(error instanceof AnalysisProblem) && !terminalProviderError(provider) && canRetry(job, job.summaryAttempt, settings.ai.retries, delay)) {
        return checkpoint(job, { summaryAttempt: job.summaryAttempt + 1, retryIssue: retryIssue(provider) }, undefined, delay);
      }
      return checkpoint(job, { stage: "saving", error: issue }, async (tx) => {
        const report = await tx.analysis.findUniqueOrThrow({ where: { id: analysisId }, select: { aiMetadata: true } });
        await tx.analysis.update({ where: { id: analysisId }, data: { aiMetadata: { ...report.aiMetadata as Prisma.JsonObject, summaryIssue: issue } } });
      });
    }
    if (error instanceof AnalysisProblem) {
      if (analysisId && job.classified && job.tokenRateSnapshot && !job.recoveryMode) {
        return checkpoint(job, { stage: "partial", finishedAt: new Date(), error: error.message },
          (tx) => releaseAnalysisResources(tx, job, true));
      }
      return finish(job, "failed", error.message);
    }
    throw error;
  }
}

export async function advanceAnalysis(id?: string, owner?: Owner, resume = false) {
  const ownership = owner ? jobOwner(owner) : {};
  await expireJobs(id ? { id, ...ownership } : {}, 1);
  const paused = resume && id ? await prisma.analysisJob.findFirst({
    where: { id, ...ownership, finishedAt: null, error: { startsWith: validationPausePrefix } },
    select: { error: true },
  }) : null;
  if (resume && !paused?.error) return id ? prisma.analysisJob.findFirst({ where: { id, ...ownership } }) : null;
  const now = new Date();
  const available = {
    ...ownership, finishedAt: null, expiresAt: { gt: now },
    ...(paused?.error ? { error: paused.error, lease: null } : { nextRunAt: { lte: now } }),
    OR: [{ deadlineAt: { gt: now } }, { deadlineAt: null }, { deadlineAt: { isSet: false } }],
  };
  const candidate = id ? { id } : await prisma.analysisJob.findFirst({ where: available, orderBy: { nextRunAt: "asc" }, select: { id: true } });
  if (!candidate) return null;
  const lease = randomUUID();
  const leaseEnd = new Date(Date.now() + 90_000);
  const locked = await prisma.analysisJob.updateMany({
    where: { id: candidate.id, ...available }, data: {
      lease, nextRunAt: leaseEnd, ...(paused?.error && { error: paused.error.slice(validationPausePrefix.length) || null }),
    },
  });
  analysisDebug("job lease", { job: candidate.id, acquired: Boolean(locked.count) });
  if (locked.count) {
    const job = await prisma.analysisJob.findUniqueOrThrow({ where: { id: candidate.id } });
    if (job.lease === lease) {
      analysisDebug("job step", { job: job.id, stage: job.stage, batch: job.batch + 1, size: job.batches[job.batch],
        attempt: job.attempt + 1, classified: job.classified, fetched: job.fetched, summaryAttempt: job.summaryAttempt });
      try {
        await providerJob.run(job.id, () => step(job));
      } catch (error) {
        if (isPrismaValidationError(error)) {
          let paused = false;
          try {
            // These fields predate the retry metadata and are available on older generated clients.
            const result = await prisma.analysisJob.updateMany({
              where: { id: job.id, lease, finishedAt: null },
              data: {
                error: validationPausePrefix + (job.error ?? ""), lease: null,
                nextRunAt: new Date(Math.min(job.deadlineAt?.getTime() ?? Infinity, job.expiresAt.getTime())),
              },
            });
            paused = Boolean(result.count);
          } catch (secondary) {
            console.error("[CommentIQ analysis] could not persist paused job " + JSON.stringify({
              jobId: job.id, stage: job.stage, error: isPrismaValidationError(secondary) ? prismaValidationDetails(secondary) :
                { name: secondary instanceof Error ? secondary.name : "Unknown", code: databaseFailure(secondary)?.code },
            }));
          }
          throw new AnalysisStepFailure(job.id, job.stage, 0, error, paused);
        }
        const failure = databaseFailure(error);
        let delay = Math.max(0, leaseEnd.getTime() - Date.now());
        if (failure && ["P2028", "P2034"].includes(failure.prismaCode)) {
          const retryAt = Math.min(Date.now() + Math.min(30_000, 1500 * 2 ** (job.databaseAttempts ?? 0)),
            job.deadlineAt?.getTime() ?? Infinity);
          try {
            await prisma.analysisJob.updateMany({
              where: { id: job.id, lease, finishedAt: null },
              data: { lease: null, nextRunAt: new Date(retryAt), databaseAttempts: (job.databaseAttempts ?? 0) + 1,
                retryIssue: { code: failure.code, message: failure.message, httpStatus: failure.httpStatus } },
            });
            delay = Math.max(0, retryAt - Date.now());
          } catch {
            analysisDebug("database retry checkpoint unavailable", { job: job.id, stage: job.stage, leaseRemainingMs: delay });
          }
        }
        throw new AnalysisStepFailure(job.id, job.stage, delay, error);
      }
    }
  }
  return prisma.analysisJob.findFirst({ where: { id: candidate.id, ...ownership } });
}

