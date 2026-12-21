import { cn } from "@/lib/cn";

import { SeatGlyph } from "./seat-glyph";
import { SEAT_STATE_LABEL, type SeatVisualState } from "./seat-state";

const DEFAULT_STATES: SeatVisualState[] = ["available", "selected", "held-mine", "held-other", "booked"];

/** Legend built from the same glyphs and tokens as the map itself. */
export function SeatLegend({
  states = DEFAULT_STATES,
  className,
}: {
  states?: SeatVisualState[];
  className?: string;
}) {
  return (
    <ul className={cn("flex flex-wrap gap-x-6 gap-y-3", className)} aria-label="Seat legend">
      {states.map((state) => (
        <li key={state} className="flex items-center gap-2 font-mono text-meta uppercase text-muted">
          <SeatGlyph state={state} progress={0.7} className="size-5" />
          {SEAT_STATE_LABEL[state]}
        </li>
      ))}
    </ul>
  );
}
