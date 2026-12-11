import { getPlatform } from "@/services/platform";
import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth/server";
import Workbench from "@/components/layout/Workbench";
import HistoryView from "@/components/dashboard/HistoryView";

export const metadata: Metadata = { title: "History" };
export default async function History({ searchParams }: { searchParams: Promise<{ bookmarked?: string }> }) {
  await requireUser();
  const { features } = await getPlatform();
  if (!features.history) return <Workbench><section className="panel stack"><h1>Feature unavailable</h1><p>This feature is currently disabled.</p></section></Workbench>;
  const { bookmarked } = await searchParams;
  return <Workbench><div className="stack">
    <header className="flex items-center justify-between flex-wrap gap-2"><h1>Analysis history</h1>{features.analysis && <Link className="button primary" href="/analyze">Analyze video</Link>}</header>
    <HistoryView savedOnly={features.bookmarks && bookmarked === "true"} searchable={features.search} filterable={features.filtering} bookmarks={features.bookmarks} />
  </div></Workbench>;
}
