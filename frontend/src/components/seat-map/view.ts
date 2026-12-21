/*
 * Zoom and pan state for the seat map, as an affine view: content point c is
 * drawn at c * k + (x, y), in SVG user units. k = 1 is "fit"; the view is
 * clamped so the content always covers the frame and never drifts away.
 */
export type View = { k: number; x: number; y: number };

export const FIT: View = { k: 1, x: 0, y: 0 };
export const MAX_ZOOM = 4;

export function clampView(view: View, width: number, height: number): View {
  const k = Math.min(MAX_ZOOM, Math.max(1, view.k));
  return {
    k,
    x: Math.min(0, Math.max(width * (1 - k), view.x)),
    y: Math.min(0, Math.max(height * (1 - k), view.y)),
  };
}

/** Zoom by `factor` keeping the content under (px, py) fixed on screen. */
export function zoomAround(view: View, px: number, py: number, factor: number, width: number, height: number): View {
  const k = Math.min(MAX_ZOOM, Math.max(1, view.k * factor));
  const ratio = k / view.k;
  return clampView({ k, x: px - (px - view.x) * ratio, y: py - (py - view.y) * ratio }, width, height);
}

/** Smallest pan that brings a box (content units) fully into the frame. */
export function revealBox(
  view: View,
  box: { x: number; y: number; size: number },
  width: number,
  height: number,
  margin = 16,
): View {
  const shift = (start: number, offset: number, extent: number) => {
    const from = start * view.k + offset;
    const to = (start + box.size) * view.k + offset;
    if (from < margin) return offset + (margin - from);
    if (to > extent - margin) return offset - (to - (extent - margin));
    return offset;
  };
  return clampView({ k: view.k, x: shift(box.x, view.x, width), y: shift(box.y, view.y, height) }, width, height);
}

/**
 * Where the map opens. Seats closer than `pitchPx` apart on screen are too
 * small to tap, so a narrow frame (a phone) opens zoomed until neighbours are
 * that far apart, framing the front rows at centre, by the stage. 24px is
 * WCAG 2.5.8's minimum: seats that far apart meet its spacing exception.
 * Frames that already show the whole map at that pitch open at fit.
 */
export function openingView(
  content: { width: number; height: number; centreX: number },
  frame: { w: number; h: number },
  cell: number,
  pitchPx = 24,
): View {
  const pxPerUnit = Math.min(frame.w / content.width, frame.h / content.height);
  if (!(pxPerUnit > 0)) return FIT;
  const k = Math.min(MAX_ZOOM, pitchPx / (cell * pxPerUnit));
  if (k <= 1) return FIT;
  return clampView({ k, x: content.width / 2 - content.centreX * k, y: 0 }, content.width, content.height);
}
