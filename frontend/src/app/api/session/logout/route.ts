import { NextResponse, type NextRequest } from "next/server";

import { callApi, endSession, isSameOrigin, problem, REFRESH_COOKIE } from "@/lib/session/server";

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return problem(403, "cross_origin", "Session requests must come from this site.");
  const token = request.cookies.get(REFRESH_COOKIE)?.value;
  if (token) {
    try {
      // Revokes the token's whole family on the API.
      await callApi(request, "/auth/logout", { refresh_token: token });
    } catch {
      // The cookies are cleared below regardless: this browser is signed out
      // even if the API never heard about it, and the token expires anyway.
    }
  }
  return endSession(request, new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } }));
}
