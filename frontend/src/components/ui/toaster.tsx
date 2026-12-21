"use client";

import { Toaster as Sonner } from "sonner";

/**
 * sonner with its own styles switched off: every toast is built from tokens,
 * hairline-edged like a card, with a mono status label instead of an icon.
 * Errors are marked by an ink "Error" label, not red: the semantic colours
 * belong to seat states only.
 */
export function Toaster() {
  return (
    <Sonner
      position="bottom-right"
      gap={8}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            "flex w-[min(92vw,24rem)] items-start gap-3 rounded-card bg-raised px-4 py-3 text-small text-fg ring-1 ring-inset ring-line-strong",
          title: "font-medium",
          description: "text-small text-muted",
          actionButton:
            "ml-auto shrink-0 rounded-full bg-accent px-3 py-1 font-mono text-meta uppercase text-accent-ink hover:bg-accent-hover",
          cancelButton: "ml-auto shrink-0 rounded-full px-3 py-1 font-mono text-meta uppercase text-muted ring-1 ring-inset ring-line",
          icon: "mt-[0.2rem] w-14 shrink-0 font-mono text-meta uppercase text-muted",
          error: "[&_[data-icon]]:text-fg",
        },
      }}
      icons={{
        success: <span>Done</span>,
        error: <span>Error</span>,
        info: <span>Note</span>,
        warning: <span>Heads up</span>,
        loading: <span>Working</span>,
      }}
    />
  );
}
