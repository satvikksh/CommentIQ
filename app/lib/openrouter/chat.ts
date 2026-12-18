import { getOpenRouterConfig, OpenRouterError } from "./client";
import { analysisDebug } from "../ai/diagnostics";
import { beginProviderUsage, endProviderUsage } from "../ai/provider-usage";

export type OpenRouterModel = {
  name?: string;
  id: string;
  context_length: number;
  supported_parameters?: string[];
  pricing?: Record<string, string>;
  top_provider?: { max_completion_tokens?: number | null };
  reasoning?: { mandatory?: boolean; supported_efforts?: string[] | null };
};
type Config = ReturnType<typeof getOpenRouterConfig>;

let catalog: { url: string; expiresAt: number; models: OpenRouterModel[] } | undefined;
let pendingCatalog: { url: string; request: Promise<OpenRouterModel[]> } | undefined;

function providerError(status: number, headers: Headers, metadata?: { provider_name?: unknown; headers?: Record<string, unknown> }) {
  const header = headers.get("retry-after") ?? metadata?.headers?.["Retry-After"];
  const reset = headers.get("x-ratelimit-reset") ?? metadata?.headers?.["X-RateLimit-Reset"];
  const retryAfterMs = typeof header === "string" ? (
    /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()
  ) : 0;
  const resetMs = status === 429 && typeof reset === "string" && /^\d{13}$/.test(reset) ? Number(reset) - Date.now() : 0;
  const messages: Record<number, string> = {
    400: "OpenRouter rejected the request.",
    401: "OpenRouter credentials were rejected.",
    402: "OpenRouter rejected the model's billing requirements.",
    403: "OpenRouter denied access to this model.",
    404: "The configured OpenRouter model is unavailable.",
    429: "OpenRouter is rate-limiting requests.",
    504: "OpenRouter reported an upstream timeout.",
  };
  const retry = Math.max(0, Number.isFinite(retryAfterMs) ? retryAfterMs : 0, resetMs);
  if (status === 401 && typeof metadata?.provider_name === "string") {
    return new OpenRouterError("The selected OpenRouter provider rejected authorization.", 401, retry, "provider_auth");
  }
  return new OpenRouterError(messages[status] ?? "OpenRouter is temporarily unavailable.", status, retry);
}

async function rejectedResponse(response: Response) {
  const metadata = [401, 429].includes(response.status) ? (await response.json().catch(() => null))?.error?.metadata : undefined;
  const error = providerError(response.status, response.headers, metadata);
  analysisDebug("OpenRouter HTTP failure", { status: error.status, kind: error.kind, reason: error.message, retryInMs: error.retryMs });
  return error;
}

async function routerFetch(url: string, init: RequestInit, timeoutMs: number, purpose: string) {
  const started = Date.now();
  try {
    const response = await fetch(url, { ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    analysisDebug("OpenRouter HTTP response", { purpose, status: response.status, durationMs: Date.now() - started });
    return response;
  } catch (error) {
    if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) {
      throw new OpenRouterError("OpenRouter did not respond in time.", 504, 0, purpose === "model catalog" ? "catalog_timeout" : "request_timeout");
    }
    throw new OpenRouterError("Could not connect to OpenRouter.", 503, 0, "network_error");
  }
}

export async function loadCatalog(config: Config): Promise<OpenRouterModel[]> {
  const url = config.baseURL + "/models";
  if (catalog?.url === url && catalog.expiresAt > Date.now()) return catalog.models;
  if (pendingCatalog?.url === url) return pendingCatalog.request;
  const request = (async () => {
    // A cold invocation may need both the catalog and an AI completion within one route deadline.
    const response = await routerFetch(url, { headers: { Authorization: "Bearer " + config.apiKey } }, Math.min(8000, config.timeoutMs), "model catalog");
    if (!response.ok) throw await rejectedResponse(response);
    const payload = await response.json().catch((error: unknown) => {
      if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) {
        throw new OpenRouterError("OpenRouter timed out while returning the model catalog.", 504, 0, "catalog_timeout");
      }
      return null;
    });
    if (!Array.isArray(payload?.data)) throw new OpenRouterError("OpenRouter returned an invalid model catalog.", 502);
    catalog = { url, expiresAt: Date.now() + 300_000, models: payload.data };
    return catalog.models;
  })();
  pendingCatalog = { url, request };
  try {
    return await request;
  } finally {
    if (pendingCatalog?.request === request) pendingCatalog = undefined;
  }
}

