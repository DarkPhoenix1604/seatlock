import { describe, expect, it } from "vitest";

import { deviceDeadline, fractionLeft, localDeadline, secondsLeft } from "./deadline";

const hold = { created_at: "2026-12-22T10:00:00Z", expires_at: "2026-12-22T10:05:00Z" };

describe("localDeadline", () => {
  it("adds the hold's length to the send time, whatever the device clock says", () => {
    // A device clock seven minutes behind the server still gets five minutes.
    const sentAt = Date.parse("2026-12-22T09:53:00Z");
    expect(localDeadline(hold, sentAt) - sentAt).toBe(300_000);
  });

  it("is anchored to the send time, so it is never later than the server's", () => {
    const sentAt = 1_000_000;
    expect(localDeadline(hold, sentAt)).toBe(1_300_000);
  });
});

describe("deviceDeadline", () => {
  it("reads expires_at against the device clock", () => {
    expect(deviceDeadline(hold)).toBe(Date.parse("2026-12-22T10:05:00Z"));
  });
});

describe("secondsLeft and fractionLeft", () => {
  it("count down and stop at zero", () => {
    expect(secondsLeft(10_000, 4_000)).toBe(6);
    expect(secondsLeft(10_000, 12_000)).toBe(0);
    expect(fractionLeft(10_000, 10_000, 5_000)).toBe(0.5);
    expect(fractionLeft(10_000, 10_000, 11_000)).toBe(0);
    expect(fractionLeft(10_000, 10_000, -5_000)).toBe(1);
    expect(fractionLeft(10_000, 0, 0)).toBe(0);
  });
});
