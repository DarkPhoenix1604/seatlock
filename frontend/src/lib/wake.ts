"use client";

import { api } from "@/lib/api/endpoints";
import { WAKE_BUDGET_MS } from "@/lib/retry";

/*
 * Cold-start detection. On load the app pings GET /health/live, which touches
 * no database. If it has not answered within 3 s the backend is probably
 * asleep (free hosting spins idle services down), and the UI says so calmly
 * instead of showing errors while it wakes.
 */
export type WakePhase = "checking" | "waking" | "awake" | "unreachable";
export type WakeState = { phase: WakePhase; startedAt: number };

const SLOW_AFTER_MS = 3_000;
const PING_TIMEOUT_MS = 20_000;
const PING_INTERVAL_MS = 2_500;

let state: WakeState | null = null;
let running: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: WakeState) {
  state = next;
  for (const listener of listeners) listener();
}

export function subscribeWake(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getWake(): WakeState | null {
  return state;
}

export function ensureAwake(): Promise<void> {
  if (running) return running;
  running = (async () => {
    const startedAt = Date.now();
    set({ phase: "checking", startedAt });
    const slow = setTimeout(() => {
      if (state?.phase === "checking") set({ phase: "waking", startedAt });
    }, SLOW_AFTER_MS);
    try {
      for (;;) {
        try {
          await api.live(AbortSignal.timeout(PING_TIMEOUT_MS));
          set({ phase: "awake", startedAt });
          return;
        } catch {
          if (Date.now() - startedAt >= WAKE_BUDGET_MS) {
            set({ phase: "unreachable", startedAt });
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, PING_INTERVAL_MS));
        }
      }
    } finally {
      clearTimeout(slow);
    }
  })();
  return running;
}

/**
 * Any successful API answer proves the backend is up, so a stale
 * "unreachable" (left by an earlier outage) clears without another check.
 */
export function noteAwake(): void {
  if (state?.phase === "unreachable") set({ phase: "awake", startedAt: state.startedAt });
}

/** Resolves once the wake check settles: true if the API answered. */
export async function whenAwake(): Promise<boolean> {
  await ensureAwake();
  return state?.phase === "awake";
}

/** Start over after "unreachable", from the banner's retry button. */
export function retryWake(): Promise<void> {
  running = null;
  return ensureAwake();
}
