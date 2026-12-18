import type { AnalysisJob, PaymentTransaction, Prisma, TokenTransactionType, TokenWallet } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { retryDatabase } from "@/lib/request-policy";
import { WELCOME_TOKENS, type WalletBalance } from "@/lib/billing-contract";
import { BillingProblem } from "@/lib/billing-error";
import { audit, type AuditContext } from "./admin-audit";
import { getPlatform } from "./platform";
import { monthlyAllowance, plans, type SubscriptionPlan } from "@/lib/token-contract";

type Tx = Prisma.TransactionClient;
type Entry = {
  key: string; type: TokenTransactionType; quantity: number; description: string;
  paymentOrderId?: string; analysisId?: string; actorAdmin?: string;
};
type Holds = { total: number; general: number; welcome: number; purchases: { orderId: string; quantity: number }[]; credits?: { id: string; quantity: number }[] };
const day = 86_400_000;
const monthStart = (date = new Date()) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
const addMonths = (date: Date, count: number) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + count, 1));
const walletPlan = (wallet: TokenWallet): SubscriptionPlan => plans.find((plan) => plan === wallet.subscriptionPlan) ?? "free";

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
    createdAt: true, welcomeTokensAtSignup: true, welcomeExpiryDaysAtSignup: true, tokenSchemeAtSignup: true,
  } });
  const amount = user.welcomeTokensAtSignup ?? WELCOME_TOKENS;
  const expiresAt = user.welcomeExpiryDaysAtSignup ? new Date(user.createdAt.getTime() + user.welcomeExpiryDaysAtSignup * day) : null;
  const wallet = await tx.tokenWallet.create({ data: {
    id: userId, userId, availableBalance: amount, generalAvailable: amount, totalFreeTokens: amount,
    tokenScheme: user.tokenSchemeAtSignup === 2 ? 2 : null, subscriptionPlan: "free",
    expiringWelcome: user.tokenSchemeAtSignup !== 2 && expiresAt ? amount : 0, welcomeExpiresAt: expiresAt,
  } });
  await tx.tokenTransaction.create({ data: ledger(wallet, {
    key: "welcome:" + userId, type: "WELCOME_BONUS", quantity: amount, description: "Welcome tokens",
  }, 0, 0) });
  if (wallet.tokenScheme === 2 && amount) await tx.tokenCredit.create({ data: {
    id: "welcome:" + userId, walletId: wallet.id, source: "welcome", quantity: amount, remaining: amount, expiresAt,
  } });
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
  const due = wallet?.tokenScheme === 2 && (!wallet.nextRenewalAt || wallet.nextRenewalAt <= new Date() ||
    await prisma.tokenCredit.findFirst({ where: { walletId: wallet.id, remaining: { gt: 0 }, expiresAt: { gte: new Date(0), lte: new Date() } }, select: { id: true } }));
  return wallet && !due && !(wallet.expiringWelcome && expired(wallet)) ? wallet :
    retryDatabase(() => prisma.$transaction((tx) => lockWallet(tx, userId), { timeout: 15000 }));
}

export function publicWallet(wallet: TokenWallet): WalletBalance {
  const { availableBalance, reservedBalance, totalFreeTokens, totalPurchasedTokens, totalConsumedTokens } = wallet;
  return { availableBalance, reservedBalance, totalFreeTokens, totalPurchasedTokens, totalConsumedTokens,
    totalRechargeAmountInPaise: wallet.totalRechargeAmountInPaise.toString(), plan: walletPlan(wallet),
    monthlyAllocated: wallet.monthlyAllocated ?? 0, monthlyConsumed: wallet.monthlyConsumed ?? 0,
    nextRenewalAt: wallet.nextRenewalAt?.toISOString() ?? null, totalReleased: wallet.totalReleased ?? 0,
    totalPromotional: wallet.totalPromotional ?? 0, migrationRequired: wallet.tokenScheme !== 2 };
}

export async function creditInventory(wallet: TokenWallet) {
  const [credits, next] = await Promise.all([
    prisma.tokenCredit.groupBy({ by: ["source"], where: { walletId: wallet.id, remaining: { gt: 0 } }, _sum: { remaining: true } }),
    prisma.tokenCredit.findFirst({ where: { walletId: wallet.id, remaining: { gt: 0 }, expiresAt: { gte: new Date(0) } },
      orderBy: { expiresAt: "asc" }, select: { expiresAt: true } }),
  ]);
  return {
    sources: [...credits.map(({ source, _sum }) => ({ source, available: _sum.remaining ?? 0 })),
      { source: "purchased", available: wallet.availableBalance - wallet.generalAvailable }],
    nextExpirationAt: next?.expiresAt?.toISOString() ?? (wallet.tokenScheme !== 2 && wallet.welcomeExpiresAt && wallet.welcomeExpiresAt > new Date() ? wallet.welcomeExpiresAt.toISOString() : null),
  };
}

