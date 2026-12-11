import { z } from "zod";
import { billingRoute } from "@/lib/billing-http";
import { BillingProblem } from "@/lib/billing-error";
import { orderIdSchema } from "@/lib/cashfree";
import { objectIdPattern, readJsonBody, retryDatabase } from "@/lib/request-policy";
import { prisma } from "@/lib/prisma";
import { assertFeature, assertOperational, getPlatform } from "@/services/platform";

const id = z.string().regex(objectIdPattern);
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), subject: z.string().trim().min(4).max(120), description: z.string().trim().min(10).max(3000),
    orderId: z.union([orderIdSchema, z.literal("")]).optional(), analysisId: z.union([id, z.literal("")]).optional() }),
  z.object({ action: z.literal("reply"), id, message: z.string().trim().min(1).max(3000) }),
]);

export const GET = billingRoute(async (req, user) => {
  assertFeature(await getPlatform(), "support");
  const result = z.coerce.number().int().min(1).max(10000).safeParse(req.nextUrl.searchParams.get("page") ?? "1");
  if (!result.success) throw new BillingProblem("Invalid ticket page.", 400);
  const page = result.data, limit = 15;
  const where = { userId: user.id };
  const [rows, total] = await Promise.all([prisma.supportTicket.findMany({ where, orderBy: { updatedAt: "desc" }, take: limit, skip: (page - 1) * limit }),
    prisma.supportTicket.count({ where })]);
  return { rows, total, page, limit };
});

export const POST = billingRoute(async (req, user) => {
  const settings = await getPlatform();
  assertOperational(settings); assertFeature(settings, "support");
  const parsed = input.safeParse(await readJsonBody(req));
  if (!parsed.success) throw new BillingProblem("Check the ticket details and try again.", 400);
  const draft = parsed.data;
  return retryDatabase(() => prisma.$transaction(async (tx) => {
    if (draft.action === "reply") {
      const ticket = await tx.supportTicket.findFirst({ where: { id: draft.id, userId: user.id } });
      if (!ticket) throw new BillingProblem("Ticket not found.", 404);
      if (ticket.status === "CLOSED") throw new BillingProblem("This ticket has been closed.", 409);
      return tx.supportTicket.update({ where: { id: draft.id }, data: { messages: { push: {
        role: "customer", text: draft.message, at: new Date().toISOString(),
      } } } });
    }
    const [order, report] = await Promise.all([
      draft.orderId ? tx.paymentTransaction.findFirst({ where: { orderId: draft.orderId, userId: user.id }, select: { orderId: true } }) : true,
      draft.analysisId ? tx.analysis.findFirst({ where: { id: draft.analysisId, userId: user.id }, select: { id: true } }) : true,
    ]);
    if (!order || !report) throw new BillingProblem("The linked order or analysis was not found.", 404);
    return tx.supportTicket.create({ data: { userId: user.id, subject: draft.subject, description: draft.description,
      orderId: draft.orderId || null, analysisId: draft.analysisId || null, messages: [] } });
  }));
}, { rate: ["support-write", 15, 600] });

