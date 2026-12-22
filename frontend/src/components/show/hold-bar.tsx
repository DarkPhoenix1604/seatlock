"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { Button, ButtonArrow } from "@/components/ui/button";
import { SpecList } from "@/components/ui/spec-list";
import { cn } from "@/lib/cn";
import { formatCountdown, formatRupees } from "@/lib/format";
import { WARNING_SECONDS } from "@/lib/hold/deadline";

export type BarSeat = { id: number; name: string; tier: string; pricePaise: number };

export type HoldBarStatus = "picking" | "placing" | "held" | "expired";

export type HoldBarProps = {
  status: HoldBarStatus;
  seats: BarSeat[];
  signedIn: boolean;
  countdown: { seconds: number; fraction: number } | null;
  /** Seat names lost to a 409, and the replacements on offer. */
  conflict: { lost: string[]; alternatives: string[] } | null;
  checkoutHref: string | null;
  releasing: boolean;
  onHold: () => void;
  onSwap: () => void;
  onDismissConflict: () => void;
  onClear: () => void;
  onRelease: () => void;
};

const list = new Intl.ListFormat("en-IN", { style: "long", type: "conjunction" });

// The main action: large from tablet up; on a phone one size down, so it
// fits beside Release on a 375px screen and still fills the row.
const PRIMARY = "grow h-12 px-5 text-body md:grow-0 md:h-14 md:px-8 md:text-lead";
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/**
 * The sticky summary at the foot of the show page: what is picked or held,
 * the total, the countdown, and the one next step. On a phone it is a bottom
 * sheet: a single line with the total and the main action, which opens to
 * show every seat.
 */
export function HoldBar(props: HoldBarProps) {
  const { status, seats, countdown, conflict } = props;
  const [open, setOpen] = useState(false);
  const sheetId = useId();
  const visible = seats.length > 0 || status !== "picking" || conflict !== null;

  const ordered = [...seats].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  const total = ordered.reduce((sum, seat) => sum + seat.pricePaise, 0);
  const tiers = [...new Set(ordered.map((seat) => seat.tier))];
  const warning = countdown !== null && countdown.seconds <= WARNING_SECONDS;

  return (
    <AnimatePresence>
      {visible ? (
        <motion.section
          key="hold-bar"
          aria-label="Your seats"
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 16 }}
          transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
          className="sticky bottom-0 z-30 mt-10"
        >
          <Announcer status={status} seats={ordered.length} seconds={countdown?.seconds ?? null} />
          <div className="rounded-t-lg border-t border-line-strong bg-raised md:rounded-none">
            <div className="page-grid gap-y-4 py-4 md:py-5">
              {conflict ? <ConflictNote conflict={conflict} onSwap={props.onSwap} onDismiss={props.onDismissConflict} /> : null}
              {status === "expired" ? (
                <p className="col-span-12 flex items-baseline gap-3 border-b border-line pb-4 text-small">
                  <span className="font-mono text-meta uppercase text-seat-lost">Expired</span>
                  <span>
                    Your hold ran out and the seats went back on sale.{" "}
                    {ordered.length > 0 ? "Hold them again while they are free." : "Pick again to hold new seats."}
                  </span>
                </p>
              ) : null}

              <div className="col-span-12 flex flex-col gap-4 md:flex-row md:items-center md:gap-8">
                <div className="flex items-center justify-between gap-4 md:contents">
                  <button
                    type="button"
                    className="flex min-h-11 items-center gap-3 rounded-sm text-left md:hidden"
                    aria-expanded={open}
                    aria-controls={sheetId}
                    onClick={() => setOpen((o) => !o)}
                  >
                    <span className="font-mono text-meta uppercase text-muted">
                      {ordered.length} {plural(ordered.length, "seat", "seats")}
                    </span>
                    <span className="font-mono text-body font-semibold">{formatRupees(total)}</span>
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 12 12"
                      className={cn("size-3 text-muted transition-transform duration-200", open && "rotate-180")}
                    >
                      <path d="M2.5 7.5 6 4l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                    </svg>
                    <span className="sr-only">{open ? "Hide seat details" : "Show seat details"}</span>
                  </button>
                  {countdown ? <CountdownRing seconds={countdown.seconds} fraction={countdown.fraction} warning={warning} /> : null}
                </div>

                <div id={sheetId} className={cn("min-w-0 md:block md:grow", open ? "block" : "hidden")}>
                  <SpecList
                    layout="inline"
                    columns={3}
                    specs={[
                      {
                        label: `Seats · ${ordered.length}`,
                        value: ordered.length > 0 ? ordered.map((s) => s.name).join(", ") : "None yet",
                        mono: true,
                      },
                      { label: plural(tiers.length, "Tier", "Tiers"), value: tiers.length > 0 ? tiers.join(", ") : "—" },
                      { label: "Total", value: formatRupees(total), mono: true, emphasis: true },
                    ]}
                  />
                </div>

                <Actions {...props} count={ordered.length} />
              </div>
            </div>
          </div>
        </motion.section>
      ) : null}
    </AnimatePresence>
  );
}

