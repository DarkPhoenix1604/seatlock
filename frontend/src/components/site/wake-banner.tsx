"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { formatCountdown } from "@/lib/format";
import { ensureAwake, getWake, retryWake, subscribeWake } from "@/lib/wake";

/**
 * Shown only when GET /health/live is slow: free hosting puts the API to
 * sleep when idle, and the first visitor waits for it to boot. Calm copy and
 * an elapsed counter instead of errors; the page underneath keeps its
 * skeletons and fills in by itself once the API answers.
 */
export function WakeBanner() {
  const wake = useSyncExternalStore(subscribeWake, getWake, () => null);
  // The clock starts only once the banner shows: reading Date.now() during
  // render would freeze the prerendered shell's time into every visit.
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    void ensureAwake();
  }, []);

  const waking = wake?.phase === "waking";
  useEffect(() => {
    if (!waking) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [waking]);

  if (wake === null || (wake.phase !== "waking" && wake.phase !== "unreachable")) return null;
  const seconds = now === null ? null : Math.max(0, Math.round((now - wake.startedAt) / 1_000));

  return (
    <div role="status" className="border-b border-line bg-raised">
      <div className="page-grid items-center gap-y-3 py-3">
        {wake.phase === "waking" ? (
          <>
            <p className="col-span-12 text-small md:col-span-10">
              <span className="mr-3 font-mono text-meta uppercase text-muted">Starting up</span>
              Waking the free-tier backend (up to ~1 min). Everything below fills in by itself.
            </p>
            <p className="col-span-12 font-mono text-meta text-muted md:col-span-2 md:text-right">
              {seconds === null ? null : formatCountdown(seconds)}
            </p>
          </>
        ) : (
          <>
            <p className="col-span-12 text-small md:col-span-9">
              <span className="mr-3 font-mono text-meta uppercase text-fg">Error</span>
              The backend is not answering. It may be paused or redeploying.
            </p>
            <div className="col-span-12 md:col-span-3 md:justify-self-end">
              <Button size="sm" variant="secondary" onClick={() => void retryWake()}>
                Try again
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
