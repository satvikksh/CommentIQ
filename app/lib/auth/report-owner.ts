import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { getServerUser } from "./server";
import { getSessionUser } from "./session";
import { readGuest } from "../anonymousUsage";

export async function reportOwner(request?: NextRequest) {
  const user = request ? await getSessionUser(request) : await getServerUser();
  const guest = readGuest(request?.cookies ?? await cookies());
  return { userId: user?.id ?? null, guestId: guest?.id ?? null };
}
