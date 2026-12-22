"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useState } from "react";
import { toast } from "sonner";

import { RequireSession } from "@/components/auth/require-session";
import { CountdownRing } from "@/components/show/hold-bar";
import { Button, ButtonArrow } from "@/components/ui/button";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Heading } from "@/components/ui/heading";
import { Skeleton } from "@/components/ui/skeleton";
import { SpecList } from "@/components/ui/spec-list";
import { ApiError } from "@/lib/api/client";
import { STRIPE_PUBLISHABLE_KEY } from "@/lib/api/config";
import { api, authed } from "@/lib/api/endpoints";
import type { Hold, Order, PaymentsConfig, Show } from "@/lib/api/types";
import { formatOrderCode, formatRupees, formatShowDate, formatShowTime } from "@/lib/format";
import { WARNING_SECONDS, deviceDeadline, fractionLeft, secondsLeft } from "@/lib/hold/deadline";
import { forgetOrderKey, orderKey, saveHold, storedDeadline } from "@/lib/hold/storage";
import { useNow } from "@/lib/hooks/use-now";
import { useQuery } from "@/lib/hooks/use-query";
import { isSignedOut, withAuth } from "@/lib/session/session";

import { PaymentSteps } from "./payment-steps";
import { StripePayment } from "./stripe-payment";
import { TestCards } from "./test-cards";
import { TestPayment } from "./test-payment";

type Loaded =
  | { kind: "pay"; hold: Hold; order: Order }
  | { kind: "done"; order: Order }
  | { kind: "ended"; released: boolean; showSlug: string | null };

async function showSlug(showId: number, signal: AbortSignal): Promise<string | null> {
  return api
    .show(showId, signal)
    .then((show: Show) => show.slug)
    .catch(() => null);
}

/**
 * Everything checkout needs, in order: the hold, then its order. Creating
 * the order is idempotent under a key stored per hold, so a reload, a second
 * tab or a retry after a dropped response all get the same order (and the
 * same PaymentIntent) back. A settled order comes back as it is now.
 */
async function loadCheckout(holdId: number, signal: AbortSignal): Promise<Loaded> {
  const hold = await withAuth((token) => authed.hold(token, holdId, signal));
  if (hold.status === "expired" || hold.status === "released") {
    return { kind: "ended", released: hold.status === "released", showSlug: await showSlug(hold.show_id, signal) };
  }
  let order: Order;
  try {
    order = await withAuth((token) => authed.createOrder(token, holdId, orderKey(holdId)));
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    const existing = Number(error.extensions.order_id);
    if (error.code === "order_exists" && Number.isInteger(existing)) {
      // Started under another key (another browser): carry on with it. Its
      // payment secret is not returned, so only the test path can pay it.
      order = await withAuth((token) => authed.order(token, existing, signal));
    } else if (error.code === "hold_expired") {
      return { kind: "ended", released: false, showSlug: await showSlug(hold.show_id, signal) };
    } else {
      throw error;
    }
  }
  return order.status === "created" ? { kind: "pay", hold, order } : { kind: "done", order };
}

export function CheckoutExperience({ holdId }: { holdId: number }) {
  return (
    <RequireSession fallback={<CheckoutSkeleton />}>
      <Checkout holdId={holdId} />
    </RequireSession>
  );
}

function Checkout({ holdId }: { holdId: number }) {
  const router = useRouter();
  const valid = Number.isInteger(holdId) && holdId > 0;
  const checkout = useQuery(valid ? `checkout:${holdId}` : null, (signal) => loadCheckout(holdId, signal));
  const config = useQuery("payments-config", (signal) => api.paymentsConfig(signal));

  const settled = checkout.status === "success" && checkout.data.kind === "done" ? checkout.data.order.id : null;
  useEffect(() => {
    if (settled !== null) router.replace(`/bookings/${settled}`);
  }, [settled, router]);

  if (!valid) return <NotYours />;
  if (checkout.status === "error") {
    if (isSignedOut(checkout.error)) return <CheckoutSkeleton />;
    return checkout.error.status === 404 ? <NotYours /> : <CheckoutError error={checkout.error} onRetry={checkout.retry} />;
  }
  if (checkout.status === "loading" || checkout.data.kind === "done") return <CheckoutSkeleton />;
  if (checkout.data.kind === "ended") {
    return <HoldEnded released={checkout.data.released} showSlug={checkout.data.showSlug} />;
  }
  if (config.status === "error") return <CheckoutError error={config.error} onRetry={config.retry} />;
  if (config.status === "loading") return <CheckoutSkeleton />;
  return <Payment hold={checkout.data.hold} initialOrder={checkout.data.order} config={config.data} />;
}

