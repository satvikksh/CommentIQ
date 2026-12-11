import type { Prisma } from "@prisma/client";
import { getPlatformRecord, parsePlatform } from "./platform";
import { BillingProblem } from "@/lib/billing-error";
import { prisma } from "@/lib/prisma";
import { retryDatabase } from "@/lib/request-policy";
import type { Platform } from "@/lib/platform-contract";

export type AuditContext = { actor: string; reason: string; requestId: string };
type AuditEntry = AuditContext & { action: string; target: string; before?: unknown; after?: unknown; status?: string };
const json = (value: unknown) => value === undefined ? undefined : JSON.parse(JSON.stringify(value, (_key, item) =>
  typeof item === "bigint" ? item.toString() : item)) as Prisma.InputJsonValue;

export function audit(tx: Prisma.TransactionClient, entry: AuditEntry) {
  const { before, after, ...rest } = entry;
  return tx.adminAudit.create({ data: {
    ...rest, id: entry.requestId, status: entry.status ?? "SUCCESS", before: json(before), after: json(after),
  } });
}

export async function savePlatform(context: AuditContext, expectedVersion: number, change: (current: Platform) => unknown, action: string) {
  return retryDatabase(() => prisma.$transaction(async (tx) => {
    const current = await getPlatformRecord(tx);
    if (current.version !== expectedVersion) throw new BillingProblem("Settings changed. Reload before saving.", 409);
    const updated = parsePlatform(change(current.settings));
    const version = current.version + 1;
    if (current.version === 0) {
      await tx.platformVersion.create({ data: {
        id: "0", version: 0, data: current.settings, actor: context.actor, reason: "Initial defaults",
      } });
      await tx.platformSetting.create({ data: { id: "platform", version, data: updated } });
    } else {
      const result = await tx.platformSetting.updateMany({ where: { id: "platform", version: expectedVersion }, data: { version, data: updated } });
      if (!result.count) throw new BillingProblem("Settings changed. Reload before saving.", 409);
    }
    await tx.platformVersion.create({ data: { id: String(version), version, data: updated, actor: context.actor, reason: context.reason } });
    await audit(tx, { ...context, action, target: "platform", before: current.settings, after: updated });
    return { version, settings: updated };
  }));
}

