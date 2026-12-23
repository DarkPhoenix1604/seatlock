"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { toast } from "sonner";

import { SeatLegend } from "@/components/seat/seat-legend";
import type { SeatVisualState } from "@/components/seat/seat-state";
import { nearestAlternatives } from "@/components/seat-map/alternatives";
import { bestAvailable } from "@/components/seat-map/best-available";
import { computeLayout } from "@/components/seat-map/layout";
import { SeatMap } from "@/components/seat-map/seat-map";
import { Button } from "@/components/ui/button";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Heading } from "@/components/ui/heading";
import { SpecList } from "@/components/ui/spec-list";
import { ApiError } from "@/lib/api/client";
import { api } from "@/lib/api/endpoints";
import type { Seat, Show } from "@/lib/api/types";
import { formatCount, formatRupees, formatShowDate, formatShowTime } from "@/lib/format";
import { fractionLeft, secondsLeft } from "@/lib/hold/deadline";
import { loadPick, savePick } from "@/lib/hold/storage";
import { useQuery } from "@/lib/hooks/use-query";
import { useLiveSeats } from "@/lib/realtime/use-live-seats";
import { loginPath } from "@/lib/session/next-path";
import { isSignedOut, useSession } from "@/lib/session/session";

import { BestAvailablePicker } from "./best-available-picker";
import { HoldBar, type BarSeat, type HoldBarStatus } from "./hold-bar";
import { LiveIndicator } from "./live-indicator";
import { SeatMapSkeleton, ShowError, ShowNotFound, ShowSkeleton } from "./show-states";
import { TierFilter, type TierSummary } from "./tier-filter";
import { useHold, type EndedHold } from "./use-hold";

// The API's max_seats_per_hold: a pick larger than this could never be held.
const MAX_SEATS = 10;
// How long a seat lost to someone else shakes in red before settling.
const LOST_MS = 900;

export function ShowExperience({ slug }: { slug: string }) {
  const show = useQuery(`show:${slug}`, (signal) => api.showBySlug(slug, signal));
  const missing = show.status === "error" && show.error.status === 404;
  useEffect(() => {
    if (missing) document.title = "Show not found · SeatLock";
  }, [missing]);

  if (show.status === "loading") return <ShowSkeleton />;
  if (show.status === "error") {
    return missing ? <ShowNotFound /> : <ShowError status={show.error.status} onRetry={show.retry} />;
  }
  return <LiveShow show={show.data} />;
}

type Conflict = { lost: number[]; keep: number[]; alternatives: number[] };

const NO_SEATS: ReadonlySet<number> = new Set();

