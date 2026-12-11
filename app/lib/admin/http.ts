import { ZodError } from "zod";
import { OpenRouterError } from "@/lib/openrouter/client";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { billingFailure, billingJson } from "@/lib/billing-http";
import { BillingProblem } from "@/lib/billing-error";
import { rateAllowed, readJsonBody } from "@/lib/request-policy";
import { requireAdmin, requireAdminOrigin } from "./session";

export function adminRoute<T>(work: (context: {
  req: NextRequest; actor: string; sessionId: string; input: unknown; requestId: string;
}) => Promise<T>) {
  return async (req: NextRequest) => {
    try {
      const admin = await requireAdmin(req);
      if (req.method !== "GET") {
        requireAdminOrigin(req);
        if (!await rateAllowed("admin-write", admin.email, 90, 60)) throw new BillingProblem("Too many admin requests.", 429);
      }
      const input = req.method === "GET" ? Object.fromEntries(req.nextUrl.searchParams) : await readJsonBody(req, 120_000);
      const result = await work({ req, actor: admin.email, sessionId: admin.id, input, requestId: randomUUID() });
      return result instanceof Response ? result : billingJson({ success: true, data: result });
    } catch (error) {
      if (error instanceof ZodError) return billingFailure(new BillingProblem(error.issues[0].message, 400));
      if (error instanceof OpenRouterError) return billingFailure(new BillingProblem(error.message, error.status >= 500 ? 503 : 422));
      return billingFailure(error);
    }
  };
}

