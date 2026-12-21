import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Seat, SeatMap } from "@/lib/api/types";

import { LiveSeatStore } from "./live-seat-store";

class FakeSocket {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  closed = false;
  constructor(readonly url: string) {}
  send(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent);
  }
  drop(code: number) {
    this.onclose?.({ code } as CloseEvent);
  }
  close() {
    this.closed = true;
  }
}

function seat(id: number, status: Seat["status"], version: number): Seat {
  return { id, row_label: "A", seat_number: id, tier: "Gold", price_paise: 100, status, version };
}

function setup(maps: SeatMap[]) {
  const sockets: FakeSocket[] = [];
  const loads: number[] = [];
  const store = new LiveSeatStore(7, {
    createSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    loadSeatMap: async () => {
      loads.push(Date.now());
      return maps[Math.min(loads.length - 1, maps.length - 1)];
    },
  });
  return { store, sockets, loads };
}

const hello = { type: "hello", show_id: 7, ts: "t" };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal("document", { addEventListener: vi.fn(), removeEventListener: vi.fn(), visibilityState: "visible" });
  vi.stubGlobal("navigator", { onLine: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("LiveSeatStore", () => {
  it("opens no socket when stopped in the same tick it started", () => {
    const { store, sockets } = setup([{ show_id: 7, version: 1, seats: [] }]);
    store.start();
    store.stop();
    vi.advanceTimersByTime(5_000);
    expect(sockets).toHaveLength(0);
  });

  it("loads the snapshot after hello and replays events that arrived before it", async () => {
    const { store, sockets, loads } = setup([{ show_id: 7, version: 2, seats: [seat(1, "available", 1), seat(2, "available", 2)] }]);
    store.start();
    vi.advanceTimersByTime(0);
    expect(sockets[0].url).toMatch(/\/ws\/shows\/7$/);
    sockets[0].send({ type: "seat.held", show_id: 7, seat_ids: [1], version: 9, ts: "t" });
    sockets[0].send(hello);
    await vi.waitFor(() => expect(store.getState().index).not.toBeNull());
    expect(loads).toHaveLength(1);
    expect(store.getState().link.status).toBe("live");
    expect(store.getState().index?.get(1)?.status).toBe("held");
    store.stop();
  });

  it("pulses and reports seats that change live, ignoring other shows", async () => {
    const { store, sockets } = setup([{ show_id: 7, version: 1, seats: [seat(1, "available", 1)] }]);
    const changed = vi.fn();
    store.onSeatsChanged(changed);
    store.start();
    vi.advanceTimersByTime(0);
    sockets[0].send(hello);
    await vi.waitFor(() => expect(store.getState().index).not.toBeNull());
    sockets[0].send({ type: "seat.booked", show_id: 99, seat_ids: [1], version: 5, ts: "t" });
    sockets[0].send({ type: "seat.booked", show_id: 7, seat_ids: [1], version: 5, ts: "t" });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(store.getState().pulses.get(1)).toBe(1);
    store.stop();
  });

  it("reconnects with backoff and resyncs the map, catching up on missed changes", async () => {
    const { store, sockets, loads } = setup([
      { show_id: 7, version: 1, seats: [seat(1, "available", 1)] },
      { show_id: 7, version: 8, seats: [seat(1, "booked", 8)] },
    ]);
    const changed = vi.fn();
    store.onSeatsChanged(changed);
    store.start();
    vi.advanceTimersByTime(0);
    sockets[0].send(hello);
    await vi.waitFor(() => expect(loads).toHaveLength(1));
    sockets[0].drop(1006);
    expect(store.getState().link.status).toBe("reconnecting");
    expect(store.getState().link.retryAt).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(sockets).toHaveLength(2);
    sockets[1].send(hello);
    await vi.waitFor(() => expect(store.getState().index?.get(1)?.status).toBe("booked"));
    expect(changed).toHaveBeenCalledWith([seat(1, "booked", 8)]);
    store.stop();
  });

  it("stops retrying when the show does not exist", () => {
    const { store, sockets } = setup([{ show_id: 7, version: 0, seats: [] }]);
    store.start();
    vi.advanceTimersByTime(0);
    sockets[0].drop(4404);
    vi.advanceTimersByTime(60_000);
    expect(store.getState().link.status).toBe("unavailable");
    expect(sockets).toHaveLength(1);
    store.stop();
  });

  it("closes a socket that has gone silent so it can reconnect", async () => {
    const { store, sockets } = setup([{ show_id: 7, version: 0, seats: [] }]);
    store.start();
    vi.advanceTimersByTime(0);
    sockets[0].send(hello);
    await vi.advanceTimersByTimeAsync(50_000);
    expect(sockets[0].closed).toBe(false);
    // Past 60 s without even a heartbeat; a real close() then fires onclose.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sockets[0].closed).toBe(true);
    store.stop();
  });
});
