import { ApiError } from "@/lib/api/client";

/*
 * A free-tier backend can take about a minute to wake. While it does, its
 * proxy times out or the connection fails; those requests are retried
 * quietly (the page keeps its skeletons) until this budget runs out, and
 * only then does an error state appear.
 */
export const WAKE_BUDGET_MS = 90_000;

const DELAYS_MS = [1_000, 2_000, 3_000, 5_000, 8_000];

export function retryDelay(attempt: number): number {
  return DELAYS_MS[Math.min(attempt, DELAYS_MS.length - 1)];
}

export function shouldRetry(error: unknown, startedAt: number, now: number): boolean {
  return error instanceof ApiError && error.isTransient && now - startedAt < WAKE_BUDGET_MS;
}

export function asApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  return new ApiError({ status: 0, code: "unexpected", title: "Something went wrong." });
}

export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}
