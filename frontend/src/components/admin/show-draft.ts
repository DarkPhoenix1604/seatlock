import type { LayoutInput } from "@/components/seat-map/layout";
import type { CreateShowBody, ShowRowSpec } from "@/lib/api/types";
import { formatRupees } from "@/lib/format";

/*
 * The "Create show" form as plain data, and everything worked out from it:
 * what is wrong, the request body, and the seats to preview. The limits
 * mirror CreateShowIn and RowIn in the API (api/schemas/shows.py), so a
 * mistake is named next to its field before any request is made; the API
 * checks every one of them again.
 */

export const MAX_ROWS = 60;
export const MAX_SEATS_PER_ROW = 80;
const MAX_TEXT = 200;
const MAX_TIER = 40;
/** The API caps a seat at 100,000,000 paise. The form takes whole rupees. */
const MAX_PRICE_RUPEES = 1_000_000;
const LABEL = /^[A-Z]{1,3}$/;
/** Every label from A to ZZZ. */
const LABEL_SPACE = 26 + 26 ** 2 + 26 ** 3;

export type DraftRow = { key: string; label: string; count: string; tier: string; price: string };
export type ShowDraft = { title: string; venue: string; startsAt: string; rows: DraftRow[] };

export type RowField = "label" | "count" | "tier" | "price";
export type RowErrors = Partial<Record<RowField, string>>;
export type DraftErrors = {
  title?: string;
  venue?: string;
  startsAt?: string;
  rows?: string;
  /** Keyed by DraftRow.key. */
  byRow: Record<string, RowErrors>;
};

export function emptyDraft(firstRowKey: string): ShowDraft {
  return { title: "", venue: "", startsAt: "", rows: [{ key: firstRowKey, label: "A", count: "12", tier: "", price: "" }] };
}

/** A whole number as a person types it: "1,49,900" and " 12 " count; "12.5", "1e3" and "" do not. */
export function parseWhole(text: string): number | null {
  const digits = text.replace(/[\s,]/g, "");
  return /^\d+$/.test(digits) ? Number(digits) : null;
}

const IST_OFFSET_MS = 330 * 60_000;
const LOCAL_INPUT = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:00)?$/;

/** The datetime-local value for a moment, in India time. */
export function istInputValue(moment: Date): string {
  return new Date(moment.getTime() + IST_OFFSET_MS).toISOString().slice(0, 16);
}

/**
 * A datetime-local value read as India time, as ISO 8601 with its offset.
 * Every show is listed in IST, so it is entered in IST too, whatever the
 * admin's own zone. IST has no daylight saving, so the offset is fixed.
 */
export function istToIso(local: string): string | null {
  const minutes = LOCAL_INPUT.exec(local)?.[1];
  if (!minutes) return null;
  const iso = `${minutes}:00+05:30`;
  const moment = new Date(iso);
  // The round trip rejects dates the calendar lacks, such as 30 February.
  if (Number.isNaN(moment.getTime()) || istInputValue(moment) !== minutes) return null;
  return iso;
}

function checkRow(row: DraftRow, labelTaken: boolean): { errors: RowErrors; spec: ShowRowSpec | null } {
  const errors: RowErrors = {};
  const label = row.label.trim();
  if (!label) errors.label = "Give the row a letter.";
  else if (!LABEL.test(label)) errors.label = "One to three capital letters, like A or AA.";
  else if (labelTaken) errors.label = `An earlier row is already ${label}.`;

  const count = parseWhole(row.count);
  if (count === null) errors.count = "Enter how many seats.";
  else if (count < 1 || count > MAX_SEATS_PER_ROW) errors.count = `From 1 to ${MAX_SEATS_PER_ROW} seats.`;

  const tier = row.tier.trim();
  if (!tier) errors.tier = "Name the tier, like Gold.";
  else if (tier.length > MAX_TIER) errors.tier = `At most ${MAX_TIER} characters.`;

  const price = parseWhole(row.price);
  if (price === null) errors.price = "Enter a price in whole rupees.";
  else if (price < 1 || price > MAX_PRICE_RUPEES) errors.price = `From ₹1 to ${formatRupees(MAX_PRICE_RUPEES * 100)}.`;

  const ok = Object.keys(errors).length === 0 && count !== null && price !== null;
  return { errors, spec: ok ? { label, count, tier, price_paise: price * 100 } : null };
}

type ReviewedRow = { key: string; errors: RowErrors; spec: ShowRowSpec | null };

/**
 * Every row checked in order, with the two rules that span rows: a letter
 * is used once, and a tier has one price. The show page lists each tier at
 * one price (the API groups seats by tier and reports the lowest), so a
 * second price for the same tier would mislabel seats there. A row with any
 * problem has no spec: the form refuses it and the preview leaves it out.
 */
