import { z } from "zod";
import { chatWithAI } from "../openrouter/chat";
import { getOpenRouterConfig } from "../openrouter/client";
import { classificationInstructions, summaryInstructions } from "./prompt";
import { classificationSchema, summarySchema, type Classification } from "./schema";
import type { Platform } from "../platform-contract";

function formatSchema(schema: z.ZodType) {
  const { $schema, ...format } = z.toJSONSchema(schema);
  void $schema;
  return format;
}
const summaryFormat = formatSchema(summarySchema);

export function planCommentBatches(lengths: number[], context: number, maximum = 30, adaptive = true) {
  const budget = adaptive ? Math.max(1200, Math.min(18_000, context - 8000)) : Math.max(1200, context - 5500);
  const batches: number[] = [];
  let runningBytes = 0;
  let currentSize = 0;
  for (const length of lengths) {
    if (currentSize && (currentSize >= maximum || runningBytes + length > budget)) {
      batches.push(currentSize);
      currentSize = 0;
      runningBytes = 0;
    }
    runningBytes += length;
    currentSize += 1;
  }
  if (currentSize) batches.push(currentSize);
  return batches;
}

export function validateClassifications(raw: unknown, ids: string[], schema: z.ZodType<Classification> = classificationSchema) {
  const rows = z.object({ classifications: z.array(z.unknown()) }).safeParse(raw);
  const allowed = new Set(ids);
  const found = new Map<string, Classification>();
  const seen = new Set<string>();
  if (!rows.success) return found;
  for (const row of rows.data.classifications) {
    const parsed = schema.safeParse(row);
    if (!parsed.success || !allowed.has(parsed.data.id)) continue;
    const { id } = parsed.data;
    if (seen.has(id)) found.delete(id);
    else found.set(id, parsed.data);
    seen.add(id);
  }
  return found;
}

export async function analyzeComments(comments: { id: string; text: string }[], attempt: number, language: boolean, settings: Platform) {
  const definition = settings.categories.filter((item) => item.active && !item.archived && item.id !== "unclassified").sort((a, b) => a.order - b.order);
  const schema: z.ZodType<Classification> = classificationSchema.extend({
    category: z.enum(settings.features.categorization ? definition.map(({ id }) => id) : ["other"]),
    sentiment: settings.features.sentiment ? classificationSchema.shape.sentiment : z.literal("Neutral"),
  });
  const concurrent = Math.min(settings.ai.concurrent, comments.length || 1);
  const length = Math.ceil(comments.length / concurrent);
  const groups = Array.from({ length: concurrent }, (_, index) => comments.slice(index * length, (index + 1) * length)).filter((part) => part.length);
  const instructions = classificationInstructions + "\nUse only the configured categories in this precedence order: " +
    definition.map(({ id, description, instruction }) => id + ": " + (instruction || description)).join("; ") +
    (!settings.features.categorization ? "\nUse other for every category." : "") +
    (!settings.features.sentiment ? "\nReturn Neutral in the sentiment field because sentiment is disabled." : "");
  const batches = await Promise.allSettled(groups.map(async (part) => {
    const raw = await chatWithAI({
      instructions, data: { comments: part, language }, schema: formatSchema(z.object({ classifications: z.array(schema) })),
      attempt, outputTokens: Math.min(settings.ai.output, Math.max(1800, part.length * 190)), config: getOpenRouterConfig(settings.ai),
    });
    return validateClassifications(raw, part.map(({ id }) => id), schema);
  }));
  const successful = batches.flatMap((item) => item.status === "fulfilled" ? [...item.value] : []);
  const failure = batches.find((item) => item.status === "rejected");
  if (!successful.length && failure) throw failure.reason;
  return new Map(successful);
}

export async function summarizeComments(data: unknown, attempt: number, settings: Platform["ai"]) {
  const raw = await chatWithAI({ instructions: summaryInstructions, data, schema: summaryFormat, attempt,
    outputTokens: Math.min(settings.output, 3400), config: getOpenRouterConfig(settings) });
  return summarySchema.parse(raw);
}
