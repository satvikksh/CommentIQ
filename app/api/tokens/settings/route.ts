import { billingJson } from "@/lib/billing-http";
import { getPlatform } from "@/services/platform";
import { defaultTokenRates, modeDetails } from "@/lib/token-contract";

export async function GET() {
  const settings = await getPlatform();
  const rates = Object.fromEntries(Object.keys(defaultTokenRates).filter((key) => key !== "legacyConversionRatio")
    .map((key) => [key, settings.tokens[key as keyof typeof defaultTokenRates]]));
  return billingJson({ success: true, data: { ...rates, modes: modeDetails, maximumCommentsPerAnalysis: settings.analysis.max } });
}
