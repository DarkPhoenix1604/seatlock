"use client";

import { useEffect, useEffectEvent, useState } from "react";

import { authed } from "@/lib/api/endpoints";
import type { HeldSeat, Hold, HoldStatus } from "@/lib/api/types";
import { deviceDeadline, localDeadline } from "@/lib/hold/deadline";
import { loadHold, saveHold, type StoredHold } from "@/lib/hold/storage";
import { useNow } from "@/lib/hooks/use-now";
import { getSession, isSignedOut, withAuth } from "@/lib/session/session";

export type ActiveHold = {
  id: number;
  seats: HeldSeat[];
  seatIds: ReadonlySet<number>;
  totalPaise: number;
  /** When the hold ends, on this device's clock (see lib/hold/deadline). */
  deadline: number;
  /** The hold's full length, for the countdown rings. */
  lengthMs: number;
};

export type EndedHold = { seatIds: number[]; status: Exclude<HoldStatus, "active"> };

export type PlaceOutcome = { ok: true; hold: ActiveHold } | { ok: false; error: unknown };

function toActive(hold: Hold, deadline: number): ActiveHold {
  return {
    id: hold.id,
    seats: hold.seats,
    seatIds: new Set(hold.seats.map((s) => s.id)),
    totalPaise: hold.total_paise,
    deadline,
    lengthMs: Date.parse(hold.expires_at) - Date.parse(hold.created_at),
  };
}

/**
 * This viewer's hold on one show: placing it, the countdown, resuming it
 * after a reload, releasing it, and noticing when it ends. The server owns
 * the hold; this only mirrors it. When the countdown reaches zero the hold
 * is treated as gone without asking, because the server will refuse it
 * from that moment whatever the page shows.
 */
export function useHold(showId: number, onEnd: (ended: EndedHold) => void) {
  const [hold, setHold] = useState<ActiveHold | null>(null);
  const [placing, setPlacing] = useState<readonly number[] | null>(null);
  const now = useNow(hold !== null, 1_000);

  const adopt = (fresh: Hold, deadline: number): ActiveHold => {
    const active = toActive(fresh, deadline);
    setHold(active);
    saveHold(showId, { holdId: fresh.id, deadline });
    return active;
  };

  const forget = () => {
    setHold(null);
    saveHold(showId, null);
  };

  const place = async (seatIds: readonly number[]): Promise<PlaceOutcome> => {
    setPlacing(seatIds);
    // One key per attempt. If withAuth retries after refreshing a stale
    // token, the retry replays the same key; the first try was refused at
    // the door, so there is still only ever one hold.
    const key = crypto.randomUUID();
    let sentAt = Date.now();
    try {
      const created = await withAuth((token) => {
        sentAt = Date.now();
        return authed.createHold(token, showId, [...seatIds], key);
      });
      return { ok: true, hold: adopt(created, localDeadline(created, sentAt)) };
    } catch (error) {
      return { ok: false, error };
    } finally {
      setPlacing(null);
    }
  };

  /** Take over a hold made earlier (another tab, before a reload). */
  const resume = async (holdId: number, deadline: number | null): Promise<ActiveHold | null> => {
    const found = await withAuth((token) => authed.hold(token, holdId));
    if (found.status !== "active" || found.show_id !== showId) {
      if (loadHold(showId)?.holdId === holdId) saveHold(showId, null);
      return null;
    }
    return adopt(found, deadline ?? deviceDeadline(found));
  };

  const release = async (): Promise<number[]> => {
    if (!hold) return [];
    await withAuth((token) => authed.releaseHold(token, hold.id));
    forget();
    return [...hold.seatIds];
  };

  /** Ask the server whether the hold still stands (a seat of ours changed). */
  const verify = async () => {
    if (!hold) return;
    let current: Hold;
    try {
      current = await withAuth((token) => authed.hold(token, hold.id));
    } catch {
      return; // Unknown: keep showing it. The countdown still ends it on time.
    }
    if (current.status === "active") return;
    forget();
    onEnd({ seatIds: [...hold.seatIds], status: current.status });
  };

  /*
   * On mount, and again each time this page is shown: Next keeps a visited
   * page alive but hidden and re-runs its effects when the visitor comes
   * back, with its state as it was. So the hold on screen may have been paid
   * for, released or run out meanwhile, and a reload may have left a stored
   * hold to pick up. Either way the server is asked.
   */
  const onScreen = useEffectEvent(() => hold);
  const settle = useEffectEvent((found: Hold, stored: StoredHold | null) => {
    const shown = hold;
    if (found.show_id !== showId) {
      saveHold(showId, null);
      return;
    }
    if (found.status === "active") {
      if (shown?.id !== found.id) adopt(found, stored?.deadline ?? deviceDeadline(found));
      return;
    }
    saveHold(showId, null);
    if (shown?.id === found.id) {
      setHold(null);
      onEnd({ seatIds: [...shown.seatIds], status: found.status });
    }
  });
  useEffect(() => {
    const stored = loadHold(showId);
    const holdId = onScreen()?.id ?? stored?.holdId;
    if (holdId === undefined) return;
    if (getSession().status === "anonymous") {
      // Signed out elsewhere: the hold cannot be reached from here any more.
      saveHold(showId, null);
      return;
    }
    let current = true;
    withAuth((token) => authed.hold(token, holdId)).then(
      (found) => {
        if (current) settle(found, stored);
      },
      (error: unknown) => {
        // Signed out: the hold is unreachable now. Anything else (the API
        // waking up) keeps the record, so the next visit tries again.
        if (isSignedOut(error)) saveHold(showId, null);
      },
    );
    return () => {
      current = false;
    };
  }, [showId]);

  const expire = useEffectEvent((expired: ActiveHold) => {
    forget();
    onEnd({ seatIds: [...expired.seatIds], status: "expired" });
  });
  useEffect(() => {
    if (!hold) return;
    const timer = setTimeout(() => expire(hold), Math.max(0, hold.deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [hold]);

  return { hold, placing, now, place, resume, release, verify };
}
