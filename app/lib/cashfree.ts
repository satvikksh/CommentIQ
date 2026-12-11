import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { BillingProblem } from "./billing-error";
import type { Platform } from "./platform-contract";
import { quoteAmount, type RechargeQuote } from "./recharge-quote";

const apiVersion = "2026-01-01";
const maxOrderPaise = 2_500_000; // CommentIQ defaults to ₹25,000 per checkout.
const minOrderPaise = 100; // Cashfree's INR order minimum is ₹1.
const modeSchema = z.enum(["sandbox", "production"]);
export const orderIdSchema = z.string().regex(/^ci_[a-f0-9-]{36}$/i);
export const mobileSchema = z.string().trim().regex(/^(?:\+91[ -]?)?[6-9][0-9]{9}$/, "Enter an Indian mobile number.")
  .transform((value) => "+91" + value.slice(-10));

export function checkoutMode() {
  return modeSchema.safeParse(process.env.CASHFREE_ENV?.trim() || "sandbox").data;
}

export function pricing(settings: Platform, at = Date.now()) {
  const value = settings.pricing;
  const minimum = Math.max(value.minPaise, minOrderPaise, Number(process.env.CASHFREE_MIN_AMOUNT_PAISE || minOrderPaise));
  const maximum = Math.min(value.maxPaise, Number(process.env.CASHFREE_MAX_AMOUNT_PAISE || maxOrderPaise));
  if (!Number.isSafeInteger(minimum) || !Number.isSafeInteger(maximum) || minimum > maximum) {
    throw new BillingProblem("Recharge limits are misconfigured.", 503);
  }
  const packages = settings.packages.filter((item) => item.active && !item.archived &&
    (!item.promotional || settings.features.promotions) && (!item.startsAt || Date.parse(item.startsAt) <= at) &&
    (!item.endsAt || Date.parse(item.endsAt) > at)).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)).map((item) => {
    const amountInPaise = quoteAmount(item.quantity, value.paise, item.discountPercent, item.overridePaise);
    return { ...item, amountInPaise, enabled: amountInPaise >= minimum && amountInPaise <= maximum };
  }).filter((item) => item.enabled);
  return {
    minTokens: value.minTokens, maxTokens: value.maxTokens, minPaise: minimum, maxPaise: maximum,
    pricePerTokenPaise: value.paise, packages, customEnabled: settings.features.customRecharge,
    customDiscount: settings.features.promotions ? value.discountPercent : 0, discountFrom: value.discountFrom,
    customBonus: settings.features.promotions ? value.bonus : 0, message: value.message,
  };
}

export function quoteRecharge(settings: Platform, choice: { tokenQuantity?: number; packageId?: string }): RechargeQuote {
  const catalog = pricing(settings);
  if (choice.packageId) {
    const item = catalog.packages.find(({ id }) => id === choice.packageId);
    if (!item) throw new BillingProblem("This recharge package is unavailable.", 400, "PACKAGE_UNAVAILABLE");
    return { baseQuantity: item.quantity, bonus: item.bonus, amountInPaise: item.amountInPaise,
      pricePerTokenPaise: catalog.pricePerTokenPaise, discountPercent: item.discountPercent, packageId: item.id,
      packageName: item.name, paymentMethods: settings.pricing.paymentMethods };
  }
  if (!catalog.customEnabled) throw new BillingProblem("Custom recharge is disabled.", 403, "FEATURE_DISABLED");
  const quantity = choice.tokenQuantity;
  if (!quantity || !Number.isSafeInteger(quantity) || quantity < catalog.minTokens || quantity > catalog.maxTokens) {
    throw new BillingProblem("Choose " + catalog.minTokens + " to " + catalog.maxTokens + " whole tokens.", 400, "INVALID_QUANTITY");
  }
  const discountPercent = quantity >= catalog.discountFrom ? catalog.customDiscount : 0;
  const amountInPaise = quoteAmount(quantity, catalog.pricePerTokenPaise, discountPercent);
  if (amountInPaise < catalog.minPaise || amountInPaise > catalog.maxPaise) throw new BillingProblem("This amount is outside Cashfree checkout limits.", 400);
  return { baseQuantity: quantity, bonus: catalog.customBonus, amountInPaise, pricePerTokenPaise: catalog.pricePerTokenPaise,
    discountPercent, paymentMethods: settings.pricing.paymentMethods };
}

function safeUrl(value: string | undefined, httpsOnly: boolean) {
  try {
    const url = new URL(value ?? "");
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== "https:" && (httpsOnly || !loopback || url.protocol !== "http:"))) throw new Error();
    return url;
  } catch {
    throw new BillingProblem("Cashfree checkout URLs are misconfigured.", 503);
  }
}

export function cashfreeConfig() {
  const mode = checkoutMode();
  const version = (process.env.CASHFREE_API_VERSION?.trim() || apiVersion);
  const appId = process.env.CASHFREE_APP_ID?.trim();
  const secret = process.env.CASHFREE_SECRET_KEY?.trim();
  if (!mode || !appId || !secret || !["2026-01-01", "2025-01-01"].includes(version)) {
    throw new BillingProblem("Cashfree checkout is awaiting configuration.", 503, "CHECKOUT_UNAVAILABLE");
  }
  return {
    mode, version, appId, secret,
    base: mode === "sandbox" ? "https://sandbox.cashfree.com/pg" : "https://api.cashfree.com/pg",
  };
}