type Phase =
  | { kind: "ready" }
  | { kind: "confirming"; since: string; slow: boolean }
  | { kind: "paid" }
  | { kind: "declined"; message: string };

// Past this, the steps say so and polling slows down.
const SLOW_AFTER_MS = 30_000;
// A beat on "Tickets issued" before the ticket page opens.
const PAID_PAUSE_MS = 900;

function Payment({ hold, initialOrder, config }: { hold: Hold; initialOrder: Order; config: PaymentsConfig }) {
  const router = useRouter();
  const [order, setOrder] = useState(initialOrder);
  const [phase, setPhase] = useState<Phase>({ kind: "ready" });
  const [testPending, setTestPending] = useState<"succeeded" | "failed" | null>(null);
  const [deadline] = useState(() => storedDeadline(hold.id) ?? deviceDeadline(hold));
  const now = useNow(true, 1_000);
  const lengthMs = Date.parse(hold.expires_at) - Date.parse(hold.created_at);
  const seconds = secondsLeft(deadline, now);

  const method =
    config.provider === "stripe"
      ? STRIPE_PUBLISHABLE_KEY && order.client_secret
        ? "stripe"
        : "unavailable"
      : config.simulator
        ? "simulator"
        : "off";

  // Each poll's answer decides the next step. Returns true when polling is done.
  const polled = useEffectEvent((latest: Order): boolean => {
    setOrder(latest);
    if (latest.status === "paid") {
      setPhase({ kind: "paid" });
      forgetOrderKey(hold.id);
      saveHold(hold.show_id, null);
      setTimeout(() => router.replace(`/bookings/${latest.id}`), PAID_PAUSE_MS);
      return true;
    }
    if (latest.status !== "created") {
      router.replace(`/bookings/${latest.id}`);
      return true;
    }
    if (phase.kind === "confirming" && latest.last_payment_error && latest.updated_at !== phase.since) {
      setPhase({ kind: "declined", message: latest.last_payment_error });
      return true;
    }
    return false;
  });
  const markSlow = useEffectEvent(() => {
    setPhase((current) => (current.kind === "confirming" ? { ...current, slow: true } : current));
  });

  const confirming = phase.kind === "confirming";
  useEffect(() => {
    if (!confirming) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const startedAt = Date.now();
    const tick = async () => {
      try {
        const latest = await withAuth((token) => authed.order(token, order.id));
        if (stopped || polled(latest)) return;
      } catch (error) {
        if (stopped || isSignedOut(error)) return;
      }
      const slow = Date.now() - startedAt > SLOW_AFTER_MS;
      if (slow) markSlow();
      timer = setTimeout(() => void tick(), slow ? 4_000 : 1_200);
    };
    timer = setTimeout(() => void tick(), 400);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [confirming, order.id]);

  const startConfirming = () => setPhase({ kind: "confirming", since: order.updated_at, slow: false });

  const payWithTest = async (outcome: "succeeded" | "failed") => {
    setTestPending(outcome);
    try {
      await withAuth((token) => authed.simulatePayment(token, order.id, outcome));
      startConfirming();
    } catch (error) {
      if (isSignedOut(error)) return;
      if (error instanceof ApiError && error.status === 409) {
        // Already settled (paid from another tab): follow the order instead.
        startConfirming();
        return;
      }
      toast.error("The test payment was not sent", {
        description: error instanceof ApiError && !error.isTransient ? (error.detail ?? error.title) : "Try again in a moment.",
      });
    } finally {
      setTestPending(null);
    }
  };

  // Out of time before paying: the server will refuse the hold from now on.
  if (seconds <= 0 && (phase.kind === "ready" || phase.kind === "declined")) {
    return <HoldEnded released={false} showSlug={order.show.slug} />;
  }

  const payLabel = `Pay ${formatRupees(order.amount_paise)}`;
  const seatNames = order.seats.map((s) => `${s.row_label}${s.seat_number}`).join(", ");
  const tiers = [...new Set(order.seats.map((s) => s.tier))];

  return (
    <div className="page-grid gap-y-10 pt-10 md:pt-16">
      <div className="col-span-12 flex flex-wrap items-center justify-between gap-4">
        <Eyebrow>Checkout</Eyebrow>
        <Link
          href={`/shows/${order.show.slug}`}
          className="text-small text-muted underline decoration-line-strong underline-offset-4 hover:text-fg"
        >
          Back to the seat map
        </Link>
      </div>
      <Heading level="headline" as="h1" className="col-span-12 lg:col-span-9">
        Pay for your seats.
      </Heading>

      <aside aria-label="Order summary" className="col-span-12 lg:order-last lg:col-span-4 lg:col-start-9">
        <div className="flex flex-col gap-6 rounded-card bg-raised p-6 ring-1 ring-inset ring-line lg:sticky lg:top-6">
          <div className="flex flex-col gap-3">
            <CountdownRing
              seconds={seconds}
              fraction={fractionLeft(deadline, lengthMs, now)}
              warning={seconds <= WARNING_SECONDS}
            />
            <p className="text-small text-muted">
              Your seats are held until the timer runs out. After that they go back on sale, and nothing is charged.
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <p className="text-body font-medium">{order.show.title}</p>
            <p className="text-small text-muted">{order.show.venue}</p>
          </div>
          <SpecList
            specs={[
              { label: "Date", value: formatShowDate(order.show.starts_at), mono: true },
              { label: "Time", value: formatShowTime(order.show.starts_at), mono: true },
              { label: `Seats · ${order.seats.length}`, value: seatNames, mono: true },
              { label: tiers.length === 1 ? "Tier" : "Tiers", value: tiers.join(", ") },
              { label: "Total", value: formatRupees(order.amount_paise), mono: true, emphasis: true },
            ]}
          />
          <p className="font-mono text-meta text-muted">Order {formatOrderCode(order.id)}</p>
        </div>
      </aside>

      <section aria-labelledby="payment-title" className="col-span-12 flex flex-col gap-8 lg:col-span-7">
        <Eyebrow as="h2" index={1}>
          <span id="payment-title">Payment</span>
        </Eyebrow>
        {phase.kind === "confirming" || phase.kind === "paid" ? (
          <PaymentSteps
            phase={phase.kind === "paid" ? "paid" : phase.slow ? "slow" : "confirming"}
            simulated={method === "simulator"}
          />
        ) : (
          <>
            {phase.kind === "declined" ? (
              <p role="alert" className="flex items-baseline gap-3 rounded-sm bg-sunken px-4 py-3 text-small ring-1 ring-inset ring-line-strong">
                <span className="font-mono text-meta uppercase">Declined</span>
                <span>{phase.message} Nothing was charged, and your seats are still held. Try another card.</span>
              </p>
            ) : null}
            {method === "stripe" && STRIPE_PUBLISHABLE_KEY && order.client_secret ? (
              <StripePayment
                publishableKey={STRIPE_PUBLISHABLE_KEY}
                clientSecret={order.client_secret}
                orderId={order.id}
                payLabel={payLabel}
                disabled={seconds <= 0}
                onSubmitted={startConfirming}
              />
            ) : method === "simulator" ? (
              <TestPayment payLabel={payLabel} pending={testPending} onPay={(outcome) => void payWithTest(outcome)} />
            ) : (
              <PaymentsUnavailable reason={method === "off" ? "off" : order.client_secret ? "setup" : "elsewhere"} />
            )}
            <TestCards simulated={method === "simulator"} />
          </>
        )}
      </section>
    </div>
  );
}

function PaymentsUnavailable({ reason }: { reason: "off" | "setup" | "elsewhere" }) {
  const copy = {
    off: "Payments are switched off on this server, so this order cannot be paid here.",
    setup: "Card payments are not set up on this site yet. The seats stay held until the timer runs out.",
    elsewhere:
      "This order was started in another browser, which holds its payment session. Finish paying there, or let the hold run out and start again.",
  }[reason];
  return (
    <p className="measure rounded-sm bg-sunken px-4 py-3 text-small ring-1 ring-inset ring-line-strong">
      <span className="mr-3 font-mono text-meta uppercase">Unavailable</span>
      {copy}
    </p>
  );
}

function HoldEnded({ released, showSlug }: { released: boolean; showSlug: string | null }) {
  return (
    <div className="page-grid gap-y-8 pt-16 md:pt-24">
      <Eyebrow className="col-span-12">Hold ended</Eyebrow>
      <Heading level="headline" as="h1" className="col-span-12 lg:col-span-10">
        {released ? "You let these seats go." : "Your hold ran out."}
      </Heading>
      <p className="measure col-span-12 text-lead text-muted md:col-span-7">
        The seats went back on sale and nothing was charged. If they are still free, you can hold them again.
      </p>
      <div className="col-span-12">
        <Button asChild size="lg">
          <Link href={showSlug ? `/shows/${showSlug}` : "/#now-selling"}>
            {showSlug ? "Back to the seat map" : "See what is on"}
            <ButtonArrow />
          </Link>
        </Button>
      </div>
    </div>
  );
}

function NotYours() {
  return (
    <div className="page-grid gap-y-8 pt-16 md:pt-24">
      <Eyebrow className="col-span-12">404</Eyebrow>
      <Heading level="headline" as="h1" className="col-span-12 lg:col-span-10">
        There is nothing to pay for here.
      </Heading>
      <p className="measure col-span-12 text-lead text-muted md:col-span-7">
        This hold belongs to another account, or the link is wrong. Your own bookings are all in one place.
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

function CheckoutError({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <div className="page-grid gap-y-8 pt-16 md:pt-24">
      <Eyebrow className="col-span-12">Error · {error.status || "network"}</Eyebrow>
      <Heading level="headline" as="h1" className="col-span-12 lg:col-span-10">
        Checkout did not load.
      </Heading>
      <p className="measure col-span-12 text-lead text-muted md:col-span-7">
        {error.isTransient
          ? "The API did not answer. It may be waking up after a quiet spell. Your seats stay held while you retry."
          : (error.detail ?? error.title)}
      </p>
      <div className="col-span-12">
        <Button variant="secondary" size="lg" onClick={onRetry}>
          Try again
        </Button>
      </div>
    </div>
  );
}

export function CheckoutSkeleton() {
  return (
    <div className="page-grid gap-y-10 pt-10 md:pt-16" aria-busy="true" aria-label="Loading checkout">
      <Skeleton className="col-span-12 h-4 w-28" />
      <Skeleton className="col-span-12 h-[clamp(2.5rem,5.5vw,5rem)] w-full lg:col-span-8" />
      <div className="col-span-12 flex flex-col gap-4 lg:col-span-7">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-11 w-full" />
        <div className="grid grid-cols-2 gap-4">
          <Skeleton className="h-11" />
          <Skeleton className="h-11" />
        </div>
        <Skeleton className="h-14 w-44 rounded-full" />
      </div>
      <div className="col-span-12 flex flex-col gap-4 rounded-card bg-raised p-6 ring-1 ring-inset ring-line lg:col-span-4 lg:col-start-9">
        <Skeleton className="h-10 w-32" />
        <Skeleton className="h-5 w-3/4" />
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-4 w-full" />
        ))}
      </div>
    </div>
  );
}
