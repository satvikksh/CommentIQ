import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { cashfreeOrders, youtubeId } from "./fixtures.mjs";
import { adminBrowserChecks } from "./browser.mjs";

const reason = "Automated admin integration check";
const post = (client, path, input) => client.json(path, { method: "POST", body: input });
const signup = (client, password) => post(client, "/api/auth/sign-up/email", {
  email: "admin-test-member-" + randomUUID() + "@example.test", name: "Admin test member", password, confirmPassword: password, termsAccepted: true,
});
const wallet = async (client) => (await client.json("/api/tokens/balance")).data;
const success = (response) => {
  assert.equal(response.status, 200, JSON.stringify(response));
  return response.data;
};

export async function adminChecks({ Client, prisma, finish, base, adminEmail, adminPassword, browser }) {
  const admin = new Client(), guest = new Client(), user = new Client(), another = new Client();
  const credentials = { email: adminEmail, password: adminPassword };
  const current = () => admin.json("/api/admin/settings").then(success);
  const save = async (section, transform, extra = {}) => {
    const snapshot = await current();
    return admin.json("/api/admin/settings", { method: "PATCH", body: { section, version: snapshot.version, reason, confirmed: true,
      password: adminPassword, value: transform(snapshot.settings[section]), ...extra } }).then(success);
  };
  assert.equal((await guest.request("/adminlogin")).status, 200);
  const redirect = await guest.request("/admin/dashboard");
  assert.equal(redirect.status, 307);
  assert.equal(new URL(redirect.headers.get("location"), base).pathname, "/adminlogin");
  assert.equal((await guest.json("/api/admin/dashboard")).status, 401);
  assert.equal((await post(admin, "/api/admin/login", { ...credentials, password: "incorrect" })).status, 401);
  if (adminPassword.trim() !== adminPassword) {
    assert.equal((await post(admin, "/api/admin/login", { ...credentials, password: adminPassword.trim() })).status, 401);
  }
  assert.equal((await admin.json("/api/admin/login", { method: "POST", body: credentials, headers: { Origin: "https://untrusted.example" } })).status, 403);
  const login = await admin.request("/api/admin/login", { method: "POST", body: { ...credentials, email: " " + adminEmail.toUpperCase() + " " } });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().find((header) => header.startsWith("commentiq_admin="));
  for (const attribute of ["HttpOnly", "Secure", "SameSite=strict", "Max-Age=28800"]) assert.ok(cookie.toLowerCase().includes(attribute.toLowerCase()));
  assert.equal((await admin.json("/api/admin/session")).status, 200);
  assert.equal((await admin.request("/admin/dashboard")).status, 200);
  assert.equal(new URL((await admin.request("/adminlogin")).headers.get("location"), base).pathname, "/admin/dashboard");
  assert.equal((await admin.json("/api/tokens/balance")).status, 401);
  const overview = success(await admin.json("/api/admin/dashboard?range=month30"));
  assert.ok(overview.cards.Users["Registered users"] >= 1);
  assert.equal(overview.charts["Daily registrations"].length, 30);
  assert.equal((await admin.json("/api/admin/dashboard?range=custom&from=2026-02-02&to=2026-02-01")).status, 400);

  const existing = await signup(another, adminPassword);
  assert.equal(existing.status, 200, JSON.stringify(existing));
  assert.equal((await wallet(another)).availableBalance, 150);
  assert.equal((await another.json("/api/admin/settings")).status, 401);
  assert.equal((await another.request("/admin/users")).status, 307);
  await save("tokens", (rules) => ({ ...rules, welcome: 50, minimumAnalysisTokens: 2, welcomeExpiryDays: 1 }));
  const created = await signup(user, adminPassword);
  assert.equal(created.status, 200, JSON.stringify(created));
  const userId = created.user.id;
  assert.equal(created.user.welcomeTokensAtSignup, undefined);
  assert.equal((await wallet(user)).availableBalance, 100);
  assert.equal((await wallet(another)).availableBalance, 150);
  assert.equal(await prisma.tokenTransaction.count({ where: { userId, transactionType: "WELCOME_BONUS" } }), 1);
  assert.ok((await prisma.tokenWallet.findUniqueOrThrow({ where: { userId } })).welcomeExpiresAt);
  const found = success(await admin.json("/api/admin/users?search=" + encodeURIComponent(created.user.email)));
  assert.equal(found.total, 1);
  assert.equal(found.rows[0].wallet.availableBalance, 100);
  assert.equal(found.rows[0].password, undefined);

  const adjust = { userId, delta: 100, reason, confirmed: true, requestKey: randomUUID() };
  assert.equal((await post(admin, "/api/admin/tokens/adjust", { ...adjust, confirmed: false })).status, 400);
  assert.equal(success(await post(admin, "/api/admin/tokens/adjust", adjust)).availableBalance, 200);
  assert.equal(success(await post(admin, "/api/admin/tokens/adjust", adjust)).availableBalance, 200);
  await save("features", (flags) => ({ ...flags, promotions: true }));
  const campaign = { phase: "preview", segment: "selected", userIds: [userId, existing.user.id], quantity: 20, reason, key: randomUUID() };
  const preview = success(await post(admin, "/api/admin/tokens/bulk-credit", campaign));
  assert.equal(preview.count, 2); assert.equal(preview.total, 40);
  const confirm = { phase: "confirm", key: preview.id, password: adminPassword, confirmed: true };
  assert.equal((await post(admin, "/api/admin/tokens/bulk-credit", { ...confirm, password: "invalid" })).status, 403);
  assert.equal(success(await post(admin, "/api/admin/tokens/bulk-credit", confirm)).processed, 2);
  assert.equal(success(await post(admin, "/api/admin/tokens/bulk-credit", { ...confirm, password: undefined })).processed, 2);
  assert.equal((await wallet(user)).availableBalance, 220);
  assert.equal((await wallet(another)).availableBalance, 170);

  const models = success(await admin.json("/api/admin/ai-settings/models"));
  assert.equal(models.find(({ id }) => id === "qa/paid").free, false);
  await save("ai", (settings) => ({ ...settings, primary: "qa/free", fallbacks: ["qa/fallback"], temperature: 0.4, batch: 4 }));
  const savedAI = await current();
  assert.equal((await admin.json("/api/admin/ai-settings", { method: "PATCH", body: {
    value: { ...savedAI.settings.ai, primary: "qa/paid" }, version: savedAI.version, reason, confirmed: true, password: adminPassword,
  } })).status, 422);
  assert.equal(success(await post(admin, "/api/admin/ai-settings/test", {})).ok, true);
  const custom = { id: "technical-review", name: "Technical Review", description: "Detailed technical feedback", instruction: "Technical feedback about the video",
    color: "feedback", icon: "idea", active: true, order: 0 };
  await save("categories", (categories) => [custom, ...categories]);

  await save("guest", (rules) => ({ ...rules, attempts: 1, maxComments: 30, summary: false, categories: false, export: false }));
  assert.equal((await guest.usage()).remaining, 1);
  assert.equal((await guest.start(youtubeId, 31)).status, 400);
  const guestJob = await guest.start(youtubeId, 5);
  assert.equal(guestJob.status, 202, JSON.stringify(guestJob));
  const guestReport = await finish(guest, guestJob.job.id);
  assert.equal(guestReport.classified, 5);
  assert.equal((await guest.usage()).remaining, 0);
  assert.equal((await guest.start(youtubeId, 6)).code, "ANONYMOUS_LIMIT_REACHED");
  const redacted = success(await guest.json("/api/history/" + guestReport.analysisId));
  assert.equal(redacted.summary, null);
  assert.equal(redacted.comments[0].category, null);
  assert.equal(redacted.comments.length, 5);
  assert.equal((await guest.json("/api/export/json?analysisId=" + guestReport.analysisId)).status, 403);

  const job = await user.start(youtubeId, 6);
  assert.equal(job.status, 202, JSON.stringify(job));
  assert.equal((await wallet(user)).reservedBalance, 2);
  await save("categories", (categories) => categories.map((item) => item.id === custom.id ? { ...item, active: false, name: "Technical Feedback" } : item));
  const report = await finish(user, job.job.id);
  assert.equal(report.classified, 6, JSON.stringify(report));
  const comments = success(await user.json("/api/history/" + report.analysisId));
  assert.equal(comments.comments.length, 6);
  assert.equal(comments.comments[0].category, custom.id);
  assert.ok(comments.comments.every(({ text, author, likeCount }) => text && author && Number.isFinite(likeCount)));
  assert.equal((await wallet(user)).availableBalance, 218);
  const xlsx = await user.request("/api/export/xlsx?analysisId=" + report.analysisId);
  assert.equal(xlsx.status, 200);
  assert.equal(Buffer.from(await xlsx.arrayBuffer()).subarray(0, 4).toString("hex"), "504b0304");

  const old = success(await post(user, "/api/payments/create-order", { packageId: "starter", requestKey: randomUUID(), phone: "9876543210" }));
  assert.equal(old.payment.amountInPaise, 5000);
  await save("pricing", (settings) => ({ ...settings, paise: 50 }));
  await save("packages", (packages) => [...packages, { ...packages[0], id: "qa_special", name: "QA Special", quantity: 300, bonus: 20, discountPercent: 10, order: 9 }]);
  let catalog = success(await user.json("/api/tokens/packages"));
  assert.equal(catalog.packages.find(({ id }) => id === "starter").amountInPaise, 10000);
  assert.equal(catalog.packages.find(({ id }) => id === "qa_special").amountInPaise, 13500);
  await save("packages", (packages) => packages.map((item) => item.id === "qa_special" ? { ...item, active: false, archived: true, name: "Past Special" } : item));
  catalog = success(await user.json("/api/tokens/packages"));
  assert.ok(!catalog.packages.some(({ id }) => id === "qa_special"));
  const preserved = success(await post(user, "/api/payments/create-order", { orderId: old.payment.orderId }));
  assert.equal(preserved.payment.amountInPaise, 5000);
  const pending = cashfreeOrders.get(old.payment.orderId);
  const ticket = success(await post(user, "/api/support", { action: "create", subject: "Order details", description: "Please review this test order.", orderId: old.payment.orderId }));
  assert.equal((await post(another, "/api/support", { action: "reply", id: ticket.id, message: "Unauthorized response" })).status, 404);
  assert.equal(success(await admin.json("/api/admin/support/" + ticket.id, { method: "PATCH",
    body: { priority: "HIGH", status: "IN_PROGRESS", reason, confirmed: true, message: "We’ve reviewed the details." } })).messages.length, 1);
  assert.equal(success(await user.json("/api/support")).rows[0].status, "IN_PROGRESS");

  const announcement = { title: "QA selected account notice", message: "Only the selected account owns this notice.",
    kind: "feature", audience: "selected", placement: "home", userIds: [userId], lowBalance: 5, startsAt: "", endsAt: "",
    actionLabel: "Open support", actionUrl: "/support", active: true };
  success(await post(admin, "/api/admin/announcements", { value: announcement, confirmed: true, reason }));
  assert.ok((await (await user.request("/")).text()).includes(announcement.title));
  assert.ok(!(await (await another.request("/")).text()).includes(announcement.title));
  assert.equal((await post(admin, "/api/admin/announcements", { value: { ...announcement, actionUrl: "javascript:alert(1)" }, confirmed: true, reason })).status, 400);

  await save("features", (flags) => ({ ...flags, search: false, filtering: false, history: false, bookmarks: false, json: false, guest: false, registration: false }));
  assert.equal((await signup(new Client(), adminPassword)).status, 403);
  assert.equal((await user.json("/api/history")).status, 403);
  assert.equal((await user.json("/api/history/" + report.analysisId + "?search=automation")).status, 403);
  assert.equal((await user.json("/api/history/" + report.analysisId)).status, 200);
  assert.equal((await user.json("/api/export/json?analysisId=" + report.analysisId)).status, 403);
  assert.equal((await post(user, "/api/bookmark", { analysisId: report.analysisId })).status, 403);
  assert.equal((await guest.start(youtubeId, 5)).code, "GUEST_DISABLED");
  await save("features", (flags) => ({ ...flags, maintenance: true }));
  assert.ok((await (await guest.request("/")).text()).includes("Scheduled maintenance"));
  assert.equal((await admin.request("/admin/dashboard")).status, 200);
  assert.equal((await user.start(youtubeId, 17)).status, 503);
  assert.equal((await post(another, "/api/payments/create-order", { packageId: "starter", phone: "9876543210", requestKey: randomUUID() })).status, 503);
  const orderId = old.payment.orderId;
  const paymentId = "admin-payment-" + orderId;
  pending.order.order_status = "PAID";
  pending.payments = [{ order_id: orderId, cf_payment_id: paymentId, payment_amount: 50, payment_currency: "INR", payment_status: "SUCCESS", is_captured: true }];
  const webhookBody = JSON.stringify({ type: "PAYMENT_SUCCESS_WEBHOOK", data: { order: { order_id: orderId } } });
  const stamp = String(Date.now());
  const signature = createHmac("sha256", "fixture-cashfree-secret").update(stamp + webhookBody).digest("base64");
  assert.equal((await fetch(base + "/api/payments/webhook", { method: "POST", body: webhookBody,
    headers: { "x-webhook-timestamp": stamp, "x-webhook-signature": signature } })).status, 200);
  assert.equal((await wallet(user)).availableBalance, 418);
  assert.equal(success(await post(admin, "/api/admin/payments/" + orderId + "/reconcile", {})).paymentStatus, "SUCCESS");
  const refund = { key: randomUUID(), paise: 500, reason, password: adminPassword, confirmed: true };
  assert.equal(success(await post(admin, "/api/admin/payments/" + orderId + "/refund", refund)).status, "SUCCESS");
  assert.equal(success(await post(admin, "/api/admin/payments/" + orderId + "/refund", refund)).status, "SUCCESS");
  assert.equal((await wallet(user)).availableBalance, 398);
  assert.equal(pending.refunds.length, 1);
  assert.equal(success(await admin.json("/api/admin/audit-logs?action=REFUND_CONFIRMED&search=" + orderId)).rows[0].status, "SUCCESS");

  const snapshot = await current();
  const version = snapshot.version;
  const state = success(await post(admin, "/api/admin/settings/restore", { version, restoreVersion: 0, confirmed: true, password: adminPassword, reason }));
  assert.equal(state.version, version + 1);
  assert.equal(state.settings.features.maintenance, false);
  assert.equal(state.settings.categories.find(({ id }) => id === custom.id).active, false);
  assert.equal((await wallet(user)).availableBalance, 398);
  success(await admin.json("/api/admin/users/" + userId, { method: "PATCH", body: { action: "suspend", reason, confirmed: true } }));
  assert.equal((await user.json("/api/tokens/balance")).status, 401);
  assert.equal((await post(user, "/api/auth/sign-in/email", { email: created.user.email, password: adminPassword })).status, 401);
  success(await admin.json("/api/admin/users/" + userId, { method: "PATCH", body: { action: "reactivate", reason, confirmed: true } }));
  assert.equal((await post(user, "/api/auth/sign-in/email", { email: created.user.email, password: adminPassword })).status, 200);

  const audit = success(await admin.json("/api/admin/audit-logs?action=SETTINGS_RESTORE&search=" + encodeURIComponent(adminEmail)));
  assert.equal(audit.total, 1);
  assert.equal(audit.rows[0].actor, adminEmail);
  assert.ok(audit.rows[0].before && audit.rows[0].after);
  assert.equal((await admin.request("/api/admin/audit-logs/export")).headers.get("content-type"), "text/csv; charset=utf-8");
  assert.equal((await admin.request("/api/admin/payments/export")).headers.get("content-type"), "text/csv; charset=utf-8");
  assert.equal((await post(admin, "/api/admin/logout", {})).status, 200);
  assert.equal((await admin.json("/api/admin/session")).status, 401);
  assert.equal((await post(admin, "/api/admin/login", credentials)).status, 200);
  await prisma.adminSession.updateMany({ where: { email: adminEmail }, data: { expiresAt: new Date(0) } });
  assert.equal((await admin.json("/api/admin/session")).status, 401);
  if (browser) await adminBrowserChecks(browser, adminEmail, adminPassword);
  console.log("Admin checks passed: independent auth, settings and restore, welcome/paid tokens, bulk idempotency, guest limits, custom categories, Excel, support, Cashfree refunds, verified webhooks during maintenance, audit and expiry.");
}

