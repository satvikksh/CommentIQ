import { randomUUID } from "node:crypto";
import { Prisma, type AnalysisJob } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { stableId, retryDatabase } from "@/lib/request-policy";
import { type readGuest } from "@/lib/anonymousUsage";
import { getVideo } from "@/lib/youtube/getVideo";
import { getCommentPage } from "@/lib/youtube/getComments";
import { YouTubeRequestError } from "@/lib/youtube/errors";
import { ensureVideoRecord } from "./youtube.service";
import { analyzeComments, planCommentBatches, summarizeComments } from "@/lib/ai/analyzeComments";
import { getAvailableModels } from "@/lib/openrouter/chat";
import { getOpenRouterConfig, OpenRouterError } from "@/lib/openrouter/client";
import { sentiments, type JobProgress } from "@/lib/analysis-contract";
import { lockWallet, reserveAnalysisToken, settleAnalysisToken } from "./token-wallet";

import { assertFeature, assertOperational, getPlatformRecord, getPlatform } from "./platform";
import { platformDefaults, type Platform } from "@/lib/platform-contract";

const configuration = (job: AnalysisJob) => job.configuration ? job.configuration as Platform : platformDefaults();
const day = 86_400_000;
type Guest = NonNullable<ReturnType<typeof readGuest>>;
type Owner = { userId: string; guest?: never } | { userId?: never; guest: Guest };
type Transaction = Prisma.TransactionClient;
type JobUpdate = Prisma.AnalysisJobUncheckedUpdateManyInput;

export class AnalysisProblem extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

export function jobOwner(owner: Owner) {
  return "userId" in owner && owner.userId !== undefined ? { userId: owner.userId } : { guestId: owner.guest.id, userId: null };
}

export function jobProgress(job: AnalysisJob): JobProgress {
  return {
    id: job.id, stage: job.stage as JobProgress["stage"], fetched: job.fetched,
    processed: job.processed, classified: job.classified,
    batch: Math.min(job.batch + (job.stage === "analyzing" ? 1 : 0), job.batches.length),
    totalBatches: job.batches.length, createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
    analysisId: job.analysisId, error: job.error,
    retryInMs: job.finishedAt ? 0 : Math.max(0, job.nextRunAt.getTime() - Date.now()),
  };
}

export async function expireJobs(where: Prisma.AnalysisJobWhereInput) {
  const now = new Date();
  const expired = await prisma.analysisJob.findMany({
    where: { ...where, finishedAt: null, OR: [{ expiresAt: { lte: now } }, { deadlineAt: { lte: now } }], nextRunAt: { lte: now } },
    take: 30,
  });
  for (const job of expired) {
    await retryDatabase(() => prisma.$transaction(async (tx) => {
      const claimed = await tx.analysisJob.updateMany({
        where: { id: job.id, finishedAt: null, nextRunAt: { lte: now }, OR: [{ expiresAt: { lte: now } }, { deadlineAt: { lte: now } }] },
        data: { stage: "failed", finishedAt: now, error: "This analysis timed out. Start a new analysis." },
      });
      if (!claimed.count) return;
      const current = await tx.analysisJob.findUniqueOrThrow({ where: { id: job.id } });
      await releaseAnalysisResources(tx, current);
    }));
  }
}

async function releaseAnalysisResources(tx: Transaction, job: AnalysisJob) {
  if (job.guestId) await tx.guestUsage.update({ where: { id: job.guestId }, data: { reserved: { decrement: 1 } } });
  await settleAnalysisToken(tx, job, false);
  if (job.analysisId) await tx.analysis.update({ where: { id: job.analysisId }, data: { status: "failed" } });
}

