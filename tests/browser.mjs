import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

async function eventually(callback, label) {
  for (let attempt = 0; attempt < 75; attempt++) {
    const result = await callback().catch(() => null);
    if (result) return result;
    await wait(100);
  }
  throw new Error("Browser check timed out: " + label);
}

export async function startBrowser(base, binary) {
  const profile = await mkdtemp(join(tmpdir(), "commentiq-chrome-"));
  const chrome = spawn(binary, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--disable-background-networking", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"], { stdio: "ignore" });
  const closers = [];
  const stop = async () => {
    for (const close of closers) close();
    chrome.kill();
    await new Promise((resolve) => {
      if (chrome.exitCode !== null) resolve();
      else { chrome.once("exit", resolve); setTimeout(resolve, 1500).unref(); }
    });
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  };
  try {
    const file = await eventually(() => readFile(join(profile, "DevToolsActivePort"), "utf8"), "Chrome startup");
    const [port] = file.split("\n");
    const version = await fetch("http://127.0.0.1:" + port + "/json/new?about:blank", { method: "PUT" }).then((response) => response.json());
    const socket = new WebSocket(version.webSocketDebuggerUrl);
    closers.push(() => socket.close());
    await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
    const pending = new Map();
    const exceptions = [];
    const scriptResponses = new Map();
    let nextId = 1;
    socket.addEventListener("message", (event) => {
      const packet = JSON.parse(event.data);
      if (packet.method === "Runtime.exceptionThrown") exceptions.push(packet.params.exceptionDetails.text);
      if (packet.method === "Fetch.requestPaused") {
        const { request, requestId } = packet.params;
        const body = scriptResponses.get(request.url);
        if (body === undefined) void cdp("Fetch.continueRequest", { requestId });
        else void cdp("Fetch.fulfillRequest", { requestId, responseCode: 200, body,
          responseHeaders: [{ name: "Content-Type", value: "application/javascript" }],
        });
      }
      const callbacks = pending.get(packet.id);
      if (callbacks) {
        pending.delete(packet.id);
        if (packet.error) callbacks.reject(new Error(packet.error.message));
        else callbacks.resolve(packet.result);
      }
    });
    const cdp = (method, params = {}) => new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const result = await cdp("Runtime.evaluate", { expression, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "Browser evaluation failed.");
      return result.result.value;
    };
    const text = (part) => eventually(() => evaluate("document.body?.innerText.includes(" + JSON.stringify(part) + ")"), part);
    const navigate = async (path, label) => {
      await cdp("Page.navigate", { url: new URL(path, base).href });
      await text(label);
    };
    const viewport = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    const noOverflow = async () => assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), true);
    const setCookies = (cookies) => cdp("Network.setCookies", { cookies: [...cookies].map(([name, value]) => ({
      name, value, url: base, path: "/", secure: name.startsWith("__Secure-") || ["commentiq_guest", "commentiq_admin"].includes(name), httpOnly: true,
    })) });
    const change = (selector, value) => evaluate("(" + ((target, next) => {
      const input = document.querySelector(target);
      const prototype = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value").set.call(input, next);
      input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    }).toString() + ")(" + JSON.stringify(selector) + "," + JSON.stringify(value) + ")");
    const click = (selector) => evaluate("document.querySelector(" + JSON.stringify(selector) + ").click()");
    await cdp("Runtime.enable");
    await cdp("Network.enable");
    const mockScript = async (url, source) => {
      scriptResponses.set(url, Buffer.from(source).toString("base64"));
      await cdp("Fetch.enable", { patterns: [{ urlPattern: url }] });
    };
    return { cdp, click, evaluate, exceptions, change, mockScript, navigate, noOverflow, setCookies, stop, text, viewport };
  } catch (error) {
    await stop();
    throw error;
  }
}

