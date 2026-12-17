import { z } from "zod";
import { chatWithAI, getAvailableModels, type OpenRouterModel } from "../openrouter/chat";
import { getOpenRouterConfig, OpenRouterError } from "../openrouter/client";
import { classificationInstructions, evidenceInstructions, summaryInstructions } from "./prompt";
import { classificationSchema, evidenceSchema, summarySchema } from "./schema";
import { sentiments, type Sentiment } from "../analysis-contract";
import type { Platform } from "../platform-contract";
import { analysisDebug } from "./diagnostics";

type InputComment = { id: string; text: string };
type Classification = { category: string; sentiment: Sentiment; tags: string[]; language: string };
export type BatchResult = { matches: Map<string, Classification>; issue?: OpenRouterError; model?: number };

function formatSchema(schema: z.ZodType) {
  const { $schema, ...format } = z.toJSONSchema(schema);
  void $schema;
  return format;
}

const summaryFormat = formatSchema(summarySchema);
const evidenceFormat = formatSchema(evidenceSchema);
export const encodedSize = (data: unknown) => Buffer.byteLength(JSON.stringify(data));
const routerContext = 16_000;

function enabledCategories(settings: Platform) {
  return settings.categories.filter(({ active, archived, id }) => active && !archived && id !== "unclassified")
    .sort((a, b) => a.order - b.order).map(({ id, description, instruction }) => ({ id, guidance: instruction || description }));
}

export function modelLimits(models: OpenRouterModel[], output: number) {
  const context = Math.min(...models.map((model) => model.id === "openrouter/free" ? routerContext : model.context_length));
  const completion = Math.min(output, ...models.map((model) => model.top_provider?.max_completion_tokens || output), Math.floor(context * 0.4));
  return { context, completion };
}

function classificationContract(settings: Platform, language: boolean, tags: boolean) {
  const categories = settings.features.categorization ? enabledCategories(settings) : [{ id: "other", guidance: "Category classification is disabled" }];
  const categoryIds = categories.map(({ id }) => id);
  const sentimentIds = settings.features.sentiment ? sentiments : ["Neutral"];
  const row = z.object({
    id: z.string(), category: z.enum(categoryIds), sentiment: z.enum(sentimentIds),
    ...(language && { language: z.string() }),
    ...(tags && { tags: z.array(z.string()) }),
  });
  const schema = formatSchema(z.object({ classifications: z.array(row) }));
  const instructions = [
    classificationInstructions,
    "Allowed categories in precedence order: " + JSON.stringify(categories),
    "For sentiment use one of: " + sentimentIds.join(", "),
    ...(language ? ["Use a short ISO language code or an empty string when uncertain."] : []),
    ...(tags ? ["Include up to two short semantic tags or an empty array."] : []),
  ].join("\n");
  return { instructions, schema, categoryIds, sentimentIds };
}

export function planCommentBatches(comments: string[], settings: Platform, models: OpenRouterModel[], language: boolean, tags: boolean) {
  const { context, completion } = modelLimits(models, settings.ai.output);
  const contract = classificationContract(settings, language, tags);
  const maximum = Math.max(1, Math.min(settings.ai.batch, Math.floor((completion - 600) / (tags ? 115 : 80))));
  const budget = Math.max(1000, Math.min(settings.ai.adaptive ? 20_000 : 64_000,
    context - completion - encodedSize(contract.instructions) - encodedSize(contract.schema) - 512));
  const batches: number[] = [];
  let bytes = 0, size = 0;
  for (const comment of comments) {
    const length = encodedSize(comment) + 70;
    if (size && (size >= maximum || bytes + length > budget)) {
      batches.push(size);
      bytes = 0; size = 0;
    }
    bytes += length; size++;
  }
  if (size) batches.push(size);
  return batches;
}

