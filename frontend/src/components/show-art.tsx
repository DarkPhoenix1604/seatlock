import { cn } from "@/lib/cn";
import { hashString, seededRandom } from "@/lib/hash";

export type ArtRow = { count: number };

const WIDTH = 480;
const HEIGHT = 300;
const MAX_ROWS = 12;
const MAX_SEATS = 34;
const ROW_GAP = 1.08;

type ArtSeat = { x: number; y: number; size: number; kind: "open" | "taken" | "pick" };

/**
 * Generated cover art for a show, derived from its own seat map.
 *
 * The real rows and seat counts (downsampled for big halls) are drawn in
 * perspective, as if seen from the back of the house looking at the stage:
 * rows near the stage are small and the rear rows grow until they bleed off
 * the frame. The seed (the show slug) fixes the curvature, the vanishing
 * scale, which seats read as taken and one run of accent seats standing in
 * for "a pick", so the art is identical on every render and different for
 * every show. Only theme tokens are used, so it re-colours with the theme.
 */
export function ShowArt({
  seed,
  rows,
  occupancy = 0.35,
  className,
  title,
}: {
  seed: string;
  rows: ArtRow[];
  /** Fraction of seats drawn as taken, usually 1 - seats_available/seats_total. */
  occupancy?: number;
  className?: string;
  /** Accessible name; omit when the art is decorative next to a visible title. */
  title?: string;
}) {
  const hash = hashString(seed);
  const random = seededRandom(hash);
  const id = `art-${hash.toString(36)}`;
  const seats = layout(rows, occupancy, random);

  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="xMidYMid slice"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      className={cn("block h-full w-full", className)}
    >
      <defs>
        {/* Light falling from the stage: a tonal wash, not a coloured glow. */}
        <linearGradient id={`${id}-wash`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" className="[stop-color:var(--fg)]" stopOpacity="0.09" />
          <stop offset="55%" className="[stop-color:var(--fg)]" stopOpacity="0" />
        </linearGradient>
        <filter id={`${id}-grain`} x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed={hash % 997} />
          <feColorMatrix type="saturate" values="0" />
          <feComponentTransfer>
            <feFuncA type="linear" slope="0.06" />
          </feComponentTransfer>
        </filter>
      </defs>
      <rect width={WIDTH} height={HEIGHT} className="fill-raised" />
      <rect width={WIDTH} height={HEIGHT} fill={`url(#${id}-wash)`} />
      <rect x={WIDTH * 0.34} y={26} width={WIDTH * 0.32} height={2} rx={1} className="fill-fg/45" />
      {seats.map((seat, i) => (
        <rect
          key={i}
          x={seat.x}
          y={seat.y}
          width={seat.size}
          height={seat.size}
          rx={seat.size * 0.24}
          className={
            seat.kind === "pick" ? "fill-accent" : seat.kind === "taken" ? "fill-fg/15" : "fill-none stroke-fg/35"
          }
          strokeWidth={seat.kind === "open" ? Math.max(0.75, seat.size * 0.07) : undefined}
        />
      ))}
      <rect width={WIDTH} height={HEIGHT} filter={`url(#${id}-grain)`} />
    </svg>
  );
}

function layout(rows: ArtRow[], occupancy: number, random: () => number): ArtSeat[] {
  const source = downsample(rows.length > 0 ? rows : [{ count: 16 }], MAX_ROWS);
  const counts = source.map((r) => Math.max(1, Math.min(MAX_SEATS, r.count)));

  // Seeded character: how strongly the rows bow, and how steep the perspective is.
  const bow = 0.4 + random() * 1.4;
  const nearScale = 0.42 + random() * 0.14;
  const farScale = 1.15 + random() * 0.35;
  const widest = Math.max(...counts);
  const basePitch = (WIDTH * 0.72) / widest;

  const pickRow = Math.min(counts.length - 1, Math.floor(counts.length * (0.25 + random() * 0.4)));
  const pickLength = 2 + Math.floor(random() * 3);
  const pickStart = Math.floor(random() * Math.max(1, counts[pickRow] - pickLength));

  // Natural pitch per row, then one scale factor so the rear rows run just
  // past the bottom edge whatever the hall's size: the art always fills.
  const top = 46;
  const natural = counts.map((_, rowIndex) => {
    const t = counts.length === 1 ? 1 : rowIndex / (counts.length - 1);
    return basePitch * (nearScale + (farScale - nearScale) * t * t);
  });
  const fill = (HEIGHT + 8 - top) / natural.reduce((sum, p) => sum + p * ROW_GAP, 0);

  const seats: ArtSeat[] = [];
  let y = top;
  counts.forEach((count, rowIndex) => {
    const pitch = natural[rowIndex] * fill;
    const size = pitch * 0.7;
    const startX = (WIDTH - count * pitch) / 2;
    for (let i = 0; i < count; i += 1) {
      const x = startX + i * pitch + (pitch - size) / 2;
      const fromCentre = (x + size / 2 - WIDTH / 2) / (WIDTH / 2);
      const seatY = y - fromCentre * fromCentre * pitch * bow;
      const isPick = rowIndex === pickRow && i >= pickStart && i < pickStart + pickLength;
      seats.push({ x, y: seatY, size, kind: isPick ? "pick" : random() < occupancy ? "taken" : "open" });
    }
    y += pitch * ROW_GAP;
  });
  return seats;
}

/** Keep the silhouette of a big hall without drawing hundreds of rows. */
function downsample(rows: ArtRow[], max: number): ArtRow[] {
  if (rows.length <= max) return rows;
  const step = rows.length / max;
  return Array.from({ length: max }, (_, i) => rows[Math.floor(i * step)]);
}
