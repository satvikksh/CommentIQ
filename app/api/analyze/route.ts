import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/session";
import { readGuest, setGuestCookie } from "@/lib/anonymousUsage";
import { defaultOptions, insightOptions } from "@/lib/analysis-contract";
import { extractVideoId } from "@/lib/youtube/extractVideoId";
import { rateAllowed, readJsonBody, requestIp, sameOrigin } from "@/lib/request-policy";
import { prisma } from "@/lib/prisma";
import { advanceAnalysis, AnalysisProblem, cancelAnalysis, enqueueAnalysis, expireJobs, guestUsage, jobOwner, jobProgress } from "@/services/analysis-job";
import { publishedStatuses } from "@/services/report.service";

import { getWallet, publicWallet } from "@/services/token-wallet";
import { BillingProblem } from "@/lib/billing-error";

import { getPlatform } from "@/services/platform";

export const maxDuration = 60;

const requestSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  maxResults: z.coerce.number().int().min(1).max(1000).optional(),
  includeReplies: z.boolean().default(false),
  options: z.array(z.enum(Object.keys(insightOptions) as [string, ...string[]])).max(8).default(defaultOptions),
  idempotencyKey: z.uuid().optional(),
});

function errorResponse(error: unknown) {
  if (error instanceof AnalysisProblem || error instanceof BillingProblem) return NextResponse.json({
    success: false, error: error.message, code: error.code,
  }, { status: error.status });
  console.error("Analysis request could not be completed", error instanceof Error ? error.name : "Unknown error");
  return NextResponse.json({ success: false, error: "The analysis service is temporarily unavailable. Try again shortly." }, { status: 503 });
}

async function identity(req: NextRequest) {
  const user = await getSessionUser(req);
  const guest = readGuest(req.cookies);
  return user ? { userId: user.id } : guest ? { guest } : null;
}

