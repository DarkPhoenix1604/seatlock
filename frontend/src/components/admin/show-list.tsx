"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Heading } from "@/components/ui/heading";
import { Skeleton } from "@/components/ui/skeleton";
import { admin } from "@/lib/api/endpoints";
import type { Show, ShowPage } from "@/lib/api/types";
import { cn } from "@/lib/cn";
import { formatCount, formatShowDate, formatShowTime } from "@/lib/format";
import { useQuery } from "@/lib/hooks/use-query";
import { isSignedOut, withAuth } from "@/lib/session/session";

import { CancelShowDialog } from "./cancel-show-dialog";

// One grid for the header and every row, so the columns line up exactly.
const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1 md:grid-cols-[8rem_minmax(0,1fr)_7rem_7.5rem_8.5rem] md:items-baseline";

type Standing = "on-sale" | "sold-out" | "past" | "cancelled";

const STANDING: Record<Standing, string> = {
  "on-sale": "On sale",
  "sold-out": "Sold out",
  past: "Past",
  cancelled: "Cancelled",
};

function standing(show: Show, now: number): Standing {
  if (show.status === "cancelled") return "cancelled";
  if (Date.parse(show.starts_at) <= now) return "past";
  return show.seats_available === 0 ? "sold-out" : "on-sale";
}

const titleId = (id: number) => `admin-show-${id}`;

/**
 * Every show, newest first, past and cancelled ones included, with cancel
 * behind a confirm dialog. Shows made on this page join the top at once.
 * A show that has started is not offered for cancelling: refunding a show
 * after it has played is not what the button is for.
 */
