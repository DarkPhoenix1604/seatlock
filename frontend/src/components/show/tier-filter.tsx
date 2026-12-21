import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { formatCount, formatRupees } from "@/lib/format";

export type TierSummary = { tier: string; pricePaise: number; available: number };

/**
 * The price legend, doubling as a filter. With nothing pressed every price
 * shows; pressing tiers narrows the map to them, and seats outside fade and
 * are skipped by keyboard and Best available.
 */
export function TierFilter({
  tiers,
  active,
  onToggle,
  onReset,
}: {
  tiers: TierSummary[];
  active: ReadonlySet<string> | null;
  onToggle: (tier: string) => void;
  onReset: () => void;
}) {
  return (
    <div role="group" aria-label="Filter seats by price" className="flex flex-wrap items-center gap-2">
      {tiers.map((tier) => {
        const on = active !== null && active.has(tier.tier);
        const out = active !== null && !on;
        return (
          <button
            key={tier.tier}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(tier.tier)}
            className={cn(
              "inline-flex h-10 items-center gap-2.5 rounded-full px-4 text-small ring-1 ring-inset",
              "transition-[box-shadow,color] duration-200",
              on && "bg-raised text-fg ring-fg",
              out && "text-muted ring-line hover:text-fg",
              !on && !out && "text-fg ring-line-strong hover:ring-fg/60",
            )}
          >
            <span aria-hidden="true" className={cn("size-2 rounded-[2px]", on ? "bg-fg" : "ring-1 ring-inset ring-muted")} />
            <span className="font-medium">{tier.tier}</span>
            <span className="font-mono text-meta">{formatRupees(tier.pricePaise)}</span>
            <span className="font-mono text-meta text-muted">{formatCount(tier.available)} left</span>
          </button>
        );
      })}
      {active !== null ? (
        <Button variant="link" size="sm" onClick={onReset} className="ml-2 text-small">
          All prices
        </Button>
      ) : null}
    </div>
  );
}
