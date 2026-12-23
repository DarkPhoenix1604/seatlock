"use client";

import { useSyncExternalStore } from "react";

import { ApiError, toApiError } from "@/lib/api/client";
import type { Role } from "@/lib/api/types";
import { whenAwake } from "@/lib/wake";

import { HINT_COOKIE, roleFromHint } from "./hint";

/*
 * The page half of auth. The access token lives in this module's memory and
 * nowhere else (not storage, not React state); the refresh token is an
 * httpOnly cookie that only the /api/session handlers can read.
 *
 * Refreshing is the delicate part. The API rotates the refresh token on every
 * use and treats a replayed one as theft, revoking the session everywhere. So
 * a refresh is made only when a call needs a token, never against an API that
 * is still waking, and never twice at once: one request per tab, and a Web
 * Lock across tabs.
 */

export type SessionUser = { id: number; role: Role };

export type Session =
  /** Server render and hydration: cookies not read yet. */
  | { status: "unknown"; user: null }
  | { status: "anonymous"; user: null }
  /** The hint cookie says a session exists, and names its role; no access token fetched yet. */
  | { status: "remembered"; user: null; roleHint: Role }
  | { status: "authenticated"; user: SessionUser };

type SessionBody = { access_token: string; expires_in: number; user: SessionUser };

const HINT_PREFIX = `${HINT_COOKIE}=`;
const LOCK_NAME = "seatlock-session";
const CHANNEL_NAME = "seatlock-session";

const UNKNOWN: Session = { status: "unknown", user: null };
const ANONYMOUS: Session = { status: "anonymous", user: null };
const REMEMBERED_USER: Session = { status: "remembered", user: null, roleHint: "user" };
const REMEMBERED_ADMIN: Session = { status: "remembered", user: null, roleHint: "admin" };

let accessToken: string | null = null;
let session: Session | null = null;
let restoring: Promise<string | null> | null = null;
// Bumped by sign-in and sign-out, so a refresh that started before either
// cannot adopt a token afterwards.
let generation = 0;
const listeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;

function set(next: Session) {
  session = next;
  for (const listener of listeners) listener();
}

function fromHint(): Session {
  const hint = document.cookie.split("; ").find((cookie) => cookie.startsWith(HINT_PREFIX));
  const role = roleFromHint(hint?.slice(HINT_PREFIX.length));
  if (role === null) return ANONYMOUS;
  return role === "admin" ? REMEMBERED_ADMIN : REMEMBERED_USER;
}

export function getSession(): Session {
  session ??= fromHint();
  return session;
}

/**
 * The role to show UI for: the access token's once this tab holds one, the
 * hint cookie's until then. For showing and hiding things only; the API
 * checks the role itself on every admin call.
 */
export function sessionRole(current: Session): Role | null {
  if (current.status === "authenticated") return current.user.role;
  if (current.status === "remembered") return current.roleHint;
  return null;
}

function getServerSession(): Session {
  return UNKNOWN;
}

function openChannel(): BroadcastChannel | null {
  if (channel || typeof BroadcastChannel === "undefined") return channel;
  channel = new BroadcastChannel(CHANNEL_NAME);
  // Other tabs follow a sign-in or sign-out. Tokens are never broadcast:
  // each tab fetches its own when it needs one.
  channel.onmessage = (event: MessageEvent) => {
    if (event.data === "signed-out") {
      generation += 1;
      accessToken = null;
      set(ANONYMOUS);
    } else if (event.data === "signed-in" && accessToken === null) {
      set(fromHint());
    }
  };
  return channel;
}

export function subscribeSession(listener: () => void): () => void {
  openChannel();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSession(): Session {
  return useSyncExternalStore(subscribeSession, getSession, getServerSession);
}

async function post(path: string, body?: unknown): Promise<Response> {
  try {
    return await fetch(path, {
      method: "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new ApiError({ status: 0, code: "network_error", title: "The site could not be reached." });
  }
}

function adopt(body: SessionBody) {
  accessToken = body.access_token;
  set({ status: "authenticated", user: body.user });
}

function dropSession() {
  generation += 1;
  accessToken = null;
  set(ANONYMOUS);
}

export async function signIn(email: string, password: string): Promise<SessionUser> {
  const response = await post("/api/session/login", { email, password });
  if (!response.ok) throw await toApiError(response);
  const body = (await response.json()) as SessionBody;
  generation += 1;
  adopt(body);
  openChannel()?.postMessage("signed-in");
  return body.user;
}

export async function signOut(): Promise<void> {
  dropSession();
  try {
    await post("/api/session/logout");
  } finally {
    openChannel()?.postMessage("signed-out");
  }
}

async function withLock<T>(task: () => Promise<T>): Promise<T> {
  // The lock is held until the task settles, so a second tab waits here and
  // then sees the rotated cookie rather than replaying the old one.
  if (typeof navigator !== "undefined" && navigator.locks) return await navigator.locks.request(LOCK_NAME, task);
  return task();
}

/** Trade the refresh cookie for an access token; null means signed out. */
function restore(): Promise<string | null> {
  if (restoring) return restoring;
  const started = generation;
  restoring = (async () => {
    try {
      // A rotation cut off mid-flight (a function timeout while the API
      // boots) would leave this browser holding a revoked token.
      if (!(await whenAwake())) {
        throw new ApiError({ status: 0, code: "network_error", title: "The API could not be reached." });
      }
      return await withLock(async () => {
        const response = await post("/api/session/refresh");
        if (generation !== started) return accessToken;
        if (response.status === 401) {
          dropSession();
          return null;
        }
        if (!response.ok) throw await toApiError(response);
        const body = (await response.json()) as SessionBody;
        adopt(body);
        return body.access_token;
      });
    } finally {
      restoring = null;
    }
  })();
  return restoring;
}

/**
 * Who is signed in, fetching this tab's access token first if it has none:
 * unlike the hint's, the token's role is the one the API issued. Null when
 * signed out; throws if the API cannot be reached.
 */
export async function ensureUser(): Promise<SessionUser | null> {
  if (accessToken === null && (await restore()) === null) return null;
  const current = getSession();
  return current.status === "authenticated" ? current.user : null;
}

/**
 * Fetch a fresh token now, though this tab may hold one. For when the API
 * refuses an admin route the token allowed: the account was demoted after
 * the token was issued, and the new token, with the hint cookie set beside
 * it, carries the role the database holds now.
 */
export async function renewSession(): Promise<void> {
  await restore();
}

export function signedOutError(): ApiError {
  return new ApiError({ status: 401, code: "signed_out", title: "Sign in to continue." });
}

export function isSignedOut(error: unknown): boolean {
  return error instanceof ApiError && error.code === "signed_out";
}

/**
 * Run an API call with the access token. On a 401 (tokens last 15 minutes)
 * the session is refreshed once and the call retried once; the API checks
 * the token before doing any work, so the retry cannot double anything.
 */
export async function withAuth<T>(call: (token: string) => Promise<T>): Promise<T> {
  const first = accessToken ?? (await restore());
  if (first === null) throw signedOutError();
  try {
    return await call(first);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) throw error;
    if (accessToken === first) accessToken = null;
    const second = accessToken ?? (await restore());
    if (second === null) throw signedOutError();
    try {
      return await call(second);
    } catch (retryError) {
      // A fresh token refused too: the account is gone or was signed out.
      if (retryError instanceof ApiError && retryError.status === 401) {
        dropSession();
        throw signedOutError();
      }
      throw retryError;
    }
  }
}
