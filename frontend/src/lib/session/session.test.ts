import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ApiError } from "@/lib/api/client";

vi.mock("@/lib/wake", () => ({ whenAwake: async () => true }));

type Handler = (path: string) => Promise<Response>;

const sessionBody = (token: string, role: "user" | "admin" = "user") =>
  new Response(JSON.stringify({ access_token: token, expires_in: 900, user: { id: 7, role } }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
const problem = (status: number) =>
  new Response(JSON.stringify({ status, code: status === 401 ? "unauthorized" : "oops", title: "No" }), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });

let handler: Handler;
const calls: string[] = [];

/**
 * A fresh copy of the module per test: its state lives at module scope. The
 * error class is taken from the same fresh module graph, or `instanceof`
 * inside the session module would not recognise errors made here.
 */
async function load() {
  vi.resetModules();
  const session = await import("./session");
  const { ApiError: FreshApiError } = await import("@/lib/api/client");
  const unauthorized = () => new FreshApiError({ status: 401, code: "unauthorized", title: "Not signed in" });
  return { ...session, ApiError: FreshApiError, unauthorized };
}

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("fetch", (path: string) => {
    calls.push(path);
    return handler(path);
  });
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage: unknown = null;
      postMessage() {}
    },
  );
  vi.stubGlobal("document", { cookie: "seatlock_session=1" });
  // No Web Locks here: the per-tab single flight is what these tests pin down.
  vi.stubGlobal("navigator", {});
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("withAuth", () => {
  it("shares one refresh between concurrent calls", async () => {
    const { withAuth } = await load();
    let release: () => void = () => {};
    handler = async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return sessionBody("fresh");
    };
    const seen: string[] = [];
    const results = Promise.all(
      [1, 2, 3].map(() =>
        withAuth(async (token) => {
          seen.push(token);
          return token;
        }),
      ),
    );
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    release();
    expect(await results).toEqual(["fresh", "fresh", "fresh"]);
    expect(calls).toEqual(["/api/session/refresh"]);
    expect(seen).toEqual(["fresh", "fresh", "fresh"]);
  });

  it("refreshes once on a 401 and retries the call once", async () => {
    const { signIn, withAuth, getSession, unauthorized } = await load();
    handler = async (path) => (path === "/api/session/login" ? sessionBody("stale") : sessionBody("fresh"));
    await signIn("a@example.com", "password1");

    const tried: string[] = [];
    const result = await withAuth(async (token) => {
      tried.push(token);
      if (token === "stale") throw unauthorized();
      return "done";
    });
    expect(result).toBe("done");
    expect(tried).toEqual(["stale", "fresh"]);
    expect(calls).toEqual(["/api/session/login", "/api/session/refresh"]);
    expect(getSession().status).toBe("authenticated");
  });

  it("signs out when the refresh is refused", async () => {
    const { withAuth, getSession, isSignedOut } = await load();
    handler = async () => problem(401);
    const error = await withAuth(async () => "never").catch((e: unknown) => e);
    expect(isSignedOut(error)).toBe(true);
    expect(getSession().status).toBe("anonymous");
  });

  it("signs out when even a fresh token is refused", async () => {
    const { withAuth, getSession, isSignedOut, unauthorized } = await load();
    handler = async () => sessionBody("fresh");
    const error = await withAuth(async () => {
      throw unauthorized();
    }).catch((e: unknown) => e);
    expect(isSignedOut(error)).toBe(true);
    expect(calls).toEqual(["/api/session/refresh", "/api/session/refresh"]);
    expect(getSession().status).toBe("anonymous");
  });

  it("keeps the session when the refresh fails for another reason", async () => {
    const { withAuth, getSession, ApiError } = await load();
    handler = async () => problem(502);
    const error = await withAuth(async () => "never").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(502);
    expect(getSession().status).toBe("remembered");
  });

  it("does not adopt a token from a refresh that a sign-out overtook", async () => {
    const { withAuth, signOut, getSession, isSignedOut } = await load();
    let release: () => void = () => {};
    handler = async (path) => {
      if (path === "/api/session/logout") return new Response(null, { status: 204 });
      await new Promise<void>((resolve) => (release = resolve));
      return sessionBody("late");
    };
    const pending = withAuth(async (token) => token).catch((e: unknown) => e);
    await vi.waitFor(() => expect(calls).toContain("/api/session/refresh"));
    await signOut();
    release();
    expect(isSignedOut(await pending)).toBe(true);
    expect(getSession().status).toBe("anonymous");
  });

  it("passes other errors through untouched", async () => {
    const { signIn, withAuth, ApiError } = await load();
    handler = async () => sessionBody("token");
    await signIn("a@example.com", "password1");
    const conflict = new ApiError({ status: 409, code: "seat_conflict", title: "Taken" });
    await expect(
      withAuth(async () => {
        throw conflict;
      }),
    ).rejects.toBe(conflict);
    expect(calls).toEqual(["/api/session/login"]);
  });
});

describe("the hint cookie", () => {
  it("remembers an admin session before any token is fetched", async () => {
    vi.stubGlobal("document", { cookie: "theme=dark; seatlock_session=admin" });
    const { getSession, sessionRole } = await load();
    expect(getSession()).toEqual({ status: "remembered", user: null, roleHint: "admin" });
    expect(sessionRole(getSession())).toBe("admin");
    expect(calls).toEqual([]);
  });

  it("reads a hint from before roles were hinted as a plain user", async () => {
    const { getSession, sessionRole } = await load();
    expect(sessionRole(getSession())).toBe("user");
  });

  it("means signed out when it is missing", async () => {
    vi.stubGlobal("document", { cookie: "theme=dark" });
    const { getSession, sessionRole } = await load();
    expect(getSession().status).toBe("anonymous");
    expect(sessionRole(getSession())).toBeNull();
  });

  it("gives way to the role in the token", async () => {
    vi.stubGlobal("document", { cookie: "seatlock_session=admin" });
    const { ensureUser, getSession, sessionRole } = await load();
    handler = async () => sessionBody("fresh", "user");
    await ensureUser();
    expect(sessionRole(getSession())).toBe("user");
  });
});

describe("ensureUser", () => {
  it("fetches a token once and returns its user", async () => {
    const { ensureUser } = await load();
    handler = async () => sessionBody("fresh", "admin");
    expect(await ensureUser()).toEqual({ id: 7, role: "admin" });
    expect(await ensureUser()).toEqual({ id: 7, role: "admin" });
    expect(calls).toEqual(["/api/session/refresh"]);
  });

  it("returns null when the refresh is refused", async () => {
    const { ensureUser, getSession } = await load();
    handler = async () => problem(401);
    expect(await ensureUser()).toBeNull();
    expect(getSession().status).toBe("anonymous");
  });
});

describe("renewSession", () => {
  it("swaps a token that still says admin for the role the database holds", async () => {
    const { ensureUser, getSession, renewSession, sessionRole } = await load();
    handler = async () => sessionBody("first", "admin");
    await ensureUser();
    handler = async () => sessionBody("second", "user");
    await renewSession();
    expect(sessionRole(getSession())).toBe("user");
    expect(calls).toEqual(["/api/session/refresh", "/api/session/refresh"]);
  });
});
