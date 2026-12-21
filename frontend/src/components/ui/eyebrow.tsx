import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/** Small mono uppercase label above a heading, optionally numbered 01/02/03. */
export function Eyebrow({
  children,
  index,
  className,
  as: Tag = "p",
}: {
  children: ReactNode;
  index?: number;
  className?: string;
  as?: "p" | "span" | "h2" | "h3";
}) {
  return (
    <Tag className={cn("flex items-baseline gap-3 font-mono text-meta uppercase text-muted", className)}>
      {index !== undefined ? <span className="text-fg">{String(index).padStart(2, "0")}</span> : null}
      <span>{children}</span>
    </Tag>
  );
}
