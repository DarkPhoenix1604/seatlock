import { describe, expect, it } from "vitest";

import type { Seat, SeatEvent } from "@/lib/api/types";

import { applyEvent, applySnapshot, indexSeats, isSeatEvent } from "./merge";

function seat(id: number, status: Seat["status"], version: number): Seat {
  return { id, row_label: "A", seat_number: id, tier: "Gold", price_paise: 149_900, status, version };
}

function event(type: SeatEvent["type"], seatIds: number[], version: number): SeatEvent {
  return { type, show_id: 1, seat_ids: seatIds, version, ts: "2027-01-01T00:00:00Z" };
}

describe("applyEvent", () => {
  it("applies a newer event and reports the status change", () => {
    const index = indexSeats([seat(1, "available", 5), seat(2, "available", 6)]);
    const { index: next, changed } = applyEvent(index, event("seat.held", [1, 2], 10));
    expect(next.get(1)).toMatchObject({ status: "held", version: 10 });
    expect(changed.map((s) => s.id)).toEqual([1, 2]);
  });

  it("ignores a stale or duplicate event and keeps the same map object", () => {
    const index = indexSeats([seat(1, "held", 10)]);
    const stale = applyEvent(index, event("seat.released", [1], 9));
    const duplicate = applyEvent(index, event("seat.held", [1], 10));
    expect(stale.index).toBe(index);
    expect(duplicate.index).toBe(index);
    expect(stale.changed).toEqual([]);
  });

  it("reports a seat that a new hold took over after the last one ran out", () => {
    const index = indexSeats([seat(1, "held", 7)]);
    const { changed } = applyEvent(index, event("seat.held", [1], 12));
    expect(changed).toMatchObject([{ id: 1, status: "held", version: 12 }]);
  });

  it("skips seats that are not in this show", () => {
    const index = indexSeats([seat(1, "available", 1)]);
    const { index: next, changed } = applyEvent(index, event("seat.booked", [999], 50));
    expect(next).toBe(index);
    expect(changed).toEqual([]);
  });
});

describe("applySnapshot", () => {
  it("keeps a newer event over an older snapshot entry", () => {
    // The event overtook the snapshot request: the snapshot is older for seat 1.
    const afterEvent = applyEvent(indexSeats([seat(1, "available", 3)]), event("seat.booked", [1], 20)).index;
    const { index, changed } = applySnapshot(afterEvent, [seat(1, "held", 12)]);
    expect(index.get(1)).toMatchObject({ status: "booked", version: 20 });
    expect(changed).toEqual([]);
  });

  it("frees a seat whose hold ran out, which keeps its version until the sweeper writes", () => {
    const index = indexSeats([seat(1, "held", 7), seat(2, "held", 8)]);
    const { index: next, changed } = applySnapshot(index, [seat(1, "available", 7), seat(2, "held", 8)]);
    expect(next.get(1)).toMatchObject({ status: "available", version: 7 });
    expect(changed.map((s) => s.id)).toEqual([1]);
  });

  it("never brings back a hold at the version it ran out at", () => {
    // A second API instance whose clock lags could still call the seat held.
    const index = indexSeats([seat(1, "available", 7)]);
    const { index: next, changed } = applySnapshot(index, [seat(1, "held", 7)]);
    expect(next).toBe(index);
    expect(changed).toEqual([]);
  });

  it("adopts newer snapshot entries and reports what changed while disconnected", () => {
    const index = indexSeats([seat(1, "available", 3), seat(2, "held", 4)]);
    const { index: next, changed } = applySnapshot(index, [seat(1, "booked", 30), seat(2, "held", 4)]);
    expect(next.get(1)?.status).toBe("booked");
    expect(changed.map((s) => s.id)).toEqual([1]);
  });

  it("converges whatever order the sources arrive in", () => {
    const base = indexSeats([seat(1, "available", 1), seat(2, "available", 2)]);
    const snapshot = [seat(1, "held", 8), seat(2, "available", 2)];
    const late = event("seat.released", [1], 9);
    const eventFirst = applySnapshot(applyEvent(base, late).index, snapshot).index;
    const snapshotFirst = applyEvent(applySnapshot(base, snapshot).index, late).index;
    expect([...eventFirst.values()]).toEqual([...snapshotFirst.values()]);
    expect(eventFirst.get(1)?.status).toBe("available");
  });
});

describe("isSeatEvent", () => {
  it("accepts seat events and rejects other socket messages", () => {
    expect(isSeatEvent(event("seat.held", [1], 2))).toBe(true);
    expect(isSeatEvent({ type: "hello", show_id: 1, ts: "x" })).toBe(false);
    expect(isSeatEvent({ type: "heartbeat", ts: "x" })).toBe(false);
    expect(isSeatEvent(null)).toBe(false);
  });
});
