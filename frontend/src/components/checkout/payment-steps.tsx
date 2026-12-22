import { cn } from "@/lib/cn";

export type StepsPhase = "confirming" | "slow" | "paid";

type StepState = "done" | "now" | "next";

/**
 * What happens after Pay, one numbered line per step, driven by polling the
 * order. The copy says what the system is doing, so a wait reads as
 * progress rather than as a hang.
 */
export function PaymentSteps({ phase, simulated }: { phase: StepsPhase; simulated: boolean }) {
  const steps: { title: string; body: string; state: StepState }[] = [
    {
      title: "Payment sent",
      body: simulated
        ? "The test payment left this page."
        : "Your card details went straight to Stripe. SeatLock never sees them.",
      state: "done",
    },
    {
      title: "Waiting for confirmation",
      body:
        phase === "slow"
          ? "Still waiting. You can leave this page: the booking appears in Bookings as soon as it settles."
          : "Stripe tells SeatLock the money moved, with a signed webhook. Usually a second or two.",
      state: phase === "paid" ? "done" : "now",
    },
    {
      title: "Tickets issued",
      body: "The seats are yours. Opening your tickets.",
      state: phase === "paid" ? "now" : "next",
    },
  ];
  const current = steps.find((step) => step.state === "now");
  return (
    <div className="flex flex-col gap-4">
      <p className="sr-only" aria-live="polite">
        {current ? `${current.title}. ${current.body}` : ""}
      </p>
      <ol className="divide-y divide-line border-y border-line">
        {steps.map((step, i) => (
          <li key={step.title} className="grid grid-cols-[2.5rem_1fr_auto] items-baseline gap-4 py-4">
            <span className={cn("font-mono text-meta", step.state === "next" ? "text-muted" : "text-fg")}>
              {String(i + 1).padStart(2, "0")}
            </span>
            <div className="flex flex-col gap-1">
              <p className={cn("text-body font-medium", step.state === "next" && "text-muted")}>{step.title}</p>
              {step.state !== "next" ? <p className="text-small text-muted">{step.body}</p> : null}
            </div>
            <span
              className={cn(
                "rounded-full px-2.5 py-0.5 font-mono text-meta uppercase",
                step.state === "now" && "bg-accent text-accent-ink",
                step.state === "done" && "text-fg ring-1 ring-inset ring-line-strong",
                step.state === "next" && "text-muted",
              )}
            >
              {step.state === "now" ? "Now" : step.state === "done" ? "Done" : "Next"}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
