export const analysisModes = ["basic", "advanced", "deep"] as const;
export type AnalysisMode = typeof analysisModes[number];
export const plans = ["free", "starter", "pro", "business"] as const;
export type SubscriptionPlan = typeof plans[number];

export const modeDetails = {
  basic: { label: "Basic", description: "Sentiment and comment statistics", options: ["sentiment", "categories"] },
  advanced: { label: "Advanced", description: "Basic plus spam, toxicity, feedback, questions and topics", options: ["sentiment", "categories", "keywords", "questions", "feature", "bugs", "spam"] },
  deep: { label: "Deep AI", description: "Advanced plus AI summary, audience insights and recommendations", options: ["sentiment", "categories", "keywords", "questions", "feature", "bugs", "spam", "language"] },
} satisfies Record<AnalysisMode, { label: string; description: string; options: string[] }>;

export const defaultTokenRates = {
  commentsPerToken: 100, basicMultiplier: 1, advancedMultiplier: 1.5, deepMultiplier: 2.5,
  minimumAnalysisTokens: 1, reservationExpirationMinutes: 1440,
  freeMonthlyTokens: 50, starterMonthlyTokens: 500, proMonthlyTokens: 2000, businessMonthlyTokens: 10000,
  rolloverMonths: 0, promotionalExpiryDays: 0, legacyConversionRatio: 0, usdToInr: 0,
};
export type TokenRates = typeof defaultTokenRates;
export type TokenRateSnapshot = { commentsPerToken: number; multiplier: number; minimumAnalysisTokens: number };

export function rateForMode(rates: TokenRates, mode: AnalysisMode): TokenRateSnapshot {
  return { commentsPerToken: rates.commentsPerToken, multiplier: rates[`${mode}Multiplier`], minimumAnalysisTokens: rates.minimumAnalysisTokens };
}

export function calculateTokens(count: number, rate: TokenRateSnapshot) {
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(rate.commentsPerToken) || rate.commentsPerToken < 1 ||
      !Number.isFinite(rate.multiplier) || rate.multiplier <= 0 || !Number.isSafeInteger(rate.minimumAnalysisTokens) || rate.minimumAnalysisTokens < 0) {
    throw new RangeError("Invalid token calculation.");
  }
  return count === 0 ? 0 : Math.max(rate.minimumAnalysisTokens, Math.ceil(count * Math.round(rate.multiplier * 100) / (rate.commentsPerToken * 100)));
}

export function monthlyAllowance(rates: TokenRates, plan: SubscriptionPlan) {
  return rates[`${plan}MonthlyTokens`];
}
