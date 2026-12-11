import { z } from "zod";
import { billingRoute } from "@/lib/billing-http";
import { BillingProblem } from "@/lib/billing-error";
import { mobileSchema, orderIdSchema } from "@/lib/cashfree";
import { readJsonBody } from "@/lib/request-policy";
import { startCheckout } from "@/services/cashfree-payments";
import { checkoutMode } from "@/lib/cashfree";

const input = z.union([
  z.strictObject({ orderId: orderIdSchema }),
  z.strictObject({ tokenQuantity: z.number().int().positive(), phone: mobileSchema, requestKey: z.uuid() }),
  z.strictObject({ packageId: z.string().min(2).max(40), phone: mobileSchema, requestKey: z.uuid() }),
]);

export const POST = billingRoute(async (req, user) => {
  const parsed = input.safeParse(await readJsonBody(req));
  if (!parsed.success) throw new BillingProblem("Enter a valid token quantity and mobile number.", 400);
  return { ...await startCheckout(user, parsed.data), mode: checkoutMode() };
}, { rate: ["cashfree-create", 24, 600] });
