import { setTimeout as wait } from "node:timers/promises";

const url = new URL("/api/analyze", process.env.ANALYSIS_WORKER_URL || process.env.BETTER_AUTH_URL);
const secret = process.env.ANALYSIS_WORKER_SECRET;
if (!secret) throw new Error("Set ANALYSIS_WORKER_SECRET to the same value as the application server.");
if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
  throw new Error("Use HTTPS for a remote analysis worker endpoint.");
}

const shutdown = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => shutdown.abort());

while (!shutdown.signal.aborted) {
  let delay = 1500;
  try {
    const response = await fetch(url, {
      method: "PATCH", redirect: "error", headers: { Authorization: "Bearer " + secret },
      signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(65_000)]),
    });
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      throw new Error("Worker authorization or endpoint configuration was rejected.");
    }
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      const retryAfter = Number(response.headers.get("Retry-After")) * 1000;
      delay = failure?.jobId ? 1500 : Math.max(5000, retryAfter || 0, failure?.retryInMs ?? 0);
      console.error("Worker request failed with HTTP " + response.status, failure?.code ?? "");
    } else {
      const { worked } = await response.json();
      if (worked) delay = 200;
    }
  } catch (error) {
    if (shutdown.signal.aborted) break;
    console.error(error instanceof Error ? error.message : "Worker request failed.");
    delay = 5000;
  }
  await wait(delay, undefined, { signal: shutdown.signal }).catch(() => {});
}
