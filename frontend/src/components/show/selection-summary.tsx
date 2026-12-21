import type { LayoutSeat } from "@/components/seat-map/layout";
import { Button } from "@/components/ui/button";
import { SpecList } from "@/components/ui/spec-list";
import { formatRupees } from "@/lib/format";

/** What the viewer has picked so far, with the running total. */
export function SelectionSummary({ seats, max, onClear }: { seats: LayoutSeat[]; max: number; onClear: () => void }) {
  const ordered = [...seats].sort((a, b) => a.rowIndex - b.rowIndex || a.number - b.number);
  const total = ordered.reduce((sum, s) => sum + s.pricePaise, 0);
  const tiers = [...new Set(ordered.map((s) => s.tier))];
  return (
    <div className="flex flex-col gap-4 rounded-card bg-raised p-5 ring-1 ring-inset ring-line md:p-6">
      <p className="sr-only" aria-live="polite">
        {ordered.length === 0
          ? "No seats picked."
          : `${ordered.length} ${ordered.length === 1 ? "seat" : "seats"} picked, ${formatRupees(total)} in total.`}
      </p>
      {ordered.length === 0 ? (
        <p className="text-small text-muted">
          Pick seats on the map, or let Best available choose. Up to {max} seats at a time.
        </p>
      ) : (
        <div className="flex flex-wrap items-end justify-between gap-6">
          <SpecList
            layout="inline"
            columns={3}
            className="min-w-0 grow"
            specs={[
              { label: `Seats · ${ordered.length}`, value: ordered.map((s) => `${s.row}${s.number}`).join(", "), mono: true },
              { label: tiers.length > 1 ? "Tiers" : "Tier", value: tiers.join(", ") },
              { label: "Total", value: formatRupees(total), mono: true, emphasis: true },
            ]}
          />
          <Button variant="link" onClick={onClear}>
            Clear
          </Button>
        </div>
      )}
    </div>
  );
}
