import { encode } from "uqr";
import { describe, expect, it } from "vitest";

import { qrPath } from "./qr";

const payload = "SL1.42.3.117.c2lnbmF0dXJlLW9mLXRoZS10aWNrZXQ";

describe("qrPath", () => {
  it("draws every dark module once, as runs along each row", () => {
    const { size, d } = qrPath(payload);
    const { data } = encode(payload, { ecc: "M", border: 4 });
    expect(size).toBe(data.length);
    const dark = data.flat().filter(Boolean).length;
    const covered = [...d.matchAll(/h(\d+)v1/g)].reduce((sum, m) => sum + Number(m[1]), 0);
    expect(covered).toBe(dark);
  });

  it("keeps the quiet zone and starts the finder pattern inside it", () => {
    const { d } = qrPath(payload);
    // The top-left finder pattern's first row: seven dark modules at (4, 4).
    expect(d.startsWith("M4 4h7v1h-7z")).toBe(true);
  });
});
