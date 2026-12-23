"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import type { ApiError } from "@/lib/api/client";
import { asApiError } from "@/lib/retry";
import { loginPath } from "@/lib/session/next-path";
import { ensureUser, useSession } from "@/lib/session/session";

/**
 * The admin page's own check, behind the proxy's. The proxy read a cookie
 * anyone can write; this waits for the access token and goes by the role
 * the API signed into it. Signed out: sign in and come back. Signed in as
 * anyone else: home. Nothing admin renders until then, and the API still
 * checks the role in the database on every admin call.
 */
export function RequireAdmin({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  const session = useSession();
  const router = useRouter();
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { status } = session;
  const role = session.status === "authenticated" ? session.user.role : null;

  useEffect(() => {
    if (status === "anonymous") router.replace(loginPath(window.location.pathname));
    else if (status === "authenticated" && role !== "admin") router.replace("/");
  }, [status, role, router]);

  // A remembered session has no token yet, so no role worth trusting: fetch
  // one. The session store then turns authenticated or anonymous, and the
  // effect above takes it from there.
  useEffect(() => {
    if (status !== "remembered") return;
    let live = true;
    ensureUser().catch((error: unknown) => {
      if (live) setFailure(asApiError(error));
    });
    return () => {
      live = false;
    };
  }, [status, attempt]);

  if (status === "authenticated" && role === "admin") return children;
  if (failure && status === "remembered") {
    return (
      <div className="page-grid pt-10 md:pt-16">
        <div className="col-span-12 flex flex-col items-start gap-5 border-y border-line py-10">
          <p className="font-mono text-meta uppercase text-muted">Error · {failure.status || "network"}</p>
          <p className="text-title font-medium">Your session could not be checked.</p>
          <p className="measure text-body text-muted">
            {failure.isTransient
              ? "The API did not answer. It may be waking up after a quiet spell."
              : (failure.detail ?? failure.title)}
          </p>
          <Button
            variant="secondary"
            onClick={() => {
              setFailure(null);
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </Button>
        </div>
      </div>
    );
  }
  return fallback;
}
