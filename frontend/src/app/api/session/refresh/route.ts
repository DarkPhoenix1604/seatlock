import type { NextRequest } from "next/server";

import {
  callApi,
  endSession,
  isSameOrigin,
  problem,
  REFRESH_COOKIE,
  relay,
  startSession,
  type TokenPair,
} from "@/lib/session/server";

export const maxDuration = 60;

/*
 * Swap the cookie's refresh token for a fresh pair. The API rotates on every
 * use and treats a replayed token as theft (the whole family is revoked), so
 * the page makes sure only one refresh is ever in flight per browser.
 */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return problem(403, "cross_origin", "Session requests must come from this site.");
  const token = request.cookies.get(REFRESH_COOKIE)?.value;
  if (!token) return endSession(request, problem(401, "no_session", "Not signed in."));
  let upstream: Response;
  try {
    upstream = await callApi(request, "/auth/refresh", { refresh_token: token });
  } catch {
    // Keep the cookie: the API may simply be waking up.
    return problem(502, "api_unreachable", "The API could not be reached.");
  }
  // Only the API's own "no" ends the session; 5xx from a proxy does not.
  if (upstream.status === 401) return endSession(request, await relay(upstream));
  if (!upstream.ok) return relay(upstream);
  return startSession(request, (await upstream.json()) as TokenPair);
}
