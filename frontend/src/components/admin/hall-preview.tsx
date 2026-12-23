"use client";

import { memo, useCallback, useDeferredValue, useMemo } from "react";

import { computeLayout } from "@/components/seat-map/layout";
import { SeatMap } from "@/components/seat-map/seat-map";
import type { SeatVisualState } from "@/components/seat/seat-state";
import { SpecList } from "@/components/ui/spec-list";
import { cn } from "@/lib/cn";
import { formatCount, formatRupees } from "@/lib/format";

import { hallSummary, previewSeats, type DraftRow } from "./show-draft";

const allAvailable = (): SeatVisualState => "available";

/**
 * The new show's hall, drawn by the same SeatMap component and layout as the
 * show page, from the rows typed so far. Read-only: arrows and hover show each
 * seat's row, tier and price. Memoised and deferred, so typing a title never
 * redraws it and a big hall never slows the typing down.
 */
export const HallPreview = memo(function HallPreview({ rows, className }: { rows: DraftRow[]; className?: string }) {
  const deferred = useDeferredValue(rows);
  const { seats, skipped } = useMemo(() => previewSeats(deferred), [deferred]);
  const layout = useMemo(() => computeLayout(seats), [seats]);
  const summary = useMemo(() => hallSummary(seats), [seats]);
  // Seats come and go as rows are edited, so a remembered focus can point at
  // a seat that is gone; only real seats take the map's tab stop.
  const exists = useCallback((id: number) => layout.byId.has(id), [layout]);

  return (
    <div className={cn("flex min-w-0 flex-col gap-5", className)}>
      <p className="font-mono text-meta uppercase text-muted">Preview · as buyers will see it</p>
      {seats.length === 0 ? (
        <div className="grid min-h-56 place-items-center rounded-card bg-sunken px-6 py-10 text-center ring-1 ring-inset ring-line">
          <p className="measure text-small text-muted">
            Finish a row with its own letter, seats, a tier and a price, and the hall starts to appear here.
          </p>
        </div>
      ) : (
        <>
          <SeatMap
            layout={layout}
            stateOf={allAvailable}
            selectable={exists}
            label={`Preview of the seat map, ${formatCount(summary.seats)} seats`}
          />
          {skipped > 0 ? (
            <p className="text-small text-muted">
              {skipped === 1 ? "One row is" : `${skipped} rows are`} not drawn yet: a row needs its own letter, seats, a
              tier and a price, one price to a tier.
            </p>
          ) : null}
          <SpecList
            layout="inline"
            columns={4}
            specs={[
              { label: "Rows", value: deferred.length - skipped, mono: true },
              { label: "Seats", value: formatCount(summary.seats), mono: true },
              { label: "Tiers", value: summary.tiers.length, mono: true },
              { label: "Full house", value: formatRupees(summary.grossPaise), mono: true, emphasis: true },
            ]}
          />
          <SpecList
            specs={summary.tiers.map((tier) => ({
              label: tier.tier,
              value: `${formatCount(tier.seats)} × ${formatRupees(tier.pricePaise)}`,
              mono: true,
            }))}
          />
        </>
      )}
    </div>
  );
});
