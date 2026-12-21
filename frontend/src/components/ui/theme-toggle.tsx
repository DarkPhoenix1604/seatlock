"use client";

import { useEffect, useSyncExternalStore } from "react";

import { cn } from "@/lib/cn";
import { THEME_STORAGE_KEY, type Theme } from "@/lib/theme";

function readTheme(): Theme {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

function hasStoredChoice(): boolean {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * Reads the theme from the attribute the boot script already set, so the
 * toggle never disagrees with what is painted. The server snapshot is "dark"
 * (the fallback); React re-renders with the real value right after hydration.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const theme = useSyncExternalStore(subscribe, readTheme, () => "dark" as Theme);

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
      aria-label={`Switch to ${next} theme`}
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
      <span suppressHydrationWarning>{theme}</span>
    </button>
  );
}
