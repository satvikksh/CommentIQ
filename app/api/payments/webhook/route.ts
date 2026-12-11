import { z } from "zod";
import { billingFailure, billingJson } from "@/lib/billing-http";
import { BillingProblem } from "@/lib/billing-error";
import { orderIdSchema, validCashfreeSignature } from "@/lib/cashfree";
import { readLimitedBody } from "@/lib/request-policy";
import { prisma } from "@/lib/prisma";
import { reconcilePayment } from "@/services/cashfree-payments";

export const runtime = "nodejs";

const eventSchema = z.object({
  type: z.string(), data: z.object({
    order: z.object({ order_id: z.string() }).optional(),
    refund: z.object({ order_id: z.string(), refund_status: z.string().optional(),
      cf_refund_id: z.union([z.string(), z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)]).optional(),
    }).optional(),
    order_id: z.string().optional(),
  }),
});
const supported = new Set(["PAYMENT_SUCCESS_WEBHOOK", "PAYMENT_FAILED_WEBHOOK", "PAYMENT_USER_DROPPED_WEBHOOK",
  "REFUND_STATUS_WEBHOOK", "AUTO_REFUND_STATUS_WEBHOOK", "REFUND_WEBHOOK"]);

export async function POST(req: Request) {
  try {
    const raw = await readLimitedBody(req, 128_000);
    if (!raw) throw new BillingProblem("Webhook body is missing or too large.", 400);
    if (!validCashfreeSignature(raw, req.headers.get("x-webhook-timestamp"), req.headers.get("x-webhook-signature"))) {
      throw new BillingProblem("Invalid webhook signature.", 401);
    }
    const event = eventSchema.safeParse(JSON.parse(raw.toString("utf8")));
    if (!event.success) throw new BillingProblem("Invalid Cashfree webhook.", 400);
    if (!supported.has(event.data.type)) return billingJson({ received: true });
    const { data } = event.data;
    const orderId = orderIdSchema.safeParse(data.order?.order_id ?? data.refund?.order_id ?? data.order_id);
    if (!orderId.success) return billingJson({ received: true });
    const transaction = await prisma.paymentTransaction.findUnique({ where: { orderId: orderId.data } });
    if (transaction) {
      const refund = data.refund;
      const expectedRefund = refund?.refund_status === "SUCCESS" && refund.cf_refund_id != null ? String(refund.cf_refund_id) : undefined;
      const verified = await reconcilePayment(transaction, true, expectedRefund);
      if ((event.data.type === "PAYMENT_SUCCESS_WEBHOOK" || expectedRefund) && !verified.cashfreePaymentId) {
        throw new BillingProblem("Cashfree has not confirmed the payment yet.", 503, "PAYMENT_PENDING");
      }
    }
    return billingJson({ received: true });
  } catch (error) {
    if (error instanceof SyntaxError) return billingFailure(new BillingProblem("Invalid webhook JSON.", 400));
    return billingFailure(error);
  }
}
