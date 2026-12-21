/*
 * Seat-map geometry, in SVG user units. Positions depend only on the shape of
 * the hall (rows, numbers, tiers), never on seat status, so the layout is
 * computed once per show and live updates only re-colour seats.
 */

export const CELL = 24; // one seat cell; the seat body is 20 wide, so seats sit 4 apart
export const ROW_PITCH = 28;
export const LABEL_COLUMN = 32; // row letters on both sides
const STAGE_AREA = 58;
const BAND_LABEL = 22; // room for a tier label above the first row of each tier
const BAND_GAP = 14;
const BOTTOM_PAD = 10;

export type LayoutInput = {
  id: number;
  row_label: string;
  seat_number: number;
  tier: string;
  price_paise: number;
};

export type LayoutSeat = {
  id: number;
  row: string;
  number: number;
  tier: string;
  pricePaise: number;
  x: number;
  y: number;
  rowIndex: number;
};

export type LayoutRow = { label: string; tier: string; y: number; seats: LayoutSeat[] };

export type TierBand = { tier: string; pricePaise: number; y: number };

export type SeatLayout = {
  rows: LayoutRow[];
  bands: TierBand[];
  width: number;
  height: number;
  /** Horizontal centre of the seating, used to rank "best" seats. */
  centreX: number;
  stage: { x: number; y: number; width: number };
  byId: ReadonlyMap<number, LayoutSeat>;
};

export function computeLayout(seats: readonly LayoutInput[]): SeatLayout {
  // Rows keep the order they were created in (ascending seat id), which is
  // front to back for every hall built by the admin builder or the seed.
  const ordered = [...seats].sort((a, b) => a.id - b.id);
  const grouped = new Map<string, LayoutInput[]>();
  for (const seat of ordered) {
    const row = grouped.get(seat.row_label);
    if (row) row.push(seat);
    else grouped.set(seat.row_label, [seat]);
  }

  const spans = [...grouped.values()].map((row) => {
    const numbers = row.map((s) => s.seat_number);
    return { min: Math.min(...numbers), span: Math.max(...numbers) - Math.min(...numbers) + 1 };
  });
  const widestSpan = Math.max(1, ...spans.map((s) => s.span));
  const seatingWidth = widestSpan * CELL;

  const rows: LayoutRow[] = [];
  const bands: TierBand[] = [];
  const byId = new Map<number, LayoutSeat>();
  let y = STAGE_AREA;
  let previousTier: string | null = null;

  [...grouped.entries()].forEach(([label, rowSeats], rowIndex) => {
    const sorted = [...rowSeats].sort((a, b) => a.seat_number - b.seat_number);
    const tier = sorted[0].tier;
    if (tier !== previousTier) {
      if (previousTier !== null) y += BAND_GAP;
      bands.push({ tier, pricePaise: sorted[0].price_paise, y: y + BAND_LABEL - 8 });
      y += BAND_LABEL;
      previousTier = tier;
    }
    const { min, span } = spans[rowIndex];
    // Shorter rows are centred under the stage, as in a real hall.
    const offset = LABEL_COLUMN + ((widestSpan - span) / 2) * CELL;
    const layoutSeats = sorted.map((seat) => {
      const placed: LayoutSeat = {
        id: seat.id,
        row: label,
        number: seat.seat_number,
        tier: seat.tier,
        pricePaise: seat.price_paise,
        x: offset + (seat.seat_number - min) * CELL,
        y,
        rowIndex,
      };
      byId.set(seat.id, placed);
      return placed;
    });
    rows.push({ label, tier, y, seats: layoutSeats });
    y += ROW_PITCH;
  });

  const width = seatingWidth + LABEL_COLUMN * 2;
  const stageWidth = Math.min(seatingWidth, Math.max(seatingWidth * 0.6, CELL * 6));
  return {
    rows,
    bands,
    width,
    height: y - ROW_PITCH + CELL + BOTTOM_PAD,
    centreX: width / 2,
    stage: { x: (width - stageWidth) / 2, y: 14, width: stageWidth },
    byId,
  };
}
