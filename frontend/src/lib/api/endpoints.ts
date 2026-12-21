import { apiFetch } from "./client";
import type { SeatMap, Show, ShowPage, Stats } from "./types";

export const api = {
  live: (signal?: AbortSignal) => apiFetch<{ status: "ok" }>("/health/live", { signal }),
  stats: (signal?: AbortSignal) => apiFetch<Stats>("/stats", { signal }),
  shows: (signal?: AbortSignal) => apiFetch<ShowPage>("/shows?limit=20", { signal }),
  showBySlug: (slug: string, signal?: AbortSignal) =>
    apiFetch<Show>(`/shows/by-slug/${encodeURIComponent(slug)}`, { signal }),
  seatMap: (showId: number, signal?: AbortSignal) => apiFetch<SeatMap>(`/shows/${showId}/seats`, { signal }),
};
