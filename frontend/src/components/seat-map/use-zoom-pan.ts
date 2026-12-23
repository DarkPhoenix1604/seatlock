"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { clampView, FIT, MAX_ZOOM, openingView, revealBox, zoomAround, type View } from "./view";

// Movement under this is a tap or a click on a seat, not a drag.
const DRAG_THRESHOLD_PX = 6;
const BUTTON_STEP = 1.5;

/**
 * Zoom and pan for an SVG whose viewBox is the whole content.
 *
 * - Pinch (two pointers) zooms around the fingers; ctrl/cmd + wheel, which is
 *   also what trackpad pinches send, zooms around the cursor.
 * - Once zoomed in, one finger or a mouse drag pans, and a plain wheel pans.
 *   At "fit" the wheel and vertical swipes are left alone so the page scrolls.
 * - A drag never ends in a click: the seat under the pointer is not toggled.
 */
export function useZoomPan(svgRef: RefObject<SVGSVGElement | null>, width: number, height: number) {
  const [view, setView] = useState<View>(FIT);
  const [smooth, setSmooth] = useState(false);
  const viewRef = useRef<View>(FIT);

  const apply = useCallback((next: View, animate: boolean) => {
    viewRef.current = next;
    setSmooth(animate);
    setView(next);
  }, []);

  const zoomBy = useCallback(
    (factor: number) => apply(zoomAround(viewRef.current, width / 2, height / 2, factor, width, height), true),
    [apply, width, height],
  );
  const zoomIn = useCallback(() => zoomBy(BUTTON_STEP), [zoomBy]);
  const zoomOut = useCallback(() => zoomBy(1 / BUTTON_STEP), [zoomBy]);
  const fit = useCallback(() => apply(FIT, true), [apply]);

  // Once, when the frame is first measured: a phone opens zoomed in to
  // seats it can tap (see openingView). Later resizes keep the user's view.
  const opened = useRef(false);
  const open = useCallback(
    (frame: { w: number; h: number }, centreX: number, cell: number) => {
      if (opened.current) return;
      opened.current = true;
      const start = openingView({ width, height, centreX }, frame, cell);
      if (start.k > 1) apply(start, false);
    },
    [apply, width, height],
  );

  const reveal = useCallback(
    (box: { x: number; y: number; size: number }) => {
      const current = viewRef.current;
      const next = revealBox(current, box, width, height);
      if (next.x !== current.x || next.y !== current.y) apply(next, true);
    },
    [apply, width, height],
  );

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    const toLocal = (clientX: number, clientY: number) => {
      const ctm = svg.getScreenCTM();
      if (!ctm) return null;
      const point = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
      return { x: point.x, y: point.y };
    };
    const unitsPerPixel = () => {
      const ctm = svg.getScreenCTM();
      return ctm && ctm.a !== 0 ? 1 / ctm.a : 1;
    };

    const pointers = new Map<number, { x: number; y: number }>();
    let downAt: { x: number; y: number } | null = null;
    let dragging = false;
    let pinch: { distance: number; view: View; mid: { x: number; y: number } } | null = null;
    let suppressClick = false;

    const spread = () => {
      const [a, b] = [...pointers.values()];
      return { distance: Math.hypot(a.x - b.x, a.y - b.y), mid: toLocal((a.x + b.x) / 2, (a.y + b.y) / 2) };
    };

    const onDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 1) {
        downAt = { x: event.clientX, y: event.clientY };
        dragging = false;
      } else if (pointers.size === 2) {
        const { distance, mid } = spread();
        if (mid && distance > 0) pinch = { distance, view: viewRef.current, mid };
        dragging = true;
      }
    };

    const onMove = (event: PointerEvent) => {
      const previous = pointers.get(event.pointerId);
      if (!previous) return;
      const current = { x: event.clientX, y: event.clientY };
      pointers.set(event.pointerId, current);

      if (pointers.size >= 2 && pinch) {
        const { distance, mid } = spread();
        if (!mid) return;
        const k = Math.min(MAX_ZOOM, Math.max(1, pinch.view.k * (distance / pinch.distance)));
        // Keep the content point that was under the fingers under them.
        const cx = (pinch.mid.x - pinch.view.x) / pinch.view.k;
        const cy = (pinch.mid.y - pinch.view.y) / pinch.view.k;
        apply(clampView({ k, x: mid.x - cx * k, y: mid.y - cy * k }, width, height), false);
        return;
      }
      if (pointers.size !== 1 || downAt === null) return;
      if (!dragging) {
        const moved = Math.hypot(current.x - downAt.x, current.y - downAt.y);
        if (viewRef.current.k <= 1 || moved < DRAG_THRESHOLD_PX) return;
        dragging = true;
        svg.setPointerCapture(event.pointerId);
      }
      const units = unitsPerPixel();
      const v = viewRef.current;
      apply(
        clampView({ k: v.k, x: v.x + (current.x - previous.x) * units, y: v.y + (current.y - previous.y) * units }, width, height),
        false,
      );
    };

    const onEnd = (event: PointerEvent) => {
      if (!pointers.delete(event.pointerId)) return;
      if (pointers.size < 2) pinch = null;
      if (pointers.size === 0) {
        if (dragging) {
          // The click (if any) is dispatched right after pointerup, before timers run.
          suppressClick = true;
          setTimeout(() => {
            suppressClick = false;
          }, 0);
        }
        dragging = false;
        downAt = null;
      }
    };

    const onClickCapture = (event: MouseEvent) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.stopPropagation();
      event.preventDefault();
    };

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const point = toLocal(event.clientX, event.clientY);
        if (point) apply(zoomAround(viewRef.current, point.x, point.y, Math.exp(-event.deltaY * 0.01), width, height), false);
      } else if (viewRef.current.k > 1) {
        event.preventDefault();
        const units = unitsPerPixel();
        const v = viewRef.current;
        apply(clampView({ k: v.k, x: v.x - event.deltaX * units, y: v.y - event.deltaY * units }, width, height), false);
      }
    };

    svg.addEventListener("pointerdown", onDown);
    svg.addEventListener("pointermove", onMove);
    svg.addEventListener("pointerup", onEnd);
    svg.addEventListener("pointercancel", onEnd);
    svg.addEventListener("click", onClickCapture, true);
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      svg.removeEventListener("pointerdown", onDown);
      svg.removeEventListener("pointermove", onMove);
      svg.removeEventListener("pointerup", onEnd);
      svg.removeEventListener("pointercancel", onEnd);
      svg.removeEventListener("click", onClickCapture, true);
      svg.removeEventListener("wheel", onWheel);
    };
  }, [svgRef, width, height, apply]);

  // The content can change size under a view (the admin preview grows and
  // shrinks as rows are edited), so what is drawn is re-clamped to the
  // current size. The next gesture starts from it and clamps again.
  const shown = clampView(view, width, height);
  return {
    view: shown,
    smooth,
    zoomIn,
    zoomOut,
    fit,
    open,
    reveal,
    canZoomIn: shown.k < MAX_ZOOM - 1e-6,
    canZoomOut: shown.k > 1 + 1e-6,
  };
}
