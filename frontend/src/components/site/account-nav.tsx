"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { loginPath } from "@/lib/session/next-path";
import { signOut, useSession } from "@/lib/session/session";

/**
 * Bookings and Sign in / Sign out. The session is only known after
 * hydration (the server render cannot read it without giving up the static
 * shell), so until then an invisible "Sign in" holds its place: most
 * visitors are signed out and see no shift; a signed-in visitor sees the
 * links widen once.
 */
export function AccountNav({ linkClassName }: { linkClassName: string }) {
  const session = useSession();
  const router = useRouter();

  let content = (
    <span aria-hidden="true" className={`${linkClassName} invisible`}>
      Sign in
    </span>
  );
  if (session.status === "anonymous") {
    content = (
      <Link
        href="/login"
        className={linkClassName}
        onClick={(event) => {
          // Come back to this page afterwards. Read at click time, so the
          // header needs no URL hook (and no Suspense boundary of its own).
          event.preventDefault();
          router.push(loginPath(window.location.pathname + window.location.search));
        }}
      >
        Sign in
      </Link>
    );
  } else if (session.status !== "unknown") {
    content = (
      <>
        <Link href="/bookings" className={linkClassName}>
          Bookings
        </Link>
        <button
          type="button"
          className={linkClassName}
          onClick={async () => {
            await signOut().catch(() => undefined);
            toast("Signed out", { description: "This browser no longer holds a session." });
          }}
        >
          Sign out
        </button>
      </>
    );
  }
  return <div className="flex items-center gap-4 sm:gap-7">{content}</div>;
}
