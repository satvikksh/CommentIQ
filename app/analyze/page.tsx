import type { Metadata } from "next";
import Workbench from "@/components/layout/Workbench";
import AnalysisForm from "@/components/analysis/AnalysisForm";
import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/prisma";
import { defaultOptions, insightOptions } from "@/lib/analysis-contract";

export const metadata: Metadata = { title: "Analyze video" };

export default async function AnalyzePage({ searchParams }: { searchParams: Promise<{ url?: string }> }) {
  const { url } = await searchParams;
  const user = await getServerUser();
  const settings = user ? await prisma.settings.findUnique({ where: { userId: user.id }, select: { aiPreferences: true } }) : null;
  const preferences = settings?.aiPreferences as Record<string, boolean> | null;
  const defaults = preferences ? Object.keys(insightOptions).filter((key) => preferences[key] ?? defaultOptions.includes(key)) : defaultOptions;
  return <Workbench><div className="narrow stack">
    <div className="stack gap-2"><h1>Analyze a video</h1><p className="leading-copy">Collect public YouTube comments and explore their categories, sentiment, and recurring themes.</p></div>
    <AnalysisForm defaults={defaults} initialUrl={typeof url === "string" ? url.slice(0, 2048) : ""} />
  </div></Workbench>;
}
