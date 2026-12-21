import { describe, expect, it } from "vitest";

import { bestAvailable } from "./best-available";
import { CELL, computeLayout, type LayoutInput } from "./layout";
import { nextSeat } from "./navigation";

/** Rows of `count` seats with ids assigned row by row, as the API creates them. */
function hall(rows: { label: string; count: number; tier: string }[]): LayoutInput[] {
  let id = 0;
  return rows.flatMap(({ label, count, tier }) =>
    Array.from({ length: count }, (_, i) => ({
      id: ++id,
      row_label: label,
      seat_number: i + 1,
      tier,
      price_paise: tier === "Front" ? 89_900 : 49_900,
    })),
  );
}

const small = computeLayout(
  hall([
    { label: "A", count: 4, tier: "Front" },
    { label: "B", count: 6, tier: "Standard" },
    { label: "C", count: 6, tier: "Standard" },
  ]),
);

const idOf = (row: string, number: number) =>
  [...small.byId.values()].find((s) => s.row === row && s.number === number)!.id;

describe("computeLayout", () => {
  it("keeps creation order, centres short rows and starts a band per tier", () => {
    expect(small.rows.map((r) => r.label)).toEqual(["A", "B", "C"]);
    // Row A (4 seats) sits one cell in from row B (6 seats) on each side.
    expect(small.byId.get(idOf("A", 1))!.x - small.byId.get(idOf("B", 1))!.x).toBe(CELL);
    expect(small.bands.map((b) => b.tier)).toEqual(["Front", "Standard"]);
    expect(small.rows[1].y - small.rows[0].y).toBeGreaterThan(small.rows[2].y - small.rows[1].y);
  });

  it("places seats by number, so a gap in numbering stays a gap", () => {
    const gappy = computeLayout([
      { id: 1, row_label: "A", seat_number: 1, tier: "T", price_paise: 100 },
      { id: 2, row_label: "A", seat_number: 3, tier: "T", price_paise: 100 },
    ]);
    expect(gappy.byId.get(2)!.x - gappy.byId.get(1)!.x).toBe(2 * CELL);
  });
});

describe("nextSeat", () => {
  const all = () => true;

  it("moves along a row and stops at the ends", () => {
    expect(nextSeat(small, idOf("B", 2), "ArrowRight", all)).toBe(idOf("B", 3));
    expect(nextSeat(small, idOf("B", 1), "ArrowLeft", all)).toBeNull();
    expect(nextSeat(small, idOf("B", 3), "End", all)).toBe(idOf("B", 6));
  });

  it("skips seats that cannot be focused", () => {
    const blocked = new Set([idOf("B", 3), idOf("B", 4)]);
    expect(nextSeat(small, idOf("B", 2), "ArrowRight", (id) => !blocked.has(id))).toBe(idOf("B", 5));
  });

  it("goes to the horizontally nearest seat in the next row with one free", () => {
    // B2 sits under A1 because row A is centred; C is fully blocked, so down finds nothing.
    expect(nextSeat(small, idOf("B", 2), "ArrowUp", all)).toBe(idOf("A", 1));
    const rowC = new Set(small.rows[2].seats.map((s) => s.id));
    expect(nextSeat(small, idOf("B", 2), "ArrowDown", (id) => !rowC.has(id))).toBeNull();
    // With B2 blocked, B1 and B3 are equally near; ties go to the left.
    expect(nextSeat(small, idOf("A", 1), "ArrowDown", (id) => id !== idOf("B", 2))).toBe(idOf("B", 1));
  });
});

describe("bestAvailable", () => {
  it("picks a centred block in the front row when it is free", () => {
    const pick = bestAvailable(small, 2, () => true);
    expect(pick).toEqual({ ids: [idOf("A", 2), idOf("A", 3)], together: true });
  });

  it("prefers a centred block a row back over an off-centre front block", () => {
    const taken = new Set([idOf("A", 2), idOf("A", 3)]);
    const pick = bestAvailable(small, 2, (id) => !taken.has(id));
    expect(pick).toEqual({ ids: [idOf("B", 3), idOf("B", 4)], together: true });
  });

  it("falls back to separate seats when no block fits, and fails when too few are free", () => {
    const free = new Set([idOf("A", 1), idOf("B", 3), idOf("C", 6)]);
    const pick = bestAvailable(small, 2, (id) => free.has(id));
    expect(pick?.together).toBe(false);
    expect(pick?.ids).toHaveLength(2);
    expect(bestAvailable(small, 4, (id) => free.has(id))).toBeNull();
  });
});
