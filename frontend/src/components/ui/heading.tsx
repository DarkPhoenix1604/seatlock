import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

type Level = "display" | "headline" | "title";

const styles: Record<Level, string> = {
  display: "text-display font-semibold",
  headline: "text-headline font-semibold",
  title: "text-title font-medium",
};

/**
 * Headlines are short declarative sentences ending in a full stop. Pass a
 * <br /> inside children for a deliberate break; `text-balance` handles the
 * rest so no line is left with a single orphaned word.
 */
export function Heading({
  level = "headline",
  as,
  className,
  children,
  id,
}: {
  level?: Level;
  as?: "h1" | "h2" | "h3" | "p";
  className?: string;
  children: ReactNode;
  id?: string;
}) {
  const Tag = as ?? (level === "display" ? "h1" : level === "headline" ? "h2" : "h3");
  return (
    <Tag id={id} className={cn(styles[level], "text-balance text-fg", className)}>
      {children}
    </Tag>
  );
}
