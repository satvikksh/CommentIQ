"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export default function MarkRead() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function mark() {
    setBusy(true);
    setError(false);
    try {
      const response = await fetch("/api/dashboard", { method: "PATCH" });
      if (!response.ok) throw new Error();
      router.refresh();
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <div className="stack gap-1"><button className="button" type="button" onClick={mark} disabled={busy}>Mark all as read</button>
    {error && <p className="meta-line" role="alert">Could not mark notifications as read.</p>}</div>;
}
