import { z } from "zod";
import { billingRoute } from "@/lib/billing-http";
import { BillingProblem } from "@/lib/billing-error";
import { readJsonBody } from "@/lib/request-policy";
import { analysisModes, calculateTokens, rateForMode } from "@/lib/token-contract";
import { getPlatform } from "@/services/platform";
import { getWallet, publicWallet } from "@/services/token-wallet";
import { expireJobs } from "@/services/analysis-job";

const input = z.object({ count: z.number().int().min(0).max(100000), mode: z.enum(analysisModes) });
export const POST = billingRoute(async (req, user) => {
  const parsed = input.safeParse(await readJsonBody(req));
  if (!parsed.success) throw new BillingProblem("Choose a valid comment count and analysis mode.", 400);
  const settings = await getPlatform();
  const { count, mode } = parsed.data;
  if (count > settings.analysis.max) throw new BillingProblem("Comment count exceeds the platform limit.", 400);
  await expireJobs({ userId: user.id });
  const wallet = publicWallet(await getWallet(user.id));
  const rate = rateForMode(settings.tokens, mode);
  const required = calculateTokens(count, rate);
  return { count, mode, rate, required, wallet, remaining: wallet.availableBalance - required,
    sufficient: !wallet.migrationRequired && wallet.availableBalance >= required };
}, { rate: ["token-estimate", 120, 60] });
