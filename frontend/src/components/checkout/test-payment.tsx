import { Button } from "@/components/ui/button";

/**
 * Paying on a server with no Stripe keys (local development and tests). The
 * API turns each press into the same signed-webhook path a real payment
 * takes, so what follows on screen is the real flow, minus the card form.
 */
export function TestPayment({
  payLabel,
  pending,
  onPay,
}: {
  payLabel: string;
  pending: "succeeded" | "failed" | null;
  onPay: (outcome: "succeeded" | "failed") => void;
}) {
  return (
    <div className="flex flex-col gap-6">
      <p className="measure text-small text-muted">
        This server runs without Stripe keys, so payments are simulated. Each one still settles through the webhook
        code a real payment uses, and a decline leaves the order open to retry.
      </p>
      <div className="flex flex-wrap items-center gap-4">
        <Button size="lg" arrow onClick={() => onPay("succeeded")} disabled={pending !== null} pending={pending === "succeeded"} pendingLabel="Paying">
          {payLabel}
        </Button>
        <Button variant="secondary" size="lg" onClick={() => onPay("failed")} disabled={pending !== null} pending={pending === "failed"} pendingLabel="Declining">
          Try a declined card
        </Button>
      </div>
    </div>
  );
}
