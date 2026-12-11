import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";

const privateRoutes = /^\/(dashboard|history|settings|profile|bookmarks|reports|report|ai|recharge|support)(?:\/|$)/;

export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname + req.nextUrl.search;
  if (privateRoutes.test(req.nextUrl.pathname) && !getSessionCookie(req)) {
    const login = new URL("/login", req.url);
    login.searchParams.set("callbackUrl", path);
    return NextResponse.redirect(login);
  }
  const headers = new Headers(req.headers);
  headers.set("x-commentiq-path", path);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/((?!api/|_next/|.*\\.[^/]+$).*)"],
};
