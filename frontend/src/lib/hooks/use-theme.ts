"use client";

import { useSyncExternalStore } from "react";

import type { Theme } from "@/lib/theme";

function readTheme(): Theme {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

/**
 * The painted theme, read from the attribute the boot script set, so it
 * never disagrees with the page. The server snapshot is "dark" (the
 * fallback); React re-renders with the real value right after hydration.
 */
export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, readTheme, () => "dark" as Theme);
}
