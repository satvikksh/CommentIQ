import { audit } from "./admin-audit";
import { randomUUID } from "node:crypto";
import type { Prisma, PaymentStatus, PaymentTransaction } from "@prisma/client";
import { z } from "zod";
import {
  CashfreeRequestError, cashfreeConfig, checkoutConfig, createOrder, fetchOrder, fetchPayments, fetchRefunds,
  quoteRecharge, type CashfreeOrder, type CashfreePayment,
} from "@/lib/cashfree";
import { BillingProblem } from "@/lib/billing-error";
import type { RechargeQuote } from "@/lib/recharge-quote";
import { assertFeature, assertOperational, getPlatform } from "./platform";
import { prisma } from "@/lib/prisma";
import { retryDatabase } from "@/lib/request-policy";
import { lockWallet, recordWalletChange, refundTokenTarget } from "./token-wallet";

type Tx = Prisma.TransactionClient;
type Config = ReturnType<typeof cashfreeConfig>;
type Customer = { id: string; email: string; name: string };
const customerSchema = z.object({ customer_id: z.string(), customer_phone: z.string(),
  customer_name: z.string().optional(), customer_email: z.string().optional() });

export const paymentFields = {
  orderId: true, cashfreeOrderId: true, cashfreePaymentId: true, tokenQuantity: true, amountInPaise: true, currency: true,
  paymentStatus: true, paymentMethod: true, failureReason: true, createdAt: true, paidAt: true, balanceBefore: true, balanceAfter: true,
  refundedAmountInPaise: true, revokedTokens: true, environment: true, quote: true, creditMultiplier: true,
} satisfies Prisma.PaymentTransactionSelect;

export function publicPayment(payment: PaymentTransaction) {
  const { orderId, cashfreeOrderId, cashfreePaymentId, tokenQuantity, amountInPaise, currency, paymentStatus, paymentMethod,
    failureReason, createdAt, paidAt, balanceBefore, balanceAfter, refundedAmountInPaise, revokedTokens, environment, quote, creditMultiplier } = payment;
  return { orderId, cashfreeOrderId, cashfreePaymentId, tokenQuantity, amountInPaise, currency, paymentStatus, paymentMethod,
    failureReason, createdAt, paidAt, balanceBefore, balanceAfter, refundedAmountInPaise, revokedTokens, environment, quote, creditMultiplier };
}

export async function ownedPayment(userId: string, orderId: string) {
  const payment = await prisma.paymentTransaction.findFirst({ where: { userId, orderId } });
  if (!payment) throw new BillingProblem("Order not found.", 404);
  return payment;
}

function validateEnvironment(local: PaymentTransaction, config: Config) {
  if (local.environment !== config.mode) throw new BillingProblem("This order belongs to a different Cashfree environment.", 409);
}

function orderMismatch() {
  return new BillingProblem("Cashfree order details do not match the stored recharge. Contact support with the order ID.", 409, "PAYMENT_MISMATCH");
}

function validateOrder(local: PaymentTransaction, remote: CashfreeOrder) {
  if (remote.order_id !== local.orderId || remote.order_amount !== local.amountInPaise || remote.order_currency !== "INR" ||
    remote.customer_details.customer_id !== local.userId || (local.cashfreeOrderId && remote.cf_order_id !== local.cashfreeOrderId)) {
    throw orderMismatch();
  }
}

async function unlockCheckout(tx: Tx, payment: PaymentTransaction) {
  await tx.tokenWallet.updateMany({ where: { userId: payment.userId, checkoutOrderId: payment.orderId }, data: { checkoutOrderId: null } });
}

async function updateUncaptured(local: PaymentTransaction, status: PaymentStatus, reason?: string, remote?: CashfreeOrder) {
  return retryDatabase(() => prisma.$transaction(async (tx) => {
    await lockWallet(tx, local.userId);
    const current = await tx.paymentTransaction.findUniqueOrThrow({ where: { orderId: local.orderId } });
    if (current.cashfreePaymentId || current.paymentStatus !== "PENDING") return current;
    if (remote) validateOrder(current, remote);
    const updated = await tx.paymentTransaction.update({ where: { orderId: local.orderId }, data: {
      paymentStatus: status, failureReason: reason ?? null, lastVerifiedAt: new Date(),
      ...(remote ? { cashfreeOrderId: remote.cf_order_id } : {}),
      ...(remote || status !== "PENDING" ? { checkoutCustomer: null } : {}),
    } });
    if (status !== "PENDING") await unlockCheckout(tx, updated);
    return updated;
  }));
}