function validateClassifications(raw: unknown, input: InputComment[], contract: ReturnType<typeof classificationContract>) {
  const rows = z.object({ classifications: z.array(z.unknown()) }).safeParse(raw);
  const ids = new Set(input.map(({ id }) => id));
  const categories = new Map(contract.categoryIds.map((id) => [id.toLowerCase(), id]));
  const matches = new Map<string, Classification>();
  const seen = new Set<string>(), invalidCategories = new Set<string>();
  let unknownIds = 0;
  if (!rows.success) throw new OpenRouterError("OpenRouter returned an invalid classification response.", 502, 0, "invalid_schema");
  for (const row of rows.data.classifications) {
    if (!row || typeof row !== "object" || !("id" in row) || typeof row.id !== "string") continue;
    if (!ids.has(row.id)) { unknownIds++; continue; }
    if (seen.has(row.id)) { matches.delete(row.id); continue; }
    seen.add(row.id);
    const result = classificationSchema.safeParse(row);
    if (!result.success) continue;
    const category = categories.get(result.data.category.trim().toLowerCase());
    const sentiment = sentiments.find((value) => contract.sentimentIds.includes(value) && value.toLowerCase() === result.data.sentiment.trim().toLowerCase());
    if (!category) {
      invalidCategories.add(/^[a-z][a-z0-9_-]{0,39}$/i.test(result.data.category) ? result.data.category : "(invalid format)");
    }
    if (category && sentiment) matches.set(row.id, { category, sentiment, tags: result.data.tags ?? [], language: result.data.language ?? "" });
  }
  return { matches, returned: rows.data.classifications.length, unknownIds, invalidCategories: [...invalidCategories] };
}

export async function analyzeComments(comments: InputComment[], attempt: number, language: boolean, tags: boolean, settings: Platform,
  preferredModel: number): Promise<BatchResult> {
  if (!comments.length) return { matches: new Map() };
  const config = getOpenRouterConfig(settings.ai);
  const models = await getAvailableModels(config);
  const { completion } = modelLimits(models, settings.ai.output);
  const contract = classificationContract(settings, language, tags);
  const length = Math.ceil(comments.length / settings.ai.concurrent);
  const groups = Array.from({ length: Math.ceil(comments.length / length) }, (_, index) => comments.slice(index * length, (index + 1) * length));
  const batches = await Promise.allSettled(groups.map(async (part) => {
    const raw = await chatWithAI({
      instructions: contract.instructions, data: { comments: part, language }, schema: contract.schema,
      attempt, outputTokens: Math.min(completion, Math.max(1800, 600 + part.length * (tags ? 115 : 80))), config, purpose: "classification", preferredModel,
    });
    const result = validateClassifications(raw, part, contract);
    analysisDebug("classification response", {
      attempt: attempt + 1, input: part.length, returned: result.returned, valid: result.matches.size,
      unknownIds: result.unknownIds, missing: part.length - result.matches.size, invalidCategories: result.invalidCategories.length,
    });
    return result.matches;
  }));
  const matches = new Map(batches.flatMap((batch) => batch.status === "fulfilled" ? [...batch.value] : []));
  const errors = batches.flatMap((batch) => batch.status === "rejected" ? [batch.reason] : []);
  const unexpected = errors.find((error) => !(error instanceof OpenRouterError));
  if (unexpected) throw unexpected;
  const selected = errors.find((error) => error.status === 401 && error.kind !== "provider_auth") ??
    errors.find((error) => error.status === 429) ?? errors.find((error) => error.kind === "truncated") ?? errors[0];
  const issue = selected && new OpenRouterError(selected.message, selected.status,
    Math.max(...errors.map((error) => error.retryMs)), selected.kind);
  return { matches, issue, model: matches.size ? (Math.min(preferredModel, models.length - 1) + attempt) % models.length : undefined };
}

export async function summarizeEvidence(data: unknown, attempt: number, settings: Platform["ai"], output: number, preferredModel: number) {
  const raw = await chatWithAI({ instructions: evidenceInstructions, data, schema: evidenceFormat, attempt,
    outputTokens: Math.min(output, 1500), config: getOpenRouterConfig(settings), purpose: "summary evidence", preferredModel });
  return evidenceSchema.parse(raw).notes;
}

export async function summarizeComments(data: unknown, attempt: number, settings: Platform["ai"], output: number, preferredModel: number) {
  const raw = await chatWithAI({ instructions: summaryInstructions, data, schema: summaryFormat, attempt,
    outputTokens: Math.min(output, 3800), config: getOpenRouterConfig(settings), purpose: "summary synthesis", preferredModel });
  const parsed = summarySchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  // Some non-structured models omit optional sections. The overview remains mandatory.
  const optional = summarySchema.partial().required({ summary: true }).parse(raw);
  return summarySchema.parse({ trendingTopics: [], praise: [], criticism: [], complaints: [], questions: [], suggestions: [],
    featureRequests: [], bugReports: [], spam: [], userIntent: [], actionableInsights: [], keywords: [], ...optional });
}
