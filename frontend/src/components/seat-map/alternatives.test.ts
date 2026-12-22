import { describe, expect, it } from "vitest";

import { nearestAlternatives } from "./alternatives";
import { computeLayout, type LayoutInput } from "./layout";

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

const layout = computeLayout(
  hall([
    { label: "A", count: 6, tier: "Front" },
    { label: "B", count: 8, tier: "Standard" },
    { label: "C", count: 8, tier: "Standard" },
  ]),
);

const id = (name: string) => {
  const seat = [...layout.byId.values()].find((s) => `${s.row}${s.number}` === name);
  if (!seat) throw new Error(name);
  return seat.id;
};
const names = (ids: number[]) => ids.map((i) => `${layout.byId.get(i)!.row}${layout.byId.get(i)!.number}`);
const freeExcept = (...taken: string[]) => {
  const blocked = new Set(taken.map(id));
  return (seatId: number) => !blocked.has(seatId);
};

describe("nearestAlternatives", () => {
  it("keeps the group together rather than leaving a gap", () => {
    // B4 and B5 were held; B6 went to someone else. B7 is nearer to B6, but
    // B3 sits beside the pick.
    const alt = nearestAlternatives(layout, [id("B6")], [id("B4"), id("B5")], freeExcept("B6"));
    expect(names(alt)).toEqual(["B3"]);
  });

  it("stays in the buyer's price tier over a nearer seat in another", () => {
    const front = ["A1", "A2", "A3", "A4", "A5"];
    const alt = nearestAlternatives(layout, [id("A3")], [], freeExcept(...front));
    expect(names(alt)).toEqual(["A6"]);
  });

  it("falls back to another tier when the buyer's is full", () => {
    const front = ["A1", "A2", "A3", "A4", "A5", "A6"];
    const alt = nearestAlternatives(layout, [id("A3")], [], freeExcept(...front));
    expect(layout.byId.get(alt[0])!.tier).toBe("Standard");
    expect(layout.byId.get(alt[0])!.row).toBe("B");
  });

  it("finds replacements that sit together when every seat was lost", () => {
    const alt = nearestAlternatives(layout, [id("B4"), id("B5")], [], freeExcept("B4", "B5"));
    const [first, second] = alt.map((i) => layout.byId.get(i)!);
    expect(alt).toHaveLength(2);
    expect(first.row).toBe(second.row);
    expect(Math.abs(first.number - second.number)).toBe(1);
  });

  it("never suggests a seat that cannot be picked, or one already in the pick", () => {
    const alt = nearestAlternatives(layout, [id("B2")], [id("B3")], freeExcept("B1", "B2", "B4"));
    expect(names(alt)).not.toContain("B1");
    expect(names(alt)).not.toContain("B3");
    expect(names(alt)).not.toContain("B4");
  });

  it("returns fewer seats when the house runs out", () => {
    const allButOne = [...layout.byId.values()].map((s) => `${s.row}${s.number}`).filter((n) => n !== "C8");
    const alt = nearestAlternatives(layout, [id("B1"), id("B2")], [], freeExcept(...allButOne));
    expect(names(alt)).toEqual(["C8"]);
  });
});
