import type { SeatLayout } from "./layout";

export type NavKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";

export const NAV_KEYS: ReadonlySet<string> = new Set<NavKey>([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
]);

/**
 * Where keyboard focus goes next. Seats that cannot be acted on (sold, held
 * by others, filtered out) are skipped, so arrows always land somewhere
 * useful; up and down pick the focusable seat in the nearest row that is
 * closest horizontally (ties go left). Returns null when there is nowhere to go.
 */
export function nextSeat(
  layout: SeatLayout,
  fromId: number,
  key: NavKey,
  canFocus: (id: number) => boolean,
): number | null {
  const from = layout.byId.get(fromId);
  if (!from) return null;
  const row = layout.rows[from.rowIndex].seats;
  const position = row.findIndex((s) => s.id === fromId);

  switch (key) {
    case "ArrowLeft":
      for (let i = position - 1; i >= 0; i -= 1) if (canFocus(row[i].id)) return row[i].id;
      return null;
    case "ArrowRight":
      for (let i = position + 1; i < row.length; i += 1) if (canFocus(row[i].id)) return row[i].id;
      return null;
    case "Home":
      return row.find((s) => canFocus(s.id))?.id ?? null;
    case "End":
      return [...row].reverse().find((s) => canFocus(s.id))?.id ?? null;
    case "ArrowUp":
    case "ArrowDown": {
      const step = key === "ArrowUp" ? -1 : 1;
      for (let r = from.rowIndex + step; r >= 0 && r < layout.rows.length; r += step) {
        let best: { id: number; distance: number } | null = null;
        for (const seat of layout.rows[r].seats) {
          if (!canFocus(seat.id)) continue;
          const distance = Math.abs(seat.x - from.x);
          if (best === null || distance < best.distance) best = { id: seat.id, distance };
        }
        if (best) return best.id;
      }
      return null;
    }
  }
}
