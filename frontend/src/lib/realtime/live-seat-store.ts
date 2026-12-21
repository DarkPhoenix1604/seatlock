import type { ApiError } from "@/lib/api/client";
import { WS_BASE_URL } from "@/lib/api/config";
import { api } from "@/lib/api/endpoints";
import type { Seat, SeatEvent, SeatMap } from "@/lib/api/types";
import { asApiError, isAbort, retryDelay, shouldRetry } from "@/lib/retry";

import { applyEvent, applySnapshot, indexSeats, isSeatEvent, type SeatIndex } from "./merge";

export type LinkStatus = "connecting" | "live" | "reconnecting" | "offline" | "unavailable";

export type LiveSeatState = {
  index: SeatIndex | null;
  /** Set only when the first snapshot could not be loaded at all. */
  error: ApiError | null;
  link: { status: LinkStatus; retryAt: number | null };
  /** Seat id -> how many times it has changed live; drives the one-shot pulse. */
  pulses: ReadonlyMap<number, number>;
};

// Close codes the API uses for "do not retry": unknown show, origin refused.
const FATAL_CLOSE_CODES = new Set([4404, 1008]);
const TOO_MANY_SOCKETS = 4429;
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
// The server sends a heartbeat every 25 s; two missed means the link is dead
// even if the browser has not noticed (sleeping laptops, flaky mobile data).
const SILENCE_LIMIT_MS = 60_000;
// If the socket has not said hello by then, load the map anyway.
const SNAPSHOT_FALLBACK_MS = 2_000;

type Deps = {
  createSocket: (url: string) => WebSocket;
  loadSeatMap: (showId: number, signal: AbortSignal) => Promise<SeatMap>;
};

const browserDeps: Deps = {
  createSocket: (url) => new WebSocket(url),
  loadSeatMap: (showId, signal) => api.seatMap(showId, signal),
};

/**
 * One show's live seat map: a WebSocket for change hints plus the HTTP seat
 * map as the truth. Every (re)connect is followed by a fresh snapshot, so
 * anything missed while disconnected is caught up; events that arrive before
 * the first snapshot are buffered and replayed onto it. Reconnects back off
 * exponentially with jitter, so a fleet of tabs does not stampede a server
 * that just restarted.
 */
