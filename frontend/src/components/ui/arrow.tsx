import { cn } from "@/lib/cn";

/** The one icon in the system: a hairline arrow that nudges on parent hover. */
export function Arrow({ className, direction = "right" }: { className?: string; direction?: "right" | "left" | "up-right" }) {
  const rotate = direction === "left" ? "rotate-180" : direction === "up-right" ? "-rotate-45" : "";
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={cn("size-[1em] shrink-0", rotate, className)}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2.5 8h11M9 3.5 13.5 8 9 12.5" />
    </svg>
  );
}