function LiveShow({ show }: { show: Show }) {
  const router = useRouter();
  const session = useSession();
  const live = useLiveSeats(show.id);
  // A pick saved before a trip to the sign-in page comes back with the visitor.
  const [selected, setSelected] = useState<readonly number[]>(() => loadPick(show.id));
  const [lost, setLost] = useState<ReadonlySet<number>>(() => new Set());
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [expired, setExpired] = useState(false);
  // The seats of this buyer's hold that just ran out, each with the version
  // the hold wrote. The map calls them held until it re-reads them a second
  // later; at that version the hold was this buyer's own, so they show as
  // the pick, not as someone else's. Any later write moves the version on.
  const [endedHold, setEndedHold] = useState<ReadonlyMap<number, number>>(() => new Map());
  const [releasing, setReleasing] = useState(false);
  const [flashes, setFlashes] = useState<ReadonlyMap<number, number>>(() => new Map());
  const [activeTiers, setActiveTiers] = useState<ReadonlySet<string> | null>(null);
  const [openedAt] = useState(() => Date.now());

  const index = live.index;
  const store = live.store;
  const layout = useMemo(() => (index ? computeLayout([...index.values()]) : null), [index]);
  const onSale = show.status === "scheduled" && Date.parse(show.starts_at) > openedAt;
  const showPath = `/shows/${show.slug}`;

  const holdEnded = (ended: EndedHold) => {
    if (ended.status === "converted") {
      setSelected([]);
      toast("Booked", { description: "Your tickets are waiting in Bookings." });
      return;
    }
    // Keep the seats as the pick, so holding them again is one press.
    setSelected(ended.seatIds);
    if (ended.status === "expired") {
      setExpired(true);
      const versions = ended.seatIds.flatMap((id) => {
        const seat = index?.get(id);
        return seat ? [[id, seat.version] as const] : [];
      });
      setEndedHold(new Map(versions));
    } else {
      toast("Your hold ended", { description: "It was released, perhaps from another tab. Your pick is kept." });
    }
  };
  const { hold, placing, now, place, resume, release, verify } = useHold(show.id, holdEnded);
  const locked = hold !== null || placing !== null;

  useEffect(() => {
    document.title = `${show.title} · SeatLock`;
  }, [show.title]);

  // The saved pick has done its job once it is back on the map.
  useEffect(() => savePick(show.id, []), [show.id]);

  // After an expiry, re-read the map once the server has had a moment to
  // free the seats, so the pick shows what can be held again.
  useEffect(() => {
    if (!expired) return;
    const timer = setTimeout(() => store?.refresh(), 1_000);
    return () => clearTimeout(timer);
  }, [expired, store]);

  const unmarkLost = (ids: readonly number[]) =>
    setLost((current) => new Set([...current].filter((id) => !ids.includes(id))));
  const markLost = (ids: readonly number[], forMs: number | null) => {
    setLost((current) => new Set([...current, ...ids]));
    if (forMs !== null) setTimeout(() => unmarkLost(ids), forMs);
  };
  const flash = (ids: readonly number[]) =>
    setFlashes((current) => {
      const next = new Map(current);
      for (const id of ids) next.set(id, (next.get(id) ?? 0) + 1);
      return next;
    });
  const pulses = useMemo(() => {
    if (flashes.size === 0) return live.pulses;
    const merged = new Map(live.pulses);
    for (const [id, n] of flashes) merged.set(id, (merged.get(id) ?? 0) + n);
    return merged;
  }, [live.pulses, flashes]);

  // A seat picked here but taken by someone else (seen live, or on resync)
  // drops out of the pick: it shakes red, settles into its real state, and
  // the viewer is told which seat went. Seats turning "held" because of the
  // viewer's own hold (placed or being placed) are not losses.
  const onSeatsChanged = useEffectEvent((changed: Seat[]) => {
    if (hold) {
      // A held seat freed or sold behind this page's back: released in
      // another tab, or paid for there. Ask the server which.
      if (changed.some((seat) => hold.seatIds.has(seat.id) && seat.status !== "held")) void verify();
      return;
    }
    const taken = changed.filter(
      (seat) => seat.status !== "available" && selected.includes(seat.id) && !placing?.includes(seat.id),
    );
    if (taken.length === 0) return;
    const ids = taken.map((seat) => seat.id);
    setSelected((current) => current.filter((id) => !ids.includes(id)));
    markLost(ids, LOST_MS);
    const names = taken.map((seat) => `${seat.row_label}${seat.seat_number}`).join(", ");
    toast.error(taken.length === 1 ? `Seat ${names} was just taken` : `Seats ${names} were just taken`, {
      description: "Someone else got there first. Pick another seat, or use Best available.",
    });
  });

  useEffect(() => store?.onSeatsChanged((changed) => onSeatsChanged(changed)), [store]);

  const tierOn = (tier: string) => activeTiers === null || activeTiers.has(tier);
  const seatOf = (id: number) => index?.get(id);
  const heldByEndedHold = (id: number) => {
    const seat = seatOf(id);
    return seat?.status === "held" && endedHold.get(id) === seat.version;
  };
  const isOpen = (id: number) => seatOf(id)?.status === "available" || heldByEndedHold(id);
  const isFree = (id: number) => isOpen(id) && !lost.has(id);
  const ownIds = hold ? hold.seatIds : placing ? new Set(placing) : NO_SEATS;
  const nameOf = (id: number) => {
    const seat = layout?.byId.get(id);
    return seat ? `${seat.row}${seat.number}` : `#${id}`;
  };
  // A restored pick may include seats sold while the visitor was away.
  const pick = selected.filter((id) => seatOf(id) === undefined || isOpen(id));

  const stateOf = (id: number): SeatVisualState => {
    if (lost.has(id)) return "lost";
    // Optimistic: seats being held show as held the moment Hold is pressed,
    // and roll back if the server says no.
    if (ownIds.has(id)) return "held-mine";
    const seat = seatOf(id);
    if (!seat) return "booked";
    if (seat.status === "held" && !heldByEndedHold(id)) return "held-other";
    if (seat.status === "booked") return "booked";
    return selected.includes(id) ? "selected" : "available";
  };
  const selectable = (id: number) => {
    const seat = seatOf(id);
    if (locked || !onSale || !seat || lost.has(id) || !isOpen(id)) return false;
    return selected.includes(id) || tierOn(seat.tier);
  };
  const dimmed = (id: number) => {
    const seat = seatOf(id);
    return seat !== undefined && !tierOn(seat.tier) && !selected.includes(id);
  };

  const dismissConflict = () => {
    if (conflict) unmarkLost(conflict.lost);
    setConflict(null);
  };
  const startOver = () => {
    dismissConflict();
    setExpired(false);
  };

  const toggle = (id: number) => {
    startOver();
    if (selected.includes(id)) {
      setSelected(selected.filter((s) => s !== id));
    } else if (selected.length >= MAX_SEATS) {
      toast(`Up to ${MAX_SEATS} seats at a time`, { description: "Un-pick a seat to choose a different one." });
    } else {
      setSelected([...selected, id]);
    }
  };

  const pickBest = (count: number) => {
    if (!layout) return;
    startOver();
    const best = bestAvailable(layout, count, (id) => isFree(id) && tierOn(seatOf(id)?.tier ?? ""));
    if (best === null) {
      toast(`Not enough seats for ${count}`, {
        description: activeTiers === null ? "Fewer seats are left than you asked for." : "Try more price tiers, or fewer seats.",
      });
      return;
    }
    setSelected(best.ids);
    if (!best.together) {
      toast(`No ${count} seats side by side`, { description: "Picked the best seats nearby instead." });
    }
  };

  const toSignIn = (ids: readonly number[]) => {
    savePick(show.id, ids);
    router.push(loginPath(showPath));
  };

  const holdFailed = async (error: unknown, ids: readonly number[]) => {
    if (isSignedOut(error)) return toSignIn(ids);
    if (!(error instanceof ApiError)) {
      toast.error("Your seats were not held", { description: "Something went wrong on this page. Try again." });
      return;
    }
    if (error.code === "seat_conflict") {
      const raw = error.extensions.conflicting_seat_ids;
      const lostIds = Array.isArray(raw) ? raw.filter((v): v is number => typeof v === "number") : [];
      const keep = ids.filter((id) => !lostIds.includes(id));
      const alternatives = layout ? nearestAlternatives(layout, lostIds, keep, isFree) : [];
      setSelected(keep);
      // A brief shake, then the seat shows whose it is now; the note below
      // keeps naming it for as long as the choice stays open.
      markLost(lostIds, LOST_MS);
      setConflict({ lost: lostIds, keep, alternatives });
      flash(alternatives);
      // The live feed may not have carried the rival's hold yet.
      store?.refresh();
      return;
    }
    if (error.code === "hold_limit") {
      const holdId = Number(error.extensions.hold_id);
      const resumed = Number.isInteger(holdId) && holdId > 0 ? await resume(holdId, null).catch(() => null) : null;
      if (resumed) {
        setSelected([...resumed.seatIds]);
        toast("You already hold seats here", { description: "Picked up the hold you started earlier." });
      } else {
        toast("You already hold seats for this show", {
          description: "Finish paying for them, or release them, before holding more.",
        });
      }
      return;
    }
    if (error.code === "rate_limited") {
      const wait = Number(error.extensions.retry_after);
      toast("Too many holds in a minute", {
        description: Number.isFinite(wait) ? `Try again in ${Math.ceil(wait)} seconds.` : "Try again in a minute.",
      });
      return;
    }
    if (error.code === "show_not_bookable") {
      toast("Booking has closed", { description: "This show is no longer taking bookings." });
      return;
    }
    toast.error("Your seats were not held", {
      description: error.isTransient
        ? "The API did not answer. It may be waking up; try again in a moment."
        : (error.detail ?? error.title),
    });
  };

  const holdSeats = async (ids: readonly number[]) => {
    if (ids.length === 0 || locked) return;
    if (session.status === "anonymous") return toSignIn(ids);
    startOver();
    const outcome = await place(ids);
    if (outcome.ok) setSelected([...outcome.hold.seatIds]);
    else await holdFailed(outcome.error, ids);
  };

  const swap = () => {
    if (!conflict) return;
    const next = [...conflict.keep, ...conflict.alternatives].slice(0, MAX_SEATS);
    dismissConflict();
    setSelected(next);
    void holdSeats(next);
  };

  const releaseHold = async () => {
    setReleasing(true);
    try {
      setSelected(await release());
      toast("Seats released", { description: "They are back on sale. Your pick is kept if you want to change it." });
    } catch (error) {
      if (isSignedOut(error)) toSignIn([]);
      else toast.error("The seats were not released", { description: "Try again. Left alone, they go back on sale when the timer ends." });
    } finally {
      setReleasing(false);
    }
  };

  // Filter chips: the first tier pressed narrows the map to that price, more
  // tiers widen it again, and releasing the last one shows every price.
  const toggleTier = (tier: string) => {
    const next = new Set(activeTiers);
    if (next.has(tier)) next.delete(tier);
    else next.add(tier);
    setActiveTiers(next.size === 0 ? null : next);
  };

  let available = 0;
  const perTier = new Map<string, number>();
  for (const seat of index?.values() ?? []) {
    if (seat.status !== "available") continue;
    available += 1;
    perTier.set(seat.tier, (perTier.get(seat.tier) ?? 0) + 1);
  }
  const tiers: TierSummary[] = (layout?.bands ?? [])
    .filter((band, i, bands) => bands.findIndex((b) => b.tier === band.tier) === i)
    .map((band) => ({ tier: band.tier, pricePaise: band.pricePaise, available: perTier.get(band.tier) ?? 0 }));
  const total = index?.size ?? show.seats_total;

  const barSeats: BarSeat[] = hold
    ? hold.seats.map((s) => ({ id: s.id, name: `${s.row_label}${s.seat_number}`, tier: s.tier, pricePaise: s.price_paise }))
    : (placing ?? pick).flatMap((id) => {
        const seat = layout?.byId.get(id);
        return seat ? [{ id, name: `${seat.row}${seat.number}`, tier: seat.tier, pricePaise: seat.pricePaise }] : [];
      });
  const barStatus: HoldBarStatus = hold ? "held" : placing ? "placing" : expired ? "expired" : "picking";
  const countdown = hold
    ? { seconds: secondsLeft(hold.deadline, now), fraction: fractionLeft(hold.deadline, hold.lengthMs, now) }
    : null;

  return (
    <>
      <div className="page-grid gap-y-10 pt-10 md:pt-16">
        <div className="col-span-12 flex flex-wrap items-center justify-between gap-4">
          <Eyebrow>Live seat map</Eyebrow>
          <LiveIndicator link={live.link} />
        </div>
        <Heading level="headline" as="h1" className="col-span-12 lg:col-span-10">
          {show.title}
        </Heading>
        <SpecList
          layout="inline"
          columns={4}
          className="col-span-12"
          specs={[
            { label: "Venue", value: show.venue, wide: true },
            { label: "Date", value: formatShowDate(show.starts_at), mono: true },
            { label: "Time", value: formatShowTime(show.starts_at), mono: true },
            { label: "From", value: show.min_price_paise === null ? "—" : formatRupees(show.min_price_paise), mono: true },
            {
              label: "Seats left",
              value: index ? `${formatCount(available)} of ${formatCount(total)}` : "—",
              mono: true,
              emphasis: true,
            },
          ]}
        />

        {!onSale ? (
          <Notice
            title={show.status === "cancelled" ? "This show was cancelled." : "Booking has closed."}
            body={
              show.status === "cancelled"
                ? "Nothing more can be booked. Everyone who paid is refunded automatically."
                : "This show has already started. The map below is how the house sold."
            }
          />
        ) : index && available === 0 && !hold ? (
          <Notice
            title="Sold out, for now."
            body="Seats held by other buyers come back if their five minutes run out. This map updates live, so keep it open."
          />
        ) : null}

        <section aria-labelledby="seat-map-title" className="col-span-12 flex flex-col gap-5">
          <h2 id="seat-map-title" className="sr-only">
            Seat map
          </h2>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <TierFilter tiers={tiers} active={activeTiers} onToggle={toggleTier} onReset={() => setActiveTiers(null)} />
            {onSale && layout && !locked ? <BestAvailablePicker max={MAX_SEATS} onPick={pickBest} /> : null}
          </div>
          {layout ? (
            <SeatMap
              layout={layout}
              stateOf={stateOf}
              selectable={selectable}
              dimmed={dimmed}
              onToggle={onSale && !locked ? toggle : undefined}
              pulses={pulses}
              holdProgress={countdown?.fraction ?? 1}
              label={`Seat map for ${show.title}: ${formatCount(available)} of ${formatCount(total)} seats available`}
            />
          ) : live.error ? (
            <div className="flex flex-col items-start gap-4 rounded-card bg-raised p-8 ring-1 ring-inset ring-line">
              <p className="font-mono text-meta uppercase text-muted">Error · {live.error.status || "network"}</p>
              <p className="text-title font-medium">The seat map did not load.</p>
              <Button variant="secondary" onClick={() => store?.refresh()}>
                Try again
              </Button>
            </div>
          ) : (
            <SeatMapSkeleton />
          )}
          <SeatLegend />
          {onSale && !locked && pick.length === 0 && !conflict ? (
            <p className="text-small text-muted">
              Pick seats on the map, or let Best available choose. Up to {MAX_SEATS} seats at a time; they are yours for five
              minutes once held.
            </p>
          ) : null}
        </section>
      </div>

      {onSale || hold ? (
        <HoldBar
          status={barStatus}
          seats={barSeats}
          signedIn={session.status === "authenticated" || session.status === "remembered"}
          countdown={countdown}
          conflict={
            conflict ? { lost: conflict.lost.map(nameOf), alternatives: conflict.alternatives.map(nameOf) } : null
          }
          checkoutHref={hold ? `/checkout/${hold.id}` : null}
          releasing={releasing}
          onHold={() => void holdSeats(pick)}
          onSwap={swap}
          onDismissConflict={dismissConflict}
          onClear={() => {
            startOver();
            setSelected([]);
          }}
          onRelease={() => void releaseHold()}
        />
      ) : null}
    </>
  );
}

function Notice({ title, body }: { title: string; body: string }) {
  return (
    <div role="status" className="col-span-12 flex flex-col gap-2 rounded-card bg-raised p-5 ring-1 ring-inset ring-line md:p-6">
      <p className="text-body font-medium">{title}</p>
      <p className="text-small text-muted">{body}</p>
    </div>
  );
}