export async function getAvailableModels(config = getOpenRouterConfig()) {
  const available = await loadCatalog(config);
  const models = config.models.flatMap((id) => {
    const model = available.find((item) => item.id === id);
    if (!model || !Number.isFinite(model.context_length) || model.context_length < 1000) return [];
    const pricing = model.pricing;
    const free = pricing?.prompt != null && pricing.completion != null &&
      Object.values(pricing).every((price) => Number(price) === 0);
    return config.allowPaid || free ? [model] : [];
  });
  if (!models.length) throw new OpenRouterError("No configured OpenRouter model is available under the current pricing policy.", 503);
  return models;
}

export async function chatWithAI(options: {
  instructions: string;
  data: unknown;
  schema: object;
  attempt: number;
  outputTokens: number;
  config?: Config;
  purpose?: string;
  preferredModel?: number;
}) {
  const config = options.config ?? getOpenRouterConfig();
  const models = await getAvailableModels(config);
  const preferred = Math.min(options.preferredModel ?? 0, models.length - 1);
  const model = models[(preferred + options.attempt) % models.length];
  const supports = (parameter: string) => model.supported_parameters?.includes(parameter) ?? false;
  const structured = supports("structured_outputs") && supports("response_format") && options.attempt < models.length;
  const output = Math.min(options.outputTokens, model.top_provider?.max_completion_tokens || options.outputTokens);
  const reasoning = model.reasoning?.mandatory === false ? { enabled: false, exclude: true } :
    model.reasoning?.supported_efforts?.includes("minimal") ? { effort: "minimal", exclude: true } :
      { effort: "low", exclude: true };
  analysisDebug("OpenRouter request", { purpose: options.purpose, model: model.id, fallback: model.id !== config.models[0],
    attempt: options.attempt + 1, structured, outputTokens: output });
  const usageRequest = await beginProviderUsage(model.id, options.purpose, options.attempt);
  const response = await routerFetch(config.baseURL + "/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer " + config.apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: model.id,
      usage: { include: true },
      messages: [
        { role: "system", content: options.instructions + "\nOutput only JSON matching this schema: " + JSON.stringify(options.schema) },
        { role: "user", content: JSON.stringify(options.data) },
      ],
      [supports("max_completion_tokens") ? "max_completion_tokens" : "max_tokens"]: output,
      ...(supports("temperature") ? { temperature: config.temperature } : {}),
      ...(supports("reasoning") ? { reasoning } : {}),
      ...(structured ? { response_format: { type: "json_schema", json_schema: { name: "commentiq", strict: true, schema: options.schema } } } : {}),
      provider: { require_parameters: Boolean(structured), ...(config.allowPaid ? {} : { max_price: { prompt: 0, completion: 0, request: 0 } }) },
    }),
  }, config.timeoutMs, options.purpose ?? "completion").catch(async (error) => {
    await endProviderUsage(usageRequest, undefined);
    throw error;
  });
  if (!response.ok) {
    const errorPayload = await response.clone().json().catch(() => undefined);
    await endProviderUsage(usageRequest, response.status, errorPayload);
    throw await rejectedResponse(response);
  }
  const payload = await response.json().catch(async (error: unknown) => {
    await endProviderUsage(usageRequest, response.status);
    if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) {
      throw new OpenRouterError("OpenRouter timed out while returning the answer.", 504, 0, "response_timeout");
    }
    throw new OpenRouterError("OpenRouter returned an invalid API response.", 502, 0, "invalid_envelope");
  });
  await endProviderUsage(usageRequest, response.status, payload);
  const choice = payload?.choices?.[0];
  analysisDebug("OpenRouter response", { purpose: options.purpose,
    model: typeof payload?.model === "string" && /^[a-z0-9_.:/~-]{1,180}$/i.test(payload.model) ? payload.model : model.id,
    finish: ["stop", "length", "error", "tool_calls", "content_filter"].includes(choice?.finish_reason) ? choice.finish_reason : undefined });
  const upstream = payload?.error ?? choice?.error;
  if ([401, 402, 403, 404, 429, 500, 502, 503, 504].includes(upstream?.code)) {
    throw providerError(upstream.code, response.headers, upstream.metadata);
  }
  if (upstream || ["error", "content_filter", "tool_calls"].includes(choice?.finish_reason)) {
    throw new OpenRouterError("OpenRouter did not complete the generation.", 502, 0, "generation_error");
  }
  if (choice?.finish_reason === "length") throw new OpenRouterError("OpenRouter reached the output token limit.", 502, 0, "truncated");
  const content = choice?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new OpenRouterError("OpenRouter returned no final answer.", 502, 0, "empty_answer");
  try {
    return JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")) as unknown;
  } catch {
    throw new OpenRouterError("OpenRouter returned invalid JSON.", 502, 0, "invalid_json");
  }
}
