import { z } from "zod";
import { billingRoute } from "@/lib/billing-http";
import { BillingProblem } from "@/lib/billing-error";
import { orderIdSchema } from "@/lib/cashfree";
import { readJsonBody } from "@/lib/request-policy";
import { ownedPayment, publicPayment, reconcilePayment } from "@/services/cashfree-payments";
import { getWallet, publicWallet } from "@/services/token-wallet";

const input = z.strictObject({ orderId: orderIdSchema });

export const POST = billingRoute(async (req, user) => {
  const parsed = input.safeParse(await readJsonBody(req));
  if (!parsed.success) throw new BillingProblem("Invalid recharge order ID.", 400);
  const owned = await ownedPayment(user.id, parsed.data.orderId);
  const payment = await reconcilePayment(owned);
  return { payment: publicPayment(payment), wallet: publicWallet(await getWallet(user.id)) };
}, { rate: ["cashfree-verify", 50, 600] });
