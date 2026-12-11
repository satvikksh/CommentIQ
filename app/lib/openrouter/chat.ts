import { getOpenRouterConfig, OpenRouterError } from "./client";

export type OpenRouterModel = {
  name?: string;
  id: string;
  context_length: number;
  supported_parameters?: string[];
  pricing?: Record<string, string>;
};
type Config = ReturnType<typeof getOpenRouterConfig>;

let catalog: { url: string; expiresAt: number; models: OpenRouterModel[] } | undefined;
let pendingCatalog: { url: string; request: Promise<OpenRouterModel[]> } | undefined;

function providerError(response: Response) {
  const header = response.headers.get("retry-after");
  const retryMs = header ? (Number.isFinite(Number(header)) ? Number(header) * 1000 : Date.parse(header) - Date.now()) : 0;
  const messages: Record<number, string> = {
    400: "OpenRouter rejected the request.",
    401: "OpenRouter credentials were rejected.",
    402: "OpenRouter rejected the model's billing requirements.",
    403: "OpenRouter denied access to this model.",
    404: "The configured OpenRouter model is unavailable.",
    429: "OpenRouter is rate-limiting requests.",
  };
  return new OpenRouterError(messages[response.status] ?? "OpenRouter is temporarily unavailable.", response.status, Math.max(0, retryMs || 0));
}

async function routerFetch(url: string, init: RequestInit, timeoutMs: number) {
  try {
    return await fetch(url, { ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new OpenRouterError("OpenRouter did not respond in time.", 504);
  }
}

export async function loadCatalog(config: Config): Promise<OpenRouterModel[]> {
  const url = config.baseURL + "/models";
  if (catalog?.url === url && catalog.expiresAt > Date.now()) return catalog.models;
  if (pendingCatalog?.url === url) return pendingCatalog.request;
  const request = (async () => {
    const response = await routerFetch(url, { headers: { Authorization: "Bearer " + config.apiKey } }, config.timeoutMs);
    if (!response.ok) throw providerError(response);
    const payload = await response.json().catch(() => null);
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
    if (!model || !Number.isFinite(model.context_length)) return [];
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
}) {
  const config = options.config ?? getOpenRouterConfig();
  const models = await getAvailableModels(config);
  const model = models[options.attempt % models.length];
  const structured = model.supported_parameters?.includes("structured_outputs") && model.supported_parameters.includes("response_format");
  const response = await routerFetch(config.baseURL + "/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer " + config.apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: model.id,
      messages: [
        { role: "system", content: options.instructions + "\nOutput only JSON matching this schema: " + JSON.stringify(options.schema) },
        { role: "user", content: JSON.stringify(options.data) },
      ],
      max_tokens: options.outputTokens,
      ...(model.supported_parameters?.includes("temperature") ? { temperature: config.temperature } : {}),
      ...(structured ? { response_format: { type: "json_schema", json_schema: { name: "commentiq", strict: true, schema: options.schema } } } : {}),
      provider: { require_parameters: Boolean(structured), ...(config.allowPaid ? {} : { max_price: { prompt: 0, completion: 0, request: 0 } }) },
    }),
  }, config.timeoutMs);
  if (!response.ok) throw providerError(response);
  const payload = await response.json().catch(() => null);
  const choice = payload?.choices?.[0];
  if (choice?.finish_reason === "length") throw new OpenRouterError("OpenRouter reached the output token limit.", 502);
  const content = choice?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new OpenRouterError("OpenRouter returned no final answer.", 502);
  try {
    return JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")) as unknown;
  } catch {
    throw new OpenRouterError("OpenRouter returned invalid JSON.", 502);
  }
}
