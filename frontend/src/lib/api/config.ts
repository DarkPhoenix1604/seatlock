/*
 * API origins. NEXT_PUBLIC_* values are inlined at build time, so each must
 * be read with its literal name. The WebSocket origin defaults to the API
 * origin with ws(s):// so a single variable is enough locally.
 */
export const API_BASE_URL = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8000").replace(/\/+$/, "");

export const WS_BASE_URL = (process.env.NEXT_PUBLIC_WS_BASE_URL ?? API_BASE_URL.replace(/^http/, "ws")).replace(
  /\/+$/,
  "",
);

/** Publishable (pk_test_...) only; unset means the Payment Element is not offered. */
export const STRIPE_PUBLISHABLE_KEY = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || null;
