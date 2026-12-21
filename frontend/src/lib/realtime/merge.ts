import type { Seat, SeatEvent, SeatEventType, SeatStatus } from "@/lib/api/types";

/*
 * Merging the seat map from two sources that can arrive in any order: the
 * snapshot from GET /shows/{id}/seats and events from the WebSocket.
 *
 * Every seat write on the server takes a fresh value from one global
 * sequence, so a higher version is always a later write for that seat. Each
 * source only wins where it is newer, which makes the merge order-independent:
 * an event that overtakes the snapshot, a snapshot fetched after a reconnect,
 * or the same event delivered twice all converge on the same map.
 */

export type SeatIndex = ReadonlyMap<number, Seat>;

export type MergeResult = {
  index: SeatIndex;
  /** Seats whose status changed: these pulse, and may knock out a selection. */
  changed: Seat[];
};

const STATUS_FOR_EVENT: Record<SeatEventType, SeatStatus> = {
  "seat.held": "held",
  "seat.booked": "booked",
  "seat.released": "available",
};

export function indexSeats(seats: readonly Seat[]): SeatIndex {
  return new Map(seats.map((seat) => [seat.id, seat]));
}

export function applyEvent(index: SeatIndex, event: SeatEvent): MergeResult {
  const status = STATUS_FOR_EVENT[event.type];
  let next: Map<number, Seat> | null = null;
  const changed: Seat[] = [];
  for (const id of event.seat_ids) {
    const current = (next ?? index).get(id);
    // Unknown seats belong to another show; older versions are stale echoes.
    if (current === undefined || event.version <= current.version) continue;
    next ??= new Map(index);
    const updated: Seat = { ...current, status, version: event.version };
    next.set(id, updated);
    if (current.status !== status) changed.push(updated);
  }
  return { index: next ?? index, changed };
}

export function applySnapshot(index: SeatIndex, seats: readonly Seat[]): MergeResult {
  let next: Map<number, Seat> | null = null;
  const changed: Seat[] = [];
  for (const seat of seats) {
    const current = index.get(seat.id);
    if (current !== undefined && seat.version <= current.version) continue;
    next ??= new Map(index);
    next.set(seat.id, seat);
    if (current !== undefined && current.status !== seat.status) changed.push(seat);
  }
  return { index: next ?? index, changed };
}

export function isSeatEvent(message: unknown): message is SeatEvent {
  if (typeof message !== "object" || message === null) return false;
  const m = message as Record<string, unknown>;
  return (
    typeof m.type === "string" &&
    m.type in STATUS_FOR_EVENT &&
    typeof m.show_id === "number" &&
    typeof m.version === "number" &&
    Array.isArray(m.seat_ids)
  );
}
