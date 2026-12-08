import { youtubeRequest } from "./client";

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

function normalizeComment({ id, snippet }: CommentItem, replyCount?: number) {
  return {
    id,
    author: snippet.authorDisplayName ?? null,
    authorProfileImage: snippet.authorProfileImageUrl ?? null,
    authorChannelId: snippet.authorChannelId?.value ?? null,
    parentId: snippet.parentId ?? null,
    text: snippet.textOriginal ?? snippet.textDisplay ?? "",
    likeCount: snippet.likeCount ?? 0,
    replyCount: replyCount ?? null,
    publishedAt: snippet.publishedAt ?? null,
    updatedAt: snippet.updatedAt ?? null,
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
    comments: (page.items ?? []).map(({ snippet }) => normalizeComment(snippet.topLevelComment, snippet.totalReplyCount)),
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
