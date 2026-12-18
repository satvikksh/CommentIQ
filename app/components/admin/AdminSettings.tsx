"use client";

import { useState } from "react";
import { categoryIcons, type Platform } from "@/lib/platform-contract";
import type { AdminSection } from "./navigation";
import { adminFetch, displayDate } from "./client";
import { Confirmation, Loading, PageButtons, Result, Table, useAdminData } from "./shared";

type Configuration = { version: number; settings: Platform };
type Item = Record<string, unknown>;
const sections: Partial<Record<AdminSection, (keyof Platform)[]>> = {
  tokens: ["tokens", "analysis"], recharge: ["packages", "pricing"], analyses: ["analysis"], categories: ["categories"],
  "ai-settings": ["ai"], "guest-settings": ["guest"], features: ["features"], website: ["website"], settings: ["maintenance"],
};
const titles: Partial<Record<keyof Platform, string>> = {
  tokens: "Token rules", pricing: "Pricing and checkout", packages: "Packages", analysis: "New analysis limits",
  ai: "Model and request settings", features: "Platform switches", categories: "Category definitions",
  guest: "Guest limits and report access", maintenance: "Maintenance page", website: "Website content",
};
const labels: Record<string, string> = {
  welcome: "Welcome tokens", welcomeExpiryDays: "Welcome tokens expire after (days, 0 for never)",
  legacyConversionRatio: "Approved legacy conversion ratio (0 until decided)", rolloverMonths: "Subscription rollover months",
  maxPromotion: "Maximum promotional tokens per user", paise: "Price per token (paise)", minTokens: "Minimum custom tokens",
  maxTokens: "Maximum custom tokens", minPaise: "Minimum amount (paise)", maxPaise: "Maximum amount (paise)",
  bonus: "Bonus tokens", discountPercent: "Discount (%)", discountFrom: "Apply custom discount from this quantity",
  paymentMethods: "Payment methods (cc, dc, upi, nb, app)", message: "Service message", attempts: "Free successful analyses",
  maxComments: "Maximum comments per guest analysis", resetDays: "Reset period (days, 0 for never)", categories: "Comment categories",
  summary: "AI summaries", sentiment: "Sentiment analysis", min: "Minimum comments", max: "Maximum comments",
  default: "Default comments", maxMinutes: "Maximum video duration (minutes, 0 for unlimited)", concurrent: "Maximum simultaneous analyses per user",
  daily: "Daily limit (0 for unlimited)", monthly: "Monthly limit (0 for unlimited)", timeoutMinutes: "Analysis deadline (minutes)",
  replies: "Allow replies", shorts: "Allow Shorts links", live: "Allow live and scheduled videos", primary: "Primary model ID",
  fallbacks: "Fallback model IDs (one per line)", paid: "Allow paid models", output: "Maximum output tokens", batch: "Comment batch size",
  adaptive: "Adaptive chunking", retries: "Retry attempts", timeoutSeconds: "Request timeout (seconds)", keywords: "Keyword extraction",
  topics: "Topic detection", insights: "Actionable insights", categorization: "Comment categorization", customRecharge: "Custom recharge",
  promotions: "Promotional offers and token grants", guest: "Guest analysis", pdf: "PDF reports", csv: "CSV export", excel: "Excel export",
  json: "JSON export", maintenance: "Full maintenance mode", registration: "User registration", history: "Analysis history",
  bookmarks: "Bookmarks", search: "Comment search", filtering: "Advanced filtering", cta: "Call-to-action text", email: "Support email",
  faq: "Frequently asked questions", links: "Social links", terms: "Terms and conditions", privacy: "Privacy policy", refund: "Refund policy",
  startsAt: "Starts at", endsAt: "Ends at", overridePaise: "Price override (paise, 0 to use token price)", id: "Stable ID",
  actionUrl: "Action URL", lowBalance: "Low-balance threshold", userIds: "Selected account IDs (one per line)",
};
const nameOf = (key: string) => labels[key] ?? key.replace(/^[a-z]/, (first) => first.toUpperCase()).replace(/([a-z])([A-Z])/g, "$1 $2");
const switches = new Set(["features", "maintenance", "ai"]);
const large = new Set(["description", "instruction", "message", "subtitle", "contact", "footer", "terms", "privacy", "refund", "answer"]);
const selectValues: Record<string, readonly string[]> = {
  color: ["neutral", "positive", "negative", "questions", "feedback", "spam"], icon: categoryIcons,
  kind: ["announcement", "maintenance", "promotion", "free-tokens", "feature", "service"], placement: ["all", "home", "workspace", "recharge"],
  audience: ["all", "guest", "registered", "selected", "low"],
};

