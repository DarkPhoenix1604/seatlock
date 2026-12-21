"use client";

import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { toast } from "sonner";

import { SeatLegend } from "@/components/seat/seat-legend";
import type { SeatVisualState } from "@/components/seat/seat-state";
import { bestAvailable } from "@/components/seat-map/best-available";
import { computeLayout } from "@/components/seat-map/layout";
import { SeatMap } from "@/components/seat-map/seat-map";
import { Button } from "@/components/ui/button";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Heading } from "@/components/ui/heading";
import { SpecList } from "@/components/ui/spec-list";
import { api } from "@/lib/api/endpoints";
import type { Seat, Show } from "@/lib/api/types";
import { formatCount, formatRupees, formatShowDate, formatShowTime } from "@/lib/format";
import { useQuery } from "@/lib/hooks/use-query";
import { useLiveSeats } from "@/lib/realtime/use-live-seats";

import { BestAvailablePicker } from "./best-available-picker";
import { LiveIndicator } from "./live-indicator";
import { SelectionSummary } from "./selection-summary";
import { SeatMapSkeleton, ShowError, ShowNotFound, ShowSkeleton } from "./show-states";
import { TierFilter, type TierSummary } from "./tier-filter";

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

function LiveShow({ show }: { show: Show }) {
  const live = useLiveSeats(show.id);
  const [selected, setSelected] = useState<readonly number[]>([]);
  const [lost, setLost] = useState<ReadonlySet<number>>(() => new Set());
  const [activeTiers, setActiveTiers] = useState<ReadonlySet<string> | null>(null);
  const [openedAt] = useState(() => Date.now());

  const index = live.index;
  const layout = useMemo(() => (index ? computeLayout([...index.values()]) : null), [index]);
  const onSale = show.status === "scheduled" && Date.parse(show.starts_at) > openedAt;

  useEffect(() => {
    document.title = `${show.title} · SeatLock`;
  }, [show.title]);

  // A seat picked here but taken by someone else (seen live, or on resync)
  // drops out of the pick: it shakes red, settles into its real state, and
  // the viewer is told which seat went.
  const onSeatsChanged = useEffectEvent((changed: Seat[]) => {
    const taken = changed.filter((seat) => seat.status !== "available" && selected.includes(seat.id));
    if (taken.length === 0) return;
    const ids = new Set(taken.map((seat) => seat.id));
    setSelected((current) => current.filter((id) => !ids.has(id)));
    setLost((current) => new Set([...current, ...ids]));
    setTimeout(() => {
      setLost((current) => new Set([...current].filter((id) => !ids.has(id))));
    }, LOST_MS);
    const names = taken.map((seat) => `${seat.row_label}${seat.seat_number}`).join(", ");
    toast.error(taken.length === 1 ? `Seat ${names} was just taken` : `Seats ${names} were just taken`, {
      description: "Someone else got there first. Pick another seat, or use Best available.",
    });
  });

  const store = live.store;
  useEffect(() => store?.onSeatsChanged((changed) => onSeatsChanged(changed)), [store]);

  const tierOn = (tier: string) => activeTiers === null || activeTiers.has(tier);
  const seatOf = (id: number) => index?.get(id);

  const stateOf = (id: number): SeatVisualState => {
    if (lost.has(id)) return "lost";
    const seat = seatOf(id);
    if (!seat) return "booked";
    if (seat.status === "held") return "held-other";
    if (seat.status === "booked") return "booked";
    return selected.includes(id) ? "selected" : "available";
  };
  const selectable = (id: number) => {
    const seat = seatOf(id);
    if (!onSale || !seat || lost.has(id) || seat.status !== "available") return false;
    return selected.includes(id) || tierOn(seat.tier);
  };
  const dimmed = (id: number) => {
    const seat = seatOf(id);
    return seat !== undefined && !tierOn(seat.tier) && !selected.includes(id);
  };

  const toggle = (id: number) => {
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
    const pick = bestAvailable(layout, count, (id) => {
      const seat = seatOf(id);
      return seat !== undefined && seat.status === "available" && !lost.has(id) && tierOn(seat.tier);
    });
    if (pick === null) {
      toast(`Not enough seats for ${count}`, {
        description: activeTiers === null ? "Fewer seats are left than you asked for." : "Try more price tiers, or fewer seats.",
      });
      return;
    }
    setSelected(pick.ids);
    if (!pick.together) {
      toast(`No ${count} seats side by side`, { description: "Picked the best seats nearby instead." });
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
  const pickedSeats = layout ? selected.flatMap((id) => layout.byId.get(id) ?? []) : [];

  return (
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
      ) : index && available === 0 ? (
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
          {onSale && layout ? <BestAvailablePicker max={MAX_SEATS} onPick={pickBest} /> : null}
        </div>
        {layout ? (
          <SeatMap
            layout={layout}
            stateOf={stateOf}
            selectable={selectable}
            dimmed={dimmed}
            onToggle={onSale ? toggle : undefined}
            pulses={live.pulses}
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
      </section>

      {onSale ? (
        <div className="col-span-12">
          <SelectionSummary seats={pickedSeats} max={MAX_SEATS} onClear={() => setSelected([])} />
        </div>
      ) : null}
    </div>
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
