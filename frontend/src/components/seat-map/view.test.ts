import { describe, expect, it } from "vitest";

import { clampView, FIT, MAX_ZOOM, openingView, revealBox, zoomAround } from "./view";

const W = 800;
const H = 400;

describe("seat map view", () => {
  it("never zooms out past fit or in past the maximum", () => {
    expect(clampView({ k: 0.5, x: 10, y: 10 }, W, H)).toEqual(FIT);
    expect(clampView({ k: 9, x: 0, y: 0 }, W, H).k).toBe(MAX_ZOOM);
  });

  it("keeps the point under the cursor fixed while zooming", () => {
    const view = zoomAround(FIT, 200, 100, 2, W, H);
    // Content point (200, 100) must still be drawn at (200, 100).
    expect(200 * view.k + view.x).toBeCloseTo(200);
    expect(100 * view.k + view.y).toBeCloseTo(100);
  });

  it("does not let panning drag the content out of the frame", () => {
    const zoomed = { k: 2, x: 0, y: 0 };
    expect(clampView({ ...zoomed, x: 300 }, W, H).x).toBe(0);
    expect(clampView({ ...zoomed, x: -5000 }, W, H).x).toBe(W * (1 - 2));
  });

  it("pans just enough to reveal an off-screen seat", () => {
    const view = { k: 2, x: 0, y: 0 };
    const moved = revealBox(view, { x: 500, y: 20, size: 24 }, W, H);
    const right = (500 + 24) * moved.k + moved.x;
    expect(right).toBeLessThanOrEqual(W - 16);
    expect(right).toBeGreaterThan(W - 17);
    expect(revealBox(view, { x: 10, y: 10, size: 24 }, W, H)).toEqual(view);
  });

  it("opens at fit when seats are already far enough apart to tap", () => {
    expect(openingView({ width: W, height: H, centreX: W / 2 }, { w: 1200, h: 600 }, 24)).toEqual(FIT);
  });

  it("opens a phone-sized frame zoomed to a tappable pitch, at the front centre", () => {
    // 335px for 800 units: seats 24 units apart would be 10px apart at fit.
    const view = openingView({ width: W, height: H, centreX: W / 2 }, { w: 335, h: 288 }, 24);
    const pxPerUnit = 335 / W;
    expect(24 * view.k * pxPerUnit).toBeCloseTo(24);
    expect(view.y).toBe(0);
    // The centre column stays in the middle of the frame.
    expect((W / 2) * view.k + view.x).toBeCloseTo(W / 2);
  });

  it("never opens past the maximum zoom", () => {
    expect(openingView({ width: W, height: H, centreX: W / 2 }, { w: 40, h: 40 }, 24).k).toBe(MAX_ZOOM);
    expect(openingView({ width: W, height: H, centreX: W / 2 }, { w: 0, h: 0 }, 24)).toEqual(FIT);
  });
});