export async function cancelAnalysis(id: string, owner: Owner) {
  return retryDatabase(() => prisma.$transaction(async (tx) => {
    const where = { id, ...jobOwner(owner) };
    const cancelled = await tx.analysisJob.updateMany({
      where: { ...where, finishedAt: null },
      data: { stage: "failed", finishedAt: new Date(), lease: null, error: "Analysis cancelled." },
    });
    const job = await tx.analysisJob.findFirst({ where });
    if (cancelled.count && job) await releaseAnalysisResources(tx, job);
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
}) {
  await expireJobs(jobOwner(owner));
  return retryDatabase(() => prisma.$transaction(async (tx) => {
    const existing = await tx.analysisJob.findUnique({ where: { id: request.key } });
    if (existing) {
      const owned = owner.guest ? !existing.userId && owner.guest.id === existing.guestId : owner.userId === existing.userId;
      if (!owned || existing.videoId !== request.videoId || (request.maxResults !== undefined && existing.maxResults !== request.maxResults) ||
          existing.includeReplies !== request.includeReplies || JSON.stringify(existing.options) !== JSON.stringify(request.options)) {
        throw new AnalysisProblem("This request key is already in use.", 409);
      }
      return existing;
    }

    const { settings, version } = await getPlatformRecord(tx);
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
      const recent = await tx.analysis.findMany({
        where: {
          userId: owner.userId, status: "completed", video: { youtubeId: request.videoId },
          requestedLimit: limit, createdAt: { gte: new Date(Date.now() - day) },
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, totalComments: true, classifiedCount: true, requestOptions: true },
      });
      const cached = recent.find((report) => {
        const options = report.requestOptions as { options?: string[]; includeReplies?: boolean; version?: number } | null;
        return (options?.version ?? 0) === version && options?.includeReplies === request.includeReplies && JSON.stringify(options.options) === JSON.stringify(request.options);
      });
      if (cached) return tx.analysisJob.create({
        data: {
          id: request.key, userId: owner.userId, videoId: request.videoId, options: request.options,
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
    const reservation = owner.userId ? await reserveAnalysisToken(tx, owner.userId, request.key, settings.tokens.cost, wallet) : {};
    return tx.analysisJob.create({
      data: {
        ...reservation, id: request.key, userId: owner.userId ?? null, guestId: owner.guest?.id ?? null,
        videoId: request.videoId, maxResults: limit, options: request.options,
        configuration: settings, configurationVersion: version, deadlineAt: new Date(Date.now() + settings.analysis.timeoutMinutes * 60_000),
        includeReplies: request.includeReplies, stage: "validating", expiresAt: new Date(Date.now() + day),
        seenTokens: [], replyParents: [], batches: [], finishedAt: null,
      },
    });
  }));
}

async function checkpoint(job: AnalysisJob, data: JobUpdate, write?: (tx: Transaction) => Promise<unknown>, delay = 0, renew = true) {
  await retryDatabase(() => prisma.$transaction(async (tx) => {
    const updated = await tx.analysisJob.updateMany({
      where: { id: job.id, lease: job.lease, finishedAt: null },
      data: { ...data, lease: null, ...(renew ? { expiresAt: new Date(Date.now() + day) } : {}), nextRunAt: new Date(Math.min(Date.now() + delay, job.deadlineAt?.getTime() ?? Infinity)) },
    });
    if (updated.count && write) await write(tx);
  }));
}

async function finish(job: AnalysisJob, reportStatus: "completed" | "incomplete" | "failed", message?: string) {
  await checkpoint(job, {
    stage: reportStatus === "failed" ? "failed" : "completed", finishedAt: new Date(), error: message ?? null,
  }, async (tx) => {
    const current = await tx.analysisJob.findUniqueOrThrow({ where: { id: job.id } });
    if (current.guestId) await tx.guestUsage.update({
      where: { id: current.guestId },
      data: { reserved: { decrement: 1 }, completed: { increment: reportStatus === "completed" ? 1 : 0 } },
    });
    await settleAnalysisToken(tx, current, reportStatus === "completed");
    if (!job.analysisId) return;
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
        requestOptions: { options: job.options, includeReplies: job.includeReplies, version: job.configurationVersion ?? 0, categories: settings.categories },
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
  const rows = await prisma.comment.findMany({
    where: { analysisId }, orderBy: { position: "asc" }, select: { text: true },
  });
  const batches = planCommentBatches(rows.map(({ text }) => Buffer.byteLength(JSON.stringify(text)) + 70),
    Math.min(...models.map((model) => model.context_length)), settings.ai.batch, settings.ai.adaptive);
  await checkpoint(job, { batches, stage: "analyzing", attempt: 0 });
}

function retryDelay(attempt: number, error?: OpenRouterError) {
  return Math.max(800 * 2 ** attempt, Math.min(error?.retryMs ?? 0, day - 60_000));
}

async function classifyBatch(job: AnalysisJob, analysisId: string) {
  const settings = configuration(job);
  const batchSize = job.batches[job.batch];
  const comments = await prisma.comment.findMany({
    where: {
      analysisId, position: { gte: job.batchOffset, lt: job.batchOffset + batchSize },
      classificationStatus: "unclassified",
    },
    orderBy: { position: "asc" },
    select: { id: true, text: true, youtubeId: true },
  });
  const input = comments.map((comment) => ({ id: comment.youtubeId ?? comment.id, text: comment.text }));
  const matches = await analyzeComments(input, job.attempt, job.options.includes("language"), settings);
  const missing = comments.length - matches.size;
  const retry = missing > 0 && job.attempt < settings.ai.retries;
  const update = retry ? { attempt: job.attempt + 1 } : advanceBatch(job, batchSize);
  await checkpoint(job, {
    ...update, classified: job.classified + matches.size,
    providerIssue: missing ? job.providerIssue ?? "The model returned missing or invalid classifications." : job.providerIssue,
  }, async (tx) => {
    for (const row of comments) {
      const result = matches.get(row.youtubeId ?? row.id);
      if (!result) continue;
      await tx.comment.update({ where: { id: row.id }, data: {
        category: settings.features.categorization ? result.category : null, sentiment: settings.features.sentiment ? result.sentiment : null, tags: result.tags,
        language: job.options.includes("language") ? result.language || null : null, classificationStatus: "completed",
      } });
    }
  }, retry ? retryDelay(job.attempt) : 0);
}

function advanceBatch(job: AnalysisJob, size: number): JobUpdate {
  const batch = job.batch + 1;
  return {
    batch, attempt: 0, batchOffset: job.batchOffset + size, processed: job.processed + size,
    stage: batch < job.batches.length ? "analyzing" : "categorizing",
  };
}

async function storeTotals(job: AnalysisJob, analysisId: string) {
  const settings = configuration(job);
  const [total, rows] = await Promise.all([
    prisma.comment.count({ where: { analysisId } }),
    prisma.comment.findMany({ where: { analysisId, classificationStatus: "completed" }, select: { category: true, sentiment: true } }),
  ]);
  const categoryCounts = new Map<string, number>();
  const sentimentCounts = { Positive: 0, Negative: 0, Neutral: 0 };
  const classified = rows.length;
  for (const { category, sentiment } of rows) {
    if (category) categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
    if (sentiment && sentiments.some((value) => value === sentiment)) sentimentCounts[sentiment as keyof typeof sentimentCounts]++;
  }
  if (total !== job.fetched || classified !== job.classified) throw new AnalysisProblem("The stored comment totals failed validation.", 500);
  const ranked = [...sentiments].sort((a, b) => sentimentCounts[b] - sentimentCounts[a]);
  const overallSentiment = !classified || !settings.features.sentiment ? null :
    sentimentCounts[ranked[0]] === sentimentCounts[ranked[1]] ? "Mixed" : ranked[0];
  await checkpoint(job, { stage: classified && settings.features.summary ? "summary" : "saving", processed: total }, async (tx) => {
    await tx.analysis.update({ where: { id: analysisId }, data: {
      totalComments: total, classifiedCount: classified, analyzedChunks: job.batch,
      overallSentiment, aiMetadata: {
        statistics: { positive: sentimentCounts.Positive, negative: sentimentCounts.Negative, neutral: sentimentCounts.Neutral },
        unclassified: total - classified, collectionIssue: job.collectionIssue, classificationIssue: total === classified ? null : job.providerIssue,
      },
    } });
    if (categoryCounts.size) await tx.category.createMany({
      data: [...categoryCounts].map(([name, count]) => ({ analysisId, name, count })),
    });
  });
}

async function generateSummary(job: AnalysisJob, analysisId: string) {
  const settings = configuration(job);
  const report = await prisma.analysis.findUniqueOrThrow({ where: { id: analysisId }, include: { categories: true } });
  const groups = await Promise.all(report.categories.map(({ name }) => prisma.comment.findMany({
    where: { analysisId, category: name }, select: { text: true, category: true, sentiment: true },
    orderBy: [{ likeCount: "desc" }, { id: "asc" }], take: 4,
  })));
  const sample = groups.flat().map((row) => ({ ...row, text: Array.from(row.text).slice(0, 140).join("") }));
  const summary = await summarizeComments({
    title: report.title, fetched: job.fetched, classified: job.classified,
    selectedModules: job.options, categoryCounts: report.categories.map(({ name, count }) => ({ name, count })),
    metrics: report.aiMetadata, sample,
  }, job.summaryAttempt, settings.ai);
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
  await checkpoint(job, { stage: "saving" }, (tx) => tx.analysis.update({
    where: { id: analysisId }, data: {
      summary: summary.summary, keywords: summary.keywords, questions: summary.questions, featureRequests: summary.featureRequests,
      complaints: summary.complaints, bugReports: summary.bugReports, spam: summary.spam, recommendations: summary.actionableInsights,
      aiMetadata: { ...(report.aiMetadata as Prisma.JsonObject), ...summary, summarySampleSize: sample.length },
    },
  }));
}

async function step(job: AnalysisJob) {
  const settings = configuration(job);
  try {
    if (job.stage === "validating") return await checkpoint(job, { stage: "video" });
    if (job.stage === "video") return await startVideo(job);
    const analysisId = job.analysisId;
    if (!analysisId) throw new AnalysisProblem("The job has no analysis record.", 500);
    switch (job.stage) {
      case "comments": return await collectPage(job, analysisId);
      case "preparing": return await prepare(job, analysisId);
      case "analyzing": return await classifyBatch(job, analysisId);
      case "categorizing": return await checkpoint(job, { stage: "validatingResults" });
      case "validatingResults": return await storeTotals(job, analysisId);
      case "summary": return await generateSummary(job, analysisId);
      case "saving": {
        const status = (job.classified === job.fetched || (!settings.features.categorization && !settings.features.sentiment)) && !job.collectionIssue ? "completed" : "incomplete";
        return await finish(job, status);
      }
    }
  } catch (error) {
    if (error instanceof YouTubeRequestError) {
      if (error.status >= 500 && job.attempt < settings.ai.retries) return checkpoint(job, { attempt: job.attempt + 1 }, undefined, retryDelay(job.attempt));
      return job.fetched ? checkpoint(job, { stage: "preparing", attempt: 0, collectionIssue: error.message }) : finish(job, "failed", error.message);
    }
    if (job.stage === "preparing" && error instanceof OpenRouterError) {
      if (error.status >= 500 && job.attempt < settings.ai.retries) return checkpoint(job, { attempt: job.attempt + 1 }, undefined, retryDelay(job.attempt, error));
      return checkpoint(job, { stage: "categorizing", providerIssue: error.message });
    }
    if (job.stage === "analyzing" && error instanceof OpenRouterError) {
      const issue = job.providerIssue ?? error.message;
      if (job.attempt < settings.ai.retries) {
        return checkpoint(job, { attempt: job.attempt + 1, providerIssue: issue }, undefined, retryDelay(job.attempt, error));
      }
      if ([401, 402, 403, 404, 429, 503].includes(error.status) && !job.classified) {
        return checkpoint(job, { stage: "categorizing", providerIssue: issue });
      }
      return checkpoint(job, { ...advanceBatch(job, job.batches[job.batch]), providerIssue: issue });
    }
    if (job.stage === "summary" && (error instanceof OpenRouterError || error instanceof Error && error.name === "ZodError")) {
      if (job.summaryAttempt < settings.ai.retries) return checkpoint(job, { summaryAttempt: job.summaryAttempt + 1 }, undefined,
        retryDelay(job.summaryAttempt, error instanceof OpenRouterError ? error : undefined));
      return checkpoint(job, { stage: "saving" });
    }
    if (error instanceof AnalysisProblem) return finish(job, "failed", error.message);
    await checkpoint(job, {}, undefined, 2500, false);
    throw error;
  }
}

export async function advanceAnalysis(id?: string, owner?: Owner) {
  const now = new Date();
  await expireJobs(id ? { id } : {});
  const ownership = owner ? jobOwner(owner) : {};
  const available = { ...ownership, finishedAt: null, nextRunAt: { lte: now }, expiresAt: { gt: now }, OR: [{ deadlineAt: { gt: now } }, { deadlineAt: null }, { deadlineAt: { isSet: false } }] };
  const candidate = id ? { id } : await prisma.analysisJob.findFirst({ where: available, orderBy: { nextRunAt: "asc" }, select: { id: true } });
  if (!candidate) return null;
  const lease = randomUUID();
  const locked = await prisma.analysisJob.updateMany({
    where: { id: candidate.id, ...available }, data: { lease, nextRunAt: new Date(Date.now() + 90_000) },
  });
  if (locked.count) {
    const job = await prisma.analysisJob.findUniqueOrThrow({ where: { id: candidate.id } });
    if (job.lease === lease) await step(job);
  }
  return prisma.analysisJob.findFirst({ where: { id: candidate.id, ...ownership } });
}

