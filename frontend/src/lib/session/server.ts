import "server-only";

import { NextResponse, type NextRequest } from "next/server";

import { HINT_COOKIE } from "./hint";

/*
 * The backend-for-frontend half of auth. The API issues refresh tokens in
 * response bodies and never sets cookies (it is bearer-only and allows no
 * credentials cross-origin). These handlers, on the frontend's own origin,
 * are the only code that ever sees a refresh token: they keep it in an
 * httpOnly cookie that page scripts cannot read, and hand the page only the
 * short-lived access token.
 */

const API_BASE_URL = (process.env.API_BASE_URL ?? "http://localhost:8000").replace(/\/+$/, "");

export const REFRESH_COOKIE = "seatlock_refresh";

// The API's REFRESH_TOKEN_TTL_SECONDS default (14 days). A shorter API setting
// is harmless: the refresh then fails earlier and the cookies are cleared.
const SESSION_MAX_AGE_SECONDS = 14 * 24 * 3600;
// Long enough for a waking free-tier API; under the route's maxDuration.
const UPSTREAM_TIMEOUT_MS = 50_000;

export type TokenPair = { access_token: string; refresh_token: string; expires_in: number };

/** What the page learns about a session. Never the refresh token. */
export type SessionBody = { access_token: string; expires_in: number; user: { id: number; role: "user" | "admin" } };

function secureCookies(request: NextRequest): boolean {
  // Secure everywhere except plain-http localhost, where some browsers drop
  // Secure cookies. Deployments are always https.
  const { protocol, hostname } = request.nextUrl;
  return !(protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1"));
}

/**
 * Defence in depth on top of SameSite=Lax: these routes only answer the
 * site's own pages. A cross-site form or fetch carries a foreign Origin.
 */
export function isSameOrigin(request: NextRequest): boolean {
  return request.headers.get("origin") === request.nextUrl.origin;
}

export function problem(status: number, code: string, title: string): NextResponse {
  return NextResponse.json(
    { type: `/problems/${code}`, title, status, code },
    { status, headers: { "Content-Type": "application/problem+json", "Cache-Control": "no-store" } },
  );
}

/** POST to the API server-to-server, passing the visitor's address along. */
export async function callApi(request: NextRequest, path: string, body: unknown): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
  // The API rate-limits logins per client address. Without this every
  // visitor would share the frontend host's address and one bucket.
  const client = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip");
  if (client) headers["X-Forwarded-For"] = client;
  return fetch(`${API_BASE_URL}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
}

/** Relay an API error as-is: its problem document is already the right answer. */
export async function relay(upstream: Response): Promise<NextResponse> {
  const headers: Record<string, string> = {
    "Content-Type": upstream.headers.get("content-type") ?? "application/problem+json",
    "Cache-Control": "no-store",
  };
  const retryAfter = upstream.headers.get("retry-after");
  if (retryAfter) headers["Retry-After"] = retryAfter;
  return new NextResponse(await upstream.text(), { status: upstream.status, headers });
}

function claims(accessToken: string): { sub: string; role: "user" | "admin" } {
  // Read, not verified: the token came straight from the API over TLS, and the
  // API verifies it on every call. The page only uses these for display.
  const payload = accessToken.split(".")[1] ?? "";
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { sub: string; role: "user" | "admin" };
}

export function startSession(request: NextRequest, pair: TokenPair): NextResponse {
  const { sub, role } = claims(pair.access_token);
  const body: SessionBody = { access_token: pair.access_token, expires_in: pair.expires_in, user: { id: Number(sub), role } };
  const response = NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
  const secure = secureCookies(request);
  response.cookies.set(REFRESH_COOKIE, pair.refresh_token, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    // Sent only to these handlers, never with page or asset requests.
    path: "/api/session",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
  // The hint names the role from this token, so it follows a promotion or a
  // demotion at the next refresh. See hint.ts for why it may be readable.
  response.cookies.set(HINT_COOKIE, role, { secure, sameSite: "lax", path: "/", maxAge: SESSION_MAX_AGE_SECONDS });
  return response;
}

export function endSession(request: NextRequest, response: NextResponse): NextResponse {
  const secure = secureCookies(request);
  response.cookies.set(REFRESH_COOKIE, "", { httpOnly: true, secure, sameSite: "lax", path: "/api/session", maxAge: 0 });
  response.cookies.set(HINT_COOKIE, "", { secure, sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}
