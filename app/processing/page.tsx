import type { Metadata } from "next";
import Link from "next/link";
import Workbench from "@/components/layout/Workbench";
import ProgressView from "@/components/analysis/ProgressView";

export const metadata: Metadata = { title: "Analysis progress" };

export default async function ProcessingPage({ searchParams }: { searchParams: Promise<{ jobId?: string }> }) {
  const { jobId } = await searchParams;
  return <Workbench><div className="narrow stack">
    <h1>Analysis progress</h1>
    {typeof jobId === "string" ? <ProgressView jobId={jobId} /> : <section className="panel stack">
      <p className="muted">Start an analysis to track its progress here.</p><Link href="/analyze" className="button primary w-fit">Analyze a video</Link>
    </section>}
  </div></Workbench>;
}
