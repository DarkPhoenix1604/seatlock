"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { RequireAdmin } from "@/components/auth/require-admin";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Heading } from "@/components/ui/heading";
import { Skeleton } from "@/components/ui/skeleton";
import type { Show } from "@/lib/api/types";
import { renewSession } from "@/lib/session/session";

import { ShowBuilder } from "./show-builder";
import { ShowList } from "./show-list";

/** /admin: nothing renders but a skeleton until the access token says admin. */
export function AdminConsole() {
  return (
    <RequireAdmin fallback={<ConsoleSkeleton />}>
      <Console />
    </RequireAdmin>
  );
}

function Console() {
  const router = useRouter();
  // Shows made here join the top of the list without refetching it.
  const [created, setCreated] = useState<Show[]>([]);
  // The token said admin and the database no longer does: the account was
  // demoted after the token was issued. A fresh token brings the session and
  // the hint cookie into line at once, so the Admin link goes too. If the
  // renewal fails, the routine refresh does the same job later.
  const onForbidden = () => {
    toast("Admin access ended", { description: "This account is not an admin any more." });
    renewSession().catch(() => undefined);
    router.replace("/");
  };

  return (
    <div className="page-grid gap-y-10 pt-10 md:pt-16">
      <Eyebrow className="col-span-12">Admin</Eyebrow>
      <Heading level="headline" as="h1" className="col-span-12">
        Box office.
      </Heading>
      <p className="measure col-span-12 text-lead text-muted">
        Build a hall row by row and put it on sale, or cancel a show and refund everyone who paid. The API checks your
        role again on every change.
      </p>
      <ShowBuilder onCreated={(show) => setCreated((list) => [show, ...list])} onForbidden={onForbidden} />
      <ShowList created={created} onForbidden={onForbidden} />
    </div>
  );
}

function ConsoleSkeleton() {
  return (
    <div aria-busy="true" className="page-grid gap-y-10 pt-10 md:pt-16">
      <p role="status" className="sr-only">
        Checking your session
      </p>
      <Skeleton className="col-span-12 h-3 w-16" />
      <Skeleton className="col-span-12 h-16 w-3/4 max-w-2xl md:h-24" />
      <Skeleton className="col-span-12 h-5 w-full max-w-xl" />
      <div className="col-span-12 grid gap-12 border-t border-line pt-10 lg:grid-cols-12 lg:gap-x-6">
        <div className="flex flex-col gap-6 lg:col-span-6 xl:col-span-5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex flex-col gap-2">
              <Skeleton className="h-3 w-14" />
              <Skeleton className="h-12 w-full" />
            </div>
          ))}
        </div>
        <Skeleton className="h-72 lg:col-span-6 xl:col-span-7" />
      </div>
    </div>
  );
}
