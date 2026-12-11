import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getPlatform } from "./platform";
import { formatRupees } from "@/lib/billing-contract";

const period = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional(),
  range: z.enum(["today", "week", "month30", "month", "year", "custom"]).default("month30") });
const day = 86_400_000;
const offset = 5.5 * 3_600_000;
const dateKey = (date: number | Date) => new Date(Number(date) + offset).toISOString().slice(0, 10);
const startOf = (key: string) => Date.parse(key + "T00:00:00+05:30");
function increment(record: Record<string, number>, name: string, quantity = 1) {
  record[name] = (record[name] ?? 0) + quantity;
}
const series = (values: Record<string, number>) => Object.entries(values).sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => ({ name, value }));

export async function adminStatistics(input: unknown) {
  const { range, from, to } = period.parse(input);
  const today = startOf(dateKey(Date.now()));
  const month = startOf(dateKey(today).slice(0, 7) + "-01");
  const year = startOf(dateKey(today).slice(0, 4) + "-01-01");
  const lower = range === "custom" && from ? startOf(from) : range === "today" ? today : range === "week" ? today - 6 * day :
    range === "month" ? month : range === "year" ? year : today - 29 * day;
  const upper = range === "custom" && to ? startOf(to) + day : today + day;
  if (upper <= lower || upper - lower > 366 * day) throw new z.ZodError([{ code: "custom", path: ["from"], message: "Choose a date range of up to one year." }]);
  const between = { gte: new Date(lower), lt: new Date(upper) };
  const settled: Prisma.PaymentTransactionWhereInput = { paymentStatus: { in: ["SUCCESS", "REFUNDED"] } };
  const active = new Date(Date.now() - 30 * day);
  const elapsed = (createdAt: Date, finishedAt: Date | null) => finishedAt ? finishedAt.getTime() - createdAt.getTime() : 0;
  const [totalUsers, activeUsers, newToday, newMonth, suspended, guests, zeroBalance, purchasers, wallets, analysis, jobs,
    groupedPayments, captured, todayCash, monthCash, refunded, manuallyCredited, users, payments, categoryDistribution, tokens, pendingJobs, categories, published, paymentTokensReversed] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { OR: [{ lastActiveAt: { gte: active } }, { sessions: { some: { updatedAt: { gte: active } } } }] } }),
    prisma.user.count({ where: { createdAt: { gte: new Date(today) } } }),
    prisma.user.count({ where: { createdAt: { gte: new Date(month) } } }),
    prisma.user.count({ where: { suspendedAt: { not: null } } }),
    prisma.guestUsage.count(),
    prisma.tokenWallet.count({ where: { availableBalance: 0 } }),
    prisma.tokenWallet.count({ where: { totalPurchasedTokens: { gt: 0 } } }),
    prisma.tokenWallet.aggregate({ _sum: { totalFreeTokens: true, totalPurchasedTokens: true, totalConsumedTokens: true, availableBalance: true } }),
    prisma.analysis.aggregate({ where: { createdAt: between }, _sum: { totalComments: true, classifiedCount: true } }),
    prisma.analysisJob.findMany({ where: { finishedAt: between }, select: { createdAt: true, finishedAt: true, stage: true, videoId: true, analysisId: true } }),
    prisma.paymentTransaction.groupBy({ by: ["paymentStatus"], where: { createdAt: between }, _count: { _all: true } }),
    prisma.paymentTransaction.aggregate({ where: { ...settled, paidAt: between }, _sum: { amountInPaise: true, refundedAmountInPaise: true } }),
    prisma.paymentTransaction.aggregate({ where: { ...settled, paidAt: { gte: new Date(today) } }, _sum: { amountInPaise: true, refundedAmountInPaise: true } }),
    prisma.paymentTransaction.aggregate({ where: { ...settled, paidAt: { gte: new Date(month) } }, _sum: { amountInPaise: true, refundedAmountInPaise: true } }),
    prisma.tokenTransaction.aggregate({ where: { transactionType: "ANALYSIS_REFUND", createdAt: between }, _sum: { tokenQuantity: true } }),
    prisma.tokenTransaction.aggregate({ where: { transactionType: "ADMIN_ADJUSTMENT", tokenQuantity: { gt: 0 }, createdAt: between }, _sum: { tokenQuantity: true } }),
    prisma.user.findMany({ where: { createdAt: between }, select: { createdAt: true } }),
    prisma.paymentTransaction.findMany({ where: { ...settled, paidAt: between }, select: { paidAt: true, amountInPaise: true, refundedAmountInPaise: true, quote: true } }),
    prisma.category.groupBy({ by: ["name"], where: { analysis: { createdAt: between } }, _sum: { count: true } }),
    prisma.tokenTransaction.findMany({ where: { transactionType: "ANALYSIS_DEDUCTION", createdAt: between }, select: { createdAt: true, tokenQuantity: true } }),
    prisma.analysisJob.count({ where: { finishedAt: null } }),
    getPlatform().then((settings) => new Map(settings.categories.map(({ id, name }) => [id, name]))),
    prisma.analysis.findMany({ where: { createdAt: between, status: { in: ["completed", "incomplete"] } },
      select: { id: true, videoId: true, status: true, createdAt: true } }),
    prisma.tokenTransaction.aggregate({ where: { transactionType: "REFUND_REVERSAL", createdAt: between }, _sum: { tokenQuantity: true } }),
  ]);
  const days = Object.fromEntries(Array.from({ length: Math.ceil((upper - lower) / day) }, (_, index) => [dateKey(lower + index * day), 0]));
  const registration = { ...days }, video = { ...days }, consumption = { ...days };
  const weekly: Record<string, number> = {}, revenue: Record<string, number> = {}, popularity: Record<string, number> = {};
  const finished = jobs.filter((row) => row.finishedAt);
  const reportStatuses = new Map(published.map(({ id, status }) => [id, status]));
  const completedJobs = finished.filter((row) => row.stage === "completed" && row.analysisId && reportStatuses.get(row.analysisId) !== "incomplete");
  const completion = new Map(completedJobs.flatMap(({ analysisId, finishedAt }) => analysisId && finishedAt ? [[analysisId, finishedAt]] : []));
  const successful = published.filter((row) => row.status === "completed");
  const analyzedVideos = new Set(published.map(({ videoId }) => videoId));
  for (const { createdAt } of users) increment(registration, dateKey(createdAt));
  for (const { id, createdAt } of successful) {
    const finishedAt = completion.get(id) ?? createdAt;
    increment(video, dateKey(finishedAt));
    const start = startOf(dateKey(finishedAt));
    const weekday = new Date(start + offset).getUTCDay();
    increment(weekly, dateKey(start - (weekday + 6) % 7 * day));
  }
  for (const row of payments) {
    increment(revenue, dateKey(row.paidAt!).slice(0, 7), (row.amountInPaise - row.refundedAmountInPaise) / 100);
    const quote = row.quote as { packageName?: string; packageId?: string } | null;
    increment(popularity, quote?.packageName ?? (quote ? "Custom recharge" : "Legacy orders"));
  }
  for (const row of tokens) increment(consumption, dateKey(row.createdAt), -row.tokenQuantity);
  const payment = Object.fromEntries(groupedPayments.map((item) => [item.paymentStatus, item._count._all]));
  const net = (sum: { amountInPaise: number | null; refundedAmountInPaise: number | null }) =>
    formatRupees((sum.amountInPaise ?? 0) - (sum.refundedAmountInPaise ?? 0));
  return {
    cards: {
      Users: { "Registered users": totalUsers, "Active users (30 days)": activeUsers, "New today": newToday, "New this month": newMonth,
        "Suspended accounts": suspended, "Guest sessions with analysis activity": guests, "Zero-token users": zeroBalance, "Users who purchased tokens": purchasers },
      Analyses: { "Unique videos analyzed": analyzedVideos.size,
        "Comments collected": analysis._sum.totalComments ?? 0, "Comments classified": analysis._sum.classifiedCount ?? 0,
        "Successful analyses": successful.length, "Failed jobs": finished.filter(({ stage }) => stage === "failed").length, "Pending jobs": pendingJobs,
        "Completed today": successful.filter(({ id, createdAt }) => Number(completion.get(id) ?? createdAt) >= today).length,
        "Average processing time": finished.length ? Math.round(finished.reduce((total, row) => total + elapsed(row.createdAt, row.finishedAt), 0) / finished.length / 1000) + " s" : "—" },
      Tokens: { "Welcome tokens distributed": wallets._sum.totalFreeTokens ?? 0, "Purchased tokens": wallets._sum.totalPurchasedTokens ?? 0,
        "Consumed tokens": wallets._sum.totalConsumedTokens ?? 0, "Available tokens": wallets._sum.availableBalance ?? 0,
        "Released analysis tokens": refunded._sum.tokenQuantity ?? 0, "Tokens reversed after payment refunds": -(paymentTokensReversed._sum.tokenQuantity ?? 0), "Manually credited": manuallyCredited._sum.tokenQuantity ?? 0 },
      Payments: { "Net recharge revenue": net(captured._sum), "Net revenue today": net(todayCash._sum), "Net revenue this month": net(monthCash._sum),
        "Successful payments": payment.SUCCESS ?? 0, "Pending payments": payment.PENDING ?? 0, "Failed payments": payment.FAILED ?? 0,
        "Fully refunded payments": payment.REFUNDED ?? 0 },
    },
    charts: { "Daily registrations": series(registration), "Daily analyses": series(video), "Weekly analysis activity": series(weekly),
      "Monthly net revenue (INR)": series(revenue), "Daily token consumption": series(consumption), "Recharge package popularity": series(popularity),
      "Primary category distribution": categoryDistribution.map(({ name, _sum }) => ({ name: categories.get(name) ?? name, value: _sum.count ?? 0 })),
      "Payment outcomes": series(payment) },
  };
}