function acceptWorker(req: NextRequest) {
  const secret = process.env.ANALYSIS_WORKER_SECRET;
  const input = req.headers.get("authorization");
  if (!secret || !input) return false;
  const expected = Buffer.from("Bearer " + secret);
  const actual = Buffer.from(input);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function GET(req: NextRequest) {
  try {
    const owner = await identity(req);
    const id = req.nextUrl.searchParams.get("jobId");
    if (id) {
      if (!owner || !z.uuid().safeParse(id).success) throw new AnalysisProblem("Analysis job not found.", 404);
      const job = await prisma.analysisJob.findFirst({ where: { id, ...jobOwner(owner) } });
      if (!job) throw new AnalysisProblem("Analysis job not found.", 404);
      return NextResponse.json({ success: true, job: jobProgress(job) });
    }
    const settings = await getPlatform();
    const rules = { enabled: settings.features.analysis && !settings.features.maintenance,
      guestEnabled: settings.features.guest, registration: settings.features.registration, recharge: settings.features.recharge,
      categorization: settings.features.categorization, sentiment: settings.features.sentiment, summary: settings.features.summary, cost: settings.tokens.cost, limit: settings.guest.attempts,
      min: Math.min(settings.analysis.min, owner?.userId ? settings.analysis.max : settings.guest.maxComments),
      max: owner?.userId ? settings.analysis.max : Math.min(settings.guest.maxComments, settings.analysis.max),
      default: owner?.userId ? settings.analysis.default : Math.min(settings.guest.maxComments, settings.analysis.default),
      replies: settings.analysis.replies };
    if (owner?.userId) {
      await expireJobs({ userId: owner.userId });
      const wallet = publicWallet(await getWallet(owner.userId));
      return NextResponse.json({ success: true, remaining: null, reserved: wallet.reservedBalance, wallet, recent: [], ...rules, ...(await getSessionUser(req))?.analysisRestricted && { enabled: false } });
    }
    if (owner?.guest?.legacyCount) {
      await prisma.guestUsage.upsert({
        where: { id: owner.guest.id }, create: { id: owner.guest.id, completed: owner.guest.legacyCount }, update: {},
      });
    }
    const usage = owner?.guest ? await guestUsage(owner.guest, settings) : { remaining: settings.guest.attempts, reserved: 0 };
    const recent = owner?.guest && settings.guest.reports ? await prisma.analysis.findMany({
      where: { guestId: owner.guest.id, userId: null, status: { in: publishedStatuses } },
      select: { id: true, title: true }, orderBy: { createdAt: "desc" }, take: 5,
    }) : [];
    const response = NextResponse.json({
      success: true, remaining: usage.remaining, reserved: usage.reserved, recent, ...rules,
    });
    if (!owner || owner.guest?.legacyCount) setGuestCookie(response, owner?.guest?.id);
    return response;
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!sameOrigin(req)) throw new AnalysisProblem("Request origin is not allowed.", 403);
    const parsed = requestSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) throw new AnalysisProblem("Enter a valid YouTube video and a comment limit from 1 to 1,000.", 400);
    const videoId = extractVideoId(parsed.data.url);
    if (!videoId) throw new AnalysisProblem("Enter a supported YouTube URL or an 11-character video ID.", 400);
    const key = req.headers.get("idempotency-key") ?? parsed.data.idempotencyKey;
    if (!key || !z.uuid().safeParse(key).success) throw new AnalysisProblem("A valid idempotency key is required.", 400);
    const owner = await identity(req);
    if (!owner) {
      const response = NextResponse.json({
        success: false, error: "A guest session has been initialized. Retry the request.", code: "GUEST_SESSION_REQUIRED",
      }, { status: 428 });
      setGuestCookie(response);
      return response;
    }
    const current = await prisma.analysisJob.findFirst({ where: { id: key, ...jobOwner(owner) }, select: { id: true } });
    if (!current) {
      const ip = requestIp(req);
      const rateChecks = await Promise.all([
        rateAllowed("analysis-owner", owner.userId ?? owner.guest.id, owner.userId ? 30 : 15, 3600),
        ip ? rateAllowed("analysis-ip", ip, 60, 3600) : true,
      ]);
      if (rateChecks.includes(false)) throw new AnalysisProblem("Too many new analyses. Try again in an hour.", 429, "RATE_LIMITED");
    }
    const job = await enqueueAnalysis(owner, {
      key, videoId, videoKind: /youtube\.com\/(shorts|live)\//i.exec(parsed.data.url)?.[1]?.toLowerCase(), maxResults: parsed.data.maxResults, includeReplies: parsed.data.includeReplies,
      options: [...new Set(parsed.data.options)].sort(),
    });
    return NextResponse.json({ success: true, job: jobProgress(job) }, { status: job.finishedAt ? 200 : 202 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    if (acceptWorker(req)) {
      const job = await advanceAnalysis();
      return NextResponse.json({ success: true, worked: Boolean(job) });
    }
    if (!sameOrigin(req)) throw new AnalysisProblem("Request origin is not allowed.", 403);
    const id = req.nextUrl.searchParams.get("jobId");
    const owner = await identity(req);
    if (!owner || !z.uuid().safeParse(id).success || !id) throw new AnalysisProblem("Analysis job not found.", 404);
    const job = await prisma.analysisJob.findFirst({ where: { id, ...jobOwner(owner) } });
    if (!job) throw new AnalysisProblem("Analysis job not found.", 404);
    const updated = job.finishedAt ? job : await advanceAnalysis(id, owner);
    if (!updated) throw new AnalysisProblem("Analysis job not found.", 404);
    return NextResponse.json({ success: true, job: jobProgress(updated) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    if (!sameOrigin(req)) throw new AnalysisProblem("Request origin is not allowed.", 403);
    const id = req.nextUrl.searchParams.get("jobId");
    const owner = await identity(req);
    if (!owner || !id || !z.uuid().safeParse(id).success) throw new AnalysisProblem("Analysis job not found.", 404);
    const cancelled = await cancelAnalysis(id, owner);
    if (!cancelled) throw new AnalysisProblem("Analysis job not found.", 404);
    return NextResponse.json({ success: true, job: jobProgress(cancelled) });
  } catch (error) {
    return errorResponse(error);
  }
}