export function ShowList({ created, onForbidden }: { created: Show[]; onForbidden: () => void }) {
  const first = useQuery("admin:shows", (signal) => withAuth((token) => admin.shows(token, null, signal)));
  const [more, setMore] = useState<ShowPage[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [changed, setChanged] = useState<ReadonlyMap<number, Show>>(() => new Map());
  const [confirming, setConfirming] = useState<Show | null>(null);
  const [now] = useState(() => Date.now());
  // Set when the dialog cancels a show, so closing it can move focus from the
  // Cancel button (gone with the show's new status) to the show's title.
  const justCancelled = useRef<number | null>(null);

  const forbidden = useEffectEvent(onForbidden);
  const refused = first.status === "error" && first.error.status === 403;
  useEffect(() => {
    if (refused) forbidden();
  }, [refused]);

  const frame = (body: ReactNode) => (
    <section aria-labelledby="all-shows-heading" className="col-span-12 flex flex-col gap-10 border-t border-line pt-10">
      <div className="flex flex-col gap-3">
        <Eyebrow index={2}>All shows</Eyebrow>
        <Heading level="title" as="h2" id="all-shows-heading">
          Every show.
        </Heading>
      </div>
      {body}
    </section>
  );

  if (first.status === "loading" || (first.status === "error" && (isSignedOut(first.error) || refused))) {
    return frame(<RowsSkeleton />);
  }
  if (first.status === "error") {
    return frame(
      <div className="flex flex-col items-start gap-5 border-y border-line py-10">
        <p className="font-mono text-meta uppercase text-muted">Error · {first.error.status || "network"}</p>
        <p className="text-title font-medium">The show list did not load.</p>
        <p className="measure text-body text-muted">
          {first.error.isTransient
            ? "The API did not answer. It may be waking up after a quiet spell."
            : (first.error.detail ?? first.error.title)}
        </p>
        <Button variant="secondary" onClick={first.retry}>
          Try again
        </Button>
      </div>,
    );
  }

  const pages = [first.data, ...more];
  const cursor = pages[pages.length - 1].next_cursor;
  const seen = new Set<number>();
  const shows = [...created, ...pages.flatMap((page) => page.items)]
    .filter((show) => !seen.has(show.id) && seen.add(show.id))
    .map((show) => changed.get(show.id) ?? show);

  const loadMore = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await withAuth((token) => admin.shows(token, cursor));
      setMore((current) => [...current, page]);
    } catch (error) {
      if (!isSignedOut(error)) toast.error("More shows did not load", { description: "Try again in a moment." });
    } finally {
      setLoadingMore(false);
    }
  };

  const onCancelled = (show: Show) => {
    justCancelled.current = show.id;
    // Rendered at once, so the row reads Cancelled before the dialog closes.
    flushSync(() => setChanged((current) => new Map(current).set(show.id, show)));
    toast.success("Show cancelled", {
      description: `${show.title}: holds released, unpaid orders cancelled, refunds started for paid ones.`,
    });
  };

  const onDialogClosed = () => {
    setConfirming(null);
    const id = justCancelled.current;
    justCancelled.current = null;
    if (id !== null) requestAnimationFrame(() => document.getElementById(titleId(id))?.focus());
  };

  if (shows.length === 0) {
    return frame(
      <div className="flex flex-col items-start gap-4 border-y border-line py-10">
        <p className="text-title font-medium">No shows yet.</p>
        <p className="measure text-body text-muted">The first show you add above goes on sale at once and appears here.</p>
      </div>,
    );
  }

  return frame(
    <div className="flex flex-col gap-8">
      <div>
        <div aria-hidden="true" className={cn(ROW, "hidden border-b border-line pb-3 font-mono text-meta uppercase text-muted md:grid")}>
          <span>Show date</span>
          <span>Show</span>
          <span>Taken</span>
          <span>Status</span>
          <span />
        </div>
        <ul className="divide-y divide-line border-b border-line">
          {shows.map((show) => (
            <ShowRow key={show.id} show={show} standing={standing(show, now)} onCancel={() => setConfirming(show)} />
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="font-mono text-meta text-muted">
          {shows.length} {shows.length === 1 ? "show" : "shows"}
          {cursor ? " so far" : ""}
        </p>
        {cursor ? (
          <Button variant="secondary" onClick={() => void loadMore()} pending={loadingMore} pendingLabel="Loading">
            Load more
          </Button>
        ) : null}
      </div>
      {confirming ? (
        <CancelShowDialog show={confirming} onCancelled={onCancelled} onClose={onDialogClosed} onForbidden={onForbidden} />
      ) : null}
    </div>,
  );
}

function ShowRow({ show, standing, onCancel }: { show: Show; standing: Standing; onCancel: () => void }) {
  const taken = show.seats_total - show.seats_available;
  const live = standing === "on-sale" || standing === "sold-out";
  // On a phone a row stacks as title | action, date | status, then seats.
  return (
    <li className={cn(ROW, "items-center py-4")}>
      <span className="order-3 font-mono text-meta text-muted md:order-none">
        {formatShowDate(show.starts_at)}
        <span className="md:block">
          <span className="md:hidden"> · </span>
          {formatShowTime(show.starts_at)}
        </span>
      </span>
      <span className="order-1 min-w-0 md:order-none">
        <Link
          id={titleId(show.id)}
          href={`/shows/${show.slug}`}
          className="text-body font-medium hover:underline hover:underline-offset-4"
        >
          {show.title}
        </Link>
        <span className="block text-small text-muted">{show.venue}</span>
      </span>
      <span className="order-5 col-span-2 font-mono text-small md:order-none md:col-span-1">
        <span className="text-muted md:hidden">Taken </span>
        {formatCount(taken)} / {formatCount(show.seats_total)}
      </span>
      <span className="order-4 flex items-center gap-2 justify-self-end font-mono text-meta uppercase md:order-none md:justify-self-auto">
        <span
          aria-hidden="true"
          className={cn("size-2 rounded-full", live ? "bg-accent ring-1 ring-accent-edge" : "ring-1 ring-inset ring-line-strong")}
        />
        {STANDING[standing]}
      </span>
      <span className="order-2 justify-self-end md:order-none">
        {live ? (
          <Button variant="secondary" size="sm" onClick={onCancel} aria-label={`Cancel ${show.title}`}>
            Cancel
          </Button>
        ) : null}
      </span>
    </li>
  );
}

function RowsSkeleton() {
  return (
    <div aria-busy="true" className="divide-y divide-line border-y border-line">
      <p role="status" className="sr-only">
        Loading shows
      </p>
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className={cn(ROW, "items-center py-4")}>
          <Skeleton className="hidden h-3 w-20 md:block" />
          <div className="flex flex-col gap-2">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
          </div>
          <Skeleton className="hidden h-4 w-16 md:block" />
          <Skeleton className="hidden h-3 w-16 md:block" />
          <Skeleton className="ml-auto h-9 w-20" />
        </div>
      ))}
    </div>
  );
}
