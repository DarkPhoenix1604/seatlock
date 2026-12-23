"use client";

import {
  memo,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";

import { SeatDefs, SeatShape } from "@/components/seat/seat-shape";
import { SEAT_STATE_LABEL, type SeatVisualState } from "@/components/seat/seat-state";
import { cn } from "@/lib/cn";
import { formatRupees } from "@/lib/format";

import { bestAvailable } from "./best-available";
import { CELL, LABEL_COLUMN, type LayoutSeat, type SeatLayout } from "./layout";
import { NAV_KEYS, nextSeat, type NavKey } from "./navigation";
import { useZoomPan } from "./use-zoom-pan";

export type SeatMapProps = {
  layout: SeatLayout;
  stateOf: (id: number) => SeatVisualState;
  /** Can be picked or un-picked right now. */
  selectable: (id: number) => boolean;
  /** Outside the active price filter: drawn faint. */
  dimmed?: (id: number) => boolean;
  /** Without it the map is a read-only view (the admin preview): arrows still move and show each seat. */
  onToggle?: (id: number) => void;
  /** Seat id -> change counter; each increment plays the pulse once. */
  pulses?: ReadonlyMap<number, number>;
  /** Remaining fraction of the viewer's hold, for the ring on their seats. */
  holdProgress?: number;
  label: string;
  className?: string;
};

type Tip = { id: number; via: "hover" | "focus" | "touch" };

const TOUCH_TIP_MS = 2_500;

/**
 * The live seat map: an SVG grid (role="grid", one role="row" per row) with a
 * single tab stop. Arrow keys move between seats that can be acted on, Enter
 * or Space picks, + / - / 0 zoom. Hover, keyboard focus and taps show a mono
 * tooltip; changed seats pulse once. Events are delegated from the <svg>, so
 * hundreds of seats need no handlers of their own.
 */
export function SeatMap({
  layout,
  stateOf,
  selectable,
  dimmed = () => false,
  onToggle,
  pulses,
  holdProgress = 1,
  label,
  className,
}: SeatMapProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const hatchId = `hatch-${useId().replace(/:/g, "")}`;
  const hintId = useId();
  const zoom = useZoomPan(svgRef, layout.width, layout.height);
  const [focusId, setFocusId] = useState<number | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  const lastPointer = useRef("mouse");
  const tipTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const onFrame = useEffectEvent((frame: { w: number; h: number }) => {
    setBox(frame);
    // A phone opens zoomed in to seats it can tap; a read-only map has
    // nothing to tap, so it opens on the whole hall.
    if (onToggle) zoom.open(frame, layout.centreX, CELL);
  });

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const observer = new ResizeObserver(([entry]) => onFrame({ w: entry.contentRect.width, h: entry.contentRect.height }));
    observer.observe(svg);
    return () => {
      observer.disconnect();
      clearTimeout(tipTimer.current);
    };
  }, []);

  // One tab stop: the last focused seat if it can still be used, else the
  // first picked seat, else the best seat in the house.
  let rovingId: number | null = focusId !== null && selectable(focusId) ? focusId : null;
  if (rovingId === null) {
    for (const row of layout.rows) {
      const picked = row.seats.find((s) => stateOf(s.id) === "selected");
      if (picked) {
        rovingId = picked.id;
        break;
      }
    }
  }
  rovingId ??= bestAvailable(layout, 1, selectable)?.ids[0] ?? null;

  const seatIdOf = (target: EventTarget | null): number | null => {
    const el = target instanceof Element ? target.closest("[data-seat-id]") : null;
    return el ? Number(el.getAttribute("data-seat-id")) : null;
  };

  const focusSeat = (id: number) => {
    setFocusId(id);
    svgRef.current?.querySelector<SVGGElement>(`[data-seat-id="${id}"]`)?.focus({ preventScroll: true });
    const seat = layout.byId.get(id);
    if (seat) zoom.reveal({ x: seat.x, y: seat.y, size: CELL });
  };

  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      zoom.zoomIn();
      return;
    }
    if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      zoom.zoomOut();
      return;
    }
    if (event.key === "0") {
      event.preventDefault();
      zoom.fit();
      return;
    }
    const id = seatIdOf(event.target);
    if (id === null) return;
    if (NAV_KEYS.has(event.key)) {
      event.preventDefault();
      const next = nextSeat(layout, id, event.key as NavKey, selectable);
      if (next !== null) focusSeat(next);
    } else if ((event.key === "Enter" || event.key === " ") && onToggle) {
      event.preventDefault();
      if (selectable(id)) onToggle(id);
    }
  };

  const onClick = (event: MouseEvent<SVGSVGElement>) => {
    const id = seatIdOf(event.target);
    if (id === null) return;
    if (onToggle && selectable(id)) onToggle(id);
    if (lastPointer.current === "touch") {
      // No hover on touch screens: show the details of the tapped seat briefly.
      setTip({ id, via: "touch" });
      clearTimeout(tipTimer.current);
      tipTimer.current = setTimeout(() => setTip((t) => (t?.via === "touch" && t.id === id ? null : t)), TOUCH_TIP_MS);
    }
  };

  const onFocus = (event: FocusEvent<SVGSVGElement>) => {
    const id = seatIdOf(event.target);
    if (id === null) return;
    setFocusId(id);
    if ((event.target as Element).matches(":focus-visible")) setTip({ id, via: "focus" });
  };

  const onPointerOver = (event: PointerEvent<SVGSVGElement>) => {
    if (event.pointerType === "touch") return;
    const id = seatIdOf(event.target);
    setTip((t) => (id === null ? (t?.via === "hover" ? null : t) : { id, via: "hover" }));
  };

  const tipSeat = tip ? layout.byId.get(tip.id) : undefined;
  const totalSeats = layout.byId.size;
  const pickable = onToggle !== undefined;

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div
        className="relative overflow-hidden rounded-card bg-sunken ring-1 ring-inset ring-line"
        style={{ height: `min(clamp(18rem, 58vw, 40rem), ${Math.round(layout.height * 1.6)}px)` }}
      >
        <svg
          ref={svgRef}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          preserveAspectRatio="xMidYMid meet"
          role="grid"
          aria-label={label}
          aria-describedby={hintId}
          aria-rowcount={layout.rows.length}
          tabIndex={rovingId === null ? 0 : -1}
          className="block h-full w-full select-none outline-none"
          style={{ touchAction: zoom.view.k > 1 ? "none" : "pan-y" }}
          onKeyDown={onKeyDown}
          onClick={onClick}
          onFocus={onFocus}
          onBlur={() => setTip((t) => (t?.via === "focus" ? null : t))}
          onPointerDown={(event) => {
            lastPointer.current = event.pointerType;
          }}
          onPointerOver={onPointerOver}
          onPointerLeave={() => setTip((t) => (t?.via === "hover" ? null : t))}
        >
          <SeatDefs hatchId={hatchId} />
          <g
            style={{
              transform: `translate(${zoom.view.x}px, ${zoom.view.y}px) scale(${zoom.view.k})`,
              transformOrigin: "0 0",
              transition: zoom.smooth ? "transform 280ms var(--ease-out-soft)" : "none",
            }}
          >
            <g aria-hidden="true">
              <rect x={layout.stage.x} y={layout.stage.y} width={layout.stage.width} height={3} rx={1.5} className="fill-fg/50" />
              <text
                x={layout.width / 2}
                y={layout.stage.y + 20}
                textAnchor="middle"
                className="fill-muted font-mono uppercase"
                fontSize={9}
                letterSpacing="0.18em"
              >
                Stage
              </text>
              {layout.bands.map((band) => (
                <text key={`${band.tier}-${band.y}`} x={LABEL_COLUMN} y={band.y} className="fill-muted font-mono uppercase" fontSize={9} letterSpacing="0.08em">
                  {band.tier} · {formatRupees(band.pricePaise)}
                </text>
              ))}
            </g>
            {layout.rows.map((row, r) => (
              <g key={row.label} role="row" aria-rowindex={r + 1} aria-label={`Row ${row.label}`}>
                <text aria-hidden="true" x={LABEL_COLUMN - 12} y={row.y + 16} textAnchor="end" className="fill-muted font-mono" fontSize={10}>
                  {row.label}
                </text>
                <text aria-hidden="true" x={layout.width - LABEL_COLUMN + 12} y={row.y + 16} className="fill-muted font-mono" fontSize={10}>
                  {row.label}
                </text>
                {row.seats.map((seat) => {
                  const state = stateOf(seat.id);
                  const canUse = selectable(seat.id);
                  return (
                    <SeatNode
                      key={seat.id}
                      id={seat.id}
                      x={seat.x}
                      y={seat.y}
                      name={`${seat.row}${seat.number}`}
                      tier={seat.tier}
                      pricePaise={seat.pricePaise}
                      state={state}
                      selectable={canUse}
                      pickable={pickable}
                      dimmed={dimmed(seat.id)}
                      tabStop={canUse ? (seat.id === rovingId ? 0 : -1) : undefined}
                      pulse={pulses?.get(seat.id) ?? 0}
                      hatchId={hatchId}
                      // Only held seats draw the ring, so only they re-render as it drains.
                      progress={state === "held-mine" ? holdProgress : 1}
                    />
                  );
                })}
              </g>
            ))}
          </g>
        </svg>

        <div className="absolute top-3 right-3 flex gap-1.5">
          <MapButton label="Zoom in" onClick={zoom.zoomIn} disabled={!zoom.canZoomIn}>
            +
          </MapButton>
          <MapButton label="Zoom out" onClick={zoom.zoomOut} disabled={!zoom.canZoomOut}>
            −
          </MapButton>
          <MapButton label="Fit the whole map" onClick={zoom.fit} disabled={!zoom.canZoomOut} wide>
            Fit
          </MapButton>
        </div>

        {tipSeat && box ? <SeatTip seat={tipSeat} state={stateOf(tipSeat.id)} layout={layout} view={zoom.view} box={box} /> : null}
      </div>
      <p id={hintId} className="font-mono text-meta text-muted">
        {totalSeats} seats · Arrow keys move{pickable ? ", Enter picks" : ""}, + and − zoom · Pinch or ctrl-scroll to zoom,
        drag to pan
      </p>
    </div>
  );
}

