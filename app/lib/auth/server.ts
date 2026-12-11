import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { accountForSession } from "./session";
import { safeCallback } from "./validation";

export const getServerUser = cache(async () => {
  return accountForSession(await headers());
});

export async function requireUser() {
  const user = await getServerUser();
  if (!user) redirect("/login?callbackUrl=" + encodeURIComponent(safeCallback((await headers()).get("x-commentiq-path"))));
  return user;
}
