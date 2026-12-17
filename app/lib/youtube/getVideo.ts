import { youtubeRequest } from "./client";
import { YouTubeRequestError } from "./errors";

interface VideoItem {
  id: string;
  snippet: {
    title: string;
    liveBroadcastContent?: string;
    description?: string;
    channelTitle: string;
    channelId: string;
    publishedAt: string;
    thumbnails: Record<string, { url: string }>;
  };
  statistics: { viewCount?: string; likeCount?: string; commentCount?: string };
  contentDetails: { duration: string };
}

function metric(value?: string) {
  if (value === undefined) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export async function getVideo(videoId: string) {
  const data = await youtubeRequest<{ items?: VideoItem[] }>("videos", {
    id: videoId, part: "snippet,statistics,contentDetails",
  });
  const video = data.items?.[0];
  if (!video) throw new YouTubeRequestError("YOUTUBE_VIDEO_NOT_FOUND", "This video is private, deleted, or unavailable.", 404);
  const { title, description, channelTitle, channelId, publishedAt, thumbnails } = video.snippet ?? {};
  if (video.id !== videoId || typeof title !== "string" || typeof channelTitle !== "string" || typeof channelId !== "string" ||
      typeof publishedAt !== "string" || !Number.isFinite(Date.parse(publishedAt)) || typeof video.contentDetails?.duration !== "string") {
    throw new YouTubeRequestError("YOUTUBE_API_ERROR", "YouTube returned invalid metadata for this video.", 502);
  }
  const thumbnail = thumbnails?.high?.url ?? thumbnails?.medium?.url ?? thumbnails?.default?.url;
  return {
    id: video.id, title, description: typeof description === "string" ? description : null, channelTitle, channelId, publishedAt,
    thumbnail: typeof thumbnail === "string" ? thumbnail : null,
    duration: video.contentDetails.duration, live: video.snippet.liveBroadcastContent ?? "none",
    views: metric(video.statistics?.viewCount),
    likes: metric(video.statistics?.likeCount),
    comments: metric(video.statistics?.commentCount),
  };
}
