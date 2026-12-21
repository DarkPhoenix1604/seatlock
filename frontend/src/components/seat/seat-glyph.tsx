"use client";

import { useId } from "react";

import { cn } from "@/lib/cn";

import { SeatDefs, SeatShape } from "./seat-shape";
import type { SeatVisualState } from "./seat-state";

/** A single seat as a standalone icon, for the legend and the styleguide. */
export function SeatGlyph({
  state,
  progress,
  className,
}: {
  state: SeatVisualState;
  progress?: number;
  className?: string;
}) {
  const hatchId = `hatch-${useId().replace(/:/g, "")}`;
  return (
    <svg viewBox="-3 -3 30 30" aria-hidden="true" className={cn("size-6 shrink-0 overflow-visible", className)}>
      <SeatDefs hatchId={hatchId} />
      <SeatShape state={state} hatchId={hatchId} progress={progress} />
    </svg>
  );
}
