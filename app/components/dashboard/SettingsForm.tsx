"use client";

import { useState } from "react";
import { defaultOptions, insightOptions } from "@/lib/analysis-contract";
import { setTheme, type Theme } from "@/components/layout/ThemeControl";

interface Settings {
  theme: Theme; notifications: boolean; emailNotifications: boolean;
  aiPreferences: Record<string, boolean>; format: string;
}

export default function SettingsForm({ initial }: { initial: Settings }) {
  const [settings, setSettings] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const { format, ...preferences } = settings;
      const response = await fetch("/api/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...preferences, exportPreferences: { format } }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error);
      setTheme(settings.theme);
      try { localStorage.removeItem("commentiq-analysis-preset"); } catch { /* Account settings still apply. */ }
      setMessage("Settings saved.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not save settings."); }
    finally { setBusy(false); }
  }

  return <form className="panel stack" onSubmit={save}>
    <h2>Appearance</h2>
    <label className="field max-w-xs">Color theme<select value={settings.theme} onChange={(event) => setSettings({ ...settings, theme: event.target.value as Theme })}>
      <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
    </select></label>
    <h2>Notifications</h2>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={settings.notifications} onChange={(event) => setSettings({ ...settings, notifications: event.target.checked })} /> Notify me in CommentIQ when a report is ready</label>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={settings.emailNotifications} onChange={(event) => setSettings({ ...settings, emailNotifications: event.target.checked })} /> Keep email notifications enabled when available</label>
    <h2>Default analysis options</h2>
    <div className="grid sm:grid-cols-2 gap-2">{Object.entries(insightOptions).filter(([key]) => !["sentiment", "categories"].includes(key)).map(([key, label]) =>
      <label className="flex items-center gap-2 text-sm" key={key}><input type="checkbox" checked={settings.aiPreferences[key] ?? defaultOptions.includes(key)}
        onChange={(event) => setSettings({ ...settings, aiPreferences: { ...settings.aiPreferences, [key]: event.target.checked } })} /> {label}</label>)}</div>
    <h2>Exports</h2>
    <label className="field max-w-xs">Preferred format<select value={settings.format} onChange={(event) => setSettings({ ...settings, format: event.target.value })}>
      <option value="csv">CSV</option><option value="json">JSON</option><option value="pdf">PDF</option>
    </select></label>
    <button className="button primary w-fit" type="submit" disabled={busy}>{busy ? "Saving…" : "Save settings"}</button>
    {message && <p className="meta-line" role="status">{message}</p>}
  </form>;
}