export async function guestBrowserChecks(browser, guestCookies, analysisId) {
  await browser.setCookies(guestCookies);
  await browser.viewport(1440, 1000);
  await browser.navigate("/", "Make sense of your");
  await browser.text("0 of 5 free analyses remaining");
  await browser.noOverflow();
  const color = "getComputedStyle(document.body).backgroundColor";
  await browser.change('select[aria-label="Color theme"]', "dark");
  await eventually(() => browser.evaluate('document.documentElement.dataset.theme === "dark"'), "dark theme");
  assert.equal(await browser.evaluate(color), "rgb(25, 25, 24)");
  await browser.navigate("/?reload=1", "Make sense of your");
  await browser.text("0 of 5 free analyses remaining");
  assert.equal(await browser.evaluate('document.documentElement.dataset.theme'), "dark");
  await browser.change('select[aria-label="Color theme"]', "light");
  await eventually(() => browser.evaluate('document.documentElement.dataset.theme === "light"'), "light theme");
  assert.equal(await browser.evaluate(color), "rgb(248, 246, 241)");

  await browser.viewport(320, 700);
  await browser.noOverflow();
  await browser.viewport(390, 844);
  await browser.noOverflow();
  await browser.change('input[placeholder^="https:"]', "QaVideo1234");
  await browser.click(".hero-form button[type=submit]");
  await browser.text("You’ve used your 5 free analyses");
  assert.equal(await browser.evaluate("document.querySelector('dialog.modal').open"), true);
  await browser.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await eventually(() => browser.evaluate("!document.querySelector('dialog.modal').open"), "close quota dialog with Escape");
  await browser.navigate("/results?analysisId=" + analysisId, "Comment explorer");
  await browser.noOverflow();
  await browser.text("matching comments");
  await browser.change("#comment-explorer .filter-grid label:nth-child(2) select", "requests");
  await browser.text("1 matching comment");
  await browser.text("Category · Requests");
  await browser.change("#comment-explorer .filter-grid label:nth-child(3) select", "Negative");
  await browser.text("No comments match these filters.");
  await browser.navigate("/login", "Open your workspace");
  await eventually(async () => {
    const visible = await browser.evaluate('document.querySelector("input[name=password]")?.type === "text"');
    if (!visible) await browser.click('button[aria-label="Show password"]');
    return visible;
  }, "show password");
  await browser.noOverflow();
}

export async function memberBrowserChecks(browser, email, password) {
  await browser.viewport(768, 980);
  await browser.navigate("/login?callbackUrl=%2Fsettings", "Open your workspace");
  await browser.change('input[name="email"]', email);
  await browser.change('input[name="password"]', password);
  await browser.click('form button[type="submit"]');
  await browser.text("Default analysis options");
  assert.equal(await browser.evaluate("location.pathname"), "/settings");
  await browser.navigate("/dashboard", "Audience overview");
  await browser.noOverflow();
  await browser.click('button[aria-label="Open workspace navigation"]');
  assert.equal(await browser.evaluate("document.querySelector('.workspace-dialog').open"), true);
  await browser.click('.workspace-dialog a[href="/history"]');
  await browser.text("Analysis history");
  await browser.text("matching analyses");
  await browser.noOverflow();
  await browser.navigate("/settings", "Default analysis options");
  await browser.noOverflow();
  await eventually(() => browser.evaluate(`document.querySelector('button[aria-label="Sign out"]')?.disabled === false`), "sign-out button ready");
  await browser.click('button[aria-label="Sign out"]');
  await browser.text("Make sense of your");
  assert.deepEqual(browser.exceptions, []);
}

export async function adminBrowserChecks(browser, email, password) {
  await browser.viewport(1440, 900);
  await browser.navigate("/adminlogin", "Admin Portal");
  await eventually(() => browser.evaluate('document.querySelector(".admin-login button[type=submit]")?.disabled === false'), "admin sign-in ready");
  await browser.change('input[name="email"]', email);
  await browser.change('input[name="password"]', password);
  await browser.click('button[aria-label="Show password"]');
  assert.equal(await browser.evaluate('document.querySelector("#admin-password").type'), "text");
  await browser.click('button[aria-label="Hide password"]');
  await browser.click('.admin-login button[type="submit"]');
  await browser.text("Daily registrations");
  await browser.noOverflow();
  await browser.change('select[aria-label="Color theme"]', "dark");
  await eventually(() => browser.evaluate('document.documentElement.dataset.theme === "dark"'), "admin dark theme");
  await browser.viewport(390, 844);
  await browser.noOverflow();
  await browser.click('button[aria-label="Toggle administration navigation"]');
  await browser.click('nav[aria-label="Administration"] a[href="/admin/features"]');
  await browser.text("Platform switches");
  await browser.noOverflow();
  await browser.change('select[aria-label="Color theme"]', "light");
  await eventually(() => browser.evaluate('document.documentElement.dataset.theme === "light"'), "admin light theme");
  for (const [route, label] of Object.entries({
    recharge: "Pricing and checkout", users: "View profile", tokens: "Bulk promotional credits", payments: "Download CSV",
    analyses: "New analysis limits", categories: "Category definitions", "ai-settings": "Model and request settings",
    "guest-settings": "Guest limits and report access", website: "Website content", announcements: "Create announcement",
    support: "Support Management", reports: "Daily analyses", "audit-logs": "Download CSV", settings: "Configuration history",
  })) {
    await browser.navigate("/admin/" + route, label);
    await browser.noOverflow();
  }
  assert.equal(browser.exceptions.length, 0, browser.exceptions.join(", "));
  console.log("Chrome checks passed: member flow, admin sign-in, navigation, theme persistence and phone layouts across admin sections.");
}
