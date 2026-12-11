import { BillingProblem } from "@/lib/billing-error";
import { billingRoute } from "@/lib/billing-http";
import { listTokenTransactions, tokenQuery } from "@/services/billing-history";

export const GET = billingRoute(async (req, user) => {
  const query = tokenQuery.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!query.success) throw new BillingProblem("Invalid token history filters.", 400);
  return listTokenTransactions(query.data, user.id);
});
