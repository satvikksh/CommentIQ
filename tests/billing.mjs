import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { cashfreeOrders, failedId, partialId, setRepairPartial, youtubeId } from "./fixtures.mjs";

const call = (client, route, body) => client.json(route, { method: "POST", body });
const balance = async (client) => (await client.json("/api/tokens/balance")).data;
const news = (tokenQuantity) => ({ tokenQuantity, phone: "9876543210", requestKey: randomUUID() });
const post = (client, body) => call(client, "/api/payments/create-order", body);
const verify = (client, orderId) => call(client, "/api/payments/verify", { orderId });

export async function billingChecks({ Client, prisma, finish, base, adminId, adminEmail, adminPassword, browser }) {
  const user = new Client();
  const visitor = new Client();
  const admin = new Client();
  const legacy = new Client();
  const name = "Billing QA";
  const email = "billing-" + randomUUID() + "@example.test";
  const password = "QA-password-9123!";
  const signup = await call(user, "/api/auth/sign-up/email", { name, email, password, confirmPassword: password, termsAccepted: true });
  assert.equal(signup.status, 200);
  const userId = signup.user.id;
  const wallet = await prisma.tokenWallet.findUniqueOrThrow({ where: { userId } });
  assert.equal(wallet.availableBalance, 150);
  assert.equal((await visitor.json("/api/tokens/balance")).status, 401);
  assert.equal((await visitor.json("/api/payments/history")).status, 401);
  assert.equal((await call(legacy, "/api/auth/sign-in/email", { email: adminEmail, password: adminPassword })).status, 200);
  assert.equal(await prisma.tokenWallet.count({ where: { userId: adminId } }), 0);
  const migrated = await Promise.all(Array.from({ length: 5 }, () => balance(legacy)));
  assert.ok(migrated.every((state) => state.availableBalance === 100));
  assert.equal(await prisma.tokenTransaction.count({ where: { userId: adminId, transactionType: "WELCOME_BONUS" } }), 1);
  assert.equal((await user.request("/admin/billing")).status, 307);
  assert.equal((await call(admin, "/api/admin/login", { email: adminEmail, password: adminPassword })).status, 200);
  assert.equal((await admin.request("/admin/payments")).status, 200);

  const catalog = await user.json("/api/tokens/packages");
  assert.deepEqual(catalog.data.packages.map(({ quantity, amountInPaise }) => [quantity, amountInPaise]), [[200, 5000], [500, 12500], [1000, 25000]]);
  for (const quantity of [0, 3, -2, 1.5, 100001]) assert.equal((await post(user, news(quantity))).status, 400);
  assert.equal((await post(user, { ...news(200), amountInPaise: 1 })).status, 400);
  assert.equal((await post(user, { ...news(200), phone: "123" })).status, 400);
  assert.equal((await call(user, "/api/admin/billing", { action: "adjust" })).status, 401);

  const jobKey = randomUUID();
  const job = await user.start(youtubeId, 13, jobKey);
  assert.equal(job.status, 202);
  assert.equal((await balance(user)).availableBalance, 149);
  assert.equal((await balance(user)).reservedBalance, 1);
  assert.equal((await user.start(youtubeId, 13, jobKey)).job.id, job.job.id);
  assert.equal((await finish(user, job.job.id)).classified, 13);
  assert.equal((await balance(user)).availableBalance, 149);
  assert.equal((await balance(user)).totalConsumedTokens, 1);
  assert.equal((await user.start(youtubeId, 13)).status, 200);
  assert.equal((await balance(user)).availableBalance, 149);
  const missing = await user.start(failedId, 10);
  assert.equal((await finish(user, missing.job.id)).stage, "failed");
  const incomplete = await user.start(partialId, 11);
  assert.equal((await finish(user, incomplete.job.id)).classified, 10);
  assert.equal((await balance(user)).availableBalance, 148);
  const original = await prisma.analysisJob.findUniqueOrThrow({ where: { id: incomplete.job.id } });
  setRepairPartial(true);
  try {
    const recovery = await call(user, "/api/analyze/recovery", { analysisId: original.analysisId, mode: "classification" });
    assert.equal(recovery.status, 202, JSON.stringify(recovery));
    assert.equal((await finish(user, recovery.job.id)).classified, 11);
    assert.equal((await balance(user)).availableBalance, 148);
    assert.equal((await balance(user)).totalConsumedTokens, 2);
  } finally { setRepairPartial(false); }

  const debit = { action: "adjust", userId, delta: -147, confirmed: true, reason: "QA balance adjustment", requestKey: randomUUID() };
  assert.equal((await call(admin, "/api/admin/billing", debit)).data.availableBalance, 1);
  assert.equal((await call(admin, "/api/admin/billing", debit)).data.availableBalance, 1);
  assert.equal((await call(admin, "/api/admin/billing", { ...debit, delta: -100, requestKey: randomUUID() })).status, 409);
  const race = await Promise.all([user.start(youtubeId, 14), user.start(youtubeId, 15)]);
  assert.deepEqual(race.map(({ status }) => status).sort(), [202, 402]);
  const held = race.find(({ status }) => status === 202).job.id;
  assert.equal((await user.start(youtubeId, 16)).code, "INSUFFICIENT_TOKENS");
  assert.equal((await user.json("/api/analyze?jobId=" + held, { method: "DELETE" })).job.status, "CANCELLED");
  assert.equal((await balance(user)).availableBalance, 1);
  const abandoned = await user.start(youtubeId, 16);
  await prisma.analysisJob.update({ where: { id: abandoned.job.id }, data: { expiresAt: new Date(0), nextRunAt: new Date(0) } });
  assert.equal((await balance(user)).availableBalance, 1);
  assert.equal((await prisma.analysisJob.findUnique({ where: { id: abandoned.job.id } })).stage, "failed");

  const selection = news(750);
  const created = await post(user, selection);
  assert.equal(created.status, 200, JSON.stringify(created));
  const id = created.data.payment.orderId;
  const fixture = cashfreeOrders.get(id);
  assert.equal(fixture.order.order_amount, 187.5);
  assert.equal(created.data.payment.amountInPaise, 18750);
  assert.equal(new URL(fixture.input.order_meta.return_url).searchParams.get("order_id"), id);
  assert.equal(fixture.input.order_meta.notify_url, "https://payments.example.test/api/payments/webhook");
  assert.ok(created.data.paymentSessionId);
  assert.equal((await post(user, selection)).data.payment.orderId, id);
  assert.equal((await post(user, news(200))).orderId, id);
  assert.equal((await verify(legacy, id)).status, 404);
  assert.equal((await post(legacy, { orderId: id })).status, 404);
  assert.equal((await legacy.request("/recharge/result?order_id=" + id)).status, 404);
  assert.equal((await verify(user, id)).data.payment.paymentStatus, "PENDING");
  assert.equal((await balance(user)).availableBalance, 1);

  const deliver = async (type, data, valid = true) => {
    const raw = JSON.stringify({ type, data }, null, 2);
    const stamp = String(Date.now());
    const mac = createHmac("sha256", valid ? "fixture-cashfree-secret" : "wrong-secret").update(stamp + raw).digest("base64");
    return fetch(base + "/api/payments/webhook", { method: "POST", body: raw,
      headers: { "x-webhook-timestamp": stamp, "x-webhook-signature": mac } });
  };
  const paymentNotice = { order: { order_id: id }, payment: { payment_status: "SUCCESS" } };
  assert.equal((await deliver("PAYMENT_SUCCESS_WEBHOOK", paymentNotice, false)).status, 401);
  assert.equal((await deliver("PAYMENT_SUCCESS_WEBHOOK", paymentNotice)).status, 503);
  fixture.payments = [{ order_id: id, cf_payment_id: "payment-" + id, payment_currency: "INR", payment_amount: 187.50, payment_status: "FAILED" }];
  assert.equal((await deliver("PAYMENT_FAILED_WEBHOOK", paymentNotice)).status, 200);
  assert.equal((await balance(user)).availableBalance, 1);

  fixture.order.order_status = "PAID";
  const captured = { ...fixture.payments[0], payment_status: "SUCCESS", payment_group: "upi", is_captured: true };
  fixture.payments = [{ ...captured, payment_amount: 187.25 }];
  assert.equal((await deliver("PAYMENT_SUCCESS_WEBHOOK", paymentNotice)).status, 409);
  fixture.payments = [{ ...captured, payment_currency: "USD" }];
  assert.equal((await deliver("PAYMENT_SUCCESS_WEBHOOK", paymentNotice)).status, 409);
  fixture.payments = [captured];
  const unrelatedRefund = { order_id: id, cf_payment_id: "different-attempt", cf_refund_id: "other-" + id,
    refund_amount: 187.5, refund_currency: "INR", refund_status: "SUCCESS" };
  fixture.refunds = [unrelatedRefund];
  const duplicate = await Promise.all(Array.from({ length: 5 }, () => deliver("PAYMENT_SUCCESS_WEBHOOK", paymentNotice)));
  assert.ok(duplicate.every((response) => response.status === 200), duplicate.map(({ status }) => status).join(", "));
  assert.equal((await balance(user)).availableBalance, 751);
  assert.equal(await prisma.tokenTransaction.count({ where: { userId, transactionType: "RECHARGE" } }), 1);
  assert.equal((await deliver("PAYMENT_FAILED_WEBHOOK", paymentNotice)).status, 200);
  assert.equal((await verify(user, id)).data.payment.paymentStatus, "SUCCESS");
  assert.equal((await user.json("/api/payments/history?search=" + id + "&status=SUCCESS")).data.total, 1);
  assert.equal((await user.request("/recharge/history?tab=tokens&type=RECHARGE")).status, 200);

  const removeGeneral = { ...debit, delta: -1, requestKey: randomUUID(), reason: "Use purchased lot for refund test" };
  assert.equal((await call(admin, "/api/admin/billing", removeGeneral)).data.availableBalance, 750);
  const paidJob = await user.start(youtubeId, 17);
  assert.equal((await finish(user, paidJob.job.id)).classified, 17);
  const reserved = await user.start(youtubeId, 18);
  const partialRefund = { order_id: id, cf_payment_id: captured.cf_payment_id, cf_refund_id: "refund-partial-" + id,
    refund_amount: 12.51, refund_currency: "INR", refund_status: "SUCCESS" };
  const finalRefund = { ...partialRefund, cf_refund_id: "refund-rest-" + id, refund_amount: 174.99 };
  fixture.refunds = [unrelatedRefund, partialRefund];
  assert.equal((await deliver("REFUND_STATUS_WEBHOOK", { refund: partialRefund })).status, 200);
  assert.equal((await balance(user)).availableBalance, 698);
  fixture.refunds.push(finalRefund);
  const refundNotice = { refund: finalRefund };
  assert.equal((await deliver("REFUND_STATUS_WEBHOOK", refundNotice)).status, 200);
  assert.equal((await deliver("REFUND_STATUS_WEBHOOK", refundNotice)).status, 200);
  assert.equal((await balance(user)).availableBalance, 0);
  assert.equal((await balance(user)).reservedBalance, 1);
  await user.json("/api/analyze?jobId=" + reserved.job.id, { method: "DELETE" });
  assert.equal((await balance(user)).availableBalance, 0);
  assert.equal((await balance(user)).reservedBalance, 0);
  const refunded = (await user.json("/api/payments/history?status=REFUNDED")).data.rows[0];
  assert.equal(refunded.revokedTokens, 749);
  assert.equal(refunded.refundedAmountInPaise, 18750);
  assert.equal((await call(admin, "/api/admin/billing", { action: "reconcile", orderId: id })).data.paymentStatus, "REFUNDED");

  const timeout = news(200);
  const recover = await post(user, timeout);
  assert.equal(recover.status, 200);
  const retryId = recover.data.payment.orderId;
  assert.equal(cashfreeOrders.get(retryId).createCount, 1);
  assert.equal((await post(user, timeout)).data.payment.orderId, retryId);
  cashfreeOrders.get(retryId).order.order_status = "EXPIRED";
  assert.equal((await deliver("PAYMENT_FAILED_WEBHOOK", { order: { order_id: retryId } })).status, 200);
  assert.equal((await balance(user)).availableBalance, 0);

  assert.equal((await call(user, "/api/auth/sign-out", {})).status, 200);
  assert.equal((await call(user, "/api/auth/sign-in/email", { email, password })).status, 200);
  assert.equal((await balance(user)).availableBalance, 0);
  assert.equal(await prisma.tokenTransaction.count({ where: { userId, transactionType: "WELCOME_BONUS" } }), 1);

  if (browser) {
    await browser.setCookies(user.cookies);
    await browser.mockScript("https://sdk.cashfree.com/js/v3/cashfree.js",
      'window.Cashfree = ({mode}) => ({ checkout: async ({paymentSessionId, redirectTarget}) => {' +
      'document.body.append("Checkout fixture: " + mode + " " + paymentSessionId.slice(0, 11) + " " + redirectTarget);' +
      '} });');
    await browser.viewport(1440, 900);
    await browser.navigate("/recharge", "Recharge packages");
    await browser.noOverflow();
    await browser.change('input[inputmode="numeric"]', "750");
    await browser.text("750 tokens · ₹187.50");
    await browser.change('input[inputmode="numeric"]', "2.5");
    await browser.text("whole tokens");
    await browser.change('input[inputmode="numeric"]', "750");
    await browser.change('input[type="tel"]', "9876543210");
    await browser.click('#packages button[type="submit"]');
    await browser.text("Checkout fixture: sandbox session-ci_ _self");
    await browser.change('select[aria-label="Color theme"]', "dark");
    await browser.viewport(390, 844);
    await browser.noOverflow();
    await browser.change('select[aria-label="Color theme"]', "light");
    await browser.navigate("/recharge/history", "Transaction history");
    await browser.text("Refunded");
    await browser.noOverflow();
  }
  console.log("Billing checks passed: wallet grants and migration, zero-balance races, failed/cancelled/abandoned analyses, custom pricing, Cashfree order retries, signed and duplicate webhooks, amount/currency/ownership checks, refunds, history, and admin audit.");
}
