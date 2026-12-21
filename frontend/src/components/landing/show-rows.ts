import type { ArtRow } from "@/components/show-art";
import type { SeatMap, Show } from "@/lib/api/types";

/** Seats per row, in creation order: the hall's real silhouette for its artwork. */
export function rowsFromSeatMap(map: SeatMap): ArtRow[] {
  const counts = new Map<string, number>();
  for (const seat of [...map.seats].sort((a, b) => a.id - b.id)) {
    counts.set(seat.row_label, (counts.get(seat.row_label) ?? 0) + 1);
  }
  return [...counts.values()].map((count) => ({ count }));
}

/** Rough rows when the seat map is unavailable: about 20 seats a row. */
export function rowsFromTotal(show: Show): ArtRow[] {
  const rows = Math.max(1, Math.round(show.seats_total / 20));
  return Array.from({ length: rows }, (_, i) => ({ count: Math.round(show.seats_total / rows) + Math.round(i / 2) }));
}

export function occupancy(show: Show): number {
  return show.seats_total === 0 ? 0 : 1 - show.seats_available / show.seats_total;
}
