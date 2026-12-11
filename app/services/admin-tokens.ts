import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { BillingProblem } from "@/lib/billing-error";
import { retryDatabase } from "@/lib/request-policy";
import { getPlatform } from "./platform";
import { audit, type AuditContext } from "./admin-audit";
import { userIdSchema } from "./admin-users";
import { adjustWalletInTx } from "./token-wallet";

export const bulkSelection = z.object({
  segment: z.enum(["all", "selected", "new", "active", "zero", "never-purchased"]),
  userIds: z.array(userIdSchema).max(500).default([]),
  quantity: z.number().int().positive().max(100_000),
  key: z.uuid(),
}).refine(({ segment, userIds }) => segment !== "selected" || userIds.length > 0, "Choose at least one account.");

export async function previewBulk(input: z.infer<typeof bulkSelection>, context: AuditContext) {
  const settings = await getPlatform();
  if (!settings.features.promotions || input.quantity > settings.tokens.maxPromotion) throw new BillingProblem("The promotional token limit or feature prevents this credit.", 403);
  const { segment, userIds, quantity, key } = input;
  const recent = (days: number) => new Date(Date.now() - days * 86_400_000);
  const filters: Record<typeof segment, Prisma.UserWhereInput> = {
    all: {}, selected: { id: { in: userIds } }, new: { createdAt: { gte: recent(7) } },
    active: { OR: [{ lastActiveAt: { gte: recent(30) } }, { sessions: { some: { updatedAt: { gte: recent(30) } } } }] },
    zero: { tokenWallet: { is: { availableBalance: 0 } } },
    "never-purchased": { OR: [{ tokenWallet: { is: null } }, { tokenWallet: { is: { totalPurchasedTokens: 0 } } }] },
  };
  return retryDatabase(() => prisma.$transaction(async (tx) => {
    const existing = await tx.adminBulk.findUnique({ where: { id: key } });
    if (existing) {
      const prior = existing.selection as { segment: string; userIds: string[] };
      if (existing.actor !== context.actor || existing.reason !== context.reason || existing.quantity !== quantity ||
        prior.segment !== segment || JSON.stringify(prior.userIds) !== JSON.stringify(userIds)) throw new BillingProblem("This distribution key is already in use.", 409);
      return bulkReceipt(existing);
    }
    const users = await tx.user.findMany({ where: filters[segment], select: { id: true }, orderBy: { id: "asc" } });
    const batch = await tx.adminBulk.create({ data: { id: key, actor: context.actor, reason: context.reason, quantity,
      selection: { segment, userIds }, recipients: users.map(({ id }) => id), expiresAt: new Date(Date.now() + 15 * 60_000) } });
    return bulkReceipt(batch);
  }));
}

function bulkReceipt(batch: { id: string; quantity: number; recipients: string[]; processed: number; expiresAt: Date; confirmedAt: Date | null }) {
  return { id: batch.id, count: batch.recipients.length, total: batch.quantity * batch.recipients.length,
    processed: batch.processed, expiresAt: batch.expiresAt, confirmed: Boolean(batch.confirmedAt) };
}

export async function confirmBulk(id: string, sessionId: string, context: AuditContext, verify: () => Promise<void>) {
  const existing = await prisma.adminBulk.findUnique({ where: { id } });
  if (!existing || existing.actor !== context.actor) throw new BillingProblem("Distribution preview not found.", 404);
  const verified = existing.confirmedSessionId !== sessionId;
  if (verified) await verify();
  return retryDatabase(() => prisma.$transaction(async (tx) => {
    const batch = await tx.adminBulk.findUnique({ where: { id } });
    if (!batch || batch.actor !== context.actor) throw new BillingProblem("Distribution preview not found.", 404);
    if (!verified && batch.confirmedSessionId !== sessionId) throw new BillingProblem("Confirm the distribution again.", 409);
    if (!batch.confirmedAt) {
      if (batch.expiresAt <= new Date()) throw new BillingProblem("The preview expired. Create a fresh preview.", 409);
      const settings = await getPlatform(tx);
      if (!settings.features.promotions || batch.quantity > settings.tokens.maxPromotion) throw new BillingProblem("Promotional credits are currently restricted.", 403);
      await audit(tx, { ...context, reason: batch.reason, action: "BULK_PROMOTION", target: id, after: bulkReceipt(batch) });
    }
    if (batch.confirmedAt && batch.processed >= batch.recipients.length) return bulkReceipt(batch);
    const members = batch.recipients.slice(batch.processed, batch.processed + 15);
    const next = await tx.adminBulk.update({ where: { id }, data: {
      confirmedAt: batch.confirmedAt ?? new Date(), confirmedSessionId: sessionId, processed: { increment: members.length },
    } });
    for (const userId of members) {
      const key = "bulk:" + id + ":" + userId;
      await adjustWalletInTx(tx, { ...context, requestId: key, reason: batch.reason }, userId, batch.quantity, key, "BULK_PROMOTION_CREDIT");
    }
    return bulkReceipt(next);
  }));
}

