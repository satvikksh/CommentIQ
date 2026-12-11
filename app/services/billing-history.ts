import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { paymentStatuses, transactionTypes } from "@/lib/billing-contract";
import { prisma } from "@/lib/prisma";
import { objectIdPattern } from "@/lib/request-policy";
import { paymentFields } from "./cashfree-payments";

const optionalDate = z.union([z.iso.date(), z.literal("")]).default("");
const query = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(15),
  search: z.string().trim().max(100).default(""),
  sort: z.enum(["newest", "oldest"]).default("newest"),
  from: optionalDate, to: optionalDate,
});
export const paymentQuery = query.extend({
  status: z.enum(["", ...paymentStatuses]).default(""),
  userId: z.union([z.string().regex(objectIdPattern), z.literal("")]).default(""),
});
export const tokenQuery = query.extend({ type: z.enum(["", ...transactionTypes]).default("") });
export type PaymentQuery = z.infer<typeof paymentQuery>;
export type TokenQuery = z.infer<typeof tokenQuery>;

const dateRange = ({ from, to }: z.infer<typeof query>) => ({
  ...(from ? { gte: new Date(from + "T00:00:00Z") } : {}),
  ...(to ? { lte: new Date(to + "T23:59:59.999Z") } : {}),
});

export async function listPayments(input: PaymentQuery, userId?: string) {
  const order = input.sort === "newest" ? "desc" : "asc";
  const owner = userId ?? input.userId;
  const matchingUsers = !userId && input.search ? await prisma.user.findMany({ where: { OR: [
    { name: { contains: input.search, mode: "insensitive" } }, { email: { contains: input.search, mode: "insensitive" } },
  ] }, select: { id: true }, take: 500 }) : [];
  const where: Prisma.PaymentTransactionWhereInput = {
    ...(owner ? { userId: owner } : {}),
    ...(input.status ? { paymentStatus: input.status } : {}),
    createdAt: dateRange(input),
    ...(input.search ? { OR: [
      { orderId: { contains: input.search, mode: "insensitive" } },
      { cashfreePaymentId: { contains: input.search, mode: "insensitive" } },
      { paymentMethod: { contains: input.search, mode: "insensitive" } },
      ...(matchingUsers.length ? [{ userId: { in: matchingUsers.map(({ id }) => id) } }] : []),
    ] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.paymentTransaction.findMany({
      where, select: { ...paymentFields, userId: true },
      orderBy: [{ createdAt: order }, { orderId: order }], take: input.limit, skip: (input.page - 1) * input.limit,
    }),
    prisma.paymentTransaction.count({ where }),
  ]);
  return { rows, total, page: input.page, limit: input.limit };
}

export async function listTokenTransactions(input: TokenQuery, userId: string, administrator = false) {
  const order = input.sort === "newest" ? "desc" : "asc";
  const where: Prisma.TokenTransactionWhereInput = {
    userId, ...(input.type ? { transactionType: input.type } : {}), createdAt: dateRange(input),
    ...(input.search ? { OR: [{ description: { contains: input.search, mode: "insensitive" } },
      { paymentOrderId: { contains: input.search, mode: "insensitive" } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.tokenTransaction.findMany({
      where, orderBy: [{ createdAt: order }, { id: order }], take: input.limit, skip: (input.page - 1) * input.limit,
    }),
    prisma.tokenTransaction.count({ where }),
  ]);
  const references = rows.flatMap(({ analysisId }) => analysisId ? [analysisId] : []);
  const owned = references.length ? await prisma.analysis.findMany({
    where: { userId, id: { in: references }, status: { in: ["completed", "incomplete"] } }, select: { id: true, title: true },
  }) : [];
  const titles = new Map(owned.map(({ id, title }) => [id, title ?? "Analysis"]));
  return { rows: rows.map(({ actorAdmin, actorUserId, ...row }) => ({
    ...row, ...(administrator && { actorAdmin, actorUserId }), analysisTitle: row.analysisId ? titles.get(row.analysisId) ?? null : null,
  })), total, page: input.page, limit: input.limit };
}
