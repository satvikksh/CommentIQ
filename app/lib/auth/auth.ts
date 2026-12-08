import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { NextRequest } from "next/server";
import { prisma } from "../prisma";
import { claimGuest, readGuest } from "../anonymousUsage";
import { rateAllowed } from "../request-policy";
import { passwordSchema, registrationSchema } from "./validation";

export const recoveryConfigured = Boolean(process.env.PASSWORD_RESET_WEBHOOK_URL?.trim());

export const auth = betterAuth({
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL,
  // Better Auth also reads BETTER_AUTH_TRUSTED_ORIGINS for deployment-specific origins.
  trustedOrigins: process.env.NODE_ENV === "development"
    ? ["http://localhost:3000", "http://localhost:3001"]
    : [],
  database: prismaAdapter(prisma, { provider: "mongodb", transaction: true }),
  advanced: {
    database: { generateId: false },
    ipAddress: { ipAddressHeaders: process.env.TRUSTED_IP_HEADER ? [process.env.TRUSTED_IP_HEADER] : [] },
  },
  verification: { storeIdentifier: "hashed" },
  session: { expiresIn: 30 * 24 * 60 * 60, updateAge: 24 * 60 * 60 },
  user: { additionalFields: { termsAccepted: { type: "boolean", required: false } } },
  rateLimit: {
    enabled: true,
    customRules: {
      "/sign-up/email": { window: 60, max: 20 },
      "/sign-in/email": { window: 60, max: 25 },
      "/request-password-reset": { window: 60, max: 15 },
      "/reset-password": { window: 60, max: 20 },
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      const paths = ["/sign-up/email", "/sign-in/email", "/request-password-reset"];
      if (paths.includes(ctx.path) && typeof ctx.body?.email === "string") {
        const email = ctx.body.email.trim().toLowerCase();
        if (!await rateAllowed("auth" + ctx.path, email, ctx.path === "/request-password-reset" ? 4 : 15, 900)) {
          throw new APIError("TOO_MANY_REQUESTS", { message: "Too many requests. Try again later." });
        }
        ctx.body = { ...ctx.body, email };
      }
      if (ctx.path === "/sign-up/email") {
        const valid = registrationSchema.safeParse(ctx.body);
        if (!valid.success) throw new APIError("BAD_REQUEST", { message: valid.error.issues[0].message });
        ctx.body = { ...ctx.body, name: valid.data.name };
      }
      if (ctx.path === "/reset-password" && ctx.method === "POST") {
        const valid = passwordSchema.safeParse(ctx.body?.newPassword);
        if (!valid.success) throw new APIError("BAD_REQUEST", { message: valid.error.issues[0].message });
      }
      if (ctx.path === "/request-password-reset" && !recoveryConfigured) {
        throw new APIError("SERVICE_UNAVAILABLE", { message: "Password reset email is currently unavailable." });
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (!["/sign-up/email", "/sign-in/email"].includes(ctx.path) || !ctx.context.newSession || !ctx.request) return;
      const guest = readGuest(new NextRequest(ctx.request.url, { headers: ctx.request.headers }).cookies);
      if (!guest) return;
      try {
        await claimGuest(guest.id, ctx.context.newSession.user.id);
      } catch {
        console.error("Guest report transfer could not be completed");
      }
    }),
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 12,
    maxPasswordLength: 128,
    resetPasswordTokenExpiresIn: 1800,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: recoveryConfigured ? async ({ user, url }) => {
      try {
        const response = await fetch(process.env.PASSWORD_RESET_WEBHOOK_URL!, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
          headers: {
            "Content-Type": "application/json",
            ...(process.env.PASSWORD_RESET_WEBHOOK_SECRET ? { Authorization: "Bearer " + process.env.PASSWORD_RESET_WEBHOOK_SECRET } : {}),
          },
          body: JSON.stringify({ email: user.email, name: user.name, resetUrl: url }),
        });
        if (!response.ok) throw new Error("Email provider rejected the request.");
      } catch {
        throw new APIError("SERVICE_UNAVAILABLE", { message: "Password reset email could not be requested. Try again later." });
      }
    } : undefined,
  },
});
