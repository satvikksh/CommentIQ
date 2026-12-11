import type { AnalysisJob, PaymentTransaction, Prisma, TokenTransactionType, TokenWallet } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { retryDatabase } from "@/lib/request-policy";
import { WELCOME_TOKENS, type WalletBalance } from "@/lib/billing-contract";
import { BillingProblem } from "@/lib/billing-error";
import { audit, type AuditContext } from "./admin-audit";

type Tx = Prisma.TransactionClient;
type Entry = {
  key: string; type: TokenTransactionType; quantity: number; description: string;
  paymentOrderId?: string; analysisId?: string; actorAdmin?: string;
};
type Holds = { total: number; general: number; welcome: number; purchases: { orderId: string; quantity: number }[] };
const day = 86_400_000;

function ledger(wallet: TokenWallet, entry: Entry, balanceBefore: number, reservedBefore: number) {
  return {
    id: entry.key, idempotencyKey: entry.key, userId: wallet.userId, walletId: wallet.id,
    transactionType: entry.type, tokenQuantity: entry.quantity, description: entry.description,
    paymentOrderId: entry.paymentOrderId, analysisId: entry.analysisId, actorAdmin: entry.actorAdmin,
    balanceBefore, balanceAfter: wallet.availableBalance, reservedBefore, reservedAfter: wallet.reservedBalance,
  };
}

async function initializeWallet(tx: Tx, userId: string) {
  const existing = await tx.tokenWallet.findUnique({ where: { userId } });
  if (existing) return existing;
  const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: {
    createdAt: true, welcomeTokensAtSignup: true, welcomeExpiryDaysAtSignup: true,
  } });
  const amount = user.welcomeTokensAtSignup ?? WELCOME_TOKENS;
  const expiresAt = user.welcomeExpiryDaysAtSignup ? new Date(user.createdAt.getTime() + user.welcomeExpiryDaysAtSignup * day) : null;
  const wallet = await tx.tokenWallet.create({ data: {
    id: userId, userId, availableBalance: amount, generalAvailable: amount, totalFreeTokens: amount,
    expiringWelcome: expiresAt ? amount : 0, welcomeExpiresAt: expiresAt,
  } });
  await tx.tokenTransaction.create({ data: ledger(wallet, {
    key: "welcome:" + userId, type: "WELCOME_BONUS", quantity: amount, description: "Welcome tokens",
  }, 0, 0) });
  return wallet;
}

const expired = (wallet: TokenWallet) => Boolean(wallet.welcomeExpiresAt && wallet.welcomeExpiresAt.getTime() <= Date.now());

async function clearExpired(tx: Tx, wallet: TokenWallet) {
  const quantity = wallet.expiringWelcome ?? 0;
  return quantity && expired(wallet) ? recordWalletChange(tx, wallet, { available: -quantity, general: -quantity, welcome: -quantity }, {
    key: "welcome-expired:" + wallet.id, type: "WELCOME_EXPIRATION", quantity: -quantity, description: "Unused welcome tokens expired",
  }) : wallet;
}

export async function getWallet(userId: string) {
  const wallet = await prisma.tokenWallet.findUnique({ where: { userId } });
  return wallet && !(wallet.expiringWelcome && expired(wallet)) ? wallet : retryDatabase(() => prisma.$transaction((tx) => lockWallet(tx, userId)));
}

export function publicWallet(wallet: TokenWallet): WalletBalance {
  const { availableBalance, reservedBalance, totalFreeTokens, totalPurchasedTokens, totalConsumedTokens } = wallet;
  return { availableBalance, reservedBalance, totalFreeTokens, totalPurchasedTokens, totalConsumedTokens,
    totalRechargeAmountInPaise: wallet.totalRechargeAmountInPaise.toString() };
}

export async function lockWallet(tx: Tx, userId: string) {
  await initializeWallet(tx, userId);
  const locked = await tx.tokenWallet.update({ where: { userId }, data: { revision: { increment: 1 } } });
  return clearExpired(tx, locked);
}

