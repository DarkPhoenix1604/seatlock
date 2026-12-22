import type { NextRequest } from "next/server";

import { callApi, isSameOrigin, problem, relay, startSession, type TokenPair } from "@/lib/session/server";

// A login may wait on a free-tier API that is still booting.
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return problem(403, "cross_origin", "Session requests must come from this site.");
  let credentials: { email?: unknown; password?: unknown };
  try {
    credentials = (await request.json()) as typeof credentials;
  } catch {
    return problem(400, "bad_request", "Send an email and a password.");
  }
  const { email, password } = credentials;
  if (typeof email !== "string" || typeof password !== "string") {
    return problem(400, "bad_request", "Send an email and a password.");
  }
  let upstream: Response;
  try {
    upstream = await callApi(request, "/auth/login", { email, password });
  } catch {
    return problem(502, "api_unreachable", "The API could not be reached.");
  }
  if (!upstream.ok) return relay(upstream);
  return startSession(request, (await upstream.json()) as TokenPair);
}
