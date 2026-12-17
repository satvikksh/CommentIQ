import { z } from "zod";

export const classificationSchema = z.object({
  id: z.string(),
  category: z.string(),
  sentiment: z.string(),
  tags: z.array(z.string().max(60)).max(4).optional().catch(undefined),
  language: z.string().max(32).optional().catch(undefined),
});

const points = z.array(z.string().trim().min(1).max(500)).max(8);
export const summarySchema = z.object({
  summary: z.string().trim().min(1).max(2500),
  trendingTopics: points,
  praise: points,
  criticism: points,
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

export const evidenceSchema = z.object({ notes: z.array(z.string().trim().min(1).max(190)).min(1).max(5) });