export function checkoutConfig() {
  const config = cashfreeConfig();
  // Return URLs follow the server's runtime configuration when an image is promoted between environments.
  const environment = process.env;
  const origin = safeUrl(environment.NEXT_PUBLIC_APP_URL || environment.BETTER_AUTH_URL, config.mode === "production").origin;
  const notify = process.env.CASHFREE_WEBHOOK_URL?.trim();
  const notifyUrl = notify ? safeUrl(notify, true).href :
    origin.startsWith("https://") ? new URL("/api/payments/webhook", origin).href : null;
  if (notifyUrl && notifyUrl.length > 250) throw new BillingProblem("The Cashfree webhook URL is too long.", 503);
  return { ...config, origin, notifyUrl };
}

export function checkoutReady() {
  try { checkoutConfig(); return true; } catch { return false; }
}

const reference = z.union([z.string().min(1).max(100), z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)]).transform(String);
const amount = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d{1,9}(?:\.\d{1,2})?$/))
  .transform((value) => {
    const [rupees, paise = ""] = value.split(".");
    return Number(rupees) * 100 + Number(paise.padEnd(2, "0"));
  });
const remoteOrder = z.object({
  order_id: z.string(), cf_order_id: reference, order_amount: amount, order_currency: z.string(),
  order_status: z.enum(["ACTIVE", "PAID", "EXPIRED", "TERMINATED", "TERMINATION_REQUESTED"]),
  payment_session_id: z.string().min(1).nullish(), customer_details: z.object({ customer_id: z.string() }),
});
const remotePayment = z.object({
  order_id: z.string(), cf_payment_id: reference, payment_amount: amount.nullish(), payment_currency: z.string().nullish(),
  payment_status: z.string(), payment_group: z.string().max(80).nullish(), is_captured: z.boolean().nullish(),
  payment_completion_time: z.iso.datetime({ offset: true }).nullish(), payment_time: z.iso.datetime({ offset: true }).nullish(),
});
const remoteRefund = z.object({
  order_id: z.string(), cf_payment_id: reference, cf_refund_id: reference, refund_amount: amount,
  refund_currency: z.string(), refund_status: z.string(), refund_id: z.string().optional(),
});
export type CashfreeOrder = z.infer<typeof remoteOrder>;
export type CashfreePayment = z.infer<typeof remotePayment>;

export class CashfreeRequestError extends BillingProblem {
  constructor(readonly providerStatus: number) {
    super("Cashfree could not confirm this request. Check the order again before starting another checkout.", 502, "CASHFREE_UNAVAILABLE");
  }
}

async function request<T>(path: string, schema: z.ZodType<T>, config: ReturnType<typeof cashfreeConfig>, init?: RequestInit) {
  let response: Response;
  try {
    response = await fetch(config.base + path, {
      ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { "x-client-id": config.appId, "x-client-secret": config.secret, "x-api-version": config.version,
        Accept: "application/json", ...(init?.headers ?? {}) },
    });
  } catch {
    throw new CashfreeRequestError(0);
  }
  if (!response.ok) throw new CashfreeRequestError(response.status);
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new BillingProblem("Cashfree returned an unexpected response.", 502, "CASHFREE_RESPONSE");
  return parsed.data;
}

export function fetchOrder(id: string, config = cashfreeConfig()) {
  return request("/orders/" + id, remoteOrder, config);
}

export function createOrder(id: string, body: object, config = cashfreeConfig()) {
  return request("/orders", remoteOrder, config, {
    method: "POST", headers: { "Content-Type": "application/json", "x-idempotency-key": id.slice(3) },
    body: JSON.stringify(body),
  });
}

export const fetchPayments = (id: string, config = cashfreeConfig()) =>
  request("/orders/" + id + "/payments", z.array(remotePayment), config);

export function createRefund(orderId: string, reference: string, amountInPaise: number, key: string, config = cashfreeConfig()) {
  return request("/orders/" + orderId + "/refunds", remoteRefund, config, {
    method: "POST", headers: { "Content-Type": "application/json", "x-idempotency-key": key },
    body: JSON.stringify({ refund_amount: amountInPaise / 100, refund_id: reference, refund_speed: "STANDARD", refund_note: "CommentIQ order refund" }),
  });
}

export const fetchRefunds = (id: string, config = cashfreeConfig()) =>
  request("/orders/" + id + "/refunds", z.array(remoteRefund), config);

export function validCashfreeSignature(raw: Uint8Array, timestamp: string | null, signature: string | null) {
  if (!timestamp || !/^\d{10,16}$/.test(timestamp) || !signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) return false;
  const expected = createHmac("sha256", cashfreeConfig().secret).update(timestamp).update(raw).digest();
  const actual = Buffer.from(signature, "base64");
  return actual.length === expected.length && timingSafeEqual(expected, actual);
}