export async function recordWalletChange(tx: Tx, wallet: TokenWallet, change: {
  available?: number; reserved?: number; general?: number; welcome?: number; purchased?: number; consumed?: number; rechargePaise?: number;
}, entry: Entry) {
  const { available = 0, reserved = 0, general = 0, welcome = 0, purchased = 0, consumed = 0, rechargePaise = 0 } = change;
  const availableBalance = wallet.availableBalance + available;
  const reservedBalance = wallet.reservedBalance + reserved;
  const generalAvailable = wallet.generalAvailable + general;
  const expiringWelcome = (wallet.expiringWelcome ?? 0) + welcome;
  if (availableBalance < 0 || reservedBalance < 0 || generalAvailable < 0 || generalAvailable > availableBalance ||
    expiringWelcome < 0 || expiringWelcome > generalAvailable || availableBalance > 2_147_483_647) {
    throw new BillingProblem("This change exceeds the spendable wallet balance.", 409, "INSUFFICIENT_TOKENS");
  }
  const updated = await tx.tokenWallet.update({ where: { id: wallet.id }, data: {
    availableBalance, reservedBalance, generalAvailable, expiringWelcome,
    totalPurchasedTokens: { increment: purchased }, totalConsumedTokens: { increment: consumed },
    totalRechargeAmountInPaise: { increment: BigInt(rechargePaise) },
  } });
  await tx.tokenTransaction.create({ data: ledger(updated, entry, wallet.availableBalance, wallet.reservedBalance) });
  return updated;
}

async function debitInventory(tx: Tx, wallet: TokenWallet, quantity: number): Promise<Holds> {
  if (wallet.availableBalance < quantity) throw new BillingProblem("Your available token balance is too low for this action.", 402, "INSUFFICIENT_TOKENS");
  const general = Math.min(quantity, wallet.generalAvailable);
  const welcome = Math.min(general, wallet.expiringWelcome ?? 0);
  let left = quantity - general;
  const holds: Holds = { total: quantity, general, welcome, purchases: [] };
  if (!left) return holds;
  const purchases = await tx.paymentTransaction.findMany({
    where: { userId: wallet.userId, availableTokens: { gt: 0 } }, orderBy: [{ paidAt: "asc" }, { orderId: "asc" }],
  });
  const refundHolds = await tx.adminRefund.findMany({ where: {
    orderId: { in: purchases.map(({ orderId }) => orderId) }, status: { in: ["REQUESTED", "PENDING"] },
  }, select: { orderId: true, tokenQuantity: true } });
  const heldByOrder = new Map(refundHolds.map((entry) => [entry.orderId, entry.tokenQuantity]));
  for (const purchase of purchases) {
    if (!left) break;
    const used = Math.min(left, Math.max(0, purchase.availableTokens - (heldByOrder.get(purchase.orderId) ?? 0)));
    if (!used) continue;
    await tx.paymentTransaction.update({ where: { orderId: purchase.orderId }, data: { availableTokens: { decrement: used } } });
    holds.purchases.push({ orderId: purchase.orderId, quantity: used });
    left -= used;
  }
  if (left) throw new BillingProblem("Some tokens are held for a pending refund.", 409, "TOKENS_REFUND_PENDING");
  return holds;
}

export async function reserveAnalysisToken(tx: Tx, userId: string, jobId: string, cost = 1, locked?: TokenWallet) {
  const wallet = locked ?? await lockWallet(tx, userId);
  const holds = await debitInventory(tx, wallet, cost);
  await recordWalletChange(tx, wallet, { available: -cost, reserved: cost, general: -holds.general, welcome: -holds.welcome }, {
    key: "reserve:" + jobId, type: "ANALYSIS_RESERVATION", quantity: -cost, description: "Tokens reserved for video analysis",
    paymentOrderId: holds.purchases[0]?.orderId,
  });
  return { tokenWalletId: wallet.id, tokenHolds: holds };
}

