import { z } from "zod";
import { chatWithAI } from "../openrouter/chat";
import { classificationInstructions, summaryInstructions } from "./prompt";
import { classificationEnvelope, classificationSchema, summarySchema, type Classification } from "./schema";

function formatSchema(schema: z.ZodType) {
  const { $schema, ...format } = z.toJSONSchema(schema);
  void $schema;
  return format;
}
const classificationFormat = formatSchema(classificationEnvelope);
const summaryFormat = formatSchema(summarySchema);

export function planCommentBatches(lengths: number[], context: number) {
  const budget = Math.max(1200, Math.min(18_000, context - 8000));
  const batches: number[] = [];
  let runningBytes = 0;
  let currentSize = 0;
  for (const length of lengths) {
    if (currentSize && (currentSize >= 30 || runningBytes + length > budget)) {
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

export function validateClassifications(raw: unknown, ids: string[]) {
  const rows = z.object({ classifications: z.array(z.unknown()) }).safeParse(raw);
  const allowed = new Set(ids);
  const found = new Map<string, Classification>();
  const seen = new Set<string>();
  if (!rows.success) return found;
  for (const row of rows.data.classifications) {
    const parsed = classificationSchema.safeParse(row);
    if (!parsed.success || !allowed.has(parsed.data.id)) continue;
    const { id } = parsed.data;
    if (seen.has(id)) found.delete(id);
    else found.set(id, parsed.data);
    seen.add(id);
  }
  return found;
}

export async function analyzeComments(comments: { id: string; text: string }[], attempt: number, language: boolean) {
  const raw = await chatWithAI({
    instructions: classificationInstructions, data: { comments, language }, schema: classificationFormat,
    attempt, outputTokens: Math.max(1800, comments.length * 190),
  });
  return validateClassifications(raw, comments.map(({ id }) => id));
}

export async function summarizeComments(data: unknown, attempt: number) {
  const raw = await chatWithAI({ instructions: summaryInstructions, data, schema: summaryFormat, attempt, outputTokens: 3400 });
  return summarySchema.parse(raw);
}
