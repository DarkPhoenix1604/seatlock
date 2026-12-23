import { apiFetch } from "./client";
import type { CreateShowBody, Hold, Order, OrderPage, PaymentsConfig, SeatMap, Show, ShowPage, Stats, User } from "./types";

export const api = {
  live: (signal?: AbortSignal) => apiFetch<{ status: "ok" }>("/health/live", { signal }),
  stats: (signal?: AbortSignal) => apiFetch<Stats>("/stats", { signal }),
  shows: (signal?: AbortSignal) => apiFetch<ShowPage>("/shows?limit=20", { signal }),
  show: (showId: number, signal?: AbortSignal) => apiFetch<Show>(`/shows/${showId}`, { signal }),
  showBySlug: (slug: string, signal?: AbortSignal) =>
    apiFetch<Show>(`/shows/by-slug/${encodeURIComponent(slug)}`, { signal }),
  seatMap: (showId: number, signal?: AbortSignal) => apiFetch<SeatMap>(`/shows/${showId}/seats`, { signal }),
  register: (email: string, password: string) =>
    apiFetch<User>("/auth/register", { method: "POST", body: { email, password } }),
  paymentsConfig: (signal?: AbortSignal) => apiFetch<PaymentsConfig>("/payments/config", { signal }),
};

/** Calls that need a signed-in user. `token` comes from the session (withAuth). */
export const authed = {
  createHold: (token: string, showId: number, seatIds: number[], idempotencyKey: string) =>
    apiFetch<Hold>(`/shows/${showId}/holds`, {
      method: "POST",
      body: { seat_ids: seatIds },
      accessToken: token,
      idempotencyKey,
    }),
  hold: (token: string, holdId: number, signal?: AbortSignal) =>
    apiFetch<Hold>(`/holds/${holdId}`, { accessToken: token, signal }),
  releaseHold: (token: string, holdId: number) =>
    apiFetch<Hold>(`/holds/${holdId}`, { method: "DELETE", accessToken: token }),
  createOrder: (token: string, holdId: number, idempotencyKey: string) =>
    apiFetch<Order>("/orders", { method: "POST", body: { hold_id: holdId }, accessToken: token, idempotencyKey }),
  order: (token: string, orderId: number, signal?: AbortSignal) =>
    apiFetch<Order>(`/orders/${orderId}`, { accessToken: token, signal }),
  orders: (token: string, cursor: string | null, signal?: AbortSignal) =>
    apiFetch<OrderPage>(`/orders?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, {
      accessToken: token,
      signal,
    }),
  simulatePayment: (token: string, orderId: number, outcome: "succeeded" | "failed") =>
    apiFetch<{ event_id: string }>(`/dev/orders/${orderId}/pay`, {
      method: "POST",
      body: { outcome },
      accessToken: token,
    }),
};

/** Admin calls. The API answers 403 unless the database says the caller is an admin. */
export const admin = {
  /** Every show, past and cancelled included, newest first. */
  shows: (token: string, cursor: string | null, signal?: AbortSignal) =>
    apiFetch<ShowPage>(`/admin/shows?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, {
      accessToken: token,
      signal,
    }),
  createShow: (token: string, body: CreateShowBody, idempotencyKey: string) =>
    apiFetch<Show>("/admin/shows", { method: "POST", body, accessToken: token, idempotencyKey }),
  /** Idempotent: cancelling a cancelled show answers with the show as it is. */
  cancelShow: (token: string, showId: number) =>
    apiFetch<Show>(`/admin/shows/${showId}/cancel`, { method: "POST", accessToken: token }),
};
