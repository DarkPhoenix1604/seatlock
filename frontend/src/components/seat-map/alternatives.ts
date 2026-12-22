import { CELL, type LayoutSeat, type SeatLayout } from "./layout";

/*
 * After a 409, one replacement for each seat that was lost, so the buyer can
 * swap in a click instead of starting over. Costs, lowest wins:
 *   - another price tier costs a lot: the buyer chose a price, so a seat in
 *     their tier always beats a nearer one in another;
 *   - each row forward or back costs two seats sideways (moving rows changes
 *     the view more than shifting along one); sideways is measured on the
 *     map, so centred short rows line up with the long ones;
 *   - sitting beside a seat already in the pick earns a bonus larger than a
 *     few seats of distance, because people book to sit together.
 * Replacements are chosen one at a time, front to back, and each joins the
 * pick, so the next one can sit beside it.
 */
const OTHER_TIER_COST = 100;
const ROW_COST = 2;
const BESIDE_BONUS = 3;

function beside(a: LayoutSeat, b: LayoutSeat): boolean {
  return a.rowIndex === b.rowIndex && Math.abs(a.number - b.number) === 1;
}

/**
 * Replacement seat ids for `lost`, in front-to-back order. Shorter than
 * `lost` when the house has fewer free seats than were lost.
 */
export function nearestAlternatives(
  layout: SeatLayout,
  lost: readonly number[],
  keep: readonly number[],
  canPick: (id: number) => boolean,
): number[] {
  const pick = keep.flatMap((id) => layout.byId.get(id) ?? []);
  const used = new Set([...lost, ...keep]);
  const targets = lost
    .flatMap((id) => layout.byId.get(id) ?? [])
    .sort((a, b) => a.rowIndex - b.rowIndex || a.number - b.number);
  const free = [...layout.byId.values()].filter((seat) => !used.has(seat.id) && canPick(seat.id));

  const chosen: number[] = [];
  for (const target of targets) {
    let best: { seat: LayoutSeat; cost: number } | null = null;
    for (const seat of free) {
      if (used.has(seat.id)) continue;
      const cost =
        (seat.tier === target.tier ? 0 : OTHER_TIER_COST) +
        Math.abs(seat.rowIndex - target.rowIndex) * ROW_COST +
        Math.abs(seat.x - target.x) / CELL -
        (pick.some((other) => beside(other, seat)) ? BESIDE_BONUS : 0);
      if (best === null || cost < best.cost || (cost === best.cost && seat.id < best.seat.id)) {
        best = { seat, cost };
      }
    }
    if (best === null) break;
    chosen.push(best.seat.id);
    used.add(best.seat.id);
    pick.push(best.seat);
  }
  return chosen;
}
