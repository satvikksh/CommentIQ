import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "./auth/session";
import { BillingProblem } from "./billing-error";
import { rateAllowed, sameOrigin } from "./request-policy";

type SessionUser = NonNullable<Awaited<ReturnType<typeof getSessionUser>>>;

export function billingJson(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

export function billingFailure(error: unknown) {
  if (error instanceof BillingProblem) {
    return billingJson({ success: false, error: error.message, code: error.code, orderId: error.orderId }, error.status);
  }
  console.error("Billing request could not be completed", error instanceof Error ? error.name : "Unknown error");
  return billingJson({ success: false, error: "Billing is temporarily unavailable." }, 503);
}

export function billingRoute(action: (req: NextRequest, user: SessionUser) => Promise<unknown>, options: { rate?: [string, number, number] } = {}) {
  return async (req: NextRequest) => {
    try {
      if (req.method !== "GET" && !sameOrigin(req)) throw new BillingProblem("Request origin is not allowed.", 403);
      const user = await getSessionUser(req);
      if (!user) throw new BillingProblem("Sign in to access your wallet.", 401);
      if (options.rate && !await rateAllowed(options.rate[0], user.id, options.rate[1], options.rate[2])) {
        throw new BillingProblem("Too many requests. Try again shortly.", 429, "RATE_LIMITED");
      }
      return billingJson({ success: true, data: await action(req, user) });
    } catch (error) {
      return billingFailure(error);
    }
  };
}
