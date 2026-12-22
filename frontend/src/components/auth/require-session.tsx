"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";

import { loginPath } from "@/lib/session/next-path";
import { useSession } from "@/lib/session/session";

/**
 * Pages that belong to an account (checkout, bookings). Signed-out visitors
 * go to the sign-in page and come back here afterwards. A remembered session
 * renders straight away: its first API call fetches the access token, and if
 * that fails the session turns anonymous and this redirects.
 */
export function RequireSession({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  const session = useSession();
  const router = useRouter();
  const anonymous = session.status === "anonymous";

  useEffect(() => {
    if (anonymous) router.replace(loginPath(window.location.pathname + window.location.search));
  }, [anonymous, router]);

  return session.status === "remembered" || session.status === "authenticated" ? children : fallback;
}
