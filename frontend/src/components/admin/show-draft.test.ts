import { describe, expect, it } from "vitest";

import {
  emptyDraft,
  hallSummary,
  istInputValue,
  istToIso,
  nextRowLabel,
  parseWhole,
  previewSeats,
  validateDraft,
  withRowAdded,
  type DraftRow,
  type ShowDraft,
} from "./show-draft";

const NOW = new Date("2027-01-01T06:30:00Z"); // noon in India

const row = (key: string, label: string, count: string, tier: string, price: string): DraftRow => ({
  key,
  label,
  count,
  tier,
  price,
});

const draft = (overrides: Partial<ShowDraft> = {}): ShowDraft => ({
  title: "  Late Set  ",
  venue: "The Basement Room, New Delhi",
  startsAt: "2027-01-15T19:30",
  rows: [row("r1", "A", "10", "Front", "899"), row("r2", "B", "12", "Standard", "1,499")],
  ...overrides,
});

describe("parseWhole", () => {
  it("reads whole numbers the way people type them", () => {
    expect(parseWhole("1,49,900")).toBe(149900);
    expect(parseWhole(" 12 ")).toBe(12);
  });

  it("refuses anything that is not a whole number", () => {
    for (const text of ["", "12.5", "1e3", "-5", "twelve", ","]) expect(parseWhole(text)).toBeNull();
  });
});

describe("India time", () => {
  it("reads a datetime-local value as IST", () => {
    expect(istToIso("2027-01-15T19:30")).toBe("2027-01-15T19:30:00+05:30");
    expect(new Date(istToIso("2027-01-15T19:30") ?? "").toISOString()).toBe("2027-01-15T14:00:00.000Z");
  });

  it("turns a moment into the input's value in IST", () => {
    expect(istInputValue(new Date("2027-01-15T14:00:00Z"))).toBe("2027-01-15T19:30");
    expect(istInputValue(new Date("2027-01-15T20:00:00Z"))).toBe("2027-01-16T01:30");
  });

  it("refuses dates the calendar does not have, and half-typed values", () => {
    expect(istToIso("2027-02-30T19:30")).toBeNull();
    expect(istToIso("2027-01-15")).toBeNull();
    expect(istToIso("")).toBeNull();
  });
});

describe("validateDraft", () => {
  it("builds the request body: trimmed text, IST offset, prices in paise", () => {
    const { errors, body } = validateDraft(draft(), NOW);
    expect(errors).toEqual({ byRow: {} });
    expect(body).toEqual({
      title: "Late Set",
      venue: "The Basement Room, New Delhi",
      starts_at: "2027-01-15T19:30:00+05:30",
      rows: [
        { label: "A", count: 10, tier: "Front", price_paise: 89_900 },
        { label: "B", count: 12, tier: "Standard", price_paise: 149_900 },
      ],
    });
  });

  it("names every missing detail", () => {
    const { errors, body } = validateDraft(draft({ title: " ", venue: "", startsAt: "", rows: [] }), NOW);
    expect(body).toBeNull();
    expect(errors.title).toBe("Give the show a title.");
    expect(errors.venue).toBe("Name the venue and its city.");
    expect(errors.startsAt).toBe("Pick a date and a start time.");
    expect(errors.rows).toBe("Add at least one row.");
  });

  it("refuses a start time that has passed", () => {
    const { errors } = validateDraft(draft({ startsAt: "2027-01-01T12:00" }), NOW);
    expect(errors.startsAt).toBe("That time has passed. Pick a later one.");
  });

  it("flags only the later of two rows with the same letter", () => {
    const rows = [row("r1", "A", "10", "Front", "899"), row("r2", "A", "10", "Front", "899")];
    const { errors } = validateDraft(draft({ rows }), NOW);
    expect(errors.byRow).toEqual({ r2: { label: "An earlier row is already A." } });
  });

  it("checks each row's seats, tier and price", () => {
    const rows = [row("r1", "a1", "0", " ", "0"), row("r2", "B", "81", "Gold", "1000001")];
    const { errors } = validateDraft(draft({ rows }), NOW);
    expect(errors.byRow.r1).toEqual({
      label: "One to three capital letters, like A or AA.",
      count: "From 1 to 80 seats.",
      tier: "Name the tier, like Gold.",
      price: "From ₹1 to ₹10,00,000.",
    });
    expect(errors.byRow.r2).toEqual({ count: "From 1 to 80 seats.", price: "From ₹1 to ₹10,00,000." });
  });

  it("keeps one price per tier", () => {
    const rows = [row("r1", "A", "10", "Gold", "2500"), row("r2", "B", "10", "Gold", "3000")];
    const { errors, body } = validateDraft(draft({ rows }), NOW);
    expect(body).toBeNull();
    expect(errors.byRow).toEqual({ r2: { price: "Gold is ₹2,500 in row A. A tier has one price." } });
  });

  it("caps a hall at 60 rows", () => {
    let rows: DraftRow[] = [row("r0", "A", "10", "Gold", "2500")];
    for (let i = 1; i <= 60; i += 1) rows = withRowAdded(rows, `r${i}`);
    expect(validateDraft(draft({ rows }), NOW).errors.rows).toBe("A hall has at most 60 rows.");
  });
});

