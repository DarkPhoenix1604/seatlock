/* Response shapes of the SeatLock API. Money is integer paise throughout. */

export type ShowStatus = "scheduled" | "cancelled";

export type Tier = {
  tier: string;
  price_paise: number;
  seats_total: number;
  seats_available: number;
};

export type Show = {
  id: number;
  slug: string;
  title: string;
  venue: string;
  /** ISO 8601, UTC with a trailing Z. */
  starts_at: string;
  status: ShowStatus;
  created_at: string;
  seats_total: number;
  seats_available: number;
  min_price_paise: number | null;
  /** Ordered by price, highest first. */
  tiers: Tier[];
};

export type ShowPage = { items: Show[]; next_cursor: string | null };

export type SeatStatus = "available" | "held" | "booked";

export type Seat = {
  id: number;
  row_label: string;
  seat_number: number;
  tier: string;
  price_paise: number;
  status: SeatStatus;
  /** From one global sequence: a higher version is always a later write. */
  version: number;
};

export type SeatMap = { show_id: number; version: number; seats: Seat[] };

export type Stats = { shows: number; seats_sold: number; holds_active: number };

export type SeatEventType = "seat.held" | "seat.booked" | "seat.released";

export type SeatEvent = {
  type: SeatEventType;
  show_id: number;
  seat_ids: number[];
  version: number;
  ts: string;
};

export type SocketMessage =
  | SeatEvent
  | { type: "hello"; show_id: number; ts: string }
  | { type: "heartbeat"; ts: string };
