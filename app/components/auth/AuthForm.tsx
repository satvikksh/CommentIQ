"use client";

import Link from "next/link";
import { Eye, EyeOff } from "lucide-react";
import { useId, useState, useSyncExternalStore } from "react";
import { z } from "zod";
import { authClient } from "@/lib/auth/client";
import { passwordSchema, registrationSchema } from "@/lib/auth/validation";

type Mode = "login" | "register" | "forgot" | "reset";
const subscribeToHydration = () => () => {};
const titles: Record<Mode, string> = { login: "Log in", register: "Create your account", forgot: "Forgot your password?", reset: "Choose a new password" };
const descriptions: Record<Mode, string> = {
  login: "Open your workspace and pick up where you left off.",
  register: "Save analyses, bookmark comments, and build your audience research history.",
  forgot: "Enter the email address associated with your account.",
  reset: "Use at least 12 characters, including upper and lowercase letters and a number or symbol.",
};

function PasswordField({ label, name, isNew }: { label: string; name: string; isNew: boolean }) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label>
    <span className="password-field">
      <input id={id} name={name} type={visible ? "text" : "password"} autoComplete={isNew ? "new-password" : "current-password"} required maxLength={128} />
      <button type="button" className="button icon" onClick={() => setVisible(!visible)} aria-label={(visible ? "Hide " : "Show ") + label.toLowerCase()}>
        {visible ? <EyeOff size={17} /> : <Eye size={17} />}
      </button>
    </span>
  </div>;
}

export default function AuthForm({ mode, callback = "/dashboard", token, recoveryAvailable = true, registration = true }: {
  mode: Mode; callback?: string; token?: string; recoveryAvailable?: boolean; registration?: boolean;
}) {
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const signup = mode === "register";
  const login = mode === "login";
  const forgot = mode === "forgot";
  const reset = mode === "reset";
  const disabled = (forgot && !recoveryAvailable) || (reset && !token);
  const redirectQuery = "?callbackUrl=" + encodeURIComponent(callback);
  const submitLabel = signup ? "Create account" : login ? "Log in" : forgot ? "Request reset link" : "Update password";

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || disabled) return;
    const fields = new FormData(event.currentTarget);
    const email = String(fields.get("email") ?? "").trim().toLowerCase();
    const password = String(fields.get("password") ?? "");
    const confirmPassword = String(fields.get("confirmPassword") ?? "");
    setBusy(true);
    setError("");
    try {
      if (!reset && !z.email().safeParse(email).success) throw new Error("Enter a valid email address.");
      if (signup) {
        const valid = registrationSchema.safeParse({
          name: fields.get("name"), email, password, confirmPassword, termsAccepted: fields.has("termsAccepted"),
        });
        if (!valid.success) throw new Error(valid.error.issues[0].message);
        const response = await authClient.$fetch("/sign-up/email", {
          method: "POST", body: { ...valid.data, callbackURL: callback },
        });
        if (response.error) throw new Error(response.error.message ?? "Unable to create account.");
        setMessage("Account created. Opening your workspace…");
        window.location.assign(callback);
      } else if (login) {
        const response = await authClient.signIn.email({ email, password, rememberMe: fields.has("rememberMe"), callbackURL: callback });
        if (response.error) throw new Error(response.error.message ?? "Check your email and password.");
        window.location.assign(callback);
      } else if (forgot) {
        const response = await authClient.requestPasswordReset({ email, redirectTo: "/reset-password" });
        if (response.error) throw new Error(response.error.message ?? "Unable to request a password reset.");
        setMessage("If an account matches that email, you’ll receive a reset link.");
      } else if (reset) {
        const valid = passwordSchema.safeParse(password);
        if (!valid.success) throw new Error(valid.error.issues[0].message);
        if (password !== confirmPassword) throw new Error("Passwords do not match.");
        const response = await authClient.resetPassword({ token, newPassword: password });
        if (response.error) throw new Error(response.error.message ?? "The reset link is invalid or expired.");
        setMessage("Password updated. You can now log in with the new password.");
      }
    } catch (issue) { setError(issue instanceof Error ? issue.message : "Please try again."); }
    finally { setBusy(false); }
  }

  return <div className="stack">
    <div className="stack gap-2"><h1>{titles[mode]}</h1><p className="muted text-sm">{descriptions[mode]}</p></div>
    {disabled && <p className="notice danger" role="alert">{forgot ? "Password reset email is currently unavailable." : "This reset link is missing or expired."}</p>}
    {message && <p className="notice" role="status">{message}</p>}
    {!(reset && message) && !disabled && <form method="post" onSubmit={submit} className="stack">
      {signup && <label className="field">Full name<input name="name" autoComplete="name" minLength={2} maxLength={100} required /></label>}
      {!reset && <label className="field">Email address<input name="email" type="email" autoComplete="email" maxLength={254} required /></label>}
      {!forgot && <PasswordField label="Password" name="password" isNew={!login} />}
      {(signup || reset) && <PasswordField label="Confirm password" name="confirmPassword" isNew />}
      {signup && <><p className="meta-line">Use 12 or more characters with upper and lowercase letters and a number or symbol.</p>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="termsAccepted" required /><span>I accept the <Link className="text-link" href="/terms" target="_blank">terms of use</Link>.</span></label></>}
      {login && <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" name="rememberMe" defaultChecked /> Remember me</label>
        <Link className="text-link" href="/forgot-password">Forgot password?</Link>
      </div>}
      {error && <p role="alert" className="notice danger">{error}</p>}
      <button className="button primary" disabled={!hydrated || busy} type="submit">{busy ? "Please wait…" : submitLabel}</button>
    </form>}
    <p className="text-sm muted">
      {login ? registration && <>New to CommentIQ? <Link className="text-link" href={"/register" + redirectQuery}>Create an account</Link></> :
        signup ? <>Already have an account? <Link className="text-link" href={"/login" + redirectQuery}>Log in</Link></> :
        reset && disabled ? <Link className="text-link" href="/forgot-password">Request a new reset link</Link> :
        <Link className="text-link" href="/login">Back to log in</Link>}
    </p>
  </div>;
}
