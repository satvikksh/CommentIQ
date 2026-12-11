export const DEFAULT_GUEST_ATTEMPTS = 5;

export const categories = [
  "positive", "negative", "neutral", "questions", "suggestions", "feedback", "spam",
  "toxic", "funny", "requests", "other", "bug_reports", "feature_requests",
] as const;
export const sentiments = ["Positive", "Negative", "Neutral"] as const;
export type Category = typeof categories[number];
export type Sentiment = typeof sentiments[number];

export const categoryLabels: Record<Category | "unclassified", string> = {
  positive: "Positive", negative: "Negative", neutral: "Neutral", questions: "Questions",
  suggestions: "Suggestions", feedback: "Feedback", spam: "Spam", toxic: "Toxic / offensive",
  funny: "Funny / entertainment", requests: "Requests", other: "Other", unclassified: "Unclassified",
  bug_reports: "Bug reports", feature_requests: "Feature requests",
};

export const insightOptions = {
  sentiment: "Sentiment breakdown", categories: "Comment categories", keywords: "Keywords and topics",
  questions: "Audience questions", feature: "Feature requests and suggestions", bugs: "Bug reports",
  spam: "Spam and abuse signals", language: "Comment language",
};
export const defaultOptions = Object.keys(insightOptions).filter((key) => key !== "language");

export const stages = {
  validating: "Validating YouTube URL",
  video: "Fetching video information",
  comments: "Fetching comments",
  preparing: "Preparing comment batches",
  analyzing: "Analyzing comments",
  categorizing: "Categorizing comments",
  validatingResults: "Validating results",
  summary: "Generating AI summary",
  saving: "Saving results",
  completed: "Analysis completed",
  failed: "Analysis failed",
} as const;

export interface JobProgress {
  id: string;
  stage: keyof typeof stages;
  fetched: number;
  processed: number;
  classified: number;
  batch: number;
  totalBatches: number;
  createdAt: string;
  finishedAt: string | null;
  analysisId: string | null;
  error: string | null;
  retryInMs: number;
}

