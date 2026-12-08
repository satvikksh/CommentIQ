export function getOpenRouterConfig() {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  const baseURL = (process.env.OPENROUTER_BASE_URL?.trim() || "https://openrouter.ai/api/v1").replace(/\/+$/, "");
  const models = [...new Set([
    process.env.OPENROUTER_MODEL,
    ...(process.env.OPENROUTER_FALLBACK_MODELS ?? "").split(","),
  ].map((id) => id?.trim()).filter((id): id is string => Boolean(id)))];
  if (!apiKey || models.length === 0) {
    throw new OpenRouterError("OpenRouter requires an API key and at least one configured model.", 503);
  }
  return { apiKey, baseURL, models, allowPaid: process.env.OPENROUTER_ALLOW_PAID === "true" };
}

export class OpenRouterError extends Error {
  constructor(message: string, readonly status: number, readonly retryMs = 0) {
    super(message);
    this.name = "OpenRouterError";
  }
}