export function AdminField({ name, value, set, fixed = false }: { name: string; value: unknown; set: (value: unknown) => void; fixed?: boolean }) {
  const label = nameOf(name);
  if (typeof value === "boolean") return <label className="admin-check">{label}<input type="checkbox" role="switch" checked={value} disabled={fixed}
    onChange={(event) => set(event.target.checked)} /></label>;
  if (name === "fallbacks" || name === "userIds") return <label className="field">{label}<textarea
    defaultValue={Array.isArray(value) ? value.join("\n") : ""} onChange={(event) => set(event.target.value.split(/[\n,]/).map((item) => item.trim()).filter(Boolean))} /></label>;
  if (Object.hasOwn(selectValues, name)) return <label className="field">{label}<select value={String(value)} onChange={(event) => set(event.target.value)}>
    {selectValues[name].map((option) => <option key={option}>{option}</option>)}</select></label>;
  if (typeof value === "number") return <label className="field">{label}<input type="number" min={0} step={name === "temperature" ? "0.05" : name.endsWith("Multiplier") || name === "usdToInr" ? "0.01" : 1}
    value={Number.isFinite(value) ? value : ""} onChange={(event) => set(event.target.valueAsNumber)} required /></label>;
  if (name === "startsAt" || name === "endsAt") {
    const raw = String(value ?? "");
    const local = raw ? new Date(Date.parse(raw) - new Date(raw).getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : "";
    return <label className="field">{label}<input type="datetime-local" value={local}
      onChange={(event) => set(event.target.value ? new Date(event.target.value).toISOString() : "")} /></label>;
  }
  if (large.has(name)) return <label className="field">{label}<textarea value={String(value ?? "")} onChange={(event) => set(event.target.value)} /></label>;
  return <label className="field">{label}<input type={name === "email" ? "email" : "text"} value={String(value ?? "")} readOnly={fixed}
    onChange={(event) => set(event.target.value)} required={["id", "name", "question", "label", "url", "title"].includes(name)}
    pattern={name === "id" ? "[a-z][a-z0-9_\\-]{1,39}" : undefined} /></label>;
}

function PlainFields({ fields, set, lockId = false }: { fields: Record<string, unknown>; set: (name: string, value: unknown) => void; lockId?: boolean }) {
  return <div className="admin-form-grid">{Object.entries(fields).map(([name, value]) => <AdminField key={name} name={name}
    value={value} set={(next) => set(name, next)} fixed={lockId && name === "id" || ["active", "archived"].includes(name) && ["other", "unclassified"].includes(String(fields.id))} />)}</div>;
}

const packageDraft = { id: "", name: "", description: "", quantity: 200, bonus: 0, overridePaise: 0, discountPercent: 0,
  order: 0, featured: false, active: true, promotional: false, archived: false, startsAt: "", endsAt: "" };
const categoryDraft = { id: "", name: "", description: "", instruction: "", color: "neutral", icon: "message", active: true, archived: false, order: 100 };

function ItemFields({ value, section, set, known }: { value: Item[]; section: "categories" | "packages"; set: (value: Item[]) => void; known: Set<string> }) {
  return <div className="stack">{value.map((item, index) => <details className="admin-details panel" key={index} open={known.has(String(item.id)) ? undefined : true}>
    <summary>{String(item.name || (section === "packages" ? "New package" : "New category"))} {item.active ? "" : "· Disabled"} {item.archived ? "· Archived" : ""}</summary>
    <PlainFields fields={item} lockId={known.has(String(item.id))} set={(key, next) => set(value.map((row, at) => at === index ? { ...row, [key]: next } : row))} />
    {!known.has(String(item.id)) && <button type="button" className="button mt-2" onClick={() => set(value.filter((_, position) => position !== index))}>Remove draft</button>}
  </details>)}
    <button type="button" className="button w-fit" onClick={() => set([...value, { ...(section === "packages" ? packageDraft : categoryDraft) }])}>
      {section === "packages" ? "Add package" : "Add category"}</button>
  </div>;
}

function SettingsForm({ section, configuration, saved }: { section: keyof Platform; configuration: Configuration; saved: () => void }) {
  const initial = configuration.settings[section];
  const [draft, setDraft] = useState<unknown>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const confirm = switches.has(section);
  const rows = section === "categories" || section === "packages";
  const grouped = draft as Record<string, unknown>;
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true); setError("");
    try {
      await adminFetch("settings", "PATCH", { section, value: draft, version: configuration.version,
        reason: form.get("reason"), confirmed: form.has("confirm"), password: form.get("password"), reset: form.get("reset") === "yes" });
      saved();
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  return <form className="panel stack" method="post" onSubmit={(event) => void submit(event)}>
    <h2>{titles[section]}</h2>
    {section === "ai" && <p className="meta-line">A blank primary model uses the configured server default. Paid models require explicit approval.</p>}
    {rows ? <ItemFields section={section} value={draft as Item[]} set={setDraft} known={new Set((initial as Item[]).map((item) => String(item.id)))} /> :
      <PlainFields fields={Object.fromEntries(Object.entries(grouped) .filter(([name]) => !["faq", "links"].includes(name)))} set={(name, value) => setDraft({ ...grouped, [name]: value })} />}
    {section === "website" && (["faq", "links"] as const).map((name) => {
      const entries = grouped[name] as Item[];
      return <section className="stack" key={name}><h3>{nameOf(name)}</h3>
        {entries.map((item, index) => <div className="panel stack" key={index}>
          <PlainFields fields={item} set={(key, value) => setDraft({ ...grouped, [name]: entries.map((row, at) => at === index ? { ...row, [key]: value } : row) })} />
          <button type="button" className="button w-fit" onClick={() => setDraft({ ...grouped, [name]: entries.filter((_, at) => at !== index) })}>Remove</button>
        </div>)}
        <button type="button" className="button w-fit" onClick={() => setDraft({ ...grouped, [name]: [...entries, name === "faq" ? { question: "", answer: "" } : { label: "", url: "" }] })}>
          {name === "faq" ? "Add question" : "Add link"}</button>
      </section>;
    })}
    <Confirmation password={confirm} />
    <label className="admin-check w-fit">Reset this section to defaults<input type="checkbox" name="reset" value="yes" /></label>
    <button type="submit" className="button primary w-fit" disabled={busy}>{busy ? "Saving…" : "Save settings"}</button>
    <Result error={error} />
  </form>;
}

function ModelTools() {
  const [models, setModels] = useState<{ id: string; name: string; provider: string; free: boolean; context: number; capabilities: string[] }[]>([]);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState("");
  const [feedback, setFeedback] = useState<{ message?: string; error?: string }>({});
  async function run(test: boolean) {
    setBusy(test ? "test" : "catalog"); setFeedback({});
    try {
      if (test) { await adminFetch("ai-settings/test", "POST", {}); setFeedback({ message: "The model returned the expected test response." }); }
      else setModels(await adminFetch("ai-settings/models"));
    } catch (error) { setFeedback({ error: (error as Error).message }); }
    finally { setBusy(""); }
  }
  const results = models.filter(({ id, name }) => (id + " " + name).toLowerCase().includes(filter.toLowerCase()));
  return <section className="panel stack"><h2>OpenRouter</h2>
    <div className="flex flex-wrap gap-2">
      <button type="button" className="button" disabled={!!busy} onClick={() => void run(false)}>{busy === "catalog" ? "Loading…" : "Load model catalog"}</button>
      <button type="button" className="button" disabled={!!busy} onClick={() => void run(true)}>{busy === "test" ? "Testing…" : "Test AI connection"}</button>
    </div>
    <Result {...feedback} />
    {!!models.length && <><label className="field">Filter models<input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} /></label>
      <Table columns={["Model", "Provider", "Pricing", "Context", "Capabilities"]} rows={results.slice(0, 50).map((row) => ({
        key: row.id, cells: [<span key={row.id}>{row.name}<br /><code>{row.id}</code></span>, row.provider,
          row.free ? "Free" : "Paid", row.context.toLocaleString("en-IN"), row.capabilities.join(", ") || "—"],
      }))} />
      {results.length > 50 && <p className="meta-line">Showing the first 50 matches. Use the filter to find a model.</p>}</>}
  </section>;
}

