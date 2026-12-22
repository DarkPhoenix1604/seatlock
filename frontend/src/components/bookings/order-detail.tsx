"use client";

import Link from "next/link";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import { RequireSession } from "@/components/auth/require-session";
import { PaymentSteps } from "@/components/checkout/payment-steps";
import { Button, ButtonArrow } from "@/components/ui/button";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Heading } from "@/components/ui/heading";
import { Skeleton } from "@/components/ui/skeleton";
import { SpecList } from "@/components/ui/spec-list";
import type { ApiError } from "@/lib/api/client";
import { authed } from "@/lib/api/endpoints";
import type { Order } from "@/lib/api/types";
import { formatOrderCode, formatRupees, formatShowDate, formatShowTime, formatStamp } from "@/lib/format";
import { usePoll } from "@/lib/hooks/use-poll";
import { useQuery } from "@/lib/hooks/use-query";
import { isSignedOut, withAuth } from "@/lib/session/session";

import { TicketStub } from "./ticket-stub";

// Stripe sends 3-D Secure payers back here with ?redirect_status=...; while
// it says the payment went through, the page follows the order until the
// webhook settles it.
const noSubscribe = () => () => undefined;
const readRedirect = () => new URLSearchParams(window.location.search).get("redirect_status");
const serverRedirect = () => null;

export function OrderDetail({ orderId }: { orderId: number }) {
  return (
    <RequireSession fallback={<OrderSkeleton />}>
      <OrderView orderId={orderId} />
    </RequireSession>
  );
}

function OrderView({ orderId }: { orderId: number }) {
  const valid = Number.isInteger(orderId) && orderId > 0;
  const loaded = useQuery(valid ? `order:${orderId}` : null, (signal) =>
    withAuth((token) => authed.order(token, orderId, signal)),
  );
  const [latest, setLatest] = useState<Order | null>(null);
  const redirect = useSyncExternalStore(noSubscribe, readRedirect, serverRedirect);

  const order = latest ?? (loaded.status === "success" ? loaded.data : null);
  const watching = order?.status === "created" && (redirect === "succeeded" || redirect === "processing");
  usePoll(watching, 1_500, async () => {
    const fresh = await withAuth((token) => authed.order(token, orderId));
    setLatest(fresh);
    return fresh.status !== "created";
  });

  if (!valid) return <NotFound />;
  if (loaded.status === "error") {
    if (isSignedOut(loaded.error)) return <OrderSkeleton />;
    return loaded.error.status === 404 ? <NotFound /> : <LoadError error={loaded.error} onRetry={loaded.retry} />;
  }
  if (!order) return <OrderSkeleton />;
  if (order.status === "paid") return <Paid order={order} />;
  if (order.status === "created") {
    return watching ? <Confirming order={order} /> : <Pending order={order} redirectFailed={redirect === "failed"} />;
  }
  return <Ended order={order} status={order.status} />;
}

function Frame({
  order,
  eyebrow,
  title,
  lead,
  children,
}: {
  order: Order;
  eyebrow?: string;
  title: string;
  lead: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="page-grid gap-y-10 pt-10 md:pt-16">
      <div className="col-span-12 flex flex-wrap items-center justify-between gap-4">
        <Eyebrow>{eyebrow ?? `Booking · ${formatOrderCode(order.id)}`}</Eyebrow>
        <Link href="/bookings" className="text-small text-muted underline decoration-line-strong underline-offset-4 hover:text-fg">
          All bookings
        </Link>
      </div>
      <Heading level="headline" as="h1" className="col-span-12 lg:col-span-10">
        {title}
      </Heading>
      <p className="measure col-span-12 text-lead text-muted md:col-span-8">{lead}</p>
      {children}
    </div>
  );
}

function orderSpecs(order: Order, settledLabel: string) {
  return [
    { label: "Order", value: formatOrderCode(order.id), mono: true },
    { label: "Show", value: order.show.title },
    { label: "When", value: `${formatShowDate(order.show.starts_at)}, ${formatShowTime(order.show.starts_at)}`, mono: true },
    { label: `Seats · ${order.seats.length}`, value: order.seats.map((s) => `${s.row_label}${s.seat_number}`).join(", "), mono: true },
    { label: settledLabel, value: formatStamp(order.updated_at), mono: true },
    { label: "Total", value: formatRupees(order.amount_paise), mono: true, emphasis: true },
  ];
}

function Paid({ order }: { order: Order }) {
  const seats = new Map(order.seats.map((s) => [s.id, s]));
  const tickets = order.tickets.filter((t) => t.status === "valid" && seats.has(t.seat_id));
  return (
    <Frame
      order={order}
      title="You’re in."
      lead={
        <>
          {tickets.length} {tickets.length === 1 ? "ticket" : "tickets"} for {order.show.title}, on{" "}
          {formatShowDate(order.show.starts_at)}. Show a code at the door; each one is signed, so a copy of a cancelled
          ticket will not scan.
        </>
      }
    >
      <section aria-label="Tickets" className="col-span-12 flex flex-col gap-6 lg:col-span-9">
        {tickets.map((ticket, i) => (
          <TicketStub key={ticket.id} ticket={ticket} seat={seats.get(ticket.seat_id)!} show={order.show} index={i} />
        ))}
      </section>
      <div className="col-span-12 lg:col-span-6">
        <SpecList specs={orderSpecs(order, "Paid")} />
      </div>
    </Frame>
  );
}

