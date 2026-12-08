import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth/server";
import Workbench from "@/components/layout/Workbench";
import HistoryView from "@/components/dashboard/HistoryView";

export const metadata: Metadata = { title: "History" };
export default async function History({ searchParams }: { searchParams: Promise<{ bookmarked?: string }> }) {
  await requireUser();
  const { bookmarked } = await searchParams;
  return <Workbench><div className="stack">
    <header className="flex items-center justify-between flex-wrap gap-2"><h1>Analysis history</h1><Link className="button primary" href="/analyze">Analyze video</Link></header>
    <HistoryView savedOnly={bookmarked === "true"} />
  </div></Workbench>;
}
