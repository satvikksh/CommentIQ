import { z } from "zod";
import { insightOptions } from "./analysis-contract";

export const settingsSchema = z.object({
  theme: z.enum(["system", "light", "dark"]).optional(),
  notifications: z.boolean().optional(),
  emailNotifications: z.boolean().optional(),
  aiPreferences: z.partialRecord(z.enum(Object.keys(insightOptions) as [string, ...string[]]), z.boolean()).optional(),
  exportPreferences: z.object({ format: z.enum(["csv", "json", "pdf"]) }).optional(),
});
export const profileSchema = z.object({
  name: z.string().trim().min(2, "Enter your full name.").max(100).optional(),
  image: z.union([z.url().refine((value) => value.startsWith("https://"), "Use an HTTPS image URL."), z.null()]).optional(),
});
