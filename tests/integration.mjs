import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { hash } from "bcryptjs";
import { adminChecks } from "./admin.mjs";
import { hashPassword } from "better-auth/crypto";
import { billingChecks } from "./billing.mjs";
import { tokenizationChecks } from "./tokenization.mjs";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { PrismaClient } from "@prisma/client";
import { guestBrowserChecks, memberBrowserChecks, startBrowser } from "./browser.mjs";
import { classificationRequests, evidenceCoverage, failedId, mail, modelsUsed, partialId, processingId, recoveryClassificationInputs, repliesId, setProcessingHook, setRejectSummary, setRepairPartial, semanticComments, semanticId, startFixtures, summaries, youtubeId, youtubeRequests } from "./fixtures.mjs";

const database = process.env.COMMENTIQ_TEST_DATABASE_URL;
if (!database || !/^mongodb:\/\/127\.0\.0\.1:\d+\/commentiq_qa(?:_[a-z0-9]+)?(?:\?|$)/.test(database)) {
  throw new Error("COMMENTIQ_TEST_DATABASE_URL must point to a loopback replica set and the commentiq_qa database.");
}
const port = Number(process.env.COMMENTIQ_TEST_PORT ?? 32971);
const base = "http://127.0.0.1:" + port;
const fixture = "http://127.0.0.1:" + (port + 1);
const fixtureIp = "2001:db8:" + randomUUID().slice(0, 8).match(/.{4}/g).join(":") + "::5";
const prisma = new PrismaClient({ datasourceUrl: database });
const failpoints = process.env.COMMENTIQ_TEST_MONGO_FAULTS === "1" ?
  new PrismaClient({ datasourceUrl: database.replace(/\/commentiq_qa[^?]*/, "/admin") }) : null;
const adminId = randomBytes(12).toString("hex");
const validationJobs = { guest: randomUUID(), secondary: randomUUID(), paid: randomUUID(), cancel: randomUUID() };
const adminEmail = "qa-admin-" + randomUUID() + "@example.test";
const adminPasswordOnly = process.env.COMMENTIQ_TEST_ADMIN_PASSWORD_ONLY === "1";
const adminPassword = adminPasswordOnly ? " QA-admin-password-9123! " : "QA-admin-password-9123!";
await prisma.user.create({ data: {
  id: adminId, name: "Legacy QA administrator", email: adminEmail,
  accounts: { create: { providerId: "credential", accountId: adminId, password: await hashPassword(adminPassword) } },
} });
const server = await startFixtures(port + 1);
const env = {
  ...process.env, NODE_ENV: "production", DATABASE_URL: database, BETTER_AUTH_URL: base,
  BETTER_AUTH_SECRET: "qa-only-secret-do-not-deploy-54321", NEXT_TELEMETRY_DISABLED: "1",
  YOUTUBE_API_KEY: "fixture", YOUTUBE_API_BASE_URL: fixture + "/youtube/v3",
  OPENROUTER_API_KEY: "fixture", OPENROUTER_BASE_URL: fixture + "/openrouter/v1",
  OPENROUTER_MODEL: "qa/unlisted", OPENROUTER_FALLBACK_MODELS: "qa/free,qa/free,qa/fallback,qa/paid",
  OPENROUTER_ALLOW_PAID: "false", PASSWORD_RESET_WEBHOOK_URL: fixture + "/mail",
  ANALYSIS_WORKER_SECRET: "qa-worker-token", TRUSTED_IP_HEADER: "x-qa-peer-ip",
  ...(failpoints && { ANALYSIS_TRANSACTION_TIMEOUT_MS: "6000" }),
  CASHFREE_APP_ID: "fixture-cashfree-app", CASHFREE_SECRET_KEY: "fixture-cashfree-secret", CASHFREE_ENV: "sandbox",
  CASHFREE_API_VERSION: "2026-01-01", CASHFREE_WEBHOOK_URL: "https://payments.example.test/api/payments/webhook",
  NEXT_PUBLIC_APP_URL: base, ADMIN_EMAIL: " " + adminEmail.toUpperCase() + " ",
  ADMIN_PASSWORD: adminPasswordOnly ? adminPassword : "",
  ADMIN_PASSWORD_HASH: adminPasswordOnly ? "" : "bcrypt-base64:" + Buffer.from(await hash(adminPassword, 8)).toString("base64"),
  ADMIN_SESSION_SECRET: randomBytes(32).toString("hex"), COMMENTIQ_CASHFREE_FIXTURE: fixture,
  COMMENTIQ_TEST_VALIDATION_JOBS: JSON.stringify({
    [validationJobs.guest]: { stage: "video" },
    [validationJobs.secondary]: { stage: "video", failPause: true },
    [validationJobs.paid]: { stage: "saving" },
    [validationJobs.cancel]: { stage: "video" },
  }),
  NODE_OPTIONS: ["cashfree-fetch", "prisma-validation-fault"].map((name) => "--import=" + new URL("./" + name + ".mjs", import.meta.url).href).join(" "),
};
const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
  env, stdio: ["ignore", "inherit", "pipe"],
});
let appErrors = "";
app.stderr.on("data", (chunk) => {
  appErrors += chunk;
  process.stderr.write(chunk);
});

