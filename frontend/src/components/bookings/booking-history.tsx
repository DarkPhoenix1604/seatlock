"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";

import { RequireSession } from "@/components/auth/require-session";
import { Button, ButtonArrow } from "@/components/ui/button";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Heading } from "@/components/ui/heading";
import { Skeleton } from "@/components/ui/skeleton";
import type { ApiError } from "@/lib/api/client";
import { authed } from "@/lib/api/endpoints";
import type { Order, OrderPage, OrderStatus } from "@/lib/api/types";
import { cn } from "@/lib/cn";
import { formatOrderCode, formatRupees, formatShowDate } from "@/lib/format";
import { useQuery } from "@/lib/hooks/use-query";
import { isSignedOut, withAuth } from "@/lib/session/session";

const STATUS: Record<OrderStatus, string> = {
  created: "Pending",
  paid: "Paid",
  failed: "Not paid",
  cancelled: "Cancelled",
  refund_pending: "Refunding",
  refunded: "Refunded",
};

// One grid for the header and every row, so the columns line up exactly.
const ROW = "grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1 md:grid-cols-[8rem_minmax(0,1fr)_9rem_7rem_7rem]";

export function BookingHistory() {
  return (
    <RequireSession
      fallback={
        <HistoryFrame>
          <RowsSkeleton />
        </HistoryFrame>
      }
    >
      <History />
    </RequireSession>
  );
}

function HistoryFrame({ children }: { children: ReactNode }) {
  return (
    <div className="page-grid gap-y-10 pt-10 md:pt-16">
      <Eyebrow className="col-span-12">Account</Eyebrow>
      <Heading level="headline" as="h1" className="col-span-12">
        Your bookings.
      </Heading>
      <div className="col-span-12">{children}</div>
    </div>
  );
}

function History() {
  const first = useQuery("orders:first", (signal) => withAuth((token) => authed.orders(token, null, signal)));
  const [more, setMore] = useState<OrderPage[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);

  if (first.status === "loading" || (first.status === "error" && isSignedOut(first.error))) {
    return (
      <HistoryFrame>
        <RowsSkeleton />
      </HistoryFrame>
    );
  }
  if (first.status === "error") {
    return (
      <HistoryFrame>
        <LoadError error={first.error} onRetry={first.retry} />
      </HistoryFrame>
    );
  }

  const pages = [first.data, ...more];
  const orders = pages.flatMap((page) => page.items);
  const cursor = pages[pages.length - 1].next_cursor;

  const loadMore = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await withAuth((token) => authed.orders(token, cursor));
      setMore((current) => [...current, page]);
    } catch (error) {
      if (!isSignedOut(error)) toast.error("More bookings did not load", { description: "Try again in a moment." });
    } finally {
      setLoadingMore(false);
    }
  };

  if (orders.length === 0) {
    return (
      <HistoryFrame>
        <div className="flex flex-col items-start gap-6 border-y border-line py-10">
          <p className="text-title font-medium">No bookings yet.</p>
          <p className="measure text-body text-muted">
            Seats you pay for show up here with their tickets, and so do holds that are waiting for a payment.
          </p>
          <Button asChild size="lg">
            <Link href="/#now-selling">
              See what is on
              <ButtonArrow />
            </Link>
          </Button>
        </div>
      </HistoryFrame>
    );
  }

  return (
    <HistoryFrame>
      <div className="flex flex-col gap-8">
        <div>
          <div aria-hidden="true" className={cn(ROW, "hidden border-b border-line pb-3 font-mono text-meta uppercase text-muted md:grid")}>
            <span>Show date</span>
            <span>Show</span>
            <span>Seats</span>
            <span>Status</span>
            <span className="text-right">Total</span>
          </div>
          <ul className="divide-y divide-line border-b border-line">
            {orders.map((order) => (
              <BookingRow key={order.id} order={order} />
            ))}
          </ul>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="font-mono text-meta text-muted">
            {orders.length} {orders.length === 1 ? "booking" : "bookings"}
            {cursor ? " so far" : ""}
          </p>
          {cursor ? (
            <Button variant="secondary" onClick={() => void loadMore()} pending={loadingMore} pendingLabel="Loading">
              Load more
            </Button>
          ) : null}
        </div>
      </div>
    </HistoryFrame>
  );
}

function BookingRow({ order }: { order: Order }) {
  const seats = order.seats.map((s) => `${s.row_label}${s.seat_number}`).join(", ");
  // On a phone the row stacks as title | total, date | status, then seats
  // across the full width: ten seats would otherwise squeeze the title
  // column to a few characters.
  return (
    <li className={cn(ROW, "relative items-baseline py-4 transition-colors duration-200 hover:bg-fg/[0.03]")}>
      <span className="order-3 font-mono text-meta text-muted md:order-none">{formatShowDate(order.show.starts_at)}</span>
      <span className="order-1 min-w-0 md:order-none">
        {/* The title is the link; its overlay makes the whole row clickable. */}
        <Link
          href={`/bookings/${order.id}`}
          className="text-body font-medium after:absolute after:inset-0 after:content-[''] hover:underline hover:underline-offset-4"
        >
          {order.show.title}
        </Link>
        {/* The line wraps rather than cut the venue's city; the order code
            moves down whole, with its separator. */}
        <span className="block text-small text-muted">
          {order.show.venue}{" "}
          <span className="whitespace-nowrap">
            <span aria-hidden="true">· </span>
            <span className="font-mono">{formatOrderCode(order.id)}</span>
          </span>
        </span>
      </span>
      <span className="order-5 col-span-2 truncate font-mono text-small md:order-none md:col-span-1">{seats}</span>
      <span className="order-4 flex items-center gap-2 justify-self-end font-mono text-meta uppercase md:order-none md:justify-self-auto">
        <span
          aria-hidden="true"
          className={cn("size-2 rounded-full", order.status === "paid" ? "bg-accent ring-1 ring-accent-edge" : "ring-1 ring-inset ring-line-strong")}
        />
        {STATUS[order.status]}
      </span>
      <span className="order-2 text-right font-mono text-small md:order-none">{formatRupees(order.amount_paise)}</span>
    </li>
  );
}

function RowsSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading bookings" className="divide-y divide-line border-y border-line">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className={cn(ROW, "items-center py-4")}>
          <Skeleton className="hidden h-3 w-20 md:block" />
          <div className="flex flex-col gap-2">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
          </div>
          <Skeleton className="hidden h-4 w-24 md:block" />
          <Skeleton className="hidden h-3 w-16 md:block" />
          <Skeleton className="ml-auto h-4 w-16" />
        </div>
      ))}
    </div>
  );
}

function LoadError({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-5 border-y border-line py-10">
      <p className="font-mono text-meta uppercase text-muted">Error · {error.status || "network"}</p>
      <p className="text-title font-medium">Your bookings did not load.</p>
      <p className="measure text-body text-muted">
        {error.isTransient ? "The API did not answer. It may be waking up after a quiet spell." : (error.detail ?? error.title)}
      </p>
      <Button variant="secondary" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
