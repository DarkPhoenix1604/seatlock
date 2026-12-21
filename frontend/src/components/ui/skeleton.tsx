import { cn } from "@/lib/cn";

/** A block shaped like the content it stands in for. Hidden from assistive tech. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("skeleton", className)} />;
}
