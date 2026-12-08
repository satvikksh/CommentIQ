import { z } from "zod";
import { categories, sentiments } from "../analysis-contract";

export const classificationSchema = z.object({
  id: z.string(),
  category: z.enum(categories),
  sentiment: z.enum(sentiments),
  tags: z.array(z.string().max(60)).max(4),
  language: z.string().max(32),
});

export const classificationEnvelope = z.object({ classifications: z.array(classificationSchema) });

const points = z.array(z.string().trim().min(1).max(500)).max(8);
export const summarySchema = z.object({
  summary: z.string().trim().min(1).max(2500),
  trendingTopics: points,
  praise: points,
  complaints: points,
  questions: points,
  suggestions: points,
  featureRequests: points,
  bugReports: points,
  spam: points,
  userIntent: points,
  actionableInsights: points,
  keywords: points,
});

export type Classification = z.infer<typeof classificationSchema>;
export type Summary = z.infer<typeof summarySchema>;
