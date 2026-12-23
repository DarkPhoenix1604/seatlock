"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { SeatGlyph } from "@/components/seat/seat-glyph";
import { isSelectable, SEAT_STATE_LABEL, type SeatVisualState } from "@/components/seat/seat-state";
import { Button } from "@/components/ui/button";

const ROWS = ["A", "B"];
const PER_ROW = 10;

function initialStates(): Record<string, SeatVisualState> {
  const preset: Record<string, SeatVisualState> = { A3: "booked", A4: "booked", B7: "held-other", B8: "held-other", A9: "booked" };
  const states: Record<string, SeatVisualState> = {};
  for (const row of ROWS) {
    for (let n = 1; n <= PER_ROW; n += 1) states[`${row}${n}`] = preset[`${row}${n}`] ?? "available";
  }
  return states;
}

/**
 * Interactive specimen: pick seats (spring), then simulate losing a race. The
 * lost seat shakes with a red outline for 900ms and settles into the state the
 * server reports, which is how the real map rolls back an optimistic pick.
 */
export function SeatDemo() {
  const [states, setStates] = useState(initialStates);
  const timers = useRef<number[]>([]);

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((t) => window.clearTimeout(t));
  }, []);

  const selected = Object.entries(states).filter(([, s]) => s === "selected").map(([id]) => id);

  const toggle = (id: string) =>
    setStates((prev) => ({ ...prev, [id]: prev[id] === "selected" ? "available" : "selected" }));

  const loseRace = () => {
    const victim = selected[0];
    if (!victim) return;
    setStates((prev) => ({ ...prev, [victim]: "lost" }));
    toast.error(`Seat ${victim} was just taken`, { description: "Someone confirmed it a moment before you. Pick another seat." });
    timers.current.push(window.setTimeout(() => setStates((prev) => ({ ...prev, [victim]: "held-other" })), 900));
  };

  const holdSelection = () =>
    setStates((prev) => {
      const next = { ...prev };
      for (const id of selected) next[id] = "held-mine";
      return next;
    });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-2">
        {/* Under 360px the seats shrink to 24px (still a full touch target) so ten fit a 320px phone. */}
        {ROWS.map((row) => (
          <div key={row} className="flex items-center gap-0.5 sm:gap-1">
            <span className="w-4 font-mono text-meta text-muted min-[360px]:w-5 sm:w-6">{row}</span>
            {Array.from({ length: PER_ROW }, (_, i) => {
              const id = `${row}${i + 1}`;
              const state = states[id];
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={state === "selected"}
                  aria-label={`Seat ${id}, ${SEAT_STATE_LABEL[state]}`}
                  disabled={!isSelectable(state)}
                  onClick={() => toggle(id)}
                  className="group grid size-6 place-items-center rounded-sm disabled:cursor-not-allowed min-[360px]:size-7 sm:size-9"
                >
                  <SeatGlyph
                    state={state}
                    progress={0.62}
                    className="size-5 transition-transform min-[360px]:size-[1.375rem] sm:size-7 duration-200 ease-out-soft group-enabled:group-hover:-translate-y-0.5"
                  />
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        <Button size="sm" onClick={holdSelection} disabled={selected.length === 0}>
          Hold {selected.length || ""} {selected.length === 1 ? "seat" : "seats"}
        </Button>
        <Button size="sm" variant="secondary" onClick={loseRace} disabled={selected.length === 0}>
          Simulate a lost race
        </Button>
        <Button size="sm" variant="link" onClick={() => setStates(initialStates())}>
          Reset
        </Button>
      </div>
    </div>
  );
}