async function verifiedRefundTotal(local: PaymentTransaction, paymentId: string, config: Config, expectedRefundId?: string) {
  const refunds = await fetchRefunds(local.orderId, config);
  const unique = new Map<string, number>();
  const administrative: { id: string; status: string; amount: number }[] = [];
  let eventConfirmed = !expectedRefundId;
  for (const refund of refunds) {
    const reference = /^ci([a-f0-9]{32})$/i.exec(refund.refund_id ?? "")?.[1];
    if (reference && refund.order_id === local.orderId && refund.cf_payment_id === paymentId && refund.refund_currency === local.currency &&
      ["SUCCESS", "FAILED", "CANCELLED"].includes(refund.refund_status)) {
      const id = reference.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
      administrative.push({ id, status: refund.refund_status, amount: refund.refund_amount });
    }
    if (refund.refund_status !== "SUCCESS") continue;
    if (refund.order_id !== local.orderId) throw orderMismatch();
    if (refund.cf_refund_id === expectedRefundId) eventConfirmed = true;
    // Cashfree can auto-refund a different attempt on the same order. Only this capture funded tokens.
    if (refund.cf_payment_id !== paymentId) continue;
    if (refund.refund_currency !== "INR" || refund.refund_amount <= 0) throw orderMismatch();
    const prior = unique.get(refund.cf_refund_id);
    if (prior !== undefined && prior !== refund.refund_amount) throw orderMismatch();
    unique.set(refund.cf_refund_id, refund.refund_amount);
  }
  if (!eventConfirmed) {
    throw new BillingProblem("Cashfree has not confirmed this refund yet.", 503, "REFUND_PENDING");
  }
  const total = [...unique.values()].reduce((sum, value) => sum + value, 0);
  if (total > local.amountInPaise) throw orderMismatch();
  return { total, administrative };
}

async function applyPayment(local: PaymentTransaction, refunds: Awaited<ReturnType<typeof verifiedRefundTotal>>, remote?: CashfreeOrder, proof?: CashfreePayment) {
  return retryDatabase(() => prisma.$transaction(async (tx) => {
    let wallet = await lockWallet(tx, local.userId);
    let payment = await tx.paymentTransaction.findUniqueOrThrow({ where: { orderId: local.orderId } });
    const { total: amountRefunded, administrative } = refunds;
    if (remote) validateOrder(payment, remote);
    if (payment.cashfreePaymentId && proof && payment.cashfreePaymentId !== proof.cf_payment_id) throw orderMismatch();
    if (!payment.cashfreePaymentId) {
      if (!proof || !remote) throw orderMismatch();
      const id = payment.environment + ":" + proof.cf_payment_id;
      const captured = await tx.cashfreeCapture.findUnique({ where: { id } });
      if (captured && captured.orderId !== payment.orderId) throw orderMismatch();
      if (!captured) await tx.cashfreeCapture.create({ data: { id, orderId: payment.orderId } });
      const before = wallet.availableBalance;
      const quantity = payment.tokenQuantity * (payment.creditMultiplier ?? 1);
      wallet = await recordWalletChange(tx, wallet, {
        available: quantity, purchased: quantity, rechargePaise: payment.amountInPaise,
      }, { key: "recharge:" + payment.orderId, type: "RECHARGE", quantity,
        description: "Cashfree token recharge", paymentOrderId: payment.orderId });
      payment = await tx.paymentTransaction.update({ where: { orderId: payment.orderId }, data: {
        paymentStatus: "SUCCESS", cashfreeOrderId: remote.cf_order_id, cashfreePaymentId: proof.cf_payment_id,
        paymentMethod: proof.payment_group, paidAt: new Date(proof.payment_completion_time ?? proof.payment_time ?? Date.now()),
        balanceBefore: before, balanceAfter: wallet.availableBalance, availableTokens: quantity,
        failureReason: null, checkoutCustomer: null,
      } });
      await unlockCheckout(tx, payment);
    }
    for (const refund of administrative) {
      const existing = await tx.adminRefund.findFirst({ where: { id: refund.id, orderId: payment.orderId, amountInPaise: refund.amount,
        status: { in: ["REQUESTED", "PENDING"] } } });
      if (existing) {
        await tx.adminRefund.update({ where: { id: existing.id }, data: { status: refund.status } });
        await audit(tx, { actor: existing.actor, requestId: "refund-result:" + existing.id,
          reason: "Refund status verified through Cashfree", action: "REFUND_CONFIRMED", target: payment.orderId, status: refund.status,
          before: { status: existing.status }, after: { status: refund.status, amountInPaise: refund.amount, reference: existing.id } });
      }
    }
    if (amountRefunded > payment.refundedAmountInPaise) {
      const target = refundTokenTarget(payment, amountRefunded);
      const revoke = Math.min(payment.availableTokens, Math.max(0, target - payment.revokedTokens));
      await recordWalletChange(tx, wallet, { available: -revoke }, {
        key: "refund:" + payment.orderId + ":" + amountRefunded, type: "REFUND_REVERSAL", quantity: -revoke,
        description: "Verified Cashfree refund", paymentOrderId: payment.orderId,
      });
      return tx.paymentTransaction.update({ where: { orderId: payment.orderId }, data: {
        refundedAmountInPaise: amountRefunded, paymentStatus: amountRefunded === payment.amountInPaise ? "REFUNDED" : "SUCCESS",
        availableTokens: { decrement: revoke }, revokedTokens: { increment: revoke }, lastVerifiedAt: new Date(),
      } });
    }
    return tx.paymentTransaction.update({ where: { orderId: payment.orderId }, data: { lastVerifiedAt: new Date() } });
  }));
}

