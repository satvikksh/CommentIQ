"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export default function ProfileForm({ initial }: { initial: { name: string; email: string; image: string } }) {
  const router = useRouter();
  const [name, setName] = useState(initial.name);
  const [image, setImage] = useState(initial.image);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/profile", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, image: image.trim() || null }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error);
      setMessage("Profile updated.");
      router.refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not update your profile."); }
    finally { setBusy(false); }
  }

  return <form className="panel stack" onSubmit={save}>
    <label className="field">Full name<input value={name} minLength={2} maxLength={100} required onChange={(event) => setName(event.target.value)} autoComplete="name" /></label>
    <label className="field">Email address<input value={initial.email} type="email" readOnly /></label>
    <label className="field">Profile image URL<input value={image} type="url" maxLength={2048} onChange={(event) => setImage(event.target.value)} placeholder="https://…" /></label>
    <button className="button primary w-fit" type="submit" disabled={busy}>{busy ? "Saving…" : "Save profile"}</button>
    {message && <p className="meta-line" role="status">{message}</p>}
  </form>;
}
