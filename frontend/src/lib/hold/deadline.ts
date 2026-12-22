/** The hold bar turns to its warning state for the last minute. */
export const WARNING_SECONDS = 60;

/**
 * When a hold ends, on this device's clock.
 *
 * The device clock can be minutes away from the server's, so expires_at is
 * not compared with Date.now() directly. The hold's length (expires_at minus
 * created_at) is measured on the server's one clock; adding it to the moment
 * the request was *sent* gives a deadline that can only be early, by the
 * request's latency, never late. A countdown that ends a second early is
 * harmless; one that ends late would promise time the buyer does not have.
 */
export function localDeadline(hold: { expires_at: string; created_at: string }, sentAt: number): number {
  return sentAt + (Date.parse(hold.expires_at) - Date.parse(hold.created_at));
}

/**
 * A hold found again later (after a reload, or from another tab) has no send
 * time to anchor to, so its expiry is read against the device clock.
 */
export function deviceDeadline(hold: { expires_at: string }): number {
  return Date.parse(hold.expires_at);
}

export function secondsLeft(deadline: number, now: number): number {
  return Math.max(0, (deadline - now) / 1000);
}

/** Remaining share of the hold, 0..1, for the countdown rings. */
export function fractionLeft(deadline: number, totalMs: number, now: number): number {
  if (totalMs <= 0) return 0;
  return Math.min(1, Math.max(0, (deadline - now) / totalMs));
}