function SettingsHistory({ configuration, saved }: { configuration: Configuration; saved: () => void }) {
  const [page, setPage] = useState(1);
  const history = useAdminData<{ rows: { version: number; actor: string; reason: string; createdAt: string }[]; total: number; limit: number }>("settings/history?page=" + page);
  const [prior, setPrior] = useState<{ data: Platform; version: number }>();
  const [feedback, setFeedback] = useState<{ message?: string; error?: string }>({});
  const [busy, setBusy] = useState(false);
  async function view(version: number) {
    setFeedback({});
    try { setPrior(await adminFetch("settings/history/" + version)); }
    catch (error) { setFeedback({ error: (error as Error).message }); }
  }
  async function restore(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true); setFeedback({});
    try {
      await adminFetch("settings/restore", "POST", { restoreVersion: prior?.version, version: configuration.version,
        reason: fields.get("reason"), password: fields.get("password"), confirmed: fields.has("confirm") });
      setPrior(undefined); history.reload(); saved();
    } catch (error) { setFeedback({ error: (error as Error).message }); }
    finally { setBusy(false); }
  }
  return <section className="panel stack"><h2>Configuration history</h2>
    {history.data && <><Table columns={["Version", "Changed by", "Reason", "Changed", "Compare"]} rows={history.data.rows.map((row) => ({
      key: String(row.version), cells: [row.version, row.actor, row.reason, displayDate(row.createdAt),
        <button key={row.version} type="button" className="button" onClick={() => void view(row.version)}>Compare</button>],
    }))} /><PageButtons page={page} total={history.data.total} limit={history.data.limit} change={setPage} /></>}
    <Result error={history.error} /><Result {...feedback} />
    {prior && <div className="stack"><div className="admin-edit-grid"><div><h3>Version {prior.version}</h3><pre className="admin-pre">{JSON.stringify(prior.data, null, 2)}</pre></div>
      <div><h3>Current version {configuration.version}</h3><pre className="admin-pre">{JSON.stringify(configuration.settings, null, 2)}</pre></div></div>
      <form method="post" className="stack" onSubmit={(event) => void restore(event)}><Confirmation password />
        <button className="button primary w-fit" disabled={busy || prior.version === configuration.version}>{busy ? "Restoring…" : "Restore version"}</button></form></div>}
  </section>;
}

export default function AdminSettings({ section }: { section: AdminSection }) {
  const { data, error, reload } = useAdminData<Configuration>("settings");
  const [saved, setSaved] = useState(false);
  if (!sections[section]) return null;
  function onSaved() { setSaved(true); reload(); }
  return <div className="stack">
    <Result error={error} message={saved ? "Platform settings saved." : undefined} />
    {!data && !error && <Loading />}
    {data && <><p className="meta-line">Configuration version {data.version}</p>
      {sections[section].map((key) => <SettingsForm key={key + "-" + data.version} section={key} configuration={data} saved={onSaved} />)}
      {section === "settings" && <SettingsHistory configuration={data} saved={onSaved} />}</>}
    {section === "ai-settings" && <ModelTools />}
  </div>;
}

