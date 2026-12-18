import assert from "node:assert/strict";
import { randomUUID, createHmac } from "node:crypto";
import { cashfreeOrders, processingId, setProcessingHook } from "./fixtures.mjs";

const post = (client, path, body) => client.json(path, { method: "POST", body });
const balance = async (client) => {
  const response = await client.json("/api/tokens/balance");
  assert.equal(response.status, 200, JSON.stringify(response));
  return response.data;
};
const reason = "Dynamic token regression verification";

export async function tokenizationChecks({ Client, prisma, finish, base, adminId, adminEmail, adminPassword, browser }) {
  const member = new Client(), admin = new Client(), visitor = new Client();
  const password = "QA-token-test-8123!";
  const account = await post(member, "/api/auth/sign-up/email", { name: "Token QA", email: "token-" + randomUUID() + "@example.test",
    password, confirmPassword: password, termsAccepted: true });
  assert.equal(account.status, 200, JSON.stringify(account));
  const userId = account.user.id;
  assert.equal((await post(admin, "/api/admin/login", { email: adminEmail, password: adminPassword })).status, 200);
  assert.equal((await post(visitor, "/api/tokens/estimate", { count: 100, mode: "basic" })).status, 401);
  const current = () => admin.json("/api/admin/tokens/settings").then((r) => r.data);
  const original = (await current()).settings.tokens;
  async function changeTokens(value) {
    const { version } = await current();
    const response = await admin.json("/api/admin/tokens/settings", { method: "PATCH", body: { value, version, reason, confirmed: true } });
    assert.equal(response.status, 200, JSON.stringify(response));
  }
  const estimate = (count, mode) => post(member, "/api/tokens/estimate", { count, mode });
  for (const [count, mode, expected] of [[0,"basic",0],[100,"basic",1],[500,"advanced",8],[1000,"deep",25],[100000,"advanced",1500]]) {
    const result = await estimate(count, mode);
    assert.equal(result.status, 200, JSON.stringify(result));
    assert.equal(result.data.required, expected);
  }
  assert.equal((await estimate(100000, "advanced")).data.sufficient, false);
  const start = (limit, mode, key = randomUUID(), fresh = false) => member.json("/api/analyze", { method: "POST", key,
    body: { url: processingId, maxResults: limit, mode, fresh, estimatedTokens: 0 } });

  try {
    let before = await balance(member);
    const key = randomUUID();
    const started = await start(500, "advanced", key);
    assert.equal(started.status, 202, JSON.stringify(started));
    assert.equal(started.job.estimatedTokens, 8);
    assert.equal((await balance(member)).availableBalance, before.availableBalance - 8);
    assert.equal((await start(500, "advanced", key)).job.id, started.job.id);
    setProcessingHook((data) => ({ status: 200, body: { usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0, total_tokens: 120 },
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ classifications: data.comments
        .filter(({ id }) => Number(id.split("_").at(-1)) < 110).map(({ id }) => ({ id, category: "questions", sentiment: "neutral", tags: ["automation"] })) }) } }] } }));
    const partial = await finish(member, started.job.id);
    setProcessingHook(undefined);
    assert.equal(partial.stage, "partial");
    assert.ok(partial.classified > 0 && partial.classified < 500);
    const charged = Math.ceil(partial.classified * 1.5 / 100);
    assert.equal(partial.consumedTokens, charged);
    assert.equal(partial.releasedTokens, 8 - charged);
    assert.equal((await balance(member)).availableBalance, before.availableBalance - charged);
    const report = await member.json("/api/history/" + partial.analysisId);
    assert.equal(report.data.classifiedCount, partial.classified);
    assert.equal(report.meta.total, 500);
    assert.equal(report.data.summary, null);

    before = await balance(member);
    const deep = await start(100, "deep");
    assert.equal(deep.job.estimatedTokens, 3);
    await changeTokens({ ...original, deepMultiplier: 5 });
    const completed = await finish(member, deep.job.id);
    assert.equal(completed.consumedTokens, 3);
    assert.equal((await balance(member)).availableBalance, before.availableBalance - 3);
    const saved = await member.json("/api/history/" + completed.analysisId);
    assert.equal(saved.data.aiMetadata.summaryEvidenceCount, 100);
    assert.ok(saved.data.summary);
    assert.ok(await prisma.aiProviderUsage.count({ where: { jobId: deep.job.id, costUsd: 0 } }));
    assert.equal((await start(100, "deep")).status, 200, "cached analysis must stay free after a rate change");
    await changeTokens(original);

    const basic = await start(500, "basic");
    let progress = basic.job;
    for (let tick = 0; tick < 100 && progress.classified < 100 && !progress.finishedAt; tick++) {
      if (progress.retryInMs) await new Promise((resolve) => setTimeout(resolve, progress.retryInMs + 10));
      progress = (await member.json("/api/analyze?jobId=" + progress.id, { method: "PATCH" })).job;
    }
    assert.ok(progress.classified >= 100 && !progress.finishedAt);
    const cancelled = await post(member, "/api/analyze/cancel", { jobId: progress.id });
    assert.equal(cancelled.job.consumedTokens, Math.ceil(progress.classified / 100));
    assert.equal((await member.json("/api/history/" + progress.analysisId)).status, 200);
    assert.equal((await post(member, "/api/analyze/cancel", { jobId: progress.id })).job.consumedTokens, cancelled.job.consumedTokens);

    const order = await post(member, "/api/payments/create-order", { tokenQuantity: 200, phone: "9876543210", requestKey: randomUUID() });
    assert.equal(order.status, 200, JSON.stringify(order));
    const orderId = order.data.payment.orderId;
    const fixture = cashfreeOrders.get(orderId);
    fixture.order.order_status = "PAID";
    fixture.payments = [{ order_id: orderId, cf_payment_id: "token-test-" + orderId, payment_amount: 50, payment_currency: "INR", payment_status: "SUCCESS", is_captured: true }];
    const raw = JSON.stringify({ type: "PAYMENT_SUCCESS_WEBHOOK", data: { order: { order_id: orderId } } });
    const timestamp = String(Date.now());
    const signature = createHmac("sha256", "fixture-cashfree-secret").update(timestamp + raw).digest("base64");
    assert.equal((await fetch(base + "/api/payments/webhook", { method: "POST", body: raw,
      headers: { "x-webhook-timestamp": timestamp, "x-webhook-signature": signature } })).status, 200);
    assert.equal((await post(admin, "/api/admin/tokens/plan", { userId, plan: "starter", reason, confirmed: true })).status, 200);
    const currentWallet = await prisma.tokenWallet.findUniqueOrThrow({ where: { userId } });
    const credit = await prisma.tokenCredit.findFirstOrThrow({ where: { walletId: currentWallet.id, source: "subscription" } });
    const month = new Date(); month.setUTCDate(1); month.setUTCHours(0, 0, 0, 0);
    await prisma.$transaction(async (tx) => {
      const allocation = await tx.tokenTransaction.findUniqueOrThrow({ where: { id: credit.id } });
      await tx.tokenTransaction.delete({ where: { id: credit.id } });
      await tx.tokenTransaction.create({ data: { ...allocation, id: credit.id + "-prior-month", idempotencyKey: credit.id + "-prior-month" } });
      await tx.tokenCredit.delete({ where: { id: credit.id } });
      await tx.tokenCredit.create({ data: { ...credit, id: credit.id + "-prior-month", expiresAt: month } });
      await tx.tokenWallet.update({ where: { userId }, data: { nextRenewalAt: month } });
    });
    const renewed = await balance(member);
    assert.equal(renewed.monthlyAllocated, 500);
    assert.equal(renewed.availableBalance, currentWallet.availableBalance - credit.remaining + 500);
    assert.equal((await prisma.paymentTransaction.findUnique({ where: { orderId } })).availableTokens, 200);
    assert.equal((await balance(member)).availableBalance, renewed.availableBalance);

    // Convert only the isolated legacy account after reviewing a preview.
    await changeTokens({ ...original, legacyConversionRatio: 2 });
    const preview = (await admin.json("/api/admin/tokens/migration?userId=" + adminId)).data;
    assert.equal(preview.ratio, 2);
    assert.equal(preview.after, preview.before * 2);
    const migration = { userId: adminId, revision: preview.revision, ratio: 2, reason, confirmed: true, password: adminPassword };
    assert.equal((await post(admin, "/api/admin/tokens/migration", migration)).status, 200);
    assert.equal((await post(admin, "/api/admin/tokens/migration", migration)).status, 200);
    assert.equal(await prisma.tokenTransaction.count({ where: { userId: adminId, transactionType: "LEGACY_CONVERSION" } }), 1);

    assert.equal((await admin.json("/api/admin/tokens/metrics")).status, 200);
    assert.equal((await member.request("/tokens/usage")).status, 200);
    if (browser) {
      await browser.setCookies(member.cookies);
      await browser.viewport(390, 844);
      await browser.navigate("/analyze", "Analysis cost estimate");
      await browser.text("Analyze Video — 1 Tokens");
      await browser.noOverflow();
      await browser.navigate("/tokens/usage", "Subscription plans");
      await browser.text("Starter");
      await browser.noOverflow();
    }
    console.log("Dynamic token checks passed: rounded estimates, partial/cancel settlement, rate snapshots, provider usage, renewal, purchased inventory, and reviewed idempotent conversion.");
  } finally {
    setProcessingHook(undefined);
    await changeTokens(original);
  }
}
