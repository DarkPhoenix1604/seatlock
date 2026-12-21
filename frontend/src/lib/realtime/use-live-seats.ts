"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";

import { LiveSeatStore, type LiveSeatState } from "./live-seat-store";

const IDLE: LiveSeatState = {
  index: null,
  error: null,
  link: { status: "connecting", retryAt: null },
  pulses: new Map(),
};
const noop = () => () => undefined;

/** Live seat map for one show; the store is started on mount and stopped on unmount. */
export function useLiveSeats(showId: number | null): LiveSeatState & { store: LiveSeatStore | null } {
  const store = useMemo(() => (showId === null ? null : new LiveSeatStore(showId)), [showId]);
  useEffect(() => {
    if (store === null) return;
    store.start();
    return () => store.stop();
  }, [store]);
  const state = useSyncExternalStore(
    store?.subscribe ?? noop,
    () => store?.getState() ?? IDLE,
    () => IDLE,
  );
  return { ...state, store };
}
