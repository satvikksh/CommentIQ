"use client";

import Link from "next/link";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return <main id="main" className="site-width loading-page">
    <h1>Something went wrong</h1>
    <p className="muted">CommentIQ couldn’t load this page. Try again shortly.</p>
    <div className="flex flex-wrap gap-2"><button className="button primary" onClick={reset}>Try again</button><Link className="button" href="/">Home</Link></div>
  </main>;
}
