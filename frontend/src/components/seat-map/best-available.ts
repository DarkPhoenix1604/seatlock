import { CELL, type LayoutSeat, type SeatLayout } from "./layout";

/*
 * "Best" means close to the stage and close to the centre line. Moving one
 * seat-width off centre costs a fraction of a row, so a centred seat two rows
 * back beats an aisle seat in the front row, which is how people choose.
 */
const OFF_CENTRE_COST = 0.22;

function score(layout: SeatLayout, seats: readonly LayoutSeat[]): number {
  const centre = seats.reduce((sum, s) => sum + s.x, 0) / seats.length + CELL / 2;
  return seats[0].rowIndex + (Math.abs(centre - layout.centreX) / CELL) * OFF_CENTRE_COST;
}

export type BestPick = { ids: number[]; together: boolean };

/** Runs of free seats with consecutive numbers: the blocks people can sit in together. */
function freeRuns(seats: readonly LayoutSeat[], isFree: (id: number) => boolean): LayoutSeat[][] {
  const runs: LayoutSeat[][] = [];
  let run: LayoutSeat[] = [];
  for (const seat of seats) {
    const adjacent = run.length > 0 && seat.number === run[run.length - 1].number + 1;
    if (isFree(seat.id) && (run.length === 0 || adjacent)) {
      run.push(seat);
      continue;
    }
    if (run.length > 0) runs.push(run);
    run = isFree(seat.id) ? [seat] : [];
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

/**
 * The best `count` free seats. Prefers a block side by side in one row
 * (adjacent seat numbers); if no row has one, falls back to the best seats
 * individually and says so. Null when fewer than `count` seats are free.
 */
export function bestAvailable(layout: SeatLayout, count: number, isFree: (id: number) => boolean): BestPick | null {
  if (count < 1) return null;
  let best: { seats: LayoutSeat[]; score: number } | null = null;
  for (const row of layout.rows) {
    for (const run of freeRuns(row.seats, isFree)) {
      for (let start = 0; start + count <= run.length; start += 1) {
        const block = run.slice(start, start + count);
        const blockScore = score(layout, block);
        if (best === null || blockScore < best.score) best = { seats: block, score: blockScore };
      }
    }
  }
  if (best !== null) return { ids: best.seats.map((s) => s.id), together: true };

  const free = layout.rows.flatMap((row) => row.seats.filter((s) => isFree(s.id)));
  if (free.length < count) return null;
  const picked = free
    .map((seat) => ({ seat, score: score(layout, [seat]) }))
    .sort((a, b) => a.score - b.score)
    .slice(0, count)
    .map(({ seat }) => seat.id);
  return { ids: picked, together: false };
}
