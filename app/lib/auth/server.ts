import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "./auth";
import { safeCallback } from "./validation";

export const getServerUser = cache(async () => {
  const session = await auth.api.getSession({ headers: await headers() });
  return session?.user ?? null;
});

export async function requireUser() {
  const user = await getServerUser();
  if (!user) redirect("/login?callbackUrl=" + encodeURIComponent(safeCallback((await headers()).get("x-commentiq-path"))));
  return user;
}