function Confirming({ order }: { order: Order }) {
  return (
    <Frame order={order} title="Confirming your payment." lead="Your bank approved the card. SeatLock is waiting for Stripe to confirm it.">
      <div className="col-span-12 lg:col-span-7">
        <PaymentSteps phase="confirming" simulated={false} />
      </div>
    </Frame>
  );
}

function Pending({ order, redirectFailed }: { order: Order; redirectFailed: boolean }) {
  const error = redirectFailed ? "The card check did not go through." : order.last_payment_error;
  return (
    <Frame
      order={order}
      title="Payment pending."
      lead="This order is waiting for a payment. While your seats are still held, you can finish paying."
    >
      {error ? (
        <p className="measure col-span-12 flex items-baseline gap-3 rounded-sm bg-sunken px-4 py-3 text-small ring-1 ring-inset ring-line-strong md:col-span-8">
          <span className="font-mono text-meta uppercase">Last try</span>
          <span>{error} Nothing was charged.</span>
        </p>
      ) : null}
      <div className="col-span-12">
        <Button asChild size="lg">
          <Link href={`/checkout/${order.hold_id}`}>
            Finish paying
            <ButtonArrow />
          </Link>
        </Button>
      </div>
      <div className="col-span-12 lg:col-span-6">
        <SpecList specs={orderSpecs(order, "Updated")} />
      </div>
    </Frame>
  );
}

type EndedStatus = Exclude<Order["status"], "paid" | "created">;

const ENDED: Record<EndedStatus, { title: string; lead: (o: Order) => string; at: string }> = {
  failed: {
    title: "This booking did not go through.",
    lead: () =>
      "The payment was not confirmed before the hold ran out, so nothing was charged and the seats went back on sale.",
    at: "Ended",
  },
  cancelled: {
    title: "This booking was cancelled.",
    lead: () => "It was cancelled before any payment was taken, so nothing was charged.",
    at: "Cancelled",
  },
  refund_pending: {
    title: "A refund is on its way.",
    lead: (o) =>
      `This booking was cancelled, or the payment arrived after the hold had ended. Stripe is returning the full ${formatRupees(o.amount_paise)} to the card it came from.`,
    at: "Updated",
  },
  refunded: {
    title: "Refunded.",
    lead: (o) => `The full ${formatRupees(o.amount_paise)} went back to the card it came from. The tickets no longer scan.`,
    at: "Refunded",
  },
};

function Ended({ order, status }: { order: Order; status: EndedStatus }) {
  const copy = ENDED[status];
  return (
    <Frame order={order} title={copy.title} lead={copy.lead(order)}>
      <div className="col-span-12 lg:col-span-6">
        <SpecList specs={orderSpecs(order, copy.at)} />
      </div>
      <div className="col-span-12">
        <Button asChild variant="secondary" size="lg">
          <Link href={`/shows/${order.show.slug}`}>
            Back to the show
            <ButtonArrow />
          </Link>
        </Button>
      </div>
    </Frame>
  );
}

function NotFound() {
  return (
    <div className="page-grid gap-y-8 pt-16 md:pt-24">
      <Eyebrow className="col-span-12">404</Eyebrow>
      <Heading level="headline" as="h1" className="col-span-12 lg:col-span-10">
        No booking here.
      </Heading>
      <p className="measure col-span-12 text-lead text-muted md:col-span-7">
        It belongs to another account, or the link is wrong. Every booking you made is in your list.
      </p>
      <div className="col-span-12">
        <Button asChild variant="secondary" size="lg">
          <Link href="/bookings">
            Go to Bookings
            <ButtonArrow />
          </Link>
        </Button>
      </div>
    </div>
  );
}

function LoadError({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <div className="page-grid gap-y-8 pt-16 md:pt-24">
      <Eyebrow className="col-span-12">Error · {error.status || "network"}</Eyebrow>
      <Heading level="headline" as="h1" className="col-span-12 lg:col-span-10">
        This booking did not load.
      </Heading>
      <p className="measure col-span-12 text-lead text-muted md:col-span-7">
        {error.isTransient ? "The API did not answer. It may be waking up after a quiet spell." : (error.detail ?? error.title)}
      </p>
      <div className="col-span-12">
        <Button variant="secondary" size="lg" onClick={onRetry}>
          Try again
        </Button>
      </div>
    </div>
  );
}

export function OrderSkeleton() {
  return (
    <div className="page-grid gap-y-10 pt-10 md:pt-16" aria-busy="true" aria-label="Loading the booking">
      <Skeleton className="col-span-12 h-4 w-40" />
      <Skeleton className="col-span-12 h-[clamp(2.5rem,5.5vw,5rem)] w-full lg:col-span-6" />
      <Skeleton className="col-span-12 h-6 w-full md:col-span-8" />
      <div className="col-span-12 flex flex-col gap-6 lg:col-span-9">
        {[0, 1].map((i) => (
          <div key={i} className="grid gap-6 rounded-card bg-raised p-6 ring-1 ring-inset ring-line md:grid-cols-[1fr_15rem] md:p-8">
            <div className="flex flex-col gap-4">
              <Skeleton className="h-3 w-32" />
              <Skeleton className="h-8 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
            </div>
            <Skeleton className="mx-auto size-36" />
          </div>
        ))}
      </div>
    </div>
  );
}