export class LiveSeatStore {
  private state: LiveSeatState = {
    index: null,
    error: null,
    link: { status: "connecting", retryAt: null },
    pulses: new Map(),
  };
  private readonly listeners = new Set<() => void>();
  private readonly changeListeners = new Set<(seats: Seat[]) => void>();
  private socket: WebSocket | null = null;
  private attempt = 0;
  private running = false;
  private lastMessageAt = 0;
  private buffered: SeatEvent[] = [];
  private snapshotController: AbortController | null = null;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly showId: number,
    private readonly deps: Deps = browserDeps,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): LiveSeatState => this.state;

  /** Called synchronously with the seats whose status changed. */
  onSeatsChanged(listener: (seats: Seat[]) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    // Open the socket on the next tick rather than now. React's development
    // double mount calls stop() straight after start(), and closing a socket
    // that is still connecting logs a browser error; a cancelled tick opens
    // nothing at all.
    this.reconnectTimer = setTimeout(() => this.connect(), 0);
    this.later(SNAPSHOT_FALLBACK_MS, () => {
      if (this.state.index === null && this.snapshotController === null) this.loadSnapshot();
    });
    this.watchdog = setInterval(() => {
      if (this.state.link.status === "live" && Date.now() - this.lastMessageAt > SILENCE_LIMIT_MS) {
        this.socket?.close();
      }
    }, 10_000);
    window.addEventListener("online", this.handleOnline);
    window.addEventListener("offline", this.handleOffline);
    document.addEventListener("visibilitychange", this.handleVisible);
  }

  stop(): void {
    this.running = false;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    clearTimeout(this.reconnectTimer);
    clearInterval(this.watchdog);
    this.snapshotController?.abort();
    this.snapshotController = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close(1000);
    window.removeEventListener("online", this.handleOnline);
    window.removeEventListener("offline", this.handleOffline);
    document.removeEventListener("visibilitychange", this.handleVisible);
  }

  /** Reload the seat map now (after an error, or after a 409 from a hold). */
  refresh(): void {
    if (this.state.error) this.update({ error: null });
    this.loadSnapshot();
  }

  private connect(): void {
    if (!this.running) return;
    const socket = this.deps.createSocket(`${WS_BASE_URL}/ws/shows/${this.showId}`);
    this.socket = socket;
    if (this.state.link.status !== "reconnecting") this.setLink("connecting", null);
    socket.onmessage = (event: MessageEvent) => {
      if (socket === this.socket) this.handleMessage(String(event.data));
    };
    socket.onclose = (event: CloseEvent) => {
      if (socket === this.socket) this.handleClose(event.code);
    };
  }

  private handleMessage(raw: string): void {
    this.lastMessageAt = Date.now();
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    const type = (message as { type?: unknown }).type;
    if (type === "hello") {
      this.attempt = 0;
      this.setLink("live", null);
      // Subscribed now: a snapshot taken from here on misses nothing.
      this.loadSnapshot();
    } else if (isSeatEvent(message) && message.show_id === this.showId) {
      if (this.state.index === null) this.buffered.push(message);
      else this.commit(applyEvent(this.state.index, message));
    }
  }

  private handleClose(code: number): void {
    this.socket = null;
    if (!this.running) return;
    if (FATAL_CLOSE_CODES.has(code)) {
      this.setLink("unavailable", null);
      return;
    }
    if (!navigator.onLine) {
      this.setLink("offline", null);
      return;
    }
    const base = code === TOO_MANY_SOCKETS ? 30_000 : BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)];
    const delay = Math.round(base * (0.8 + Math.random() * 0.4));
    this.attempt += 1;
    this.setLink("reconnecting", Date.now() + delay);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  private handleOnline = () => {
    if (this.socket === null && this.running) {
      clearTimeout(this.reconnectTimer);
      this.attempt = 0;
      this.setLink("reconnecting", null);
      this.connect();
    }
  };

  private handleOffline = () => this.setLink("offline", null);

  private handleVisible = () => {
    // Coming back to a tab whose socket died while hidden: reconnect now
    // rather than wait out a long backoff.
    if (document.visibilityState === "visible" && this.socket === null && this.running && navigator.onLine) {
      clearTimeout(this.reconnectTimer);
      this.connect();
    }
  };

  private loadSnapshot(): void {
    this.snapshotController?.abort();
    const controller = new AbortController();
    this.snapshotController = controller;
    const startedAt = Date.now();
    const tryOnce = async (n: number) => {
      try {
        const map = await this.deps.loadSeatMap(this.showId, controller.signal);
        if (controller.signal.aborted || !this.running) return;
        this.snapshotController = null;
        this.mergeSnapshot(map.seats);
      } catch (error) {
        if (controller.signal.aborted || isAbort(error) || !this.running) return;
        if (shouldRetry(error, startedAt, Date.now())) {
          this.later(retryDelay(n), () => void tryOnce(n + 1));
          return;
        }
        this.snapshotController = null;
        // With a map already on screen, keep it: the next hello resyncs.
        if (this.state.index === null) this.update({ error: asApiError(error) });
      }
    };
    void tryOnce(0);
  }

  private mergeSnapshot(seats: Seat[]): void {
    if (this.state.index === null) {
      let index = indexSeats(seats);
      for (const event of this.buffered) index = applyEvent(index, event).index;
      this.buffered = [];
      this.update({ index, error: null });
      return;
    }
    this.commit(applySnapshot(this.state.index, seats));
  }

  private commit({ index, changed }: { index: SeatIndex; changed: Seat[] }): void {
    if (index === this.state.index) return;
    let pulses = this.state.pulses;
    if (changed.length > 0) {
      const next = new Map(pulses);
      for (const seat of changed) next.set(seat.id, (next.get(seat.id) ?? 0) + 1);
      pulses = next;
    }
    this.update({ index, pulses });
    if (changed.length > 0) for (const listener of this.changeListeners) listener(changed);
  }

  private setLink(status: LinkStatus, retryAt: number | null): void {
    const link = this.state.link;
    if (link.status !== status || link.retryAt !== retryAt) this.update({ link: { status, retryAt } });
  }

  private update(patch: Partial<LiveSeatState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private later(ms: number, fn: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, ms);
    this.timers.add(timer);
  }
}