export async function lockWallet(tx: Tx, userId: string) {
  await initializeWallet(tx, userId);
  let wallet = await tx.tokenWallet.update({ where: { userId }, data: { revision: { increment: 1 } } });
  if (wallet.tokenScheme !== 2) return clearExpired(tx, wallet);
  const now = new Date();
  const expiredCredits = await tx.tokenCredit.findMany({ where: { walletId: wallet.id, remaining: { gt: 0 }, expiresAt: { gte: new Date(0), lte: now } } });
  for (const credit of expiredCredits) {
    if (!credit.expiresAt || credit.expiresAt > now) continue;
    await tx.tokenCredit.update({ where: { id: credit.id }, data: { remaining: 0 } });
    wallet = await recordWalletChange(tx, wallet, { available: -credit.remaining, general: -credit.remaining },
      { key: "expired:" + credit.id, type: "CREDIT_EXPIRATION", quantity: -credit.remaining, description: "Unused " + credit.source + " credits expired" });
  }
  if (wallet.nextRenewalAt && wallet.nextRenewalAt > now) return wallet;
  const { tokens } = await getPlatform(tx);
  const current = monthStart(now);
  const earliest = addMonths(current, -tokens.rolloverMonths);
  let period = wallet.nextRenewalAt && wallet.nextRenewalAt > earliest ? wallet.nextRenewalAt : wallet.nextRenewalAt ? earliest : current;
  const amount = monthlyAllowance(tokens, walletPlan(wallet));
  while (period <= current) {
    const id = "subscription:" + wallet.id + ":" + period.toISOString().slice(0, 7);
    if (amount && !await tx.tokenCredit.findUnique({ where: { id } })) {
      await tx.tokenCredit.create({ data: { id, walletId: wallet.id, source: "subscription", quantity: amount, remaining: amount,
        expiresAt: addMonths(period, tokens.rolloverMonths + 1) } });
      wallet = await recordWalletChange(tx, wallet, { available: amount, general: amount, free: amount },
        { key: id, type: "SUBSCRIPTION_ALLOCATION", quantity: amount, description: "Monthly " + walletPlan(wallet) + " allocation" });
    }
    period = addMonths(period, 1);
  }
  return tx.tokenWallet.update({ where: { id: wallet.id }, data: { monthlyAllocated: amount, monthlyConsumed: 0, nextRenewalAt: addMonths(current, 1) } });
}

