import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

export type Spec = {
  label: string;
  value: ReactNode;
  /** Values that are numbers, codes or money render in mono. */
  mono?: boolean;
  emphasis?: boolean;
  /** Inline layout only: let a long value (a venue) take the full row. */
  wide?: boolean;
};

/**
 * Spec rows instead of paragraphs: a quiet label and a strong value.
 *
 * - `rows`: stacked key/value lines separated by hairlines (receipts, hold
 *   summary, defences list).
 * - `inline`: label-over-value cells on a grid, so values line up across
 *   rows instead of wrapping ragged (show cards, sticky summary bar).
 */
const INLINE_COLUMNS = {
  2: "grid-cols-2",
  3: "grid-cols-2 sm:grid-cols-3",
  4: "grid-cols-2 md:grid-cols-4",
} as const;

export function SpecList({
  specs,
  layout = "rows",
  columns = 2,
  className,
}: {
  specs: Spec[];
  layout?: "rows" | "inline";
  /** Inline layout only. */
  columns?: keyof typeof INLINE_COLUMNS;
  className?: string;
}) {
  if (layout === "inline") {
    return (
      <dl className={cn("grid gap-x-8 gap-y-5", INLINE_COLUMNS[columns], className)}>
        {specs.map((spec) => (
          <div key={spec.label} className={cn("flex min-w-0 flex-col gap-1", spec.wide && "col-span-full")}>
            <dt className="font-mono text-meta uppercase text-muted">{spec.label}</dt>
            <dd
              className={cn(
                "text-small text-pretty text-fg",
                spec.mono && "font-mono",
                spec.emphasis && "font-semibold",
              )}
            >
              {spec.value}
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return (
    <dl className={cn("divide-y divide-line border-y border-line", className)}>
      {specs.map((spec) => (
        <div key={spec.label} className="grid grid-cols-[minmax(7rem,2fr)_3fr] items-baseline gap-4 py-3">
          <dt className="font-mono text-meta uppercase text-muted">{spec.label}</dt>
          <dd
            className={cn(
              "text-right text-small text-fg",
              spec.mono && "font-mono",
              spec.emphasis && "text-body font-semibold",
            )}
          >
            {spec.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
