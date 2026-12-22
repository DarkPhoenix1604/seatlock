const PROBE_ORIGIN = "https://seatlock.invalid";

/**
 * Where to send someone after they sign in, from a `?next=` parameter. Only
 * a path on this site is accepted: "//evil.example", "/\evil.example" and
 * anything else a browser would resolve to another origin falls back, so the
 * sign-in page cannot be used as an open redirect.
 */
export function safeNextPath(raw: string | null | undefined, fallback = "/"): string {
  if (!raw || !raw.startsWith("/")) return fallback;
  let url: URL;
  try {
    url = new URL(raw, PROBE_ORIGIN);
  } catch {
    return fallback;
  }
  if (url.origin !== PROBE_ORIGIN || raw.startsWith("//") || raw.startsWith("/\\")) return fallback;
  // Never bounce back to an auth page: that would loop after signing in.
  if (url.pathname === "/login" || url.pathname === "/register") return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The sign-in page, remembering where to come back to. */
export function loginPath(next: string): string {
  const safe = safeNextPath(next);
  return safe === "/" ? "/login" : `/login?next=${encodeURIComponent(safe)}`;
}
