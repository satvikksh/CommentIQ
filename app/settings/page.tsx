import type { Metadata } from "next";
import { cookies } from "next/headers";
import { requireUser } from "@/lib/auth/server";
import { prisma } from "@/lib/prisma";
import { normalizeTheme } from "@/lib/theme";
import Workbench from "@/components/layout/Workbench";
import SettingsForm from "@/components/dashboard/SettingsForm";

export const metadata: Metadata = { title: "Settings" };

export default async function Settings() {
  const { id } = await requireUser();
  const [settings, jar] = await Promise.all([prisma.settings.findUnique({ where: { userId: id } }), cookies()]);
  const theme = normalizeTheme(settings?.theme ?? jar.get("commentiq_theme")?.value);
  return <Workbench><div className="narrow stack">
    <h1>Settings</h1>
    <SettingsForm initial={{
      theme, notifications: settings?.notifications ?? true, emailNotifications: settings?.emailNotifications ?? true,
      aiPreferences: settings?.aiPreferences as Record<string, boolean> | null ?? {},
      format: (settings?.exportPreferences as { format?: string } | null)?.format ?? "csv",
    }} />
  </div></Workbench>;
}
