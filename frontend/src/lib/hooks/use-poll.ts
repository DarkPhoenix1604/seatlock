"use client";

import { useEffect, useEffectEvent } from "react";

/**
 * Runs `task` every `intervalMs` while `active`, until it reports done.
 * A failed run (the API waking, say) simply waits for the next one.
 */
export function usePoll(active: boolean, intervalMs: number, task: () => Promise<boolean>) {
  const run = useEffectEvent(task);
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      let done = false;
      try {
        done = await run();
      } catch {
        done = false;
      }
      if (!stopped && !done) timer = setTimeout(() => void tick(), intervalMs);
    };
    timer = setTimeout(() => void tick(), intervalMs);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active, intervalMs]);
}
