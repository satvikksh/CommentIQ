import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { BillingProblem } from "@/lib/billing-error";
import { objectIdPattern, retryDatabase } from "@/lib/request-policy";
import { audit, type AuditContext } from "./admin-audit";
import { listPayments, listTokenTransactions, paymentQuery, tokenQuery } from "./billing-history";
import { getWallet, publicWallet } from "./token-wallet";

export const userIdSchema = z.string().regex(objectIdPattern);
export const userSelect = {
  id: true, name: true, email: true, image: true, emailVerified: true, createdAt: true, updatedAt: true,
  lastActiveAt: true, suspendedAt: true, analysisRestricted: true, rechargeRestricted: true,
} satisfies Prisma.UserSelect;
const search = z.object({
  search: z.string().trim().max(120).default(""),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  status: z.enum(["", "active", "suspended", "unverified", "analysis", "recharge"]).default(""),
  sort: z.enum(["newest", "oldest", "name", "email"]).default("newest"),
});

export async function listAdminUsers(input: unknown) {
  const form = search.parse(input);
  const where: Prisma.UserWhereInput = {
    AND: [
      form.search ? { OR: [{ name: { contains: form.search, mode: "insensitive" } }, { email: { contains: form.search, mode: "insensitive" } }] } : {},
      form.status === "suspended" ? { suspendedAt: { not: null } } :
        form.status === "active" ? { OR: [{ suspendedAt: null }, { suspendedAt: { isSet: false } }] } :
          form.status === "unverified" ? { emailVerified: false } :
            form.status === "analysis" ? { analysisRestricted: true } : form.status === "recharge" ? { rechargeRestricted: true } : {},
    ],
  };
  const limit = 20;
  const orderBy: Prisma.UserOrderByWithRelationInput = form.sort === "name" ? { name: "asc" } : form.sort === "email" ?
    { email: "asc" } : { createdAt: form.sort === "newest" ? "desc" : "asc" };
  const [rows, total] = await Promise.all([
    prisma.user.findMany({ where, orderBy: [orderBy, { id: "asc" }], skip: (form.page - 1) * limit, take: limit,
      select: { ...userSelect, _count: { select: { analyses: true } }, tokenWallet: true,
        analyses: { take: 1, orderBy: { createdAt: "desc" }, select: { createdAt: true } },
        sessions: { take: 1, orderBy: { updatedAt: "desc" }, select: { updatedAt: true } } } }),
    prisma.user.count({ where }),
  ]);
  return { page: form.page, limit, total, rows: rows.map(({ tokenWallet, sessions, analyses, _count, ...account }) => ({
    ...account, wallet: tokenWallet ? publicWallet(tokenWallet) : null, totalAnalyses: _count.analyses,
    lastAnalysis: analyses[0]?.createdAt ?? null, lastActive: sessions[0]?.updatedAt && (!account.lastActiveAt || sessions[0].updatedAt > account.lastActiveAt) ? sessions[0].updatedAt : account.lastActiveAt,
  })) };
}

export async function adminUser(id: string, input: unknown) {
  const userId = userIdSchema.parse(id);
  const user = await prisma.user.findUnique({ where: { id: userId }, select: userSelect });
  if (!user) throw new BillingProblem("Account not found.", 404);
  const { tab, page } = z.object({ tab: z.enum(["payments", "tokens", "analyses"]).default("analyses"), page: z.coerce.number().int().min(1).max(10000).default(1) }).parse(input);
  const limit = 15;
  const [wallet, history] = await Promise.all([
    getWallet(userId),
    tab === "payments" ? listPayments(paymentQuery.parse({ page }), userId) :
      tab === "tokens" ? listTokenTransactions(tokenQuery.parse({ page }), userId, true) : Promise.all([
        prisma.analysis.findMany({ where: { userId }, select: { id: true, title: true, status: true, totalComments: true, createdAt: true },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit, skip: (page - 1) * limit }),
        prisma.analysis.count({ where: { userId } }),
      ]).then(([rows, total]) => ({ rows, total, limit, page })),
  ]);
  return { user, wallet: publicWallet(wallet), tab, ...history };
}

export async function updateAdminUser(id: string, input: unknown, context: AuditContext) {
  const userId = userIdSchema.parse(id);
  const action = z.enum(["suspend", "reactivate", "restrict-analysis", "allow-analysis", "restrict-recharge", "allow-recharge"]).parse(input);
  return retryDatabase(() => prisma.$transaction(async (tx) => {
    const before = await tx.user.findUnique({ where: { id: userId }, select: userSelect });
    if (!before) throw new BillingProblem("Account not found.", 404);
    const data = action === "suspend" ? { suspendedAt: new Date() } : action === "reactivate" ? { suspendedAt: null } :
      action.endsWith("analysis") ? { analysisRestricted: action === "restrict-analysis" } :
        { rechargeRestricted: action === "restrict-recharge" };
    const after = await tx.user.update({ where: { id: userId }, data, select: userSelect });
    if (action === "suspend") await tx.session.deleteMany({ where: { userId } });
    await audit(tx, { ...context, action: "ACCOUNT_" + action.toUpperCase().replaceAll("-", "_"), target: userId, before, after });
    return after;
  }));
}

