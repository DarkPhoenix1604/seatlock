import type { HTMLAttributes } from "react";

import { cn } from "@/lib/cn";

/**
 * Hairline card. No shadow: the edge is a 1px inset ring at low opacity that
 * brightens on hover when the card is interactive. The ring is drawn on an
 * ::after overlay rather than the card itself, because an inset ring is
 * painted under the children and full-bleed artwork would hide it.
 */
export function Card({
  interactive = false,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement> & { interactive?: boolean }) {
  return (
    <div
      className={cn(
        "relative rounded-card bg-raised",
        "after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-inset after:ring-line",
        interactive &&
          "after:transition-[box-shadow] after:duration-200 after:ease-out-soft hover:after:ring-line-strong focus-within:after:ring-line-strong focus-visible:after:ring-line-strong",
        className,
      )}
      {...props}
    />
  );
}
