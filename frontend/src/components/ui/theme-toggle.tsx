"use client";

import { useEffect } from "react";

import { cn } from "@/lib/cn";
import { useTheme } from "@/lib/hooks/use-theme";
import { THEME_STORAGE_KEY, type Theme } from "@/lib/theme";

function hasStoredChoice(): boolean {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

/** Flips the theme and remembers the choice; until then it follows the OS. */
export function ThemeToggle({ className, compact = false }: { className?: string; compact?: boolean }) {
  const theme = useTheme();

  useEffect(() => {
    // Until the user picks, keep following the OS setting live.
    const query = window.matchMedia("(prefers-color-scheme: light)");
    const follow = () => {
      if (!hasStoredChoice()) document.documentElement.dataset.theme = query.matches ? "light" : "dark";
    };
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, []);

  const next: Theme = theme === "dark" ? "light" : "dark";

  return (
    <button
      type="button"
      onClick={() => {
        document.documentElement.dataset.theme = next;
        try {
          localStorage.setItem(THEME_STORAGE_KEY, next);
        } catch {
          // Storage can be blocked (private mode); the toggle still works for this visit.
        }
      }}
      className={cn(
        "group inline-flex h-9 items-center gap-2 rounded-full px-3 font-mono text-meta uppercase text-muted ring-1 ring-inset ring-line",
        "transition-[box-shadow,color] duration-200 hover:text-fg hover:ring-line-strong",
        className,
      )}
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5">
        <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M8 1.75a6.25 6.25 0 0 1 0 12.5Z" fill="currentColor" />
      </svg>
      {/*
        The name is built from what is shown, "dark theme, switch to light",
        so it starts with the visible word (WCAG 2.5.3: someone using speech
        control says what they see). Compact, the header on a phone, hides
        the word but keeps it in the name.
      */}
      <span suppressHydrationWarning className={compact ? "sr-only sm:not-sr-only" : undefined}>
        {theme}
      </span>
      <span suppressHydrationWarning className="sr-only">
        {` theme, switch to ${next}`}
      </span>
    </button>
  );
}
