import { createHmac, createHash } from "node:crypto";
import { isIP } from "node:net";
import type { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";

export const objectIdPattern = /^[a-f\d]{24}$/i;

export function stableId(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24);
}

export function sameOrigin(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (req.headers.get("sec-fetch-site") === "cross-site") return false;
  if (!origin) return true;
  const authUrl = process.env.BETTER_AUTH_URL;
  return origin === req.nextUrl.origin || (authUrl && origin === new URL(authUrl).origin);
}

export async function retryDatabase<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= 5 || !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        !["P2002", "P2034"].includes(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 15 * 2 ** attempt + Math.random() * 30));
    }
  }
}

export function requestIp(req: NextRequest) {
  const header = process.env.TRUSTED_IP_HEADER?.trim();
  const ip = header && req.headers.get(header)?.trim();
  return ip && isIP(ip) ? ip : null;
}

export async function rateAllowed(scope: string, identity: string, max: number, seconds: number) {
  const window = Math.floor(Date.now() / (seconds * 1000));
  const id = createHmac("sha256", process.env.BETTER_AUTH_SECRET ?? "").update(JSON.stringify([scope, identity, window])).digest("hex");
  const expiresAt = new Date((window + 1) * seconds * 1000);
  const result = await retryDatabase(() => prisma.requestLimit.upsert({
    where: { id }, create: { id, count: 1, expiresAt }, update: { count: { increment: 1 } }, select: { count: true },
  }));
  return result.count <= max;
}

export async function readLimitedBody(req: Request, maxBytes: number): Promise<Buffer | null> {
  if (Number(req.headers.get("content-length")) > maxBytes || !req.body) return null;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function readJsonBody(req: NextRequest, maxBytes = 16_384): Promise<unknown> {
  const contentType = req.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") return null;
  const body = await readLimitedBody(req, maxBytes);
  if (!body) return null;
  try { return JSON.parse(body.toString("utf8")) as unknown; } catch { return null; }
}