export async function recordWalletChange(tx: Tx, wallet: TokenWallet, change: {
  available?: number; reserved?: number; general?: number; welcome?: number; purchased?: number; consumed?: number; rechargePaise?: number;
  free?: number; released?: number; promotional?: number;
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
    totalFreeTokens: { increment: change.free ?? 0 },
    monthlyConsumed: (wallet.monthlyConsumed ?? 0) + consumed,
    totalReleased: (wallet.totalReleased ?? 0) + (change.released ?? 0),
    totalPromotional: (wallet.totalPromotional ?? 0) + (change.promotional ?? 0),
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
  if (wallet.tokenScheme === 2) {
    let remaining = general;
    holds.credits = [];
    const credits = await tx.tokenCredit.findMany({ where: { walletId: wallet.id, remaining: { gt: 0 } }, orderBy: { createdAt: "asc" } });
    credits.sort((a, b) => (a.expiresAt?.getTime() ?? Infinity) - (b.expiresAt?.getTime() ?? Infinity));
    for (const credit of credits) {
      if (!remaining) break;
      if (credit.expiresAt && credit.expiresAt <= new Date()) continue;
      const used = Math.min(remaining, credit.remaining);
      await tx.tokenCredit.update({ where: { id: credit.id }, data: { remaining: { decrement: used } } });
      holds.credits.push({ id: credit.id, quantity: used });
      remaining -= used;
    }
    if (remaining) throw new BillingProblem("Token credit inventory is inconsistent.", 409, "CREDIT_INVENTORY");
  }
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

export async function reserveAnalysisToken(tx: Tx, userId: string, jobId: string, cost: number, locked?: TokenWallet) {
  const wallet = locked ?? await lockWallet(tx, userId);
  if (wallet.tokenScheme !== 2) throw new BillingProblem("Your existing token balance needs administrator conversion before starting a new analysis.", 409, "TOKEN_MIGRATION_REQUIRED");
  const holds = await debitInventory(tx, wallet, cost);
  await recordWalletChange(tx, wallet, { available: -cost, reserved: cost, general: -holds.general, welcome: -holds.welcome }, {
    key: "reserve:" + jobId, type: "ANALYSIS_RESERVATION", quantity: -cost, description: "Tokens reserved for video analysis",
    paymentOrderId: holds.purchases[0]?.orderId,
  });
  return { tokenWalletId: wallet.id, tokenHolds: holds };
}

export function refundTokenTarget(payment: Pick<PaymentTransaction, "amountInPaise" | "tokenQuantity" | "creditMultiplier">, refundedPaise: number) {
  return Math.min(payment.tokenQuantity, Math.floor(refundedPaise * payment.tokenQuantity / payment.amountInPaise)) * (payment.creditMultiplier ?? 1);
}

export async function settleAnalysisToken(tx: Tx, job: AnalysisJob, actual: number | boolean) {
  if (!job.tokenWalletId || !job.userId) return;
  let wallet = await lockWallet(tx, job.userId);
  const holds = job.tokenHolds as Holds | null ?? {
    total: 1, general: job.tokenPurchaseId ? 0 : 1, welcome: 0,
    purchases: job.tokenPurchaseId ? [{ orderId: job.tokenPurchaseId, quantity: 1 }] : [],
  };
  const consumed = typeof actual === "boolean" ? actual ? holds.total : 0 : actual;
  if (!Number.isSafeInteger(consumed) || consumed < 0 || consumed > holds.total) throw new BillingProblem("Invalid token settlement.", 500);
  let left = consumed;
  let generalRestored = 0;
  let welcomeRestored = 0;
  if (holds.credits) {
    for (const hold of holds.credits) {
      const used = Math.min(left, hold.quantity);
      left -= used;
      const unused = hold.quantity - used;
      const credit = await tx.tokenCredit.findUniqueOrThrow({ where: { id: hold.id } });
      if (unused && (!credit.expiresAt || credit.expiresAt > new Date())) {
        await tx.tokenCredit.update({ where: { id: hold.id }, data: { remaining: { increment: unused } } });
        generalRestored += unused;
      }
    }
  } else {
    const used = Math.min(left, holds.general);
    left -= used;
    const unusedWelcome = Math.max(0, holds.welcome - used);
    welcomeRestored = expired(wallet) ? 0 : unusedWelcome;
    generalRestored = holds.general - used - unusedWelcome + welcomeRestored;
  }
  const refunds: Holds["purchases"] = [];
  for (const hold of holds.purchases) {
    const used = Math.min(left, hold.quantity);
    left -= used;
    if (hold.quantity > used) refunds.push({ orderId: hold.orderId, quantity: hold.quantity - used });
  }
  if (left) throw new BillingProblem("Reserved token inventory is inconsistent.", 500);
  const restored = generalRestored + refunds.reduce((sum, hold) => sum + hold.quantity, 0);
  if (consumed) wallet = await recordWalletChange(tx, wallet, { reserved: -consumed, consumed },
    { key: "settle:" + job.id, type: "ANALYSIS_DEDUCTION", quantity: -consumed, description: "Successfully analyzed comments",
      paymentOrderId: holds.purchases[0]?.orderId, analysisId: job.analysisId ?? undefined });
  if (consumed < holds.total) wallet = await recordWalletChange(tx, wallet, {
    available: restored, reserved: -(holds.total - consumed), general: generalRestored,
    welcome: welcomeRestored, released: restored,
  }, { key: (consumed ? "release:" : "settle:") + job.id, type: "ANALYSIS_REFUND", quantity: restored,
    description: "Unused analysis reservation released", paymentOrderId: holds.purchases[0]?.orderId, analysisId: job.analysisId ?? undefined });
  for (const hold of refunds) {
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
  await tx.analysisJob.update({ where: { id: job.id }, data: { reservedTokens: holds.total, consumedTokens: consumed, releasedTokens: restored } });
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
  const promotional = action === "PROMOTIONAL_CREDIT" || action.includes("BULK");
  if (delta > 0 && wallet.tokenScheme === 2) {
    const { tokens } = await getPlatform(tx);
    await tx.tokenCredit.create({ data: { id: key, walletId: wallet.id, quantity: delta, remaining: delta,
      source: promotional ? "promotional" : "administrative",
      expiresAt: promotional && tokens.promotionalExpiryDays ? new Date(Date.now() + tokens.promotionalExpiryDays * day) : null } });
  }
  const updated = await recordWalletChange(tx, wallet, { available: delta, general: debit ? -debit.general : delta, welcome: debit ? -debit.welcome : 0,
    promotional: promotional ? Math.max(0, delta) : 0, free: Math.max(0, delta) }, {
    key, type: promotional ? "PROMOTIONAL_CREDIT" : "ADMIN_ADJUSTMENT", quantity: delta, description: context.reason, actorAdmin: context.actor,
  });
  await audit(tx, { ...context, action, target: userId, before: publicWallet(wallet), after: publicWallet(updated) });
  return updated;
}

export async function adjustWallet(context: AuditContext, userId: string, delta: number, requestKey: string, action?: string) {
  return retryDatabase(() => prisma.$transaction((tx) =>
    adjustWalletInTx(tx, context, userId, delta, "adjust:" + context.actor + ":" + requestKey, action)));
}