type SeatNodeProps = {
  id: number;
  x: number;
  y: number;
  name: string;
  tier: string;
  pricePaise: number;
  state: SeatVisualState;
  selectable: boolean;
  pickable: boolean;
  dimmed: boolean;
  tabStop: 0 | -1 | undefined;
  pulse: number;
  hatchId: string;
  progress: number;
};

// Memoised on primitives: a live update re-renders only the seats it touched.
const SeatNode = memo(function SeatNode({
  id,
  x,
  y,
  name,
  tier,
  pricePaise,
  state,
  selectable,
  pickable,
  dimmed,
  tabStop,
  pulse,
  hatchId,
  progress,
}: SeatNodeProps) {
  const picked = state === "selected" || state === "held-mine";
  return (
    <g
      role="gridcell"
      data-seat-id={id}
      data-state={state}
      data-selectable={selectable}
      tabIndex={tabStop}
      aria-label={`${name}, ${tier}, ${formatRupees(pricePaise)}, ${SEAT_STATE_LABEL[state]}`}
      aria-selected={picked}
      aria-disabled={selectable ? undefined : true}
      transform={`translate(${x} ${y})`}
      className={cn("seat", selectable && pickable && "cursor-pointer", dimmed && "opacity-25")}
    >
      <g className="seat-lift">
        <SeatShape state={state} hatchId={hatchId} progress={progress} />
      </g>
      {pulse > 0 ? <rect key={pulse} x={2} y={2} width={20} height={20} rx={5} className="seat-pulse" /> : null}
      <rect x={-3.5} y={-3.5} width={31} height={31} rx={9} className="seat-focus" />
    </g>
  );
});

