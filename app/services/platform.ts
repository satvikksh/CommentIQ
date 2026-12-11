import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { BillingProblem } from "@/lib/billing-error";
import { platformDefaults, platformSchema, type Feature, type Platform } from "@/lib/platform-contract";

export function parsePlatform(data: unknown) {
  const validated = platformSchema.safeParse(data);
  if (!validated.success) throw new BillingProblem(validated.error.issues[0].message, 400, "INVALID_SETTINGS");
  return validated.data;
}

export async function getPlatformRecord(db: Prisma.TransactionClient = prisma) {
  const row = await db.platformSetting.findUnique({ where: { id: "platform" } });
  if (!row) return { version: 0, settings: platformDefaults() };
  const validated = platformSchema.safeParse(row.data);
  if (!validated.success) throw new BillingProblem("Platform configuration is unavailable.", 503);
  return { version: row.version, settings: validated.data };
}

const platformForRender = cache(async () => (await getPlatformRecord()).settings);

export async function getPlatform(db?: Prisma.TransactionClient) {
  return db ? (await getPlatformRecord(db)).settings : platformForRender();
}

export function assertFeature(settings: Platform, feature: Feature) {
  if (!settings.features[feature]) throw new BillingProblem("This feature is currently unavailable.", 403, "FEATURE_DISABLED");
}

export function assertOperational(settings: Platform) {
  if (settings.features.maintenance) throw new BillingProblem(settings.maintenance.message || "CommentIQ is in maintenance.", 503, "MAINTENANCE");
}

export async function activeAnnouncements(placement: "home" | "workspace" | "recharge", userId?: string, balance?: number) {
  const settings = await getPlatform();
  if (!settings.features.announcements) return [];
  const audiences: Prisma.AnnouncementWhereInput[] = [{ audience: "all" }, { audience: userId ? "registered" : "guest" }];
  if (userId) {
    audiences.push({ audience: "selected", userIds: { has: userId } });
    if (balance !== undefined) audiences.push({ audience: "low", lowBalance: { gte: balance } });
  }
  const now = new Date();
  return prisma.announcement.findMany({ where: {
    active: true, placement: { in: ["all", placement] },
    AND: [{ OR: audiences }, { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
      { OR: [{ endsAt: null }, { endsAt: { gt: now } }] }],
    ...(!settings.features.promotions ? { kind: { notIn: ["promotion", "free-tokens"] } } : {}),
  }, select: { id: true, title: true, message: true, actionLabel: true, actionUrl: true }, take: 5, orderBy: { createdAt: "desc" } });
}

