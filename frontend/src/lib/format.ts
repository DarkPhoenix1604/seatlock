/*
 * Display formatting. Every show time is rendered in Asia/Kolkata whatever the
 * viewer's zone, and the locale is pinned, so server and client produce the
 * same string and hydration never mismatches.
 */

const TIME_ZONE = "Asia/Kolkata";

const rupees = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

const rupeesWithPaise = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
});

/** Money is integer paise end to end; only the edge turns it into rupees. */
export function formatRupees(paise: number): string {
  const formatter = paise % 100 === 0 ? rupees : rupeesWithPaise;
  return formatter.format(paise / 100);
}

const showDate = new Intl.DateTimeFormat("en-IN", {
  timeZone: TIME_ZONE,
  weekday: "short",
  day: "numeric",
  month: "short",
});

const showTime = new Intl.DateTimeFormat("en-IN", {
  timeZone: TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

export function formatShowDate(iso: string): string {
  return showDate.format(new Date(iso));
}

export function formatShowTime(iso: string): string {
  // ICU builds disagree on the separator before am/pm (space vs U+202F), so
  // normalise it: Node on the server and the browser must print the same.
  return `${showTime.format(new Date(iso)).replace(/[\s\u202f]+/g, " ").toLowerCase()} IST`;
}

export function formatCount(n: number): string {
  return new Intl.NumberFormat("en-IN").format(n);
}

/** mm:ss for countdowns; never negative. */
export function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  const minutes = Math.floor(s / 60);
  const seconds = s % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/** Short reference codes, zero-padded so they line up in lists. */
export function formatOrderCode(id: number): string {
  return `SL-${String(id).padStart(6, "0")}`;
}

export function formatTicketCode(id: number): string {
  return `TK-${String(id).padStart(6, "0")}`;
}

const stamp = new Intl.DateTimeFormat("en-IN", {
  timeZone: TIME_ZONE,
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** "22 Dec 2026": when something happened, rather than when a show starts. */
export function formatStamp(iso: string): string {
  return stamp.format(new Date(iso));
}