function MapButton({
  label,
  onClick,
  disabled,
  wide = false,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled: boolean;
  wide?: boolean;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "grid h-9 place-items-center rounded-full bg-raised font-mono text-small text-fg ring-1 ring-inset ring-line",
        "transition-[box-shadow,opacity] duration-200 hover:ring-line-strong disabled:opacity-40",
        wide ? "px-3 text-meta uppercase" : "w-9",
      )}
    >
      {children}
    </button>
  );
}

function SeatTip({
  seat,
  state,
  layout,
  view,
  box,
}: {
  seat: LayoutSeat;
  state: SeatVisualState;
  layout: SeatLayout;
  view: { k: number; x: number; y: number };
  box: { w: number; h: number };
}) {
  // Content units -> pixels inside the frame (the SVG letterboxes with "meet").
  const scale = Math.min(box.w / layout.width, box.h / layout.height);
  const offsetX = (box.w - layout.width * scale) / 2;
  const offsetY = (box.h - layout.height * scale) / 2;
  const left = offsetX + ((seat.x + CELL / 2) * view.k + view.x) * scale;
  const top = offsetY + (seat.y * view.k + view.y) * scale;
  const below = top < 70;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute z-10 rounded-sm bg-fg px-2.5 py-1.5 font-mono text-meta whitespace-nowrap text-bg"
      style={{
        left: Math.min(box.w - 100, Math.max(100, left)),
        top: below ? top + CELL * view.k * scale + 8 : top - 8,
        transform: below ? "translate(-50%, 0)" : "translate(-50%, -100%)",
      }}
    >
      <span className="block uppercase">
        Row {seat.row} · Seat {seat.number}
      </span>
      <span className="block">
        {seat.tier} · {formatRupees(seat.pricePaise)} · {SEAT_STATE_LABEL[state]}
      </span>
    </div>
  );
}
