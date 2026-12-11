// Test-only transport. Production uses Cashfree's fixed HTTPS hosts.
const fixture = process.env.COMMENTIQ_CASHFREE_FIXTURE;
if (!fixture || !/^http:\/\/127\.0\.0\.1:\d+$/.test(fixture)) throw new Error("A loopback Cashfree fixture is required.");
const original = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (typeof input === "string" && input.startsWith("https://sandbox.cashfree.com/pg/")) {
    return original(fixture + "/cashfree" + new URL(input).pathname, init);
  }
  return original(input, init);
};
