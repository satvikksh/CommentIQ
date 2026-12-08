import { cache } from "react";
import { cookies } from "next/headers";
import { getServerUser } from "./auth/server";
import { prisma } from "./prisma";
import { normalizeTheme } from "./theme";

export const getInitialTheme = cache(async () => {
  const choice = (await cookies()).get("commentiq_theme")?.value;
  if (choice) return normalizeTheme(choice);
  const user = await getServerUser();
  const settings = user ? await prisma.settings.findUnique({ where: { userId: user.id }, select: { theme: true } }) : null;
  return normalizeTheme(settings?.theme);
});
