import { BillingProblem } from "@/lib/billing-error";
import { getOpenRouterConfig, OpenRouterError } from "@/lib/openrouter/client";
import { chatWithAI, loadCatalog, type OpenRouterModel } from "@/lib/openrouter/chat";
import type { Platform } from "@/lib/platform-contract";

function isFree(model: OpenRouterModel) {
  return model.pricing?.prompt != null && model.pricing.completion != null && Object.values(model.pricing).every((price) => Number(price) === 0);
}

export async function modelCatalog(settings: Platform["ai"]) {
  const models = await loadCatalog(getOpenRouterConfig(settings));
  return models.map((model) => ({
    id: model.id, name: model.name ?? model.id, provider: model.id.split("/")[0], free: isFree(model),
    context: model.context_length, capabilities: model.supported_parameters ?? [],
  }));
}

export async function validateModels(options: Platform["ai"]) {
  const ids = [options.primary, ...options.fallbacks].filter(Boolean);
  if (!ids.length) return;
  const models = await modelCatalog(options);
  for (const id of ids) {
    const model = models.find((item) => item.id === id);
    if (!model || (!options.paid && !model.free)) throw new BillingProblem("Model “" + id + "” is unavailable under the current pricing policy.", 422);
  }
}

export async function testModel(options: Platform["ai"]) {
  const output = await chatWithAI({ instructions: "Return an object with the single field ok set to true.", data: "Connection check",
    schema: { type: "object", required: ["ok"], additionalProperties: false, properties: { ok: { type: "boolean" } } },
    attempt: 0, outputTokens: 120, config: getOpenRouterConfig(options) });
  if (!output || typeof output !== "object" || !("ok" in output) || output.ok !== true) {
    throw new OpenRouterError("OpenRouter responded but its structured connection check did not validate.", 502);
  }
  return { ok: true };
}