function reviewRows(rows: readonly DraftRow[]): ReviewedRow[] {
  const labels = new Set<string>();
  const tierPrices = new Map<string, { pricePaise: number; label: string }>();
  return rows.map((row) => {
    const label = row.label.trim();
    const { errors, spec } = checkRow(row, labels.has(label));
    if (label) labels.add(label);
    if (!spec) return { key: row.key, errors, spec };
    const first = tierPrices.get(spec.tier);
    if (!first) tierPrices.set(spec.tier, { pricePaise: spec.price_paise, label: spec.label });
    if (!first || first.pricePaise === spec.price_paise) return { key: row.key, errors, spec };
    const price = `${spec.tier} is ${formatRupees(first.pricePaise)} in row ${first.label}. A tier has one price.`;
    return { key: row.key, errors: { ...errors, price }, spec: null };
  });
}

/** Field errors, and the request body once there are none. */
export function validateDraft(draft: ShowDraft, now: Date): { errors: DraftErrors; body: CreateShowBody | null } {
  const errors: DraftErrors = { byRow: {} };

  const title = draft.title.trim();
  if (!title) errors.title = "Give the show a title.";
  else if (title.length > MAX_TEXT) errors.title = `At most ${MAX_TEXT} characters.`;

  const venue = draft.venue.trim();
  if (!venue) errors.venue = "Name the venue and its city.";
  else if (venue.length > MAX_TEXT) errors.venue = `At most ${MAX_TEXT} characters.`;

  const startsAt = istToIso(draft.startsAt);
  if (!draft.startsAt) errors.startsAt = "Pick a date and a start time.";
  else if (startsAt === null) errors.startsAt = "Enter a full date and time.";
  else if (new Date(startsAt) <= now) errors.startsAt = "That time has passed. Pick a later one.";

  if (draft.rows.length === 0) errors.rows = "Add at least one row.";
  else if (draft.rows.length > MAX_ROWS) errors.rows = `A hall has at most ${MAX_ROWS} rows.`;

  const rows: ShowRowSpec[] = [];
  for (const { key, errors: rowErrors, spec } of reviewRows(draft.rows)) {
    if (spec) rows.push(spec);
    else errors.byRow[key] = rowErrors;
  }

  const valid =
    !errors.title && !errors.venue && !errors.startsAt && !errors.rows && Object.keys(errors.byRow).length === 0;
  return { errors, body: valid && startsAt ? { title, venue, starts_at: startsAt, rows } : null };
}

/**
 * Seats for the live preview: every row the form would accept so far,
 * numbered as the API numbers them (rows in order, seats from 1), so the
 * preview is the hall the API will build. The ids are stand-ins in that
 * same order, which is the order the seat map lays rows out in.
 */
export function previewSeats(rows: readonly DraftRow[]): { seats: LayoutInput[]; skipped: number } {
  const seats: LayoutInput[] = [];
  let skipped = 0;
  for (const { spec } of reviewRows(rows)) {
    if (!spec) {
      skipped += 1;
      continue;
    }
    for (let number = 1; number <= spec.count; number += 1) {
      seats.push({ id: seats.length + 1, row_label: spec.label, seat_number: number, tier: spec.tier, price_paise: spec.price_paise });
    }
  }
  return { seats, skipped };
}

export type HallSummary = {
  seats: number;
  /** Highest price first, as the API orders tiers. */
  tiers: { tier: string; pricePaise: number; seats: number }[];
  /** Takings if every seat sells. */
  grossPaise: number;
};

export function hallSummary(seats: readonly LayoutInput[]): HallSummary {
  const tiers = new Map<string, { tier: string; pricePaise: number; seats: number }>();
  let grossPaise = 0;
  for (const seat of seats) {
    grossPaise += seat.price_paise;
    const tier = tiers.get(seat.tier);
    if (tier) tier.seats += 1;
    else tiers.set(seat.tier, { tier: seat.tier, pricePaise: seat.price_paise, seats: 1 });
  }
  return { seats: seats.length, tiers: [...tiers.values()].sort((a, b) => b.pricePaise - a.pricePaise), grossPaise };
}

function successor(label: string): string {
  const letters = label.split("");
  for (let i = letters.length - 1; i >= 0; i -= 1) {
    if (letters[i] !== "Z") {
      letters[i] = String.fromCharCode(letters[i].charCodeAt(0) + 1);
      return letters.join("");
    }
    letters[i] = "A";
  }
  const longer = `A${letters.join("")}`;
  return longer.length > 3 ? "A" : longer;
}

/** The first free label after `after`, in spreadsheet order: A to Z, then AA to ZZ, then AAA to ZZZ. */
export function nextRowLabel(used: ReadonlySet<string>, after?: string): string {
  let candidate = after && LABEL.test(after) ? successor(after) : "A";
  // At most used.size candidates can be taken, so one of the next
  // used.size + 1 is free (the label space is far larger than MAX_ROWS).
  for (let tries = 0; tries < Math.min(used.size, LABEL_SPACE - 1) && used.has(candidate); tries += 1) {
    candidate = successor(candidate);
  }
  return candidate;
}

/** A new row at the back, repeating the last row's seats, tier and price: a hall's rows mostly do. */
export function withRowAdded(rows: readonly DraftRow[], key: string): DraftRow[] {
  const last = rows.at(-1);
  const label = nextRowLabel(new Set(rows.map((row) => row.label.trim())), last?.label.trim());
  return [...rows, { key, label, count: last?.count ?? "12", tier: last?.tier ?? "", price: last?.price ?? "" }];
}
