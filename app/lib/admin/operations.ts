import type { NextRequest } from "next/server";
import { z } from "zod";
import { BillingProblem } from "@/lib/billing-error";
import { orderIdSchema, pricing, quoteRecharge } from "@/lib/cashfree";
import { prisma } from "@/lib/prisma";
import { rateAllowed, retryDatabase } from "@/lib/request-policy";
import { announcementSchema, categoryDefinition, packageDefinition, platformDefaults, type Platform } from "@/lib/platform-contract";
import { audit, savePlatform } from "@/services/admin-audit";
import { adminStatistics } from "@/services/admin-reporting";
import { adminUser, listAdminUsers, updateAdminUser, userIdSchema } from "@/services/admin-users";
import { bulkSelection, confirmBulk, previewBulk } from "@/services/admin-tokens";
import { adminPayment, adminPayments, initiateRefund, reconcileOrder } from "@/services/admin-payments";
import { getPlatformRecord, parsePlatform } from "@/services/platform";
import { adjustWallet, publicWallet } from "@/services/token-wallet";
import { adminRoute } from "./http";
import { checkAdminPassword } from "./session";
import { modelCatalog, testModel, validateModels } from "./catalog";
import { csvResponse } from "./csv";
import { assignSubscription, convertTokenWallet, previewTokenMigration } from "@/services/token-migration";
import { plans } from "@/lib/token-contract";
import { adminTokenMetrics } from "@/services/token-reporting";

export const settingsSections = {
  features: "features", "ai-settings": "ai", "guest-settings": "guest", analyses: "analysis",
  categories: "categories", packages: "packages", recharge: "packages", website: "website",
  pricing: "pricing", "token-settings": "tokens", maintenance: "maintenance",
} as const satisfies Record<string, keyof Platform>;

const reasonSchema = z.string().trim().min(8).max(500);
const note = z.object({ reason: reasonSchema, confirmed: z.literal(true) });
const change = note.extend({ version: z.number().int().nonnegative() });
const paging = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1) });
const auditQuery = paging.extend({ search: z.string().max(100).default(""), action: z.string().max(90).default(""),
  from: z.union([z.iso.date(), z.literal("")]).default(""), to: z.union([z.iso.date(), z.literal("")]).default("") });
const status = z.enum(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"]);
const priority = z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]);
const password = z.object({ password: z.string().min(1).max(72) });

async function reauthenticate(value: unknown, actor: string) {
  const input = password.parse(value);
  if (!await rateAllowed("admin-reauth", actor, 15, 300)) throw new BillingProblem("Too many password checks. Try again in five minutes.", 429);
  if (!await checkAdminPassword(input.password)) throw new BillingProblem("Administrator password verification failed.", 403);
}

