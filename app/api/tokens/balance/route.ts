import { billingRoute } from "@/lib/billing-http";
import { expireJobs } from "@/services/analysis-job";
import { creditInventory, getWallet, publicWallet } from "@/services/token-wallet";

export const GET = billingRoute(async (_req, user) => {
  await expireJobs({ userId: user.id });
  const wallet = await getWallet(user.id);
  return { ...publicWallet(wallet), ...await creditInventory(wallet) };
});
