import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { compare } from "bcryptjs";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { audit } from "@/services/admin-audit";
import { prisma } from "@/lib/prisma";
import { BillingProblem } from "@/lib/billing-error";
import { rateAllowed, requestIp, sameOrigin } from "@/lib/request-policy";

const cookieName = "commentiq_admin";
const sessionSeconds = 8 * 60 * 60;
const rawEmail = () => process.env.ADMIN_EMAIL?.trim().toLowerCase() ?? "";
const secret = () => process.env.ADMIN_SESSION_SECRET?.trim() ?? "";
const emailSchema = z.email();
const bcryptHash = /^\$2[aby]\$(?:1[0-5]|0[8-9])\$[./A-Za-z0-9]{53}$/;

type LoginChecks = { emailMatches?: boolean; passwordMatches?: boolean; sessionCreated?: boolean; configurationIssue?: string };
type LoginStage = "request_body" | "origin" | "configuration" | "rate_limit" | "credentials" | "session" | "success";
type PasswordSource = { mode: "hash" | "password"; value: string };

export function adminAuthDebug(stage: LoginStage, checks: LoginChecks = {}) {
  if (process.env.ADMIN_AUTH_DEBUG !== "true") return;
  console.info("CommentIQ admin authentication", {
    stage,
    emailConfigured: Boolean(rawEmail()),
    passwordConfigured: Boolean(process.env.ADMIN_PASSWORD),
    passwordHashConfigured: Boolean(process.env.ADMIN_PASSWORD_HASH?.trim()),
    sessionSecretConfigured: Boolean(secret()),
    ...checks,
  });
}

function configurationError() {
  return new BillingProblem("Administrator sign-in is temporarily unavailable due to server configuration.", 503, "ADMIN_CONFIGURATION");
}

function fingerprint(token: string) {
  const key = secret();
  return key.length >= 32 ? createHmac("sha256", key).update(token).digest("hex") : null;
}

function passwordConfiguration(): PasswordSource | { issue: string } {
  const configuredHash = process.env.ADMIN_PASSWORD_HASH?.trim();
  if (configuredHash) {
    const hash = configuredHash.startsWith("bcrypt-base64:") ?
      Buffer.from(configuredHash.slice("bcrypt-base64:".length), "base64").toString("utf8") : configuredHash;
    if (!bcryptHash.test(hash)) return { issue: "invalid_password_hash" };
    return { mode: "hash", value: hash };
  }
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return { issue: "missing_password" };
  if (Buffer.byteLength(password) > 72) return { issue: "invalid_password_length" };
  return { mode: "password", value: password };
}

async function verifyPassword(password: string, configured: PasswordSource) {
  if (password.length === 0 || Buffer.byteLength(password) > 72) return false;
  if (configured.mode === "hash") return compare(password, configured.value);
  const salt = "commentiq-admin-password";
  return timingSafeEqual(scryptSync(password, salt, 32), scryptSync(configured.value, salt, 32));
}

export async function checkAdminPassword(password: string) {
  const configured = passwordConfiguration();
  if ("issue" in configured) {
    adminAuthDebug("configuration", { configurationIssue: configured.issue });
    throw configurationError();
  }
  return verifyPassword(password, configured);
}

async function sessionFor(raw?: string) {
  if (!raw || !/^[a-zA-Z0-9_-]{43}$/.test(raw)) return null;
  const id = fingerprint(raw);
  if (!id) return null;
  return prisma.adminSession.findFirst({ where: { id, email: rawEmail(), expiresAt: { gt: new Date() } },
    select: { id: true, email: true, expiresAt: true } });
}

export const readAdminSession = async (request?: NextRequest) => sessionFor((request ? request.cookies : await cookies()).get(cookieName)?.value);

export async function requireAdmin(request?: NextRequest) {
  const admin = await readAdminSession(request);
  if (admin) return admin;
  if (request) throw new BillingProblem("Administrator sign-in is required.", 401);
  redirect("/adminlogin");
}

export function requireAdminOrigin(req: NextRequest) {
  const origin = req.headers.get("origin");
  const configured = process.env.BETTER_AUTH_URL;
  const expected = configured ? new URL(configured).origin : req.nextUrl.origin;
  const sameLocalOrigin = process.env.NODE_ENV === "development" && origin === req.nextUrl.origin &&
    ["localhost", "127.0.0.1", "[::1]"].includes(req.nextUrl.hostname);
  if (!origin || (origin !== expected && !sameLocalOrigin) || !sameOrigin(req)) {
    throw new BillingProblem("Request origin is not allowed.", 403);
  }
}

export async function adminLogin(req: NextRequest, email: string, password: string) {
  let stage: LoginStage = "origin";
  const checks: LoginChecks = {};
  try {
    requireAdminOrigin(req);
    stage = "configuration";
    const administrator = rawEmail();
    const validEmail = emailSchema.safeParse(administrator).success;
    const administratorFingerprint = fingerprint(administrator);
    const configured = passwordConfiguration();
    if (!validEmail || !administratorFingerprint || "issue" in configured) {
      checks.configurationIssue = !validEmail ? "missing_or_invalid_email" :
        !administratorFingerprint ? "missing_or_short_session_secret" : ("issue" in configured ? configured.issue : undefined);
      throw configurationError();
    }

    stage = "rate_limit";
    const ip = requestIp(req);
    const [accountAllowed, networkAllowed] = await Promise.all([
      rateAllowed("admin-login", "portal", 24, 900),
      ip ? rateAllowed("admin-login-network", ip, 8, 900) : true,
    ]);
    if (!accountAllowed || !networkAllowed) throw new BillingProblem("Too many sign-in attempts. Try again later.", 429);

    stage = "credentials";
    const normalized = email.trim().toLowerCase();
    checks.emailMatches = timingSafeEqual(Buffer.from(fingerprint(normalized)!), Buffer.from(administratorFingerprint));
    checks.passwordMatches = await verifyPassword(password, configured);
    if (!checks.emailMatches || !checks.passwordMatches) {
      await audit(prisma, { actor: administrator, requestId: randomUUID(), action: "ADMIN_SIGN_IN", target: "admin",
        reason: "Administrator credential check", status: "DENIED" });
      throw new BillingProblem("Invalid administrator credentials.", 401);
    }

    stage = "session";
    checks.sessionCreated = false;
    const token = randomBytes(32).toString("base64url");
    const previous = await readAdminSession(req);
    await prisma.$transaction(async (tx) => {
      if (previous) await tx.adminSession.deleteMany({ where: { id: previous.id } });
      await tx.adminSession.deleteMany({ where: { expiresAt: { lte: new Date() } } });
      await tx.adminSession.create({ data: { id: fingerprint(token)!, email: administrator, expiresAt: new Date(Date.now() + sessionSeconds * 1000) } });
      await audit(tx, { actor: administrator, requestId: randomUUID(), action: "ADMIN_SIGN_IN", target: "admin", reason: "Administrator credential check" });
    });
    checks.sessionCreated = true;
    stage = "success";
    return token;
  } finally {
    adminAuthDebug(stage, checks);
  }
}

export function setAdminCookie(response: NextResponse, token = "") {
  response.cookies.set(cookieName, token, {
    path: "/", httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production",
    maxAge: token ? sessionSeconds : 0,
  });
}

