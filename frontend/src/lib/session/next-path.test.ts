import { describe, expect, it } from "vitest";

import { loginPath, safeNextPath } from "./next-path";

describe("safeNextPath", () => {
  it("keeps paths on this site, with their query and hash", () => {
    expect(safeNextPath("/shows/neon-monsoon")).toBe("/shows/neon-monsoon");
    expect(safeNextPath("/bookings?x=1#top")).toBe("/bookings?x=1#top");
  });

  it("refuses anything that leaves the site", () => {
    for (const raw of [
      "https://evil.example/",
      "//evil.example",
      "/\\evil.example",
      "\\\\evil.example",
      "javascript:alert(1)",
      "evil.example",
      "",
    ]) {
      expect(safeNextPath(raw)).toBe("/");
    }
    expect(safeNextPath(null, "/bookings")).toBe("/bookings");
  });

  it("refuses tab and newline tricks that browsers strip", () => {
    expect(safeNextPath("/\t/evil.example")).toBe("/");
    expect(safeNextPath("/\n/evil.example")).toBe("/");
  });

  it("never sends someone back to a sign-in page", () => {
    expect(safeNextPath("/login")).toBe("/");
    expect(safeNextPath("/register?next=/bookings")).toBe("/");
  });
});

describe("loginPath", () => {
  it("carries the return path, encoded", () => {
    expect(loginPath("/shows/a?b=1")).toBe("/login?next=%2Fshows%2Fa%3Fb%3D1");
    expect(loginPath("/")).toBe("/login");
    expect(loginPath("//evil.example")).toBe("/login");
  });
});
