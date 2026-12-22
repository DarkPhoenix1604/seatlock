/*
 * Small pieces of booking state that must survive a reload or a trip through
 * the sign-in page. Storage can be unavailable (private modes, quotas), so
 * every access is guarded: losing one of these only costs a convenience.
 *
 *   hold:{showId}        the live hold on a show, so a reload resumes it
 *                        (sessionStorage: one tab's booking)
 *   pick:{showId}        seats picked before signing in, restored when the
 *                        visitor comes back (sessionStorage)
 *   order-key:{holdId}   the Idempotency-Key for paying for a hold
 *                        (localStorage: a second tab must reuse it, or it
 *                        would get order_exists and no payment secret)
 */

const PREFIX = "seatlock:";

function read(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(PREFIX + key);
  } catch {
    return null;
  }
}

function write(storage: () => Storage, key: string, value: string | null) {
  try {
    if (value === null) storage().removeItem(PREFIX + key);
    else storage().setItem(PREFIX + key, value);
  } catch {
    // Not stored: the flow still works, it just will not resume.
  }
}

const session = () => window.sessionStorage;
const local = () => window.localStorage;

export type StoredHold = { holdId: number; deadline: number | null };

export function loadHold(showId: number): StoredHold | null {
  const raw = read(session, `hold:${showId}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredHold>;
    if (typeof parsed.holdId !== "number") return null;
    return { holdId: parsed.holdId, deadline: typeof parsed.deadline === "number" ? parsed.deadline : null };
  } catch {
    return null;
  }
}

export function saveHold(showId: number, hold: StoredHold | null) {
  write(session, `hold:${showId}`, hold === null ? null : JSON.stringify(hold));
}

/** A hold's deadline on this device's clock, if this tab made the hold. */
export function storedDeadline(holdId: number): number | null {
  try {
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const key = window.sessionStorage.key(i);
      if (!key?.startsWith(`${PREFIX}hold:`)) continue;
      const stored = loadHold(Number(key.slice(`${PREFIX}hold:`.length)));
      if (stored?.holdId === holdId) return stored.deadline;
    }
  } catch {
    // Fall through: the caller uses the device clock instead.
  }
  return null;
}

export function savePick(showId: number, seatIds: readonly number[]) {
  write(session, `pick:${showId}`, seatIds.length === 0 ? null : JSON.stringify(seatIds));
}

/** The pick saved before signing in. Cleared by saving an empty pick. */
export function loadPick(showId: number): number[] {
  if (typeof window === "undefined") return [];
  const raw = read(session, `pick:${showId}`);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is number => typeof v === "number") : [];
  } catch {
    return [];
  }
}

export function orderKey(holdId: number): string {
  const existing = read(local, `order-key:${holdId}`);
  if (existing) return existing;
  const key = crypto.randomUUID();
  write(local, `order-key:${holdId}`, key);
  return key;
}

export function forgetOrderKey(holdId: number) {
  write(local, `order-key:${holdId}`, null);
}