export function adminOperations(req: NextRequest) {
  const [section, id, command, ...extra] = req.nextUrl.pathname.slice("/api/admin/".length).split("/");
  return adminRoute(async ({ input, requestId, actor, sessionId }) => {
    if (extra.length) throw new BillingProblem("Admin resource not found.", 404);
    const get = req.method === "GET";
    const body = z.record(z.string(), z.unknown()).parse(input);
    const context = (reason: string) => ({ requestId, actor, reason });
    const key = section === "tokens" && id === "settings" ? "tokens" : Object.hasOwn(settingsSections, section) ? settingsSections[section as keyof typeof settingsSections] : undefined;
    if (get) {
      if (section === "dashboard" || section === "reports") return adminStatistics(input);
      if (section === "tokens" && id === "settings") return getPlatformRecord();
      if (section === "tokens" && id === "metrics") return adminTokenMetrics();
      if (section === "tokens" && id === "migration") return previewTokenMigration(userIdSchema.parse(body.userId));
      if (section === "users" || section === "tokens") return id ? adminUser(id, input) : listAdminUsers(input);
      if (section === "payments") {
        if (id === "export") {
          const query = { ...body, limit: 50 };
          const first = await adminPayments({ ...query, page: 1 });
          const size = Math.min(100, Math.ceil(first.total / first.limit));
          if (first.total > 5000) throw new BillingProblem("Refine the payment filters to export at most 5,000 transactions.", 422);
          const rows = [...first.rows];
          for (let page = 2; page <= size; page++) rows.push(...(await adminPayments({ ...query, page })).rows);
          return csvResponse("commentiq-payments", [["Order ID", "Cashfree payment ID", "User", "Email", "Tokens", "Amount (paise)", "Currency", "Status", "Method", "Created"],
            ...rows.map((row) => [row.orderId, row.cashfreePaymentId, row.user?.name, row.user?.email, row.tokenQuantity, row.amountInPaise,
              row.currency, row.paymentStatus, row.paymentMethod, row.createdAt])]);
        }
        return id ? adminPayment(orderIdSchema.parse(id)) : adminPayments(input);
      }
      if (section === "audit-logs") {
        const query = auditQuery.parse(input);
        const where = {
          ...(query.search && { OR: ["actor", "target", "reason", "id"].map((field) => ({ [field]: { contains: query.search, mode: "insensitive" as const } })) }),
          ...(query.action && { action: { contains: query.action.toUpperCase() } }),
          ...(query.from || query.to ? { createdAt: { ...(query.from && { gte: new Date(query.from + "T00:00:00Z") }),
            ...(query.to && { lte: new Date(query.to + "T23:59:59.999Z") }) } } : {}),
        };
        const total = await prisma.adminAudit.count({ where });
        if (id === "export" && total > 5000) throw new BillingProblem("Refine the audit filters to export at most 5,000 entries.", 422);
        const rows = await prisma.adminAudit.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: id === "export" ? 5000 : 20, skip: id === "export" ? 0 : (query.page - 1) * 20 });
        return id === "export" ? csvResponse("commentiq-audit", [
          ["Timestamp", "Administrator", "Action", "Target", "Reason", "Request ID", "Status", "Previous value", "Updated value"],
          ...rows.map((row) => [row.createdAt, row.actor, row.action, row.target, row.reason, row.requestId, row.status, row.before, row.after]),
        ]) : { rows, total, page: query.page, limit: 20 };
      }
      if (section === "settings" && id === "history") {
        if (command) {
          const version = await prisma.platformVersion.findUnique({ where: { id: command } });
          if (!version) throw new BillingProblem("Configuration version not found.", 404);
          return version;
        }
        const { page } = paging.parse(input);
        const [rows, total] = await Promise.all([
          prisma.platformVersion.findMany({ select: { version: true, actor: true, reason: true, createdAt: true },
            orderBy: { version: "desc" }, take: 20, skip: (page - 1) * 20 }),
          prisma.platformVersion.count(),
        ]);
        return { rows, total, page, limit: 20 };
      }
      if (section === "announcements" || section === "support") {
        const { page } = paging.parse(input);
        if (section === "announcements") {
          const [rows, total] = await Promise.all([prisma.announcement.findMany({ orderBy: { createdAt: "desc" }, take: 20, skip: (page - 1) * 20 }),
            prisma.announcement.count()]);
          return { rows, total, page, limit: 20 };
        }
        if (id) {
          const ticket = await prisma.supportTicket.findUnique({ where: { id: userIdSchema.parse(id) } });
          if (!ticket) throw new BillingProblem("Ticket not found.", 404);
          return ticket;
        }
        const filter = status.optional().parse(body.status || undefined);
        const where = filter ? { status: filter } : {};
        const [rows, total] = await Promise.all([
          prisma.supportTicket.findMany({ where, orderBy: { updatedAt: "desc" }, take: 20, skip: (page - 1) * 20 }),
          prisma.supportTicket.count({ where }),
        ]);
        return { rows, total, page, limit: 20 };
      }
      if (section === "ai-settings" && id === "models") return modelCatalog((await getPlatformRecord()).settings.ai);
      if (key || section === "settings") return getPlatformRecord();
    }
    if (req.method === "POST" && (section === "billing" || section === "tokens" || section === "payments")) {
      const operation = section === "billing" ? body.action : section === "payments" ? command : id;
      if (section === "tokens" && operation === "migration") {
        const draft = note.extend({ userId: userIdSchema, revision: z.number().int().nonnegative(), ratio: z.number().int().min(1).max(1000) }).parse(body);
        await reauthenticate(body, actor);
        return convertTokenWallet(draft.userId, draft.revision, draft.ratio, context(draft.reason));
      }
      if (section === "tokens" && operation === "plan") {
        const draft = note.extend({ userId: userIdSchema, plan: z.enum(plans) }).parse(body);
        return assignSubscription(draft.userId, draft.plan, context(draft.reason));
      }
      if (operation === "adjust") {
        const draft = note.extend({ userId: userIdSchema, delta: z.number().int().min(-100_000).max(100_000).refine(Boolean),
          requestKey: z.uuid(), promotional: z.boolean().optional() }).parse(body);
        if (draft.promotional) {
          const { settings } = await getPlatformRecord();
          if (!settings.features.promotions || draft.delta <= 0 || draft.delta > settings.tokens.maxPromotion) {
            throw new BillingProblem("Promotional credits are unavailable or exceed the configured limit.", 403);
          }
        }
        return publicWallet(await adjustWallet(context(draft.reason), draft.userId, draft.delta, draft.requestKey,
          draft.promotional ? "PROMOTIONAL_CREDIT" : "TOKEN_ADJUSTMENT"));
      }
      if (operation === "bulk-credit") {
        if (body.phase === "preview") return previewBulk(bulkSelection.parse(body), context(reasonSchema.parse(body.reason)));
        const data = z.object({ key: z.uuid(), confirmed: z.literal(true) }).parse(body);
        return confirmBulk(data.key, sessionId, context("Confirm promotional token distribution"), () => reauthenticate(body, actor));
      }
      if (operation === "reconcile") return reconcileOrder(orderIdSchema.parse(id || body.orderId), context("Cashfree status verification"));
      if (operation === "refund") {
        const data = note.extend({ paise: z.number().int().min(1).max(2_147_483_647), key: z.uuid() }).parse(body);
        await reauthenticate(body, actor);
        return initiateRefund(orderIdSchema.parse(id), data.paise, data.key, context(data.reason));
      }
    }
    if (section === "users" && id && req.method === "PATCH") return updateAdminUser(id, body.action, context(note.parse(body).reason));
    if (section === "support" && id && req.method === "PATCH") {
      const draft = note.extend({ status, priority, message: z.string().trim().max(3000).default("") }).parse(body);
      return retryDatabase(() => prisma.$transaction(async (tx) => {
        const ticketId = userIdSchema.parse(id);
        const before = await tx.supportTicket.findUnique({ where: { id: ticketId } });
        if (!before) throw new BillingProblem("Ticket not found.", 404);
        const updated = await tx.supportTicket.update({ where: { id: ticketId }, data: {
          status: draft.status, priority: draft.priority, ...(draft.message && { messages: { push: {
            role: "support", text: draft.message, at: new Date().toISOString(),
          } } }),
        } });
        await audit(tx, { ...context(draft.reason), action: "SUPPORT_UPDATE", target: ticketId,
          before: { status: before.status, priority: before.priority }, after: { status: updated.status, priority: updated.priority, replied: !!draft.message } });
        return updated;
      }));
    }
    if (section === "announcements" && (req.method === "POST" || req.method === "PATCH")) {
      const { id: draftId, ...draft } = announcementSchema.parse(body.value);
      const { reason } = note.parse(body);
      return retryDatabase(() => prisma.$transaction(async (tx) => {
        const announcementId = id ? z.uuid().parse(id) : draftId ?? requestId;
        const before = await tx.announcement.findUnique({ where: { id: announcementId } });
        if (id && !before) throw new BillingProblem("Announcement not found.", 404);
        const fields = { ...draft, startsAt: draft.startsAt ? new Date(draft.startsAt) : null,
          endsAt: draft.endsAt ? new Date(draft.endsAt) : null };
        const updated = await tx.announcement.upsert({ where: { id: announcementId }, create: { ...fields, id: announcementId }, update: fields });
        await audit(tx, { ...context(reason), action: before ? "ANNOUNCEMENT_UPDATE" : "ANNOUNCEMENT_CREATE", target: announcementId, before, after: updated });
        return updated;
      }));
    }
    if (section === "ai-settings" && id === "test" && req.method === "POST") {
      if (!await rateAllowed("admin-ai-test", actor, 5, 300)) throw new BillingProblem("Too many connection tests.", 429);
      const { settings } = await getPlatformRecord();
      return testModel(settings.ai);
    }
    if ((key || section === "settings") && (req.method === "PATCH" || req.method === "POST")) {
      const { version, reason } = change.parse(body);
      if (section === "settings" && id === "restore") {
        await reauthenticate(body, actor);
        const target = z.number().int().nonnegative().parse(body.restoreVersion);
        const previous = await prisma.platformVersion.findUnique({ where: { id: String(target) } });
        if (!previous) throw new BillingProblem("Configuration version not found.", 404);
        return savePlatform(context(reason), version, (current) => {
          const restored = parsePlatform(previous.data);
          const disabledCategories = current.categories.filter(({ id }) => !restored.categories.some((item) => item.id === id));
          const archivedPackages = current.packages.filter(({ id }) => !restored.packages.some((item) => item.id === id));
          return { ...restored, categories: [...restored.categories, ...disabledCategories.map((item) => ({ ...item, active: false, archived: true }))],
            packages: [...restored.packages, ...archivedPackages.map((item) => ({ ...item, active: false, archived: true }))] };
        }, "SETTINGS_RESTORE");
      }
      const sectionKey = key ?? z.enum(Object.keys(platformDefaults()) as [keyof Platform, ...(keyof Platform)[]]).parse(body.section);
      const current = await getPlatformRecord();
      let value = body.reset === true ? platformDefaults()[sectionKey] : body.value;
      if (sectionKey === "features" || sectionKey === "maintenance" || sectionKey === "ai") await reauthenticate(body, actor);
      if ((sectionKey === "packages" || sectionKey === "categories") && (id || req.method === "POST")) {
        const item = sectionKey === "packages" ? packageDefinition.parse(body.value) : categoryDefinition.parse(body.value);
        const list = current.settings[sectionKey];
        if (id && (item.id !== id || !list.some((candidate) => candidate.id === id))) {
          throw new BillingProblem("Edit an existing record without changing its ID.", 422);
        }
        value = [...list.filter((candidate) => candidate.id !== id), item];
      }
      const next = parsePlatform({ ...current.settings, [sectionKey]: value });
      if (sectionKey === "categories" && current.settings.categories.some(({ id }) => !next.categories.some((item) => item.id === id))) {
        if (body.reset === true) next.categories.push(...current.settings.categories.filter(({ id }) => !next.categories.some((item) => item.id === id))
          .map((item) => ({ ...item, active: false, archived: true })));
        else throw new BillingProblem("Keep stable category IDs and disable unused categories.", 422);
      }
      if (sectionKey === "packages" && current.settings.packages.some(({ id }) => !next.packages.some((item) => item.id === id))) {
        if (body.reset === true) next.packages.push(...current.settings.packages.filter(({ id }) => !next.packages.some((item) => item.id === id))
          .map((item) => ({ ...item, archived: true, active: false })));
        else throw new BillingProblem("Archive packages to retain their historical IDs.", 422);
      }
      if (sectionKey === "ai") await validateModels(next.ai);
      if (sectionKey === "pricing" || sectionKey === "packages") {
        const limits = pricing(next);
        if (limits.minPaise !== next.pricing.minPaise || limits.maxPaise !== next.pricing.maxPaise) {
          throw new BillingProblem("Recharge amount limits exceed the configured Cashfree bounds.", 422);
        }
        for (const item of next.packages.filter((entry) => entry.active && !entry.archived)) {
          const probe = { ...next, features: { ...next.features, recharge: true, promotions: true },
            packages: [{ ...item, startsAt: "", endsAt: "" }] };
          quoteRecharge(probe, { packageId: item.id });
        }
      }
      return savePlatform(context(reason), version, (snapshot) => ({ ...snapshot, [sectionKey]: next[sectionKey] }),
        (body.reset === true ? "DEFAULTS_RESTORE_" : "SETTINGS_UPDATE_") + sectionKey.toUpperCase());
    }
    throw new BillingProblem("Admin resource not found.", 404);
  })(req);
}

