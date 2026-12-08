import { getYouTubeConfig } from "./config";
import { YouTubeRequestError } from "./errors";

export async function youtubeRequest<T>(path: string, params: Record<string, string | number | undefined>): Promise<T> {
  const { apiKey, baseUrl } = getYouTubeConfig();
  const url = new URL(baseUrl.replace(/\/$/, "") + "/" + path);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  url.searchParams.set("key", apiKey);

  let response: Response;
  try {
    response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(12_000) });
  } catch {
    throw new YouTubeRequestError("YOUTUBE_NETWORK_ERROR", "YouTube did not respond. Try again shortly.", 503);
  }
  if (response.ok) return response.json();
  const payload = await response.json().catch(() => null);
  const reason = payload?.error?.errors?.[0]?.reason;
  if (reason === "commentsDisabled") {
    throw new YouTubeRequestError("YOUTUBE_COMMENTS_DISABLED", "Comments are disabled for this video.", 403);
  }
  if (response.status === 404) {
    throw new YouTubeRequestError("YOUTUBE_VIDEO_NOT_FOUND", "This YouTube video or comment is unavailable.", 404);
  }
  if (response.status === 429 || ["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded"].includes(reason)) {
    throw new YouTubeRequestError("YOUTUBE_QUOTA_EXCEEDED", "The YouTube API quota has been reached. Try again later.", 429);
  }
  if (response.status === 401 || reason === "keyInvalid" || reason === "accessNotConfigured") {
    throw new YouTubeRequestError("YOUTUBE_INVALID_API_KEY", "YouTube service configuration needs attention.", 503);
  }
  throw new YouTubeRequestError("YOUTUBE_API_ERROR", "YouTube could not provide this data.", 502);
}
