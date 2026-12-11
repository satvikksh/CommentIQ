"use client";

import { Eye, EyeOff, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import Brand from "@/components/layout/Brand";
import ThemeControl, { type Theme } from "@/components/layout/ThemeControl";
import { adminFetch } from "./client";

const subscribe = () => () => {};

export default function AdminLogin({ theme }: { theme: Theme }) {
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || pending) return;
    setPending(true);
    setError("");
    const fields = new FormData(event.currentTarget);
    try {
      await adminFetch("login", "POST", { email: fields.get("email"), password: fields.get("password") });
      router.replace("/admin/dashboard");
      router.refresh();
    } catch (error) {
      setPending(false);
      setError(error instanceof Error ? error.message : "Sign-in failed.");
    }
  }

  return <main id="main" className="admin-login">
    <div className="admin-login-top"><Brand /><ThemeControl initial={theme} /></div>
    <section className="panel stack admin-login-card">
      <div className="admin-security-icon"><ShieldCheck size={25} aria-hidden /></div>
      <h1>Admin Portal</h1>
      <p className="muted">Sign in to manage CommentIQ.</p>
      <form className="stack" onSubmit={(event) => void submit(event)} method="post">
        <label className="field">Email<input type="email" name="email" autoComplete="username" required maxLength={254} /></label>
        <div className="stack gap-1"><label className="field" htmlFor="admin-password">Password</label>
          <div className="admin-password"><input id="admin-password" name="password" type={visible ? "text" : "password"} autoComplete="current-password" required maxLength={72} />
            <button type="button" className="button icon-button" onClick={() => setVisible(!visible)} aria-label={visible ? "Hide password" : "Show password"}>{visible ? <EyeOff size={18} /> : <Eye size={18} />}</button>
          </div></div>
        {error && <p className="notice danger" role="alert">{error}</p>}
        <button type="submit" className="button primary" disabled={!ready || pending}>{pending ? "Signing in…" : "Secure sign in"}</button>
      </form>
      <Link className="meta-line" href="/">Return to website</Link>
    </section>
  </main>;
}

