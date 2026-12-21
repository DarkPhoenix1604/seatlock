"use client";

import { useEffect, useEffectEvent, useState } from "react";

import type { ApiError } from "@/lib/api/client";
import { asApiError, isAbort, retryDelay, shouldRetry } from "@/lib/retry";
import { getWake, noteAwake, subscribeWake } from "@/lib/wake";

type Settled<T> = { key: string; ok: true; data: T } | { key: string; ok: false; error: ApiError };

export type Query<T> =
  | { status: "loading"; data?: undefined; error?: undefined; retry: () => void }
  | { status: "success"; data: T; error?: undefined; retry: () => void }
  | { status: "error"; data?: undefined; error: ApiError; retry: () => void };

/**
 * Loads data in the browser, retrying transient failures through a cold
 * start. `key` identifies the request: when it changes, the previous request
 * is aborted. Loading is derived (no settled result for the current key) so
 * the effect never sets state synchronously.
 */
export function useQuery<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>): Query<T> {
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  const requestKey = key === null ? null : `${key}#${attempt}`;
  const run = useEffectEvent(load);

  useEffect(() => {
    if (requestKey === null) return;
    const controller = new AbortController();
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tryOnce = async (n: number) => {
      try {
        const data = await run(controller.signal);
        if (controller.signal.aborted) return;
        setSettled({ key: requestKey, ok: true, data });
        noteAwake();
      } catch (error) {
        if (controller.signal.aborted || isAbort(error)) return;
        if (shouldRetry(error, startedAt, Date.now())) {
          timer = setTimeout(() => void tryOnce(n + 1), retryDelay(n));
          return;
        }
        setSettled({ key: requestKey, ok: false, error: asApiError(error) });
      }
    };
    void tryOnce(0);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [requestKey]);

  // A query that gave up on a sleeping backend reloads by itself once the
  // backend is seen awake again, so one "Try again" anywhere heals the page.
  const retryAfterWake = useEffectEvent(() => {
    if (settled !== null && settled.key === requestKey && !settled.ok && settled.error.isTransient) {
      setAttempt((a) => a + 1);
    }
  });
  useEffect(
    () =>
      subscribeWake(() => {
        if (getWake()?.phase === "awake") retryAfterWake();
      }),
    [],
  );

  const retry = () => setAttempt((a) => a + 1);
  if (settled === null || settled.key !== requestKey) return { status: "loading", retry };
  if (!settled.ok) return { status: "error", error: settled.error, retry };
  return { status: "success", data: settled.data, retry };
}