class Client {
  cookies = new Map();
  async request(path, { method = "GET", body, key, follow = false, headers = {} } = {}) {
    const cookie = [...this.cookies].map(([name, value]) => name + "=" + value).join("; ");
    const response = await fetch(new URL(path, base), {
      method, redirect: follow ? "follow" : "manual",
      headers: { Cookie: cookie, Origin: base, "x-qa-peer-ip": fixtureIp, ...(body ? { "Content-Type": "application/json" } : {}), ...(key ? { "Idempotency-Key": key } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(45_000),
    }).catch((error) => { throw new Error(method + " " + path + " failed before receiving a response.", { cause: error }); });
    for (const header of response.headers.getSetCookie()) {
      const [pair] = header.split(";");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    return response;
  }
  async json(path, options) {
    const response = await this.request(path, options);
    return { ...(await response.json()), status: response.status };
  }
  start(videoId, maxResults, key = randomUUID(), includeReplies = false) {
    return this.json("/api/analyze", { key, method: "POST", body: { url: videoId, maxResults, includeReplies, options: ["language", "questions"] } });
  }
  usage() { return this.json("/api/analyze"); }
}

async function finish(client, id, worker = false) {
  const path = "/api/analyze?jobId=" + id;
  for (let tick = 0; tick < 300; tick++) {
    if (worker) {
      const response = await client.json("/api/analyze", { method: "PATCH", headers: { Authorization: "Bearer qa-worker-token" } });
      assert.ok([200, 202].includes(response.status), JSON.stringify(response));
    }
    const result = await client.json(path, { method: worker ? "GET" : "PATCH" });
    assert.equal(result.status, result.job?.finishedAt ? 200 : 202, JSON.stringify(result));
    if (result.job.finishedAt) return result.job;
    if (result.job.retryInMs > 0) await wait(result.job.retryInMs + 15);
  }
  throw new Error("Analysis did not finish.");
}

async function validationPause(client, id, stage, maxResults = 10) {
  assert.equal((await client.start(processingId, maxResults, id)).status, 202);
  const path = "/api/analyze?jobId=" + id;
  for (let tick = 0; tick < 20; tick++) {
    const update = await client.json(path, { method: "PATCH" });
    if (update.status === 500) {
      assert.equal(update.code, "PRISMA_VALIDATION_ERROR", JSON.stringify(update));
      assert.equal(update.stage, stage);
      assert.equal(update.jobId, id);
      assert.equal(update.retryable, false);
      return update;
    }
    assert.equal(update.status, 202, JSON.stringify(update));
    assert.ok(!update.job.retryInMs, JSON.stringify(update));
  }
  throw new Error("Prisma fault was not reached.");
}

async function pausedProgress(client, id) {
  const path = "/api/analyze?jobId=" + id;
  const status = await client.json(path);
  assert.equal(status.status, 200);
  assert.equal(status.job.status, "FAILED");
  assert.equal(status.job.resumeAvailable, true);
  assert.equal((await client.json(path, { method: "PATCH" })).job.resumeAvailable, true);
  assert.equal((await prisma.analysisJob.findUniqueOrThrow({ where: { id } })).lease, null);
  return status.job;
}

async function processingChecks() {
  const client = new Client();
  const before = await client.usage();
  const { job } = await client.start(processingId, 10);
  const path = "/api/analyze?jobId=" + job.id;
  const patch = () => client.json(path, { method: "PATCH" });
  assert.equal((await client.json(path)).job.status, "PENDING");
  let current = job;
  for (let stage = 0; stage < 10 && current.stage !== "analyzing"; stage++) current = (await patch()).job;
  assert.equal(current.stage, "analyzing");
  const stored = await prisma.analysisJob.findUniqueOrThrow({ where: { id: job.id } });
  await prisma.analysisJob.update({
    where: { id: job.id }, data: { configuration: { ...stored.configuration, ai: { ...stored.configuration.ai, timeoutSeconds: 3, retries: 5 } } },
  });
  const unlockRetry = () => prisma.analysisJob.update({ where: { id: job.id }, data: { nextRunAt: new Date(0) } });
  try {
    setProcessingHook((_, model, res) => {
      assert.equal(model, "qa/free");
      res.setHeader("Retry-After", "2");
      return { status: 503 };
    });
    const unavailable = await patch();
    assert.equal(unavailable.status, 202);
    assert.equal(unavailable.job.status, "RETRYING");
    assert.equal(unavailable.job.retryIssue.httpStatus, 503);
    assert.ok(unavailable.job.retryInMs >= 1800);
    assert.equal((await patch()).job.retryAttempts, 1);
    await unlockRetry();

    setProcessingHook((_, model, res) => {
      assert.equal(model, "qa/fallback");
      res.setHeader("X-RateLimit-Reset", String(Date.now() + 4000));
      return { status: 429 };
    });
    const limited = await patch();
    assert.equal(limited.job.retryIssue.code, "AI_RATE_LIMITED");
    assert.ok(limited.job.retryInMs >= 3800);
    await unlockRetry();

    setProcessingHook(async (_, __, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write('{"choices":');
      await new Promise((resolve) => res.once("close", resolve));
    });
    const timeout = await patch();
    assert.equal(timeout.job.retryIssue.code, "AI_TIMEOUT");
    assert.equal(timeout.job.retryIssue.httpStatus, 504);
    assert.equal(timeout.job.classified, 0);
    await unlockRetry();

    const delayUpdate = (ms) => failpoints.$runCommandRaw({
      configureFailPoint: "failCommand", mode: { times: 1 },
      data: { failCommands: ["update"], blockConnection: true, blockTimeMS: ms },
    });
    if (failpoints) {
      setProcessingHook(() => delayUpdate(6500).then(() => undefined));
      const response = await client.request(path, { method: "PATCH" });
      const failure = await response.json();
      assert.equal(response.status, 503, JSON.stringify(failure));
      assert.equal(failure.code, "DATABASE_TRANSACTION_TIMEOUT");
      assert.equal(failure.stage, "analyzing");
      assert.equal(failure.jobId, job.id);
      assert.ok(failure.retryable && Number(response.headers.get("Retry-After")) >= 1);
      const checkpoint = await client.json(path);
      assert.equal(checkpoint.job.classified, 0);
      assert.equal(checkpoint.job.batch, 1);
      assert.equal(checkpoint.job.retryIssue.code, "DATABASE_TRANSACTION_TIMEOUT");
      assert.equal(await prisma.comment.count({ where: { analysisId: current.analysisId, classificationStatus: "completed" } }), 0);
      await unlockRetry();
    }

    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let calls = 0;
    setProcessingHook(async () => {
      calls++;
      entered.resolve();
      await release.promise;
      if (failpoints) await delayUpdate(5250);
    });
    const advancing = patch();
    try {
      await Promise.race([entered.promise, advancing.then(() => { throw new Error("PATCH finished before requesting classification."); })]);
      const duplicate = await patch();
      assert.equal(duplicate.status, 202);
      assert.equal(duplicate.job.classified, 0);
      assert.ok(duplicate.job.retryInMs > 60_000);
      assert.equal(calls, 1);
    } finally {
      release.resolve();
    }
    const checkpoint = await advancing;
    assert.equal(checkpoint.status, 202, JSON.stringify(checkpoint));
    assert.ok(checkpoint.job.classified > 0 && checkpoint.job.lastProcessedAt);
    assert.equal(checkpoint.job.retryIssue, null);
    assert.equal(await prisma.comment.count({ where: { analysisId: current.analysisId, classificationStatus: "completed" } }), checkpoint.job.classified);

    // Simulate an invocation dying after lease acquisition, then reload with the same guest session.
    await prisma.analysisJob.update({ where: { id: job.id }, data: { lease: randomUUID(), nextRunAt: new Date(Date.now() + 60_000) } });
    assert.equal((await patch()).job.classified, checkpoint.job.classified);
    assert.equal(calls, 1);
    await unlockRetry();
    setProcessingHook(undefined);
    const reloaded = new Client();
    reloaded.cookies = new Map(client.cookies);
    const completed = await finish(reloaded, job.id);
    assert.equal(completed.status, "COMPLETED");
    assert.equal(completed.classified, 10);
    const rows = await prisma.comment.findMany({ where: { analysisId: completed.analysisId }, orderBy: { position: "asc" } });
    assert.equal(new Set(rows.map(({ youtubeId }) => youtubeId)).size, 10);
    assert.equal(rows[0].publishedAt, null);
    assert.equal(rows[0].likeCount, 0);
    assert.equal((await client.usage()).remaining, before.remaining - 1);
    assert.equal((await patch()).status, 200);
    assert.equal((await client.usage()).remaining, before.remaining - 1);

    const abandoned = (await client.start(processingId, 10)).job;
    const abandonedPath = "/api/analyze?jobId=" + abandoned.id;
    let pending = abandoned;
    for (let stage = 0; stage < 10 && pending.stage !== "analyzing"; stage++) {
      pending = (await client.json(abandonedPath, { method: "PATCH" })).job;
    }
    assert.equal(pending.fetched, 10);
    pending = (await client.json(abandonedPath, { method: "PATCH" })).job;
    assert.ok(pending.classified > 0);
    await prisma.analysisJob.update({ where: { id: abandoned.id }, data: { deadlineAt: new Date(0) } });
    const expired = await client.json(abandonedPath, { method: "PATCH" });
    assert.equal(expired.job.status, "PARTIALLY_COMPLETED");
    const report = await client.json("/api/history/" + expired.job.analysisId);
    assert.equal(report.data.comments.length, 10);
    assert.equal(report.data.classifiedCount, pending.classified);
    assert.equal((await client.usage()).remaining, before.remaining - 1);
    assert.equal((await client.usage()).reserved, 0);
    console.log("Analysis processing checks passed: provider 503, quota reset, upstream body timeout, exclusive and expired leases, expired job report recovery" +
      (failpoints ? ", database timeout rollback and slow checkpoint recovery." : "."));
  } finally {
    setProcessingHook(undefined);
  }
}

const guest = new Client();
const visitor = new Client();
const validationGuest = new Client();
const password = "QA-password-9123!";
const nextPassword = "QA-new-password-9123!";
const email = "qa-" + randomUUID() + "@example.test";
const account = { name: "QA CommentIQ", email, password, confirmPassword: password, termsAccepted: true };
const guestJobs = [];
let browser;

try {
  for (let i = 0; i < 100; i++) {
    if (await fetch(base).then((response) => response.ok).catch(() => false)) break;
    if (i === 99) throw new Error("Next production server did not start.");
    await wait(100);
  }

  assert.equal((await visitor.request("/dashboard?foo=bar")).status, 307);
  assert.equal((await guest.usage()).remaining, 5);
  assert.equal((await guest.start("http://example.com/looks-like-youtube", 10)).status, 400);
  await validationGuest.usage();
  assert.equal((await validationPause(validationGuest, validationJobs.guest, "validating")).resumeAvailable, true);
  assert.equal((await pausedProgress(validationGuest, validationJobs.guest)).fetched, 0);
  assert.equal((await validationGuest.usage()).remaining, 5);
  const unownedResume = "/api/analyze?jobId=" + validationJobs.guest + "&resume=true";
  assert.equal((await guest.json(unownedResume, { method: "PATCH" })).status, 404);

  assert.equal((await validationPause(validationGuest, validationJobs.secondary, "validating")).resumeAvailable, false);
  const secondaryPath = "/api/analyze?jobId=" + validationJobs.secondary;
  assert.equal((await validationGuest.json(secondaryPath)).status, 202);
  const secondary = await prisma.analysisJob.findUniqueOrThrow({ where: { id: validationJobs.secondary } });
  assert.ok(secondary.lease);
  assert.equal(secondary.stage, "validating");
  assert.equal((await validationGuest.json(secondaryPath, { method: "DELETE" })).job.status, "CANCELLED");
  assert.equal((await validationGuest.usage()).reserved, 1);

  await processingChecks();
  const failed = await guest.start(failedId, 10);
  assert.equal((await finish(guest, failed.job.id)).stage, "failed");
  assert.equal((await guest.usage()).remaining, 5);

  const slots = await Promise.all([10, 100, 500, 1000, 8, 50].map((limit, index) => ({
    limit, key: randomUUID(), video: index === 4 ? repliesId : youtubeId, replies: index === 4,
  })).map(async (item) => ({ ...item, response: await guest.start(item.video, item.limit, item.key, item.replies) })));
  const accepted = slots.filter(({ response }) => response.status === 202);
  const rejected = slots.find(({ response }) => response.status !== 202);
  assert.equal(accepted.length, 5, JSON.stringify(slots));
  assert.equal(rejected.response.code, "ATTEMPTS_RESERVED");
  // Replaying the same payload must reuse an existing reservation.
  const duplicate = await guest.start(accepted[0].video, accepted[0].limit, accepted[0].key, accepted[0].replies);
  assert.equal(duplicate.job.id, accepted[0].response.job.id);
  assert.equal((await guest.usage()).reserved, 5);

  for (const item of accepted) {
    const report = await finish(guest, item.response.job.id, guestJobs.length === 4);
    guestJobs.push({ ...item, report });
    assert.equal(report.stage, "completed");
    assert.equal(report.fetched, item.limit);
    assert.equal(report.fetched, report.classified);
    assert.equal((await guest.usage()).remaining, 5 - guestJobs.length);
  }
  assert.equal((await guest.start(youtubeId, 10)).code, "ANONYMOUS_LIMIT_REACHED");
  assert.ok(classificationRequests > 5);
  const comprehensive = summaries.find(({ fetched }) => fetched === 1000);
  if (comprehensive) {
    assert.equal(comprehensive.evidenceCount, 1000);
    assert.equal(comprehensive.evidence.reduce((total, batch) => total + batch.count, 0), 1000);
    assert.ok(evidenceCoverage.has("What about automation? 999"));
  }
  assert.deepEqual([...modelsUsed].sort(), ["qa/fallback", "qa/free"]);

  const large = guestJobs.find(({ limit }) => limit >= 100);
  const largePath = "/api/history/" + large.report.analysisId;
  const firstPage = await guest.json(largePath + "?sort=newest&limit=10");
  const nextPage = await guest.json(largePath + "?sort=newest&limit=10&page=2");
  assert.equal(firstPage.meta.total, large.limit);
  assert.equal(firstPage.data.categories.reduce((sum, item) => sum + item.count, 0), large.limit);
  assert.notEqual(firstPage.data.comments[0].id, nextPage.data.comments[0].id);
  assert.equal(new Set([...firstPage.data.comments, ...nextPage.data.comments].map(({ youtubeId }) => youtubeId)).size, 20);
  const questions = await guest.json(largePath + "?category=questions&sentiment=Negative&sort=oldest");
  assert.equal(questions.meta.total, large.limit - 1);

  const id = guestJobs[0].report.analysisId;
  const details = "/api/history/" + id;
  const result = await guest.json(details + "?category=requests&sentiment=Positive&search=Fórmula");
  assert.equal(result.meta.total, 1);
  const [comment] = result.data.comments;
  assert.equal(comment.text, "  =Café 👋, 東京\nنسخة أصلية");
  assert.equal(comment.category, "requests");
  assert.equal(comment.sentiment, "Positive");
  assert.equal(result.data.video.comments, 1423);
  assert.equal(result.data.video.views, 2147484647);
  const content = await guest.request("/api/export/csv?analysisId=" + id + "&category=requests");
  assert.equal(content.status, 200);
  assert.match(await content.text(), /"'  =Café 👋, 東京/);
  const json = await guest.json("/api/export/json?analysisId=" + id + "&category=requests");
  assert.equal(json.exportedCommentCount, 1);
  assert.equal(json.comments[0].text, comment.text);
  const pdf = await guest.request("/api/export/pdf?analysisId=" + id);
  assert.equal(pdf.status, 200);
  assert.equal((await pdf.text()).slice(0, 5), "%PDF-");
  assert.equal((await visitor.json(details)).status, 404);
  assert.equal((await visitor.json("/api/analyze?jobId=" + guestJobs[0].report.id)).status, 404);
  assert.equal((await guest.usage()).remaining, 0);

  if (process.env.COMMENTIQ_TEST_CHROME) {
    browser = await startBrowser(base, process.env.COMMENTIQ_TEST_CHROME);
    await browser.cdp("Network.setExtraHTTPHeaders", { headers: { "x-qa-peer-ip": fixtureIp } });
    await guestBrowserChecks(browser, guest.cookies, id);

    const browserGuest = new Client();
    await browserGuest.usage();
    const { job } = await browserGuest.start(processingId, 10);
    await browser.setCookies(browserGuest.cookies);
    const progressPath = "/processing?jobId=" + job.id;
    let calls = 0;
    setProcessingHook((_, __, res) => {
      if (++calls !== 1) return;
      res.setHeader("Retry-After", "3");
      return { status: 503 };
    });
    try {
      await browser.navigate(progressPath, "Analysis progress");
      await browser.text("Your analysis will retry automatically.");
      await browser.navigate(progressPath + "&reload=1", "Your analysis will retry automatically.");
      assert.equal(calls, 1, "refresh must respect the persisted provider retry time");
      await browser.text("View results");
      await browser.text("10 classified");
      assert.equal((await browserGuest.json("/api/analyze?jobId=" + job.id)).job.status, "COMPLETED");
      console.log("Chrome analysis retry and refresh checks passed.");
    } finally {
      setProcessingHook(undefined);
    }
    await browser.setCookies(validationGuest.cookies);
    await browser.navigate("/processing?jobId=" + validationJobs.guest, "Analysis paused");
    await browser.click('section.panel button.primary');
    await browser.text("View results");
    await browser.text("10 classified");
  } else {
    assert.equal((await validationGuest.json(unownedResume, { method: "PATCH" })).job.stage, "video");
    assert.equal((await finish(validationGuest, validationJobs.guest)).classified, 10);
  }
  assert.equal((await validationGuest.usage()).remaining, 4);

  const freshGuest = new Client();
  await freshGuest.usage();
  const partial = await freshGuest.start(partialId, 10);
  const incomplete = await finish(freshGuest, partial.job.id);
  assert.equal(incomplete.stage, "partial");
  assert.equal(incomplete.classified, 9);
  const unknown = await freshGuest.json("/api/history/" + incomplete.analysisId + "?category=unclassified");
  assert.equal(unknown.meta.total, 1);
  assert.equal(unknown.data.status, "incomplete");
  assert.equal((await freshGuest.usage()).remaining, 5);

  const retryReport = (client, analysisId, mode) => client.json("/api/analyze/recovery", { method: "POST", body: { analysisId, mode } });
  const pageReads = youtubeRequests.get(partialId);
  assert.equal((await retryReport(visitor, incomplete.analysisId, "classification")).status, 401);
  setRepairPartial(true);
  setRejectSummary(true);
  const recoveries = await Promise.all([
    retryReport(freshGuest, incomplete.analysisId, "classification"), retryReport(freshGuest, incomplete.analysisId, "classification"),
  ]);
  assert.ok(recoveries.every(({ status }) => status === 202), JSON.stringify(recoveries));
  assert.equal(recoveries[0].job.id, recoveries[1].job.id);
  const repaired = await finish(freshGuest, recoveries[0].job.id);
  setRepairPartial(false);
  assert.equal(repaired.analysisId, incomplete.analysisId);
  assert.equal(repaired.classified, 10);
  assert.deepEqual(recoveryClassificationInputs, [partialId + "_0"]);
  assert.equal(youtubeRequests.get(partialId), pageReads);
  const recoveredReport = await freshGuest.json("/api/history/" + repaired.analysisId);
  assert.equal(recoveredReport.data.summary, null);
  assert.match(recoveredReport.data.aiMetadata.summaryIssue, /no final answer/);
  assert.equal(recoveredReport.data.categories.reduce((sum, item) => sum + item.count, 0), 10);
  assert.equal((await freshGuest.usage()).remaining, 5);
  setRejectSummary(false);
  const summaryRetry = await retryReport(freshGuest, repaired.analysisId, "summary");
  assert.equal(summaryRetry.status, 202, JSON.stringify(summaryRetry));
  await finish(freshGuest, summaryRetry.job.id);
  const afterSummary = await freshGuest.json("/api/history/" + repaired.analysisId);
  assert.match(afterSummary.data.summary, /automation/);
  assert.equal(afterSummary.data.aiMetadata.summaryEvidenceCount, 10);
  assert.equal(youtubeRequests.get(partialId), pageReads);
  assert.equal((await freshGuest.usage()).remaining, 5);
  assert.equal((await retryReport(freshGuest, repaired.analysisId, "classification")).status, 409);

  const register = (client, body) => client.json("/api/auth/sign-up/email", { method: "POST", body });
  assert.equal((await register(visitor, { ...account, email: "broken-email" })).status, 400);
  assert.equal((await register(visitor, { ...account, confirmPassword: "mismatch" })).status, 400);
  assert.equal((await register(visitor, { ...account, termsAccepted: false })).status, 400);
  const signup = await register(guest, account);
  assert.equal(signup.status, 200, JSON.stringify(signup));
  assert.ok((await register(visitor, account)).status >= 400, "duplicate email should be rejected");
  assert.equal((await guest.usage()).remaining, null);
  assert.equal((await guest.json("/api/history")).meta.total, 5);
  assert.equal((await visitor.json(details)).status, 404);
  assert.equal((await guest.request("/login")).status, 307);
  assert.equal((await guest.request("/dashboard")).status, 200);

  const initialWallet = (await guest.usage()).wallet;
  let classifiedRequests = 0;
  setProcessingHook(() => { classifiedRequests++; });
  try {
    assert.equal((await validationPause(guest, validationJobs.paid, "summary")).resumeAvailable, true);
    const paused = await pausedProgress(guest, validationJobs.paid);
    assert.equal(paused.classified, 10);
    const callsBeforeResume = classifiedRequests;
    const walletDuringPause = (await guest.usage()).wallet;
    assert.equal(walletDuringPause.reservedBalance, initialWallet.reservedBalance + 1);
    assert.equal(walletDuringPause.totalConsumedTokens, initialWallet.totalConsumedTokens);
    const resume = "/api/analyze?jobId=" + validationJobs.paid + "&resume=true";
    const requests = await Promise.all([guest.json(resume, { method: "PATCH" }), guest.json(resume, { method: "PATCH" })]);
    assert.ok(requests.every(({ status }) => [200, 202].includes(status)), JSON.stringify(requests));
    const completed = await finish(guest, validationJobs.paid);
    assert.equal(completed.classified, 10);
    assert.equal(classifiedRequests, callsBeforeResume);
    const saved = await guest.json("/api/history/" + paused.analysisId);
    assert.equal(saved.data.aiMetadata.summaryEvidenceCount, 10);
    assert.equal(saved.data.comments.length, 10);
    assert.match(saved.data.summary, /automation/);
    assert.equal((await guest.usage()).wallet.totalConsumedTokens, initialWallet.totalConsumedTokens + 1);

    assert.equal((await validationPause(guest, validationJobs.cancel, "validating", 11)).resumeAvailable, true);
    assert.equal((await guest.json("/api/analyze?jobId=" + validationJobs.cancel, { method: "DELETE" })).job.status, "CANCELLED");
    const settled = (await guest.usage()).wallet;
    assert.equal(settled.availableBalance, initialWallet.availableBalance - 1);
    assert.equal(settled.reservedBalance, initialWallet.reservedBalance);
    assert.equal(settled.totalConsumedTokens, initialWallet.totalConsumedTokens + 1);
    console.log("Prisma validation checks passed: paused jobs, owner-only resume, saved classifications, and token release and settlement.");
  } finally {
    setProcessingHook(undefined);
  }

  if (rejected) {
    const additional = await guest.start(rejected.video, rejected.limit, randomUUID(), rejected.replies);
    const completed = await finish(guest, additional.job.id);
    assert.equal(completed.classified, rejected.limit);
    if (rejected.replies) guestJobs.push({ ...rejected, report: completed });
  }
  const withReplies = guestJobs.find(({ replies }) => replies);
  assert.ok(withReplies);
  assert.equal((await guest.json("/api/history/" + withReplies.report.analysisId)).data.comments.filter(({ parentId }) => parentId).length, 3);

  const semanticJob = await guest.start(semanticId, 10);
  assert.equal(semanticJob.status, 202, JSON.stringify(semanticJob));
  const semantic = await finish(guest, semanticJob.job.id);
  assert.equal(semantic.classified, 10);
  const semanticReport = await guest.json("/api/history/" + semantic.analysisId);
  for (const [text, category, sentiment] of semanticComments) {
    const actual = semanticReport.data.comments.find((comment) => comment.text === text);
    assert.deepEqual([actual?.category, actual?.sentiment], [category, sentiment]);
  }
  const retained = await prisma.analysis.findUniqueOrThrow({ where: { id: semantic.analysisId }, select: { aiMetadata: true } });
  assert.deepEqual(retained.aiMetadata.statistics, { positive: 3, negative: 4, neutral: 3 });
  const thousand = summaries.find((entry) => entry.fetched === 1000);
  assert.equal(thousand.evidenceCount, 1000);
  assert.equal(thousand.evidence.reduce((total, batch) => total + batch.count, 0), 1000);

  const bookmark = await guest.json("/api/bookmark", { method: "POST", body: { analysisId: id, commentId: comment.id, bookmarked: true } });
  assert.equal(bookmark.data.bookmarked, true);
  assert.equal((await guest.request("/bookmarks?search=" + encodeURIComponent("Fórmula"))).status, 200);
  assert.equal((await guest.json(details + "?category=requests")).data.comments[0].bookmarked, true);
  const saved = await guest.json("/api/report/share", { method: "POST", body: { analysisId: id } });
  assert.equal((await guest.request(saved.data.shareUrl)).status, 307);
  assert.equal((await guest.request("/reports")).status, 200);
  const legacyVideo = await prisma.video.findUniqueOrThrow({ where: { youtubeId } });
  const legacy = await prisma.analysis.create({ data: {
    userId: signup.user.id, videoId: legacyVideo.id, title: "Legacy analysis", totalComments: 1, summary: "Older report",
  } });
  await prisma.comment.create({ data: {
    analysisId: legacy.id, videoId: legacyVideo.id, author: "Legacy viewer", text: "Still readable", sentiment: "Neutral",
  } });
  const legacyComments = await guest.json("/api/history/" + legacy.id + "?category=unclassified");
  assert.equal(legacyComments.meta.total, 1);
  assert.equal((await guest.request("/results?analysisId=" + legacy.id)).status, 200);

  const dashboard = await guest.json("/api/dashboard");
  assert.equal(dashboard.data.stats.bookmarks, 1);
  assert.ok(dashboard.data.sentimentCounts.Negative > 0);
  assert.equal((await guest.json("/api/settings", { method: "PUT", body: { aiPreferences: { language: true }, theme: "light" } })).status, 200);
  assert.equal((await guest.json("/api/profile", { method: "PUT", body: { name: "Updated QA" } })).data.name, "Updated QA");

  if (browser) await memberBrowserChecks(browser, email, password);

  const auth = (client, path, body) => client.json("/api/auth/" + path, { method: "POST", body: body ?? {} });
  assert.equal((await auth(visitor, "sign-in/email", { email, password: "incorrect" })).status, 401);
  const logged = await auth(visitor, "sign-in/email", { email, password, rememberMe: true });
  assert.equal(logged.status, 200);
  assert.equal((await visitor.request("/settings")).status, 200);
  const formerGuest = new Client();
  formerGuest.cookies = new Map(freshGuest.cookies);
  assert.equal((await auth(freshGuest, "sign-in/email", { email, password, rememberMe: true })).status, 200);
  assert.equal((await freshGuest.json("/api/history/" + incomplete.analysisId)).status, 200);
  assert.equal((await formerGuest.json("/api/history/" + incomplete.analysisId)).status, 404);
  assert.equal((await auth(visitor, "sign-out")).status, 200);
  assert.equal((await visitor.request("/profile")).status, 307);
  assert.equal((await auth(visitor, "request-password-reset", { email, redirectTo: "/reset-password" })).status, 200);
  assert.equal(mail.length, 1);
  const resetRedirect = await visitor.request(mail[0].resetUrl);
  const token = new URL(resetRedirect.headers.get("location"), base).searchParams.get("token");
  assert.ok(token);
  const resets = await Promise.all([
    auth(visitor, "reset-password", { token, newPassword: nextPassword }),
    auth(visitor, "reset-password", { token, newPassword: nextPassword }),
  ]);
  assert.deepEqual(resets.map((response) => response.status).sort(), [200, 400], JSON.stringify(resets));
  assert.equal((await guest.request("/dashboard")).status, 307);
  assert.equal((await guest.usage()).remaining, 0, "signing out must not restore the same guest's quota");
  assert.equal((await guest.json(details)).status, 404);
  assert.equal((await freshGuest.request("/dashboard")).status, 307);
  assert.equal((await auth(visitor, "sign-in/email", { email, password: nextPassword })).status, 200);
  assert.equal((await visitor.json(details, { method: "DELETE" })).status, 200);
  assert.equal((await visitor.json(details)).status, 404);
  assert.equal((await prisma.commentBookmark.count({ where: { analysisId: id } })), 0);
  assert.equal((await prisma.comment.count({ where: { analysisId: id } })), 0);
  assert.equal(await prisma.comment.findUnique({ where: { id: comment.id } }), null);
  await billingChecks({ Client, prisma, finish, base, adminId, adminEmail, adminPassword, browser });
  await tokenizationChecks({ Client, prisma, finish, base, adminId, adminEmail, adminPassword, browser });
  await adminChecks({ Client, prisma, finish, base, adminEmail, adminPassword, browser });
  const validationLog = appErrors.split("\n").find((line) => line.includes("Prisma validation failed") && line.includes(validationJobs.guest));
  assert.ok(validationLog?.includes("qaCheckpointArgument") && validationLog.includes("updateMany") && validationLog.includes("clientVersion"),
    validationLog ?? "missing Prisma validation log");
  assert.match(validationLog, /"field":"qaCheckpointArgument"/);
  assert.match(validationLog, /"stack":"PrismaClientValidationError.*\\n\s*at /);
  assert.match(appErrors, /could not persist paused job.+qaPauseArgument/);
  assert.doesNotMatch(appErrors, /private-qa-query-value/);
  console.log("Integration passed: auth, reset reuse, guest quota and claim, recoverable provider errors and summaries, 10/50/100/500/1000 comments, replies, data fidelity, filters, exports, ownership, bookmarks, settings and deletion.");
} finally {
  await browser?.stop();
  app.kill();
  server.closeAllConnections();
  server.close();
  await failpoints?.$disconnect();
  await prisma.$disconnect();
}
