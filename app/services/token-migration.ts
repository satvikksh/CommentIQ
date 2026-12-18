import { prisma } from "@/lib/prisma";
import { BillingProblem } from "@/lib/billing-error";
import { retryDatabase } from "@/lib/request-policy";
import { getPlatform } from "./platform";
import { lockWallet, publicWallet, recordWalletChange } from "./token-wallet";
import { audit, type AuditContext } from "./admin-audit";
import type { SubscriptionPlan } from "@/lib/token-contract";
import type { Prisma } from "@prisma/client";

async function inspect(db: Prisma.TransactionClient, userId: string) {
  const wallet = await db.tokenWallet.findUnique({ where: { userId } });
  if (!wallet) throw new BillingProblem("Open the user wallet before preparing conversion.", 404);
  const { tokens } = await getPlatform(db);
  const ratio = tokens.legacyConversionRatio;
  const payments = await db.paymentTransaction.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
  const pendingRefunds = await db.adminRefund.count({ where: { orderId: { in: payments.map((p) => p.orderId) }, status: { in: ["REQUESTED", "PENDING"] } } });
  const blocked = wallet.reservedBalance > 0 || !!wallet.checkoutOrderId || pendingRefunds > 0 || payments.some((p) => p.paymentStatus === "PENDING");
  return { wallet, payments, ratio, preview: {
    userId, revision: wallet.revision, ratio, before: wallet.availableBalance,
    after: ratio ? wallet.availableBalance * ratio : null, reserved: wallet.reservedBalance,
    purchasedAvailable: wallet.availableBalance - wallet.generalAvailable,
    migrated: wallet.tokenScheme === 2, blocked,
  } };
}

export async function previewTokenMigration(userId: string) {
  return (await inspect(prisma, userId)).preview;
}

export async function convertTokenWallet(userId: string, revision: number, ratio: number, context: AuditContext) {
  return retryDatabase(() => prisma.$transaction(async (tx) => {
    const { wallet, payments, ratio: configured, preview } = await inspect(tx, userId);
    if (wallet.tokenScheme === 2) return publicWallet(wallet);
    if (wallet.revision !== revision || !ratio || ratio !== configured || preview.blocked) throw new BillingProblem("Conversion preview changed or the wallet has active reservations or payments.", 409);
    if (preview.after! > 2147483647 || payments.some((p) => p.tokenQuantity * ratio > 2147483647)) throw new BillingProblem("The conversion exceeds supported token limits.", 409);
    const changed = await tx.tokenWallet.updateMany({ where: { id: wallet.id, revision }, data: { revision: { increment: 1 } } });
    if (!changed.count) throw new BillingProblem("Wallet changed. Preview again.", 409);
    const expiring = wallet.expiringWelcome ?? 0;
    const general = wallet.generalAvailable - expiring;
    for (const [source, amount, expiresAt] of [
      ["legacy", general, null], ["welcome", expiring, wallet.welcomeExpiresAt],
    ] as const) if (amount) await tx.tokenCredit.create({ data: {
      id: "conversion:" + wallet.id + ":" + source, walletId: wallet.id, source,
      quantity: amount * ratio, remaining: amount * ratio, expiresAt,
    } });
    for (const payment of payments) await tx.paymentTransaction.update({ where: { orderId: payment.orderId }, data: {
      creditMultiplier: ratio, availableTokens: payment.availableTokens * ratio, revokedTokens: payment.revokedTokens * ratio,
    } });
    const extra = wallet.availableBalance * (ratio - 1);
    const convertedGeneral = wallet.generalAvailable * (ratio - 1);
    const updated = await recordWalletChange(tx, wallet, { available: extra, general: convertedGeneral, welcome: -expiring,
      free: convertedGeneral, purchased: extra - convertedGeneral },
      { key: "conversion:" + wallet.id, type: "LEGACY_CONVERSION", quantity: extra, description: "Approved legacy token conversion ×" + ratio, actorAdmin: context.actor });
    const converted = await tx.tokenWallet.update({ where: { id: updated.id }, data: { tokenScheme: 2, subscriptionPlan: "free", nextRenewalAt: null } });
    await audit(tx, { ...context, action: "TOKEN_CONVERSION", target: userId, before: preview, after: publicWallet(converted) });
    return publicWallet(converted);
  }, { timeout: 15000 }));
}

export async function assignSubscription(userId: string, plan: SubscriptionPlan, context: AuditContext) {
  return retryDatabase(() => prisma.$transaction(async (tx) => {
    const wallet = await lockWallet(tx, userId);
    if (wallet.tokenScheme !== 2) throw new BillingProblem("Convert the existing wallet first.", 409);
    const updated = await tx.tokenWallet.update({ where: { id: wallet.id }, data: { subscriptionPlan: plan } });
    await audit(tx, { ...context, action: "SUBSCRIPTION_PLAN", target: userId, before: { plan: wallet.subscriptionPlan }, after: { plan } });
    return publicWallet(updated);
  }));
}
