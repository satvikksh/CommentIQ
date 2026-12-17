export function analysisDebug(event: string, details: Record<string, unknown>) {
  if (process.env.ANALYSIS_DEBUG === "true") console.info("[CommentIQ analysis]", event, details);
}
