import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { hash } from "bcryptjs";
import { adminChecks } from "./admin.mjs";
import { hashPassword } from "better-auth/crypto";
import { billingChecks } from "./billing.mjs";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { PrismaClient } from "@prisma/client";
import { guestBrowserChecks, memberBrowserChecks, startBrowser } from "./browser.mjs";
import { classificationRequests, failedId, mail, modelsUsed, partialId, repliesId, startFixtures, youtubeId } from "./fixtures.mjs";

const database = process.env.COMMENTIQ_TEST_DATABASE_URL;
if (!database || !/^mongodb:\/\/127\.0\.0\.1:\d+\/commentiq_qa(?:_[a-z0-9]+)?(?:\?|$)/.test(database)) {
  throw new Error("COMMENTIQ_TEST_DATABASE_URL must point to a loopback replica set and the commentiq_qa database.");
}
const port = Number(process.env.COMMENTIQ_TEST_PORT ?? 32971);
const base = "http://127.0.0.1:" + port;
const fixture = "http://127.0.0.1:" + (port + 1);
const fixtureIp = "2001:db8:" + randomUUID().slice(0, 8).match(/.{4}/g).join(":") + "::5";
const prisma = new PrismaClient({ datasourceUrl: database });
const adminId = randomBytes(12).toString("hex");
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
  CASHFREE_APP_ID: "fixture-cashfree-app", CASHFREE_SECRET_KEY: "fixture-cashfree-secret", CASHFREE_ENV: "sandbox",
  CASHFREE_API_VERSION: "2026-01-01", CASHFREE_WEBHOOK_URL: "https://payments.example.test/api/payments/webhook",
  NEXT_PUBLIC_APP_URL: base, ADMIN_EMAIL: " " + adminEmail.toUpperCase() + " ",
  ADMIN_PASSWORD: adminPasswordOnly ? adminPassword : "",
  ADMIN_PASSWORD_HASH: adminPasswordOnly ? "" : "bcrypt-base64:" + Buffer.from(await hash(adminPassword, 8)).toString("base64"),
  ADMIN_SESSION_SECRET: randomBytes(32).toString("hex"), COMMENTIQ_CASHFREE_FIXTURE: fixture,
  NODE_OPTIONS: "--import=" + new URL("./cashfree-fetch.mjs", import.meta.url).href,
};
const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
  env, stdio: ["ignore", "inherit", "inherit"],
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
      assert.equal(response.status, 200, JSON.stringify(response));
    }
    const result = await client.json(path, { method: worker ? "GET" : "PATCH" });
    assert.equal(result.status, 200, JSON.stringify(result));
    if (result.job.finishedAt) return result.job;
    if (result.job.retryInMs > 0) await wait(result.job.retryInMs + 15);
  }
  throw new Error("Analysis did not finish.");
}

const guest = new Client();
const visitor = new Client();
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
  const failed = await guest.start(failedId, 10);
  assert.equal((await finish(guest, failed.job.id)).stage, "failed");
  assert.equal((await guest.usage()).remaining, 5);

  const slots = await Promise.all([10, 100, 500, 1000, 8, 75].map((limit, index) => ({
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
  }

  const freshGuest = new Client();
  await freshGuest.usage();
  const partial = await freshGuest.start(partialId, 10);
  const incomplete = await finish(freshGuest, partial.job.id);
  assert.equal(incomplete.classified, 9);
  const unknown = await freshGuest.json("/api/history/" + incomplete.analysisId + "?category=unclassified");
  assert.equal(unknown.meta.total, 1);
  assert.equal(unknown.data.status, "incomplete");
  assert.equal((await freshGuest.usage()).remaining, 5);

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

  if (rejected) {
    const additional = await guest.start(rejected.video, rejected.limit, randomUUID(), rejected.replies);
    const completed = await finish(guest, additional.job.id);
    assert.equal(completed.classified, rejected.limit);
    if (rejected.replies) guestJobs.push({ ...rejected, report: completed });
  }
  const withReplies = guestJobs.find(({ replies }) => replies);
  assert.ok(withReplies);
  assert.equal((await guest.json("/api/history/" + withReplies.report.analysisId)).data.comments.filter(({ parentId }) => parentId).length, 3);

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
  await adminChecks({ Client, prisma, finish, base, adminEmail, adminPassword, browser });
  console.log("Integration passed: auth, reset reuse, guest quota and claim, recoverable provider errors, 10/100/500/1000 comments, replies, data fidelity, filters, exports, ownership, bookmarks, settings and deletion.");
} finally {
  await browser?.stop();
  app.kill();
  server.closeAllConnections();
  server.close();
  await prisma.$disconnect();
}
