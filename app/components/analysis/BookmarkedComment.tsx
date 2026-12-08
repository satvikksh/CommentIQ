"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import CommentCard, { type CommentRecord } from "./CommentCard";

export default function BookmarkedComment({ analysisId, comment, title, videoId }: {
  analysisId: string; comment: CommentRecord; title: string | null; videoId: string;
}) {
  const router = useRouter();
  return <div>
    <CommentCard {...{ analysisId, comment, videoId }} signedIn onBookmark={() => router.refresh()} />
    <Link className="text-link text-sm" href={"/results?analysisId=" + analysisId}>Open analysis · {title ?? "YouTube video"}</Link>
  </div>;
}
