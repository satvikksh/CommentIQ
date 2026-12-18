import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";

export const providerJob = new AsyncLocalStorage<string>();

export async function beginProviderUsage(model: string, purpose: string | undefined, attempt: number) {
  const jobId = providerJob.getStore();
  if (!jobId) return null;
  const id = randomUUID();
  await prisma.aiProviderUsage.create({ data: { id, jobId, model, purpose, attempt } });
  return { id, started: Date.now() };
}

const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 2147483647 ? value : null;
const label = (value: unknown) => typeof value === "string" && value.length <= 200 ? value : undefined;

export async function endProviderUsage(request: Awaited<ReturnType<typeof beginProviderUsage>>, status: number | undefined, payload?: {
  model?: unknown; provider?: unknown; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown; cost?: unknown };
}) {
  if (!request) return;
  const usage = payload?.usage;
  try {
    await prisma.$runCommandRaw({ findAndModify: "ai_provider_usage", query: { _id: request.id }, update: { $set: {
      httpStatus: status ?? null, durationMs: Date.now() - request.started,
      ...(label(payload?.model) && { model: label(payload?.model)! }), provider: label(payload?.provider) ?? null, inputTokens: count(usage?.prompt_tokens),
      outputTokens: count(usage?.completion_tokens), totalTokens: count(usage?.total_tokens),
      costUsd: typeof usage?.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0 ? usage.cost : null } } });
  } catch {
    console.error("AI provider usage update failed", request.id);
  }
}

export async function finalizeProviderUsage(tx: Prisma.TransactionClient, jobId: string) {
  const [totals, unknown, retries] = await Promise.all([
    tx.aiProviderUsage.aggregate({ where: { jobId }, _sum: { inputTokens: true, outputTokens: true, costUsd: true }, _count: { _all: true } }),
    tx.aiProviderUsage.count({ where: { jobId, OR: [{ costUsd: null }, { costUsd: { isSet: false } }] } }),
    tx.aiProviderUsage.count({ where: { jobId, attempt: { gt: 0 } } }),
  ]);
  await tx.analysisJob.update({ where: { id: jobId }, data: {
    providerInputTokens: totals._sum.inputTokens, providerOutputTokens: totals._sum.outputTokens,
    providerCost: unknown || !totals._count._all ? null : totals._sum.costUsd, providerRequests: totals._count._all, providerRetries: retries,
  } });
}
