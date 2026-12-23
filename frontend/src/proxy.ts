import { NextResponse, type NextRequest } from "next/server";

import { HINT_COOKIE, roleFromHint } from "@/lib/session/hint";
import { loginPath } from "@/lib/session/next-path";

/*
 * An optimistic check on /admin, read from the session hint cookie alone:
 * Proxy runs before every matched request, prefetches included, so it makes
 * no API call. It spares a non-admin the admin shell; it is not the guard.
 * The page checks the role in the access token, and the API checks the role
 * in the database on every admin call.
 */
export function proxy(request: NextRequest) {
  const role = roleFromHint(request.cookies.get(HINT_COOKIE)?.value);
  if (role === "admin") return NextResponse.next();
  // Signed out, the visitor might be an admin: sign in, then come back.
  // Signed in as anyone else: home, as the spec asks.
  const target = role === null ? loginPath(request.nextUrl.pathname) : "/";
  return NextResponse.redirect(new URL(target, request.url));
}

export const config = { matcher: ["/admin/:path*"] };
