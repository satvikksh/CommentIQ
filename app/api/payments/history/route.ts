import { BillingProblem } from "@/lib/billing-error";
import { billingRoute } from "@/lib/billing-http";
import { listPayments, paymentQuery } from "@/services/billing-history";

export const GET = billingRoute(async (req, user) => {
  const query = paymentQuery.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!query.success) throw new BillingProblem("Invalid payment history filters.", 400);
  return listPayments(query.data, user.id);
});
