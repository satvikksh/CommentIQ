"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { CategoryDefinition } from "@/lib/platform-contract";
import CommentCard, { type CommentRecord } from "./CommentCard";

export default function BookmarkedComment({ analysisId, comment, title, videoId, showCategory, showSentiment, definition }: {
  analysisId: string; comment: CommentRecord; title: string | null; videoId: string; showCategory: boolean; showSentiment: boolean; definition?: CategoryDefinition;
}) {
  const router = useRouter();
  return <div>
    <CommentCard {...{ analysisId, comment, videoId, showCategory, showSentiment, definition }} signedIn onBookmark={() => router.refresh()} />
    <Link className="text-link text-sm" href={"/results?analysisId=" + analysisId}>Open analysis · {title ?? "YouTube video"}</Link>
  </div>;
}
