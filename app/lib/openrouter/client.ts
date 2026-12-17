import { platformDefaults, type Platform } from "../platform-contract";

export function getOpenRouterConfig(settings: Platform["ai"] = platformDefaults().ai) {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  const baseURL = (process.env.OPENROUTER_BASE_URL?.trim() || "https://openrouter.ai/api/v1").replace(/\/+$/, "");
  const models = [...new Set([
    settings.primary || process.env.OPENROUTER_MODEL,
    ...(settings.primary || settings.fallbacks.length ? settings.fallbacks : (process.env.OPENROUTER_FALLBACK_MODELS ?? "").split(",")),
  ].map((id) => id?.trim()).filter((id): id is string => Boolean(id)))];
  if (!apiKey) {
    throw new OpenRouterError("OpenRouter requires an API key and at least one configured model.", 503);
  }
  return { apiKey, baseURL, models, allowPaid: settings.paid, timeoutMs: settings.timeoutSeconds * 1000, temperature: settings.temperature };
}

export class OpenRouterError extends Error {
  constructor(message: string, readonly status: number, readonly retryMs = 0, readonly kind = "provider") {
    super(message);
    this.name = "OpenRouterError";
  }
}