async function reconcileRemote(local: PaymentTransaction, order: CashfreeOrder, config: Config, expectedRefundId?: string) {
  validateOrder(local, order);
  if (order.order_status === "PAID") {
    const payments = await fetchPayments(local.orderId, config);
    const successes = payments.filter((item) => item.payment_status === "SUCCESS");
    if (successes.length === 0) return local; // Cashfree may publish the order state before attempt details.
    const proof = successes[0];
    if (successes.length !== 1 || proof.order_id !== local.orderId || proof.payment_currency !== "INR" ||
      proof.payment_amount !== local.amountInPaise || proof.is_captured === false) throw orderMismatch();
    return applyPayment(local, await verifiedRefundTotal(local, proof.cf_payment_id, config, expectedRefundId), order, proof);
  }
  if (order.order_status === "EXPIRED") return updateUncaptured(local, "EXPIRED", "The Cashfree order expired.", order);
  if (order.order_status === "TERMINATED") return updateUncaptured(local, "CANCELLED", "The Cashfree order was cancelled.", order);
  const attempts = await fetchPayments(local.orderId, config);
  const failed = attempts.length > 0 && attempts.every(({ payment_status }) => ["FAILED", "USER_DROPPED", "CANCELLED", "VOID"].includes(payment_status));
  return updateUncaptured(local, "PENDING", failed ? "The last payment attempt failed or was cancelled. You can retry this order." : undefined, order);
}

export async function reconcilePayment(local: PaymentTransaction, force = false, expectedRefundId?: string) {
  if (!force && local.lastVerifiedAt && Date.now() - local.lastVerifiedAt.getTime() < 3500) return local;
  const config = cashfreeConfig();
  validateEnvironment(local, config);
  if (local.cashfreePaymentId) {
    return applyPayment(local, await verifiedRefundTotal(local, local.cashfreePaymentId, config, expectedRefundId));
  }
  let remote: CashfreeOrder;
  try {
    remote = await fetchOrder(local.orderId, config);
  } catch (error) {
    if (!(error instanceof CashfreeRequestError) || error.providerStatus !== 404 || local.cashfreeOrderId) throw error;
    return local.expiresAt.getTime() <= Date.now() ?
      updateUncaptured(local, "EXPIRED", "No Cashfree checkout was created before this order expired.") : local;
  }
  return reconcileRemote(local, remote, config, expectedRefundId);
}

type RechargeSelection = { tokenQuantity?: number; packageId?: string; phone: string; requestKey: string };

function sameSelection(payment: PaymentTransaction, selection: RechargeSelection) {
  const prior = payment.quote as RechargeQuote | null;
  return selection.packageId ? prior?.packageId === selection.packageId :
    !prior?.packageId && (prior?.baseQuantity ?? payment.tokenQuantity) === selection.tokenQuantity;
}

