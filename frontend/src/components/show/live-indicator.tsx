"use client";

import { useEffect, useState } from "react";

import { cn } from "@/lib/cn";
import type { LiveSeatState } from "@/lib/realtime/live-seat-store";

const LABEL: Record<LiveSeatState["link"]["status"], string> = {
  live: "Live",
  connecting: "Connecting",
  reconnecting: "Reconnecting",
  offline: "Offline",
  unavailable: "Live updates off",
};

/** Mono connection state for the seat map. The countdown is visual only. */
export function LiveIndicator({ link }: { link: LiveSeatState["link"] }) {
  // A reading is kept only for the retry it was taken for, so a new retry
  // never shows a countdown computed from an older clock reading.
  const [tick, setTick] = useState<{ retryAt: number; now: number } | null>(null);
  useEffect(() => {
    const retryAt = link.retryAt;
    if (retryAt === null) return;
    const read = () => setTick({ retryAt, now: Date.now() });
    const first = setTimeout(read, 0);
    const timer = setInterval(read, 500);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [link.retryAt]);

  const seconds =
    tick === null || tick.retryAt !== link.retryAt ? null : Math.max(0, Math.ceil((tick.retryAt - tick.now) / 1_000));
  const live = link.status === "live";
  const trying = link.status === "connecting" || link.status === "reconnecting";

  return (
    <p className="inline-flex items-center gap-2 font-mono text-meta uppercase text-muted">
      <span
        aria-hidden="true"
        className={cn(
          "size-2 rounded-full",
          live && "live-dot bg-fg",
          trying && "ring-1 ring-inset ring-fg/70",
          !live && !trying && "bg-subtle",
        )}
      />
      <span role="status" className={live ? "text-fg" : undefined}>
        {LABEL[link.status]}
      </span>
      {seconds !== null ? <span aria-hidden="true">· {seconds}s</span> : null}
    </p>
  );
}
