import { prisma } from "@/lib/prisma";
import { BillingProblem } from "@/lib/billing-error";
import { cashfreeConfig, createRefund } from "@/lib/cashfree";
import { retryDatabase } from "@/lib/request-policy";
import { audit, type AuditContext } from "./admin-audit";
import { listPayments, paymentQuery } from "./billing-history";
import { paymentFields, publicPayment, reconcilePayment } from "./cashfree-payments";
import { lockWallet, refundTokenTarget } from "./token-wallet";

export async function adminPayments(input: unknown) {
  const result = await listPayments(paymentQuery.parse(input));
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(result.rows.map(({ userId }) => userId))] } },
    select: { id: true, name: true, email: true } });
  const byId = new Map(users.map((user) => [user.id, user]));
  return { ...result, rows: result.rows.map((row) => ({ ...row, user: byId.get(row.userId) ?? null })) };
}

export async function adminPayment(orderId: string) {
  const payment = await prisma.paymentTransaction.findUnique({ where: { orderId }, select: { ...paymentFields, userId: true, availableTokens: true, lastVerifiedAt: true } });
  if (!payment) throw new BillingProblem("Order not found.", 404);
  const [user, refunds, ledger] = await Promise.all([
    prisma.user.findUnique({ where: { id: payment.userId }, select: { id: true, name: true, email: true } }),
    prisma.adminRefund.findMany({ where: { orderId }, orderBy: { createdAt: "desc" }, take: 30 }),
    prisma.tokenTransaction.findMany({ where: { paymentOrderId: orderId, transactionType: { in: ["RECHARGE", "REFUND_REVERSAL"] } },
      orderBy: { createdAt: "desc" }, take: 30 }),
  ]);
  return { payment, user, refunds, ledger };
}

export async function reconcileOrder(orderId: string, context: AuditContext) {
  const order = await prisma.paymentTransaction.findUnique({ where: { orderId } });
  if (!order) throw new BillingProblem("Order not found.", 404);
  try {
    const verified = await reconcilePayment(order, true);
    const after = publicPayment(verified);
    await audit(prisma, { ...context, action: "PAYMENT_RECONCILE", target: orderId,
      before: { paymentStatus: order.paymentStatus }, after: { paymentStatus: after.paymentStatus, refundedAmountInPaise: after.refundedAmountInPaise } });
    return after;
  } catch (error) {
    await audit(prisma, { ...context, action: "PAYMENT_RECONCILE", target: orderId, status: "ERROR" });
    throw error;
  }
}

export async function initiateRefund(orderId: string, amountInPaise: number, key: string, context: AuditContext) {
  const config = cashfreeConfig();
  const order = await prisma.paymentTransaction.findUnique({ where: { orderId } });
  if (!order || order.environment !== config.mode || !order.cashfreePaymentId) throw new BillingProblem("This payment is unavailable for refunds.", 409);
  const refund = await retryDatabase(() => prisma.$transaction(async (tx) => {
    await lockWallet(tx, order.userId);
    const known = await tx.adminRefund.findUnique({ where: { id: key } });
    if (known) {
      if (known.orderId !== orderId || known.amountInPaise !== amountInPaise || known.actor !== context.actor || known.reason !== context.reason) {
        throw new BillingProblem("The refund key is already in use.", 409);
      }
      return known;
    }
    const current = await tx.paymentTransaction.findUniqueOrThrow({ where: { orderId } });
    const pending = await tx.adminRefund.count({ where: { orderId, status: { in: ["REQUESTED", "PENDING"] } } });
    const total = current.refundedAmountInPaise + amountInPaise;
    if (pending || total > current.amountInPaise || current.paymentStatus !== "SUCCESS") {
      throw new BillingProblem("Reconcile the order before requesting a refund on its remaining captured amount.", 409);
    }
    const tokens = Math.max(0, refundTokenTarget(current, total) - current.revokedTokens);
    if (tokens > current.availableTokens) throw new BillingProblem("The order’s tokens have been spent or reserved.", 409);
    const next = await tx.adminRefund.create({ data: { id: key, orderId, amountInPaise, tokenQuantity: tokens,
      actor: context.actor, reason: context.reason, status: "REQUESTED" } });
    await audit(tx, { ...context, action: "REFUND_REQUESTED", target: orderId, after: { amountInPaise, tokenQuantity: tokens, reference: key }, status: "PENDING" });
    return next;
  }));
  if (refund.status !== "REQUESTED") return refund;
  const reference = "ci" + key.replaceAll("-", "");
  try {
    const proof = await createRefund(orderId, reference, amountInPaise, key, config);
    if (proof.order_id !== orderId || proof.refund_id !== reference || proof.cf_payment_id !== order.cashfreePaymentId ||
        proof.refund_currency !== order.currency || proof.refund_amount !== amountInPaise) {
      throw new BillingProblem("Cashfree returned inconsistent refund details. Reconcile the order.", 502);
    }
    await prisma.adminRefund.updateMany({ where: { id: key, status: "REQUESTED" }, data: { status: "PENDING" } });
    await reconcilePayment(order, true);
    return prisma.adminRefund.findUniqueOrThrow({ where: { id: key } });
  } catch (error) {
    await audit(prisma, { ...context, requestId: context.requestId + ":gateway", action: "REFUND_STATUS_UNKNOWN", target: orderId,
      after: { reference: key }, status: "PENDING" });
    throw error;
  }
}

