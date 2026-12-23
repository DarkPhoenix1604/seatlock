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

/** One row of a new show's hall, numbered from seat 1. */
export type ShowRowSpec = { label: string; count: number; tier: string; price_paise: number };

/** POST /admin/shows. Rows run front to back; starts_at carries its offset. */
export type CreateShowBody = { title: string; venue: string; starts_at: string; rows: ShowRowSpec[] };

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

export type Role = "user" | "admin";

export type User = { id: number; email: string; role: Role; created_at: string };

/** A hold's seats, priced when the hold was made. */
export type HeldSeat = { id: number; row_label: string; seat_number: number; tier: string; price_paise: number };

/** "expired" is computed by the API from expires_at, before any sweep. */
export type HoldStatus = "active" | "expired" | "converted" | "released";

export type Hold = {
  id: number;
  show_id: number;
  status: HoldStatus;
  expires_at: string;
  created_at: string;
  ended_at: string | null;
  total_paise: number;
  seats: HeldSeat[];
};

export type OrderStatus = "created" | "paid" | "failed" | "cancelled" | "refund_pending" | "refunded";

export type Ticket = { id: number; seat_id: number; qr_payload: string; status: "valid" | "cancelled" };

export type Order = {
  id: number;
  status: OrderStatus;
  hold_id: number;
  amount_paise: number;
  currency: string;
  /** Present only on POST /orders (and its replays): the Payment Element's key. */
  client_secret: string | null;
  last_payment_error: string | null;
  show: { id: number; slug: string; title: string; venue: string; starts_at: string };
  seats: HeldSeat[];
  tickets: Ticket[];
  created_at: string;
  updated_at: string;
  cancelled_at: string | null;
};

export type OrderPage = { items: Order[]; next_cursor: string | null };

/** Which payment client the API wired; `simulator` marks local test payments. */
export type PaymentsConfig = { provider: "stripe" | "fake"; simulator: boolean };