export function refundTokenTarget(payment: Pick<PaymentTransaction, "amountInPaise" | "tokenQuantity">, refundedPaise: number) {
  return Math.min(payment.tokenQuantity, Math.floor(refundedPaise * payment.tokenQuantity / payment.amountInPaise));
}

export async function settleAnalysisToken(tx: Tx, job: AnalysisJob, success: boolean) {
  if (!job.tokenWalletId || !job.userId) return;
  let wallet = await lockWallet(tx, job.userId);
  const holds = job.tokenHolds as Holds | null ?? {
    total: 1, general: job.tokenPurchaseId ? 0 : 1, welcome: 0,
    purchases: job.tokenPurchaseId ? [{ orderId: job.tokenPurchaseId, quantity: 1 }] : [],
  };
  const lost = !success && expired(wallet) ? holds.welcome : 0;
  const restored = success ? 0 : holds.total - lost;
  wallet = await recordWalletChange(tx, wallet, {
    available: restored, reserved: -holds.total, general: success ? 0 : holds.general - lost,
    welcome: success ? 0 : holds.welcome - lost, consumed: success ? holds.total : 0,
  }, { key: "settle:" + job.id, type: success ? "ANALYSIS_DEDUCTION" : "ANALYSIS_REFUND", quantity: success ? -holds.total : restored,
    description: success ? "YouTube video analysis" : lost ? "Analysis released after some welcome tokens expired" : "Analysis reservation released",
    paymentOrderId: holds.purchases[0]?.orderId, analysisId: job.analysisId ?? undefined,
  });
  if (success) return;
  for (const hold of holds.purchases) {
    const purchase = await tx.paymentTransaction.findUniqueOrThrow({ where: { orderId: hold.orderId } });
    const revoke = Math.min(hold.quantity, Math.max(0, refundTokenTarget(purchase, purchase.refundedAmountInPaise) - purchase.revokedTokens));
    await tx.paymentTransaction.update({ where: { orderId: purchase.orderId }, data: {
      revokedTokens: { increment: revoke }, availableTokens: { increment: hold.quantity - revoke },
    } });
    if (revoke) wallet = await recordWalletChange(tx, wallet, { available: -revoke }, {
      key: "reclaim:" + job.id + ":" + purchase.orderId, type: "REFUND_REVERSAL", quantity: -revoke,
      description: "Refunded tokens recovered from a released reservation", paymentOrderId: purchase.orderId,
    });
  }
}

export async function adjustWalletInTx(tx: Tx, context: AuditContext, userId: string, delta: number, key: string, action = "TOKEN_ADJUSTMENT") {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) throw new BillingProblem("Account not found.", 404);
  const wallet = await lockWallet(tx, userId);
  const previous = await tx.tokenTransaction.findUnique({ where: { idempotencyKey: key } });
  if (previous) {
    if (previous.userId !== userId || previous.tokenQuantity !== delta || previous.description !== context.reason || previous.actorAdmin !== context.actor) {
      throw new BillingProblem("This adjustment key is already in use.", 409);
    }
    return wallet;
  }
  if (wallet.availableBalance + delta < 0) throw new BillingProblem("This change exceeds available tokens.", 409);
  const debit = delta < 0 ? await debitInventory(tx, wallet, -delta) : null;
  const updated = await recordWalletChange(tx, wallet, { available: delta, general: debit ? -debit.general : delta, welcome: debit ? -debit.welcome : 0 }, {
    key, type: "ADMIN_ADJUSTMENT", quantity: delta, description: context.reason, actorAdmin: context.actor,
  });
  await audit(tx, { ...context, action, target: userId, before: publicWallet(wallet), after: publicWallet(updated) });
  return updated;
}

export async function adjustWallet(context: AuditContext, userId: string, delta: number, requestKey: string, action?: string) {
  return retryDatabase(() => prisma.$transaction((tx) =>
    adjustWalletInTx(tx, context, userId, delta, "adjust:" + context.actor + ":" + requestKey, action)));
}

