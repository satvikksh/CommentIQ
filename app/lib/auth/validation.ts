import { z } from "zod";

export const passwordSchema = z.string().min(12, "Use at least 12 characters.").max(128, "Use at most 128 characters.")
  .regex(/\p{Ll}/u, "Add a lowercase letter.").regex(/\p{Lu}/u, "Add an uppercase letter.")
  .regex(/[\p{N}\p{P}\p{S}]/u, "Add a number or symbol.");

export const registrationSchema = z.object({
  name: z.string().trim().min(2, "Enter your full name.").max(100),
  email: z.email("Enter a valid email address."),
  password: passwordSchema,
  confirmPassword: z.string(),
  termsAccepted: z.literal(true, { error: "Accept the terms to create an account." }),
}).refine((data) => data.password === data.confirmPassword, { path: ["confirmPassword"], error: "Passwords do not match." });

export function safeCallback(value?: string | null) {
  if (!value?.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u001F]/.test(value)) return "/dashboard";
  const path = new URL(value, "https://commentiq.invalid").pathname;
  return ["/login", "/register", "/forgot-password", "/reset-password"].includes(path) ? "/dashboard" : value;
}