async function openLocalOrder(user: Customer, selection: RechargeSelection) {
  const { phone, requestKey } = selection;
  const prior = await prisma.paymentTransaction.findUnique({ where: { userId_requestKey: { userId: user.id, requestKey } } });
  if (prior) {
    if (!sameSelection(prior, selection)) throw new BillingProblem("This checkout key is already in use.", 409);
    return prior;
  }
  const { mode, origin, notifyUrl } = checkoutConfig();
  const settings = await getPlatform();
  assertOperational(settings);
  assertFeature(settings, "recharge");
  quoteRecharge(settings, selection);
  const checkout = await prisma.tokenWallet.findUnique({ where: { userId: user.id }, select: { checkoutOrderId: true } });
  if (checkout?.checkoutOrderId) {
    const pending = await ownedPayment(user.id, checkout.checkoutOrderId);
    const verified = await reconcilePayment(pending);
    if (verified.paymentStatus === "PENDING") {
      if (sameSelection(verified, selection)) return verified;
      throw new BillingProblem("You already have a pending recharge. Review it before opening a new order.", 409, "CHECKOUT_PENDING", verified.orderId);
    }
  }
  return retryDatabase(() => prisma.$transaction(async (tx) => {
    const wallet = await lockWallet(tx, user.id);
    const existing = await tx.paymentTransaction.findUnique({ where: { userId_requestKey: { userId: user.id, requestKey } } });
    if (existing) {
      if (!sameSelection(existing, selection)) throw new BillingProblem("This checkout key is already in use.", 409);
      return existing;
    }
    if (wallet.tokenScheme !== 2) throw new BillingProblem("Your existing token balance needs administrator conversion before purchasing new credits.", 409, "TOKEN_MIGRATION_REQUIRED");
    if (wallet.checkoutOrderId) {
      throw new BillingProblem("You already have a pending recharge.", 409, "CHECKOUT_PENDING", wallet.checkoutOrderId);
    }
    const current = await getPlatform(tx);
    assertOperational(current);
    assertFeature(current, "recharge");
    const quote = quoteRecharge(current, selection);
    const orderId = "ci_" + randomUUID();
    const sessionName = user.name.trim().slice(0, 100);
    const payment = await tx.paymentTransaction.create({ data: {
      orderId, userId: user.id, requestKey, environment: mode, tokenQuantity: quote.baseQuantity + quote.bonus, amountInPaise: quote.amountInPaise, quote,
      currency: "INR", expiresAt: new Date(Date.now() + 30 * 60_000), checkoutOrigin: origin, checkoutNotifyUrl: notifyUrl,
      checkoutCustomer: { customer_id: user.id, customer_phone: phone, ...(sessionName.length >= 3 ? { customer_name: sessionName } : {}),
        ...(user.email.length <= 100 ? { customer_email: user.email } : {}) },
    } });
    await tx.tokenWallet.update({ where: { id: wallet.id }, data: { checkoutOrderId: orderId } });
    return payment;
  }));
}

async function getOrCreateRemote(local: PaymentTransaction, config: Config) {
  try { return await fetchOrder(local.orderId, config); } catch (error) {
    if (!(error instanceof CashfreeRequestError) || error.providerStatus !== 404 || local.cashfreeOrderId) throw error;
  }
  if (Date.now() >= local.expiresAt.getTime()) return null;
  const customer = customerSchema.safeParse(local.checkoutCustomer);
  if (!customer.success) throw new BillingProblem("This checkout can no longer be opened.", 409);
  const returnUrl = new URL("/recharge/result", local.checkoutOrigin);
  returnUrl.searchParams.set("order_id", local.orderId);
  const body = {
    order_id: local.orderId, order_amount: local.amountInPaise / 100, order_currency: "INR",
    customer_details: customer.data, order_expiry_time: local.expiresAt.toISOString(),
    order_meta: { return_url: returnUrl.href, ...(local.checkoutNotifyUrl ? { notify_url: local.checkoutNotifyUrl } : {}),
      ...((local.quote as RechargeQuote | null)?.paymentMethods ? { payment_methods: (local.quote as RechargeQuote).paymentMethods } : {}) },
  };
  try {
    return await createOrder(local.orderId, body, config);
  } catch (error) {
    // Resolve ambiguous create responses against the same order before ever letting the user start another.
    try { return await fetchOrder(local.orderId, config); } catch (lookupError) {
      if (lookupError instanceof CashfreeRequestError && lookupError.providerStatus === 404 &&
        error instanceof CashfreeRequestError && [400, 401, 403, 422].includes(error.providerStatus)) {
        await updateUncaptured(local, "FAILED", "Cashfree rejected the checkout order.");
        throw new BillingProblem("Cashfree rejected this checkout order.", 502, "CHECKOUT_REJECTED", local.orderId);
      }
      throw new BillingProblem("Checkout confirmation is pending. Resume this order to try again safely.", 502, "CHECKOUT_PENDING", local.orderId);
    }
  }
}

export async function startCheckout(user: Customer, input: { orderId: string } | RechargeSelection) {
  const account = await prisma.user.findUnique({ where: { id: user.id }, select: { suspendedAt: true, rechargeRestricted: true } });
  if (!account || account.suspendedAt || account.rechargeRestricted) throw new BillingProblem("Checkout access is restricted for this account.", 403);
  const local = "orderId" in input ? await ownedPayment(user.id, input.orderId) :
    await openLocalOrder(user, input);
  if (local.paymentStatus !== "PENDING") return { payment: publicPayment(local), paymentSessionId: null };
  const config = cashfreeConfig();
  validateEnvironment(local, config);
  const remote = await getOrCreateRemote(local, config);
  if (!remote) {
    const expired = await updateUncaptured(local, "EXPIRED", "This Cashfree checkout expired.");
    return { payment: publicPayment(expired), paymentSessionId: null };
  }
  validateOrder(local, remote);
  const verified = remote.order_status === "ACTIVE" ? await updateUncaptured(local, "PENDING", undefined, remote) :
    await reconcileRemote(local, remote, config);
  return {
    payment: publicPayment(verified),
    paymentSessionId: verified.paymentStatus === "PENDING" && remote.order_status === "ACTIVE" ? remote.payment_session_id ?? null : null,
  };
}
