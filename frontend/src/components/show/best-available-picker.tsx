"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";

/** "Best available" for N seats: a stepper and one button. */
export function BestAvailablePicker({ max, onPick }: { max: number; onPick: (count: number) => void }) {
  const [count, setCount] = useState(2);
  return (
    <div className="flex items-center gap-3">
      <span className="hidden font-mono text-meta uppercase text-muted sm:inline">Best available</span>
      <div className="inline-flex h-9 items-center rounded-full ring-1 ring-inset ring-line-strong">
        <button
          type="button"
          aria-label="One seat fewer"
          onClick={() => setCount((c) => Math.max(1, c - 1))}
          disabled={count <= 1}
          className="grid size-9 place-items-center rounded-full font-mono text-fg disabled:text-subtle"
        >
          −
        </button>
        <output aria-live="polite" aria-label="Seats to pick" className="w-5 text-center font-mono text-small">
          {count}
        </output>
        <button
          type="button"
          aria-label="One seat more"
          onClick={() => setCount((c) => Math.min(max, c + 1))}
          disabled={count >= max}
          className="grid size-9 place-items-center rounded-full font-mono text-fg disabled:text-subtle"
        >
          +
        </button>
      </div>
      <Button size="sm" variant="secondary" onClick={() => onPick(count)}>
        Pick {count} {count === 1 ? "seat" : "seats"}
      </Button>
    </div>
  );
}
