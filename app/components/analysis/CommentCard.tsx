"use client";

import { Bookmark, Copy, ExternalLink, MessageSquare, ThumbsUp } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import type { CategoryDefinition } from "@/lib/platform-contract";
import { labelCategory } from "@/lib/category-label";

export interface CommentRecord {
  id: string;
  youtubeId: string | null;
  author: string | null;
  authorImage: string | null;
  authorChannelId: string | null;
  parentId: string | null;
  text: string;
  category: string | null;
  sentiment: string | null;
  language: string | null;
  tags: unknown;
  classificationStatus: string | null;
  likeCount: number;
  replyCount: number | null;
  publishedAt: string | null;
  sourceUpdatedAt: string | null;
  bookmarked?: boolean;
}

function avatarUrl(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "yt3.ggpht.com" || url.hostname.endsWith(".googleusercontent.com")) ? value : null;
  } catch { return null; }
}

export default function CommentCard({ comment, analysisId, videoId, signedIn, onBookmark, allowBookmark = true, showCategory = true, showSentiment = true, definition }: {
  comment: CommentRecord; analysisId: string; videoId: string; signedIn: boolean; onBookmark?: (saved: boolean) => void;
  allowBookmark?: boolean; showCategory?: boolean; showSentiment?: boolean; definition?: CategoryDefinition;
}) {
  const [saved, setSaved] = useState(Boolean(comment.bookmarked));
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [imageFailed, setImageFailed] = useState(false);
  const image = !imageFailed ? avatarUrl(comment.authorImage) : null;
  const author = comment.author ?? "Unknown author";
  const date = comment.publishedAt ? new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(comment.publishedAt)) : null;
  const original = new URL("https://www.youtube.com/watch");
  original.searchParams.set("v", videoId);
  if (comment.youtubeId) original.searchParams.set("lc", comment.youtubeId);

  async function copy() {
    try {
      await navigator.clipboard.writeText(comment.text);
      setFeedback("Comment copied.");
    } catch { setFeedback("Could not copy this comment."); }
  }

  async function bookmark() {
    setBusy(true);
    setFeedback("");
    try {
      const response = await fetch("/api/bookmark", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ analysisId, commentId: comment.id, bookmarked: !saved }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error);
      setSaved(payload.data.bookmarked);
      onBookmark?.(payload.data.bookmarked);
      setFeedback(payload.data.bookmarked ? "Comment bookmarked." : "Bookmark removed.");
    } catch (error) { setFeedback(error instanceof Error ? error.message : "Could not update this bookmark."); }
    finally { setBusy(false); }
  }

  return <article className="comment-row">
    {image ? <Image className="comment-avatar" src={image} alt="" width={32} height={32} unoptimized onError={() => setImageFailed(true)} /> :
      <span className="initials" aria-hidden="true">{Array.from(author)[0]?.toLocaleUpperCase() ?? "?"}</span>}
    <div className="stack gap-2">
      <div className="flex flex-wrap justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="text-sm">{author}</h3>
          {date && <time className="meta-line" dateTime={comment.publishedAt!}>{date}</time>}
          {comment.parentId && <span className="meta-line">Reply</span>}
        </div>
        <div className="flex items-center gap-1">
          {allowBookmark && (signedIn ? <button className="button icon" type="button" aria-label={saved ? "Remove bookmark" : "Bookmark comment"} title={saved ? "Remove bookmark" : "Bookmark comment"}
            aria-pressed={saved} disabled={busy} onClick={bookmark}><Bookmark size={15} fill={saved ? "currentColor" : "none"} /></button> :
            <Link className="button icon" href={"/login?callbackUrl=" + encodeURIComponent("/results?analysisId=" + analysisId)} title="Log in to bookmark" aria-label="Log in to bookmark"><Bookmark size={15} /></Link>)}
          <button type="button" className="button icon" onClick={copy} title="Copy comment" aria-label="Copy comment"><Copy size={15} /></button>
          {comment.youtubeId && <a className="button icon" href={original.href} target="_blank" rel="noreferrer" title="View on YouTube" aria-label="View on YouTube"><ExternalLink size={15} /></a>}
        </div>
      </div>
      <p className="comment-text" dir="auto">{comment.text}</p>
      <div className="flex flex-wrap gap-2 items-center">
        {showCategory && <span className={"pill " + (definition?.color ?? comment.category ?? "")}>Category · {definition?.name ?? labelCategory(comment.category)}</span>}
        {showSentiment && <span className={"pill " + (comment.sentiment?.toLowerCase() ?? "")}>Sentiment · {comment.sentiment ?? "Unclassified"}</span>}
        <span className="meta-line"><ThumbsUp size={14} aria-hidden="true" /> {comment.likeCount.toLocaleString()} likes</span>
        {comment.replyCount !== null && <span className="meta-line"><MessageSquare size={14} aria-hidden="true" /> {comment.replyCount.toLocaleString()} replies</span>}
        {comment.language && <span className="pill">{comment.language}</span>}
        {Array.isArray(comment.tags) && comment.tags.filter((tag): tag is string => typeof tag === "string").map((tag, index) => <span className="pill" key={tag + index}>{tag}</span>)}
      </div>
      {feedback && <p className="meta-line" role="status">{feedback}</p>}
    </div>
  </article>;
}
