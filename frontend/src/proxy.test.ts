import { getRedirectUrl, unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { config, proxy } from "./proxy";

const visit = (path: string, hint?: string) =>
  proxy(new NextRequest(`http://localhost:3000${path}`, { headers: hint ? { cookie: `seatlock_session=${hint}` } : {} }));

describe("proxy", () => {
  it("runs on the admin pages and nowhere else", () => {
    expect(unstable_doesMiddlewareMatch({ config, url: "/admin" })).toBe(true);
    expect(unstable_doesMiddlewareMatch({ config, url: "/admin/shows" })).toBe(true);
    expect(unstable_doesMiddlewareMatch({ config, url: "/" })).toBe(false);
    expect(unstable_doesMiddlewareMatch({ config, url: "/administrator" })).toBe(false);
    expect(unstable_doesMiddlewareMatch({ config, url: "/api/session/refresh" })).toBe(false);
  });

  it("lets an admin's session through", () => {
    const response = visit("/admin", "admin");
    expect(getRedirectUrl(response)).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("sends a signed-in user home", () => {
    expect(getRedirectUrl(visit("/admin", "user"))).toBe("http://localhost:3000/");
    expect(getRedirectUrl(visit("/admin", "1"))).toBe("http://localhost:3000/");
  });

  it("sends a signed-out visitor to sign in, and back afterwards", () => {
    expect(getRedirectUrl(visit("/admin"))).toBe("http://localhost:3000/login?next=%2Fadmin");
  });
});
