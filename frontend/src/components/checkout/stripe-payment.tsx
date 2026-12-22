"use client";

import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { loadStripe, type Stripe } from "@stripe/stripe-js";
import { useMemo, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import { useTheme } from "@/lib/hooks/use-theme";

import { stripeAppearance, stripeFonts } from "./stripe-appearance";

let stripePromise: Promise<Stripe | null> | null = null;

// Stripe.js is fetched only when a checkout actually needs it, once per page.
function getStripe(publishableKey: string): Promise<Stripe | null> {
  stripePromise ??= loadStripe(publishableKey);
  return stripePromise;
}

type Props = {
  publishableKey: string;
  clientSecret: string;
  orderId: number;
  payLabel: string;
  disabled: boolean;
  /** Stripe accepted the card; the order is now waiting for the webhook. */
  onSubmitted: () => void;
};

/**
 * Stripe's Payment Element, themed from the design tokens. The appearance
 * follows the theme toggle live; the fonts are fixed when Elements is
 * created, because Stripe does not allow changing them afterwards.
 */
export function StripePayment({ publishableKey, clientSecret, ...form }: Props) {
  const theme = useTheme();
  const appearance = useMemo(() => stripeAppearance(theme), [theme]);
  const [fonts] = useState(stripeFonts);
  return (
    <Elements stripe={getStripe(publishableKey)} options={{ clientSecret, appearance, fonts }}>
      <PaymentForm {...form} />
    </Elements>
  );
}

function PaymentForm({ orderId, payLabel, disabled, onSubmitted }: Omit<Props, "publishableKey" | "clientSecret">) {
  const stripe = useStripe();
  const elements = useElements();
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!stripe || !elements || pending) return;
    setPending(true);
    setError(null);
    const result = await stripe.confirmPayment({
      elements,
      // Used only by cards that leave the page (3-D Secure redirects); the
      // ticket page picks up from there.
      confirmParams: { return_url: `${window.location.origin}/bookings/${orderId}` },
      redirect: "if_required",
    });
    if (result.error) {
      setError(result.error.message ?? "The payment did not go through. Nothing was charged.");
      setPending(false);
      return;
    }
    onSubmitted();
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-6">
      {!ready ? (
        <div aria-hidden="true" className="flex flex-col gap-4">
          <Skeleton className="h-11 w-full" />
          <div className="grid grid-cols-2 gap-4">
            <Skeleton className="h-11" />
            <Skeleton className="h-11" />
          </div>
        </div>
      ) : null}
      {/* Mounted from the start so it can load; shown once Stripe says it is ready. */}
      <div className={cn(!ready && "h-0 overflow-hidden")}>
        <PaymentElement options={{ layout: "tabs" }} onReady={() => setReady(true)} />
      </div>
      {error ? (
        <p role="alert" className="flex items-baseline gap-3 rounded-sm bg-sunken px-4 py-3 text-small ring-1 ring-inset ring-line-strong">
          <span className="font-mono text-meta uppercase">Declined</span>
          <span>{error}</span>
        </p>
      ) : null}
      <Button
        type="submit"
        size="lg"
        arrow
        className="self-start"
        disabled={!stripe || !ready || disabled}
        pending={pending}
        pendingLabel="Sending to Stripe"
      >
        {payLabel}
      </Button>
    </form>
  );
}
