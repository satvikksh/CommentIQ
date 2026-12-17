import { youtubeRequest } from "./client";
import { YouTubeRequestError } from "./errors";

interface CommentItem {
  id: string;
  snippet: {
    authorDisplayName?: string;
    authorProfileImageUrl?: string;
    authorChannelId?: { value: string };
    textOriginal?: string;
    textDisplay?: string;
    parentId?: string;
    likeCount?: number;
    publishedAt?: string;
    updatedAt?: string;
  };
}

interface ThreadItem {
  snippet: { topLevelComment: CommentItem; totalReplyCount?: number };
}

interface Page<T> {
  items?: T[];
  nextPageToken?: string;
}

export type YouTubeComment = ReturnType<typeof normalizeComment>;

const optionalText = (value: unknown) => typeof value === "string" ? value : null;
const optionalDate = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
const optionalCount = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ?
  Math.min(value, 2_147_483_647) : null;

function normalizeComment(item: CommentItem | undefined, replyCount?: number) {
  if (typeof item?.id !== "string" || !item.id || item.id !== item.id.trim() || !item.snippet) {
    throw new YouTubeRequestError("YOUTUBE_API_ERROR", "YouTube returned a comment without a valid ID or metadata.", 502);
  }
  const { id, snippet } = item;
  return {
    id,
    author: optionalText(snippet.authorDisplayName),
    authorProfileImage: optionalText(snippet.authorProfileImageUrl),
    authorChannelId: optionalText(snippet.authorChannelId?.value),
    parentId: optionalText(snippet.parentId),
    text: optionalText(snippet.textOriginal) ?? optionalText(snippet.textDisplay) ?? "",
    likeCount: optionalCount(snippet.likeCount) ?? 0,
    replyCount: optionalCount(replyCount),
    publishedAt: optionalDate(snippet.publishedAt),
    updatedAt: optionalDate(snippet.updatedAt),
  };
}

export async function getCommentPage(videoId: string, maxResults: number, pageToken?: string, parentId?: string) {
  const params = { part: "snippet", maxResults, pageToken, textFormat: "plainText" };
  if (parentId) {
    const page = await youtubeRequest<Page<CommentItem>>("comments", { ...params, parentId });
    return { comments: (page.items ?? []).map((comment) => normalizeComment(comment)), nextPageToken: page.nextPageToken };
  }
  const page = await youtubeRequest<Page<ThreadItem>>("commentThreads", { ...params, videoId });
  return {
    comments: (page.items ?? []).map((item) => normalizeComment(item?.snippet?.topLevelComment, item?.snippet?.totalReplyCount)),
    nextPageToken: page.nextPageToken,
  };
}

export async function getComments(videoId: string, maxResults = 100) {
  const comments = new Map<string, YouTubeComment>();
  const tokens = new Set<string>();
  let token: string | undefined;
  do {
    const page = await getCommentPage(videoId, Math.min(100, maxResults - comments.size), token);
    for (const comment of page.comments) comments.set(comment.id, comment);
    token = page.nextPageToken;
    if (token && tokens.has(token)) throw new Error("YouTube returned a repeated page token.");
    if (token) tokens.add(token);
  } while (token && comments.size < maxResults);
  return [...comments.values()].slice(0, maxResults);
}
