import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { compare } from "bcryptjs";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { NextRequest, NextResponse } from "next/server";
import { audit } from "@/services/admin-audit";
import { prisma } from "@/lib/prisma";
import { BillingProblem } from "@/lib/billing-error";
import { rateAllowed, requestIp, sameOrigin } from "@/lib/request-policy";

const cookieName = "commentiq_admin";
const sessionSeconds = 8 * 60 * 60;
const dummyHash = "$2b$12$SqDMF0j.KIwyLfLcCjnIneiAxdpKjRRkG.96cpVVs4U/Qx47MRlQ.";
const rawEmail = () => process.env.ADMIN_EMAIL?.trim().toLowerCase() ?? "";
const secret = () => process.env.ADMIN_SESSION_SECRET?.trim() ?? "";

function fingerprint(token: string) {
  const key = secret();
  return key.length >= 32 ? createHmac("sha256", key).update(token).digest("hex") : null;
}

export async function checkAdminPassword(password: string) {
  if (password.length === 0 || Buffer.byteLength(password) > 72) return false;
  const configuredHash = process.env.ADMIN_PASSWORD_HASH?.trim();
  if (configuredHash) {
    const hash = configuredHash.startsWith("bcrypt-base64:") ?
      Buffer.from(configuredHash.slice("bcrypt-base64:".length), "base64").toString("utf8") : configuredHash;
    if (!/^\$2[aby]\$(?:1[0-5]|0[8-9])\$[./A-Za-z0-9]{53}$/.test(hash)) return false;
    return compare(password, hash);
  }
  const configured = process.env.NODE_ENV === "production" ? undefined : process.env.ADMIN_PASSWORD;
  if (!configured) {
    await compare(password, dummyHash).catch(() => false);
    return false;
  }
  const salt = "commentiq-admin-local-password";
  return timingSafeEqual(scryptSync(password, salt, 32), scryptSync(configured, salt, 32));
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
  requireAdminOrigin(req);
  if (!rawEmail() || !fingerprint("configuration")) throw new BillingProblem("Administrator sign-in is unavailable.", 503);
  const ip = requestIp(req);
  const [accountAllowed, networkAllowed] = await Promise.all([
    rateAllowed("admin-login", "portal", 24, 900),
    ip ? rateAllowed("admin-login-network", ip, 8, 900) : true,
  ]);
  if (!accountAllowed || !networkAllowed) throw new BillingProblem("Too many sign-in attempts. Try again later.", 429);
  const normalized = email.trim().toLowerCase();
  const emailMatches = timingSafeEqual(Buffer.from(fingerprint(normalized)!), Buffer.from(fingerprint(rawEmail())!));
  const passwordMatches = await checkAdminPassword(password);
  if (!emailMatches || !passwordMatches) {
    await audit(prisma, { actor: rawEmail(), requestId: randomUUID(), action: "ADMIN_SIGN_IN", target: "admin",
      reason: "Administrator credential check", status: "DENIED" });
    throw new BillingProblem("Invalid administrator credentials.", 401);
  }
  const token = randomBytes(32).toString("base64url");
  const previous = await readAdminSession(req);
  await prisma.$transaction(async (tx) => {
    if (previous) await tx.adminSession.deleteMany({ where: { id: previous.id } });
    await tx.adminSession.deleteMany({ where: { expiresAt: { lte: new Date() } } });
    await tx.adminSession.create({ data: { id: fingerprint(token)!, email: normalized, expiresAt: new Date(Date.now() + sessionSeconds * 1000) } });
    await audit(tx, { actor: normalized, requestId: randomUUID(), action: "ADMIN_SIGN_IN", target: "admin", reason: "Administrator credential check" });
  });
  return token;
}

export function setAdminCookie(response: NextResponse, token = "") {
  response.cookies.set(cookieName, token, {
    path: "/", httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production",
    maxAge: token ? sessionSeconds : 0,
  });
}

