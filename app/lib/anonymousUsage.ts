import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { prisma } from "./prisma";
import { retryDatabase } from "./request-policy";

import { DEFAULT_GUEST_ATTEMPTS } from "./analysis-contract";
const guestCookie = "commentiq_guest";

function signature(value: string) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("Guest cookie signing is unavailable.");
  return createHmac("sha256", secret).update(value).digest("base64url");
}

function readSigned(raw?: string) {
  if (!raw || raw.length > 1024) return null;
  const [value, mac, extra] = raw.split(".");
  if (!value || !mac || extra !== undefined) return null;
  const expected = Buffer.from(signature(value));
  const received = Buffer.from(mac);
  return expected.length === received.length && timingSafeEqual(expected, received) ? value : null;
}

export function readGuest(cookies: Pick<NextRequest["cookies"], "get">) {
  const id = readSigned(cookies.get(guestCookie)?.value);
  if (id && /^[A-Za-z0-9_-]{24,60}$/.test(id)) return { id, legacyCount: 0 };
  const legacy = readSigned(cookies.get("commentiq_anon_usage")?.value);
  if (!legacy) return null;
  try {
    const count = Number(JSON.parse(Buffer.from(legacy, "base64url").toString("utf8")).count);
    return { id: signature("legacy:" + legacy), legacyCount: Number.isSafeInteger(count) ? Math.max(0, Math.min(DEFAULT_GUEST_ATTEMPTS, count)) : 0 };
  } catch {
    return null;
  }
}

export function setGuestCookie(response: NextResponse, id = randomUUID().toString()) {
  response.cookies.set(guestCookie, id + "." + signature(id), {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
    maxAge: 365 * 24 * 60 * 60, path: "/",
  });
  response.cookies.set("commentiq_anon_usage", "", { maxAge: 0, path: "/" });
}

export async function claimGuest(guestId: string, userId: string) {
  await retryDatabase(() => prisma.$transaction(async (tx) => {
    const claimed = await tx.guestUsage.updateMany({
      where: { id: guestId },
      data: { claimVersion: { increment: 1 } },
    });
    if (!claimed.count) return;
    await tx.analysisJob.updateMany({ where: { guestId, userId: null }, data: { userId } });
    const reports = await tx.analysis.findMany({
      where: { guestId, userId: null, status: { in: ["completed", "incomplete"] } },
      select: { id: true, videoId: true, createdAt: true },
    });
    await tx.analysis.updateMany({ where: { guestId, userId: null }, data: { userId, guestId: null } });
    if (reports.length) await tx.history.createMany({
      data: reports.map((report) => ({ userId, analysisId: report.id, videoId: report.videoId, createdAt: report.createdAt })),
    });
  }));
}
