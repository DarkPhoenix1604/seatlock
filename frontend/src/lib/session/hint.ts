import type { Role } from "@/lib/api/types";

/*
 * The session hint cookie, readable by page scripts and by Proxy. It holds no
 * secret: only that this browser may hold a session, and that session's role,
 * so the header can show an Admin link and Proxy can turn non-admins away
 * from /admin before anything renders. Both are conveniences, not guards.
 * Anyone can write this cookie in their own browser, which gets them an
 * empty admin shell at most: the page reads the role from the access token,
 * and the API reads it from the database on every admin call.
 */
export const HINT_COOKIE = "seatlock_session";

/** The role a hint names, or null when there is no hint. Sessions from before roles were hinted say "1". */
export function roleFromHint(value: string | null | undefined): Role | null {
  if (!value) return null;
  return value === "admin" ? "admin" : "user";
}
