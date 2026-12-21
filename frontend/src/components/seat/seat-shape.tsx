"use client";

import { motion } from "motion/react";

import { cn } from "@/lib/cn";

import type { SeatVisualState } from "./seat-state";

export const SEAT_UNIT = 24;

const BODY = { x: 2, y: 2, size: 20, radius: 5 };

const centered = { transformBox: "fill-box", transformOrigin: "center" } as const;

/*
 * Countdown ring around a held seat: a rounded square 3px outside the body,
 * written as a path that starts at 12 o'clock and runs clockwise, so a dash of
 * length `progress` reads like a clock hand sweeping back to the top. (A
 * <rect> starts its outline at the top-left corner, which made the remaining
 * time look like a bracket.)
 */
const RING_PATH = "M12 -1 H17 A8 8 0 0 1 25 7 V17 A8 8 0 0 1 17 25 H7 A8 8 0 0 1 -1 17 V7 A8 8 0 0 1 7 -1 Z";

/** Hatch pattern for held-by-others. Render once per <svg>, reference by id. */
export function SeatDefs({ hatchId }: { hatchId: string }) {
  return (
    <defs>
      <pattern id={hatchId} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="5" height="5" className="fill-seat-held-other/20" />
        <line x1="0" y1="0" x2="0" y2="5" className="stroke-seat-held-other" strokeWidth="2" />
      </pattern>
    </defs>
  );
}

/**
 * One seat, drawn in a 24x24 cell. Each state differs in shape as well as
 * colour so the map reads without colour vision:
 *   available   outline only
 *   selected    solid fill (springs in)
 *   held-mine   solid fill plus an outer ring that drains as the hold expires
 *   held-other  diagonal hatch with an outline
 *   booked      solid low-contrast block, no outline
 *   lost        thick outline that shakes, then the parent settles it
 */
export function SeatShape({
  state,
  hatchId,
  progress = 1,
  className,
}: {
  state: SeatVisualState;
  hatchId: string;
  /** Remaining fraction of the hold, 0..1, for the held-mine ring. */
  progress?: number;
  className?: string;
}) {
  const body = { x: BODY.x, y: BODY.y, width: BODY.size, height: BODY.size, rx: BODY.radius };

  switch (state) {
    case "available":
      return (
        <g className={cn("transition-transform duration-200 ease-out-soft", className)} style={centered}>
          <rect {...body} className="fill-bg stroke-seat-available" strokeWidth="1.5" />
        </g>
      );
    case "selected":
      return (
        <motion.g
          key="selected"
          className={className}
          style={centered}
          initial={{ scale: 0.55 }}
          animate={{ scale: 1 }}
          transition={{ type: "spring", stiffness: 520, damping: 18, mass: 0.7 }}
        >
          <rect {...body} className="fill-accent stroke-accent-edge" strokeWidth="1" />
        </motion.g>
      );
    case "held-mine":
      return (
        <g className={className}>
          <rect {...body} className="fill-accent stroke-accent-edge" strokeWidth="1" />
          {/* Full faint track keeps the ring shape visible as the countdown drains. */}
          <path d={RING_PATH} className="fill-none stroke-fg/25" strokeWidth="1.5" />
          <path
            d={RING_PATH}
            pathLength={1}
            strokeDasharray="1 1"
            strokeDashoffset={1 - Math.min(1, Math.max(0, progress))}
            className="fill-none stroke-fg transition-[stroke-dashoffset] duration-1000 ease-linear"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </g>
      );
    case "held-other":
      return (
        <g className={className}>
          <rect {...body} fill={`url(#${hatchId})`} className="stroke-seat-held-other" strokeWidth="1.5" />
        </g>
      );
    case "booked":
      return (
        <g className={className}>
          <rect {...body} className="fill-seat-booked" />
        </g>
      );
    case "lost":
      return (
        <motion.g
          key="lost"
          className={className}
          style={centered}
          initial={{ x: 0 }}
          animate={{ x: [0, -3, 3, -2, 2, 0] }}
          transition={{ duration: 0.42, ease: "easeOut" }}
        >
          <rect {...body} className="fill-bg stroke-seat-lost" strokeWidth="2.5" />
        </motion.g>
      );
  }
}
