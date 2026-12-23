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
  /**
   * Seats whose status changed, or that a new hold took over: these pulse,
   * and may knock out a selection.
   */
  changed: Seat[];
};

// Held again at a newer version means another hold took the seat (the one
// before it ran out), which matters as much as a change of status.
function isChange(current: Seat, next: Seat): boolean {
  return current.status !== next.status || next.status === "held";
}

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
    if (isChange(current, updated)) changed.push(updated);
  }
  return { index: next ?? index, changed };
}

/*
 * A hold that runs out frees its seats without a write: until the sweeper
 * gets to it, the API reports such a seat "available" at the version it was
 * held with (every seat of a hold gets the version its seat.held event
 * carries, so event and map agree). Expiry only goes one way, so at an equal
 * version a snapshot's "available" replaces "held", and never the reverse.
 */
function isNewer(seat: Seat, current: Seat): boolean {
  if (seat.version !== current.version) return seat.version > current.version;
  return current.status === "held" && seat.status === "available";
}

export function applySnapshot(index: SeatIndex, seats: readonly Seat[]): MergeResult {
  let next: Map<number, Seat> | null = null;
  const changed: Seat[] = [];
  for (const seat of seats) {
    const current = index.get(seat.id);
    if (current !== undefined && !isNewer(seat, current)) continue;
    next ??= new Map(index);
    next.set(seat.id, seat);
    if (current !== undefined && isChange(current, seat)) changed.push(seat);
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