describe("previewSeats", () => {
  it("numbers seats as the API will: rows in order, seats from 1", () => {
    const { seats, skipped } = previewSeats([row("r1", "A", "2", "Front", "899"), row("r2", "B", "3", "Back", "499")]);
    expect(skipped).toBe(0);
    expect(seats.map((s) => `${s.id}:${s.row_label}${s.seat_number}`)).toEqual(["1:A1", "2:A2", "3:B1", "4:B2", "5:B3"]);
    expect(seats[2]).toMatchObject({ tier: "Back", price_paise: 49_900 });
  });

  it("leaves out the rows the form would refuse", () => {
    const { seats, skipped } = previewSeats([
      row("r1", "A", "2", "Front", "899"),
      row("r2", "B", "3", "", "499"),
      row("r3", "A", "4", "Back", "499"),
      row("r4", "D", "4", "Front", "950"),
    ]);
    expect(seats.map((s) => `${s.row_label}${s.seat_number}`)).toEqual(["A1", "A2"]);
    expect(skipped).toBe(3);
  });
});

describe("hallSummary", () => {
  it("counts seats, tiers (dearest first) and a full house", () => {
    const { seats } = previewSeats([row("r1", "A", "2", "Back", "500"), row("r2", "B", "3", "Front", "900")]);
    expect(hallSummary(seats)).toEqual({
      seats: 5,
      tiers: [
        { tier: "Front", pricePaise: 90_000, seats: 3 },
        { tier: "Back", pricePaise: 50_000, seats: 2 },
      ],
      grossPaise: 370_000,
    });
  });
});

describe("row letters", () => {
  it("follow spreadsheet order", () => {
    const none = new Set<string>();
    expect(nextRowLabel(none, "A")).toBe("B");
    expect(nextRowLabel(none, "Z")).toBe("AA");
    expect(nextRowLabel(none, "AZ")).toBe("BA");
    expect(nextRowLabel(none, "ZZ")).toBe("AAA");
    expect(nextRowLabel(none, "ZZZ")).toBe("A");
    expect(nextRowLabel(none)).toBe("A");
  });

  it("skip letters already in the hall", () => {
    expect(nextRowLabel(new Set(["A", "B", "C"]), "A")).toBe("D");
    expect(nextRowLabel(new Set(["A", "B"]), "")).toBe("C");
  });

  it("repeat the last row for a new one", () => {
    const rows = withRowAdded([row("r1", "A", "14", "Gold", "2500")], "r2");
    expect(rows[1]).toEqual(row("r2", "B", "14", "Gold", "2500"));
    expect(withRowAdded([], "r1")[0]).toEqual(row("r1", "A", "12", "", ""));
  });

  it("start a blank form at row A", () => {
    expect(emptyDraft("r1").rows).toEqual([row("r1", "A", "12", "", "")]);
  });
});
