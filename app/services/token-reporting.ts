import { prisma } from "@/lib/prisma";
import { getPlatform } from "./platform";

export async function consumptionSeries(userId: string, format: "%Y-%m-%d" | "%Y-%m", days: number) {
  const from = new Date(Date.now() - days * 86400000);
  const result = await prisma.tokenTransaction.aggregateRaw({ pipeline: [
    { $match: { userId: { $oid: userId }, transactionType: "ANALYSIS_DEDUCTION", createdAt: { $gte: { $date: from.toISOString() } } } },
    { $group: { _id: { $dateToString: { format, date: "$createdAt" } }, tokens: { $sum: { $multiply: ["$tokenQuantity", -1] } } } },
    { $sort: { _id: 1 } },
  ] });
  return (result as unknown as { _id: string; tokens: number }[]).map(({ _id, tokens }) => ({ period: _id, tokens }));
}

export async function adminTokenMetrics() {
  const from = new Date(Date.now() - 30 * 86400000);
  const [settings, ai, unknown, retries, ledger, payments, failures, models, jobs] = await Promise.all([
    getPlatform(),
    prisma.aiProviderUsage.aggregate({ where: { createdAt: { gte: from } }, _sum: { inputTokens: true, outputTokens: true, totalTokens: true, costUsd: true }, _count: { _all: true } }),
    prisma.aiProviderUsage.count({ where: { createdAt: { gte: from }, OR: [{ costUsd: null }, { costUsd: { isSet: false } }] } }),
    prisma.aiProviderUsage.count({ where: { createdAt: { gte: from }, attempt: { gt: 0 } } }),
    prisma.tokenTransaction.groupBy({ by: ["transactionType"], where: { createdAt: { gte: from } }, _sum: { tokenQuantity: true } }),
    prisma.paymentTransaction.aggregate({ where: { paidAt: { gte: from }, paymentStatus: { in: ["SUCCESS", "REFUNDED"] } }, _sum: { amountInPaise: true, refundedAmountInPaise: true } }),
    prisma.analysisJob.count({ where: { createdAt: { gte: from }, stage: { in: ["failed", "partial", "cancelled"] } } }),
    prisma.aiProviderUsage.aggregateRaw({ pipeline: [
      { $match: { createdAt: { $gte: { $date: from.toISOString() } } } },
      { $group: { _id: { model: "$model", provider: { $ifNull: ["$provider", null] } }, requests: { $sum: 1 },
        cost: { $sum: "$costUsd" }, costReports: { $sum: { $cond: [{ $isNumber: "$costUsd" }, 1, 0] } },
        tokens: { $sum: "$totalTokens" }, tokenReports: { $sum: { $cond: [{ $isNumber: "$totalTokens" }, 1, 0] } } } },
      { $sort: { requests: -1 } }, { $limit: 30 },
    ] }),
    prisma.analysisJob.findMany({ where: { createdAt: { gte: from }, finishedAt: { not: null } }, orderBy: { finishedAt: "desc" }, take: 30,
      select: { id: true, stage: true, analysisMode: true, maxResults: true, classified: true, reservedTokens: true, consumedTokens: true,
        releasedTokens: true, providerCost: true, providerRequests: true } }),
  ]);
  const receipts = (payments._sum.amountInPaise ?? 0) - (payments._sum.refundedAmountInPaise ?? 0);
  return {
    requests: ai._count._all, inputTokens: ai._sum.inputTokens, outputTokens: ai._sum.outputTokens, totalTokens: ai._sum.totalTokens,
    reportedCostUsd: unknown === ai._count._all ? null : ai._sum.costUsd, unknownCostRequests: unknown, retries, failures,
    models: (models as unknown as { _id: { model: string; provider: string | null }; requests: number; cost: number; costReports: number; tokens: number; tokenReports: number }[]).map((row) => ({
      ...row._id, requests: row.requests, cost: row.costReports ? row.cost : null, tokens: row.tokenReports ? row.tokens : null, unknownCosts: row.requests - row.costReports,
    })), ledger, jobs,
    netRechargePaise: receipts, estimatedMarginPaise: !unknown && ai._count._all && ai._sum.costUsd !== null && settings.tokens.usdToInr ?
      Math.round(receipts - ai._sum.costUsd * settings.tokens.usdToInr * 100) : null,
  };
}