function Actions({
  status,
  count,
  signedIn,
  checkoutHref,
  releasing,
  onHold,
  onClear,
  onRelease,
}: HoldBarProps & { count: number }) {
  const secondary =
    status === "held" ? (
      <Button variant="link" onClick={onRelease} pending={releasing} pendingLabel="Releasing">
        Release
      </Button>
    ) : status !== "placing" && count > 0 ? (
      <Button variant="link" onClick={onClear}>
        Clear
      </Button>
    ) : null;

  let primary;
  if (status === "held" && checkoutHref) {
    primary = (
      <Button asChild size="lg" className={PRIMARY}>
        <Link href={checkoutHref}>
          Continue to payment
          <ButtonArrow />
        </Link>
      </Button>
    );
  } else {
    const label = !signedIn
      ? "Sign in to hold"
      : status === "expired"
        ? "Hold again"
        : `Hold ${count} ${plural(count, "seat", "seats")}`;
    primary = (
      <Button
        size="lg"
        arrow
        className={PRIMARY}
        onClick={onHold}
        disabled={count === 0}
        pending={status === "placing"}
        pendingLabel="Holding seats"
      >
        {label}
      </Button>
    );
  }
  // Wraps rather than scrolls: on a 320px screen, or with enlarged text, the
  // pill drops to a full-width line of its own under Release.
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3 md:ml-auto md:shrink-0 md:flex-nowrap">
      {secondary}
      {primary}
    </div>
  );
}

function ConflictNote({
  conflict,
  onSwap,
  onDismiss,
}: {
  conflict: { lost: string[]; alternatives: string[] };
  onSwap: () => void;
  onDismiss: () => void;
}) {
  const swapRef = useRef<HTMLButtonElement>(null);
  const { lost, alternatives } = conflict;
  useEffect(() => {
    // The Hold button that was pressed just turned into this choice; move
    // the keyboard to its first answer rather than leaving focus behind.
    swapRef.current?.focus();
  }, [conflict]);

  const lostText = `${plural(lost.length, "Seat", "Seats")} ${list.format(lost)} ${plural(lost.length, "was", "were")} just taken.`;
  const altText =
    alternatives.length === 0
      ? "Nothing nearby is free."
      : `${list.format(alternatives)} ${plural(alternatives.length, "is", "are")} free nearby.`;
  return (
    <div role="alert" className="col-span-12 flex flex-col gap-3 border-b border-line pb-4 md:flex-row md:items-center md:justify-between md:gap-8">
      <p className="flex items-baseline gap-3 text-small">
        <span className="font-mono text-meta uppercase text-seat-lost">Taken</span>
        <span>
          {lostText} {altText}
        </span>
      </p>
      <div className="flex shrink-0 items-center gap-3">
        {alternatives.length > 0 ? (
          <Button ref={swapRef} size="sm" onClick={onSwap}>
            Swap and hold
          </Button>
        ) : null}
        <Button ref={alternatives.length > 0 ? undefined : swapRef} size="sm" variant="secondary" onClick={onDismiss}>
          Pick myself
        </Button>
      </div>
    </div>
  );
}

/** A ring that drains as the hold runs out, with the time left in mono mm:ss. */
export function CountdownRing({ seconds, fraction, warning }: { seconds: number; fraction: number; warning: boolean }) {
  const r = 17;
  const circumference = 2 * Math.PI * r;
  return (
    <div className="flex items-center gap-3">
      <svg viewBox="0 0 40 40" className="size-10 shrink-0 -rotate-90" aria-hidden="true">
        <circle cx="20" cy="20" r={r} className="fill-none stroke-line-strong" strokeWidth="3" />
        <circle
          cx="20"
          cy="20"
          r={r}
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - fraction)}
          className={cn(
            "fill-none transition-[stroke-dashoffset,stroke] duration-1000 ease-linear",
            warning ? "stroke-seat-lost" : "stroke-fg",
          )}
        />
      </svg>
      <div className="flex flex-col gap-1">
        <span className="font-mono text-meta uppercase text-muted">{warning ? "Last minute" : "Held for"}</span>
        <span role="timer" className={cn("font-mono text-lead leading-none font-semibold", warning ? "text-seat-lost" : "text-fg")}>
          {formatCountdown(seconds)}
        </span>
      </div>
    </div>
  );
}

/**
 * Screen readers hear the moments that matter, not every tick: the hold
 * starting, one minute left, ten seconds left, and the end.
 */
function Announcer({ status, seats, seconds }: { status: HoldBarStatus; seats: number; seconds: number | null }) {
  let message = "";
  if (status === "held" && seconds !== null) {
    if (seconds <= 10) message = "Ten seconds left on your hold.";
    else if (seconds <= WARNING_SECONDS) message = "Under a minute left on your hold.";
    else message = `${seats} ${plural(seats, "seat", "seats")} held. Continue to payment before the timer runs out.`;
  } else if (status === "expired") {
    message = "Your hold ran out. The seats went back on sale.";
  }
  return (
    <p className="sr-only" aria-live="polite">
      {message}
    </p>
  );
}
