import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { SeatGlyph } from "@/components/seat/seat-glyph";
import { SeatLegend } from "@/components/seat/seat-legend";
import { SEAT_STATE_LABEL, type SeatVisualState } from "@/components/seat/seat-state";
import { ShowArt } from "@/components/show-art";
import { Arrow } from "@/components/ui/arrow";
import { Button, ButtonArrow } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Heading } from "@/components/ui/heading";
import { Skeleton } from "@/components/ui/skeleton";
import { SpecList } from "@/components/ui/spec-list";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import type { Theme } from "@/lib/theme";
import { formatRupees, formatShowDate, formatShowTime } from "@/lib/format";

import { SeatDemo } from "./_components/seat-demo";
import { ToastDemo } from "./_components/toast-demo";

export const metadata: Metadata = { title: "Styleguide" };

const SAMPLE_STARTS_AT = "2027-02-13T14:00:00Z";

const SURFACES = [
  { token: "bg", role: "Page", className: "bg-bg" },
  { token: "raised", role: "Cards, bars", className: "bg-raised" },
  { token: "sunken", role: "Wells, inputs", className: "bg-sunken" },
  { token: "fg", role: "Text, ink", className: "bg-fg" },
  { token: "muted", role: "Labels, secondary text", className: "bg-muted" },
  { token: "subtle", role: "Rules, decoration", className: "bg-subtle" },
  { token: "line", role: "Hairline", className: "bg-line" },
  { token: "line-strong", role: "Hairline, hover", className: "bg-line-strong" },
  { token: "accent", role: "Primary action, your seats", className: "bg-accent" },
  { token: "accent-ink", role: "Text on accent", className: "bg-accent-ink" },
] as const;

const SEAT_TOKENS = [
  { token: "seat-available", role: "Outline of an open seat", className: "bg-seat-available" },
  { token: "seat-held-other", role: "Someone else's hold", className: "bg-seat-held-other" },
  { token: "seat-booked", role: "Sold", className: "bg-seat-booked" },
  { token: "seat-lost", role: "Lost a race (409)", className: "bg-seat-lost" },
] as const;

const SEAT_STATES: { state: SeatVisualState; note: string }[] = [
  { state: "available", note: "Outline. Lifts 2px on hover." },
  { state: "selected", note: "Solid accent, springs in." },
  { state: "held-mine", note: "Accent with a ring that drains to expiry." },
  { state: "held-other", note: "Amber diagonal hatch." },
  { state: "booked", note: "Solid low-contrast ink. Not focusable." },
  { state: "lost", note: "Red outline and a shake, then settles." },
];

const ART_ROWS = [14, 16, 18, 18, 20, 20, 22, 22, 24, 24, 24, 26].map((count) => ({ count }));

/* Three differently shaped halls, to show the art varies with the seat map. */
const ART_SAMPLES = [
  { seed: "kabir-cafe-live-blr", label: "16 rows · 404 seats", rows: [18, 20, 22, 22, 24, 24, 26, 26, 28, 28, 30, 30, 30, 32, 32, 34] },
  { seed: "tabla-at-dusk-chennai", label: "10 rows · 240 seats", rows: [20, 22, 24, 24, 24, 24, 26, 26, 24, 26] },
  { seed: "the-small-room-pune", label: "5 rows · 80 seats", rows: [14, 16, 16, 16, 18] },
].map((sample) => ({ ...sample, rows: sample.rows.map((count) => ({ count })) }));

export default function StyleguidePage() {
  return (
    <main className="min-h-dvh">
      <header className="page-grid gap-y-8 pt-10 pb-20 md:pt-14 md:pb-28">
        <div className="col-span-12 flex items-center justify-between">
          <Link href="/" className="font-mono text-meta uppercase text-muted hover:text-fg">
            SeatLock
          </Link>
          <ThemeToggle />
        </div>
        <Eyebrow className="col-span-12 mt-12 md:mt-20">Design system</Eyebrow>
        <Heading level="display" as="h1" className="col-span-12">
          Every token,
          <br />
          both themes.
        </Heading>
        <p className="measure col-span-12 text-lead text-muted md:col-span-7">
          Two typefaces, one accent, four seat colours. Everything below is rendered from the same CSS variables the
          product uses, once forced dark and once forced light.
        </p>
      </header>

      <ThemePanel theme="dark" />
      <ThemePanel theme="light" />
    </main>
  );
}

function ThemePanel({ theme }: { theme: Theme }) {
  return (
    <div data-theme={theme} data-testid={`panel-${theme}`} className="border-t border-line py-20 md:py-28">
      <div className="page-grid gap-y-24 md:gap-y-32">
        <div className="col-span-12 flex items-baseline justify-between">
          <Eyebrow as="h2">{theme === "dark" ? "Dark theme" : "Light theme"}</Eyebrow>
          <span className="font-mono text-meta uppercase text-muted">data-theme=&quot;{theme}&quot;</span>
        </div>

        <Section index={1} eyebrow="Colour" title="Warm ink, one accent.">
          <SwatchGrid items={SURFACES} />
          <p className="mt-10 mb-4 font-mono text-meta uppercase text-muted">Seat states only</p>
          <SwatchGrid items={SEAT_TOKENS} />
        </Section>

        <Section index={2} eyebrow="Type" title="Type does the heavy lifting.">
          <div className="flex flex-col gap-12">
            <Specimen label="Display · Geist 600 · clamp(4rem, 12vw, 11rem) · −0.045em · 0.92">
              <p className="text-display font-semibold text-balance">
                Seats,
                <br />
                sold once.
              </p>
            </Specimen>
            <Specimen label="Headline · clamp(2.75rem, 6.4vw, 5.75rem) · −0.035em">
              <p className="text-headline font-semibold">Pick your seat.</p>
            </Specimen>
            <Specimen label="Title · clamp(1.75rem, 2.6vw, 2.5rem)">
              <p className="text-title font-medium">Held for you.</p>
            </Specimen>
            <Specimen label="Lead · 19–21px · 1.55">
              <p className="measure text-lead">
                Every seat is locked in the database before it is shown as yours, so two people can never pay for the
                same chair.
              </p>
            </Specimen>
            <Specimen label="Body · 18px · 1.6 · max 65ch">
              <p className="measure text-body">
                Holds last five minutes. If payment arrives after a hold has lapsed and the seat has gone to someone
                else, the charge is refunded automatically and the order says so plainly.
              </p>
            </Specimen>
            <Specimen label="Mono · Geist Mono · tabular numerals">
              <div className="flex flex-wrap items-baseline gap-x-10 gap-y-3 font-mono">
                <span className="text-title">04:59</span>
                <span className="text-title">{formatRupees(149900)}</span>
                <span className="text-body text-muted">SL1·7F3A·C07</span>
              </div>
            </Specimen>
            <Specimen label="Eyebrows">
              <div className="flex flex-col gap-3">
                <Eyebrow>Now selling</Eyebrow>
                <Eyebrow index={2}>How it stays correct</Eyebrow>
              </div>
            </Specimen>
          </div>
        </Section>

        <Section index={3} eyebrow="Buttons" title="Pills, not boxes.">
          <div className="flex flex-col gap-8">
            <Row label="Primary">
              <Button size="lg" arrow>
                Hold 2 seats
              </Button>
              <Button arrow>Pay {formatRupees(299800)}</Button>
              <Button size="sm">Swap</Button>
            </Row>
            <Row label="Secondary">
              <Button size="lg" variant="secondary">
                Best available
              </Button>
              <Button variant="secondary" arrow>
                See all shows
              </Button>
              <Button size="sm" variant="secondary">
                Release
              </Button>
            </Row>
            <Row label="Link">
              <Button variant="link" arrow>
                Read how it works
              </Button>
              <Button variant="link">Booking history</Button>
            </Row>
            <Row label="States">
              <Button disabled>Disabled</Button>
              <Button pending pendingLabel="Holding seats…">
                Hold 2 seats
              </Button>
              <Button asChild variant="secondary">
                <Link href="/styleguide">
                  As a link
                  <ButtonArrow />
                </Link>
              </Button>
            </Row>
          </div>
        </Section>

        <Section index={4} eyebrow="Cards" title="Hairlines, never shadows.">
          <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
            <Card interactive className="group overflow-hidden">
              <div className="aspect-[16/9] overflow-hidden rounded-t-card">
                <ShowArt seed={`sample-${theme}`} rows={ART_ROWS} occupancy={0.42} />
              </div>
              <div className="flex flex-col gap-6 p-6 md:p-8">
                <div className="flex items-baseline gap-4">
                  <span className="font-mono text-meta text-muted">01</span>
                  <h3 className="text-title font-medium">The Lunchbox Quartet</h3>
                </div>
                <SpecList
                  layout="inline"
                  specs={[
                    { label: "Venue", value: "NCPA Tata Theatre, Mumbai", wide: true },
                    { label: "Date", value: formatShowDate(SAMPLE_STARTS_AT), mono: true },
                    { label: "Time", value: formatShowTime(SAMPLE_STARTS_AT), mono: true },
                    { label: "From", value: formatRupees(149900), mono: true },
                    { label: "Seats left", value: "212", mono: true },
                  ]}
                />
                <span className="inline-flex items-center gap-2 text-small font-medium">
                  Pick seats
                  <Arrow className="transition-transform duration-200 group-hover:translate-x-[3px]" />
                </span>
              </div>
            </Card>
            <div className="flex flex-col gap-6">
              <Card className="p-6 md:p-8">
                <Eyebrow>Static card</Eyebrow>
                <p className="mt-4 text-body">Raised surface, 8px radius, 1px inset hairline at 10%.</p>
              </Card>
              <Card interactive tabIndex={0} className="p-6 outline-none md:p-8">
                <Eyebrow>Interactive card</Eyebrow>
                <p className="mt-4 text-body">Hover or focus: the hairline brightens. Nothing moves.</p>
              </Card>
            </div>
          </div>
          <p className="mt-12 mb-4 font-mono text-meta uppercase text-muted">Generated art · one per seat map</p>
          <ul className="grid gap-4 sm:grid-cols-3">
            {ART_SAMPLES.map((sample) => (
              <li key={sample.seed} className="flex flex-col gap-2">
                <div className="relative aspect-[4/3] overflow-hidden rounded-card after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-inset after:ring-line">
                  <ShowArt seed={sample.seed} rows={sample.rows} occupancy={0.3} />
                </div>
                <span className="font-mono text-meta text-muted">{sample.label}</span>
              </li>
            ))}
          </ul>
        </Section>

        <Section index={5} eyebrow="Spec rows" title="Facts, aligned.">
          <div className="grid gap-12 lg:grid-cols-2">
            <div>
              <p className="mb-4 font-mono text-meta uppercase text-muted">Rows · hold summary</p>
              <SpecList
                specs={[
                  { label: "Seats", value: "C7, C8", mono: true },
                  { label: "Tier", value: "Gold" },
                  { label: "Hold ends", value: "04:12", mono: true },
                  { label: "Total", value: formatRupees(299800), mono: true, emphasis: true },
                ]}
              />
            </div>
            <div>
              <p className="mb-4 font-mono text-meta uppercase text-muted">Rows · receipt</p>
              <SpecList
                specs={[
                  { label: "Order", value: "7f3a·91c2", mono: true },
                  { label: "Status", value: "Paid" },
                  { label: "Paid at", value: "13 Feb · 6:58 pm IST", mono: true },
                  { label: "Amount", value: formatRupees(299800), mono: true, emphasis: true },
                ]}
              />
            </div>
          </div>
        </Section>

        <Section index={6} eyebrow="Seats" title="Colour and shape, both.">
          <ul className="grid grid-cols-2 gap-px overflow-hidden rounded-card bg-line p-px sm:grid-cols-3">
            {SEAT_STATES.map(({ state, note }) => (
              <li key={state} className="flex flex-col gap-4 bg-bg p-5 md:p-6">
                <SeatGlyph state={state} progress={0.62} className="size-12" />
                <div>
                  <p className="font-mono text-meta uppercase text-fg">{SEAT_STATE_LABEL[state]}</p>
                  <p className="mt-1 text-small text-muted">{note}</p>
                </div>
              </li>
            ))}
          </ul>
          <div className="mt-10">
            <p className="mb-4 font-mono text-meta uppercase text-muted">Legend · same tokens</p>
            <SeatLegend />
          </div>
          <div className="mt-12">
            <p className="mb-4 font-mono text-meta uppercase text-muted">Try it · pick, hold, lose a race</p>
            <SeatDemo />
          </div>
        </Section>

        <Section index={7} eyebrow="States" title="Nothing ships without these.">
          {/* An explicit column (minmax(0, 1fr)) lets the fixed-width skeleton bars shrink on a 320px phone. */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <div className="flex flex-col gap-4">
              <p className="font-mono text-meta uppercase text-muted">Loading · shaped like the card</p>
              <Card className="overflow-hidden">
                <Skeleton className="aspect-[16/9] rounded-none" />
                <div className="flex flex-col gap-4 p-6">
                  <Skeleton className="h-7 w-3/4" />
                  <div className="flex gap-6">
                    <Skeleton className="h-10 w-24" />
                    <Skeleton className="h-10 w-20" />
                    <Skeleton className="h-10 w-16" />
                  </div>
                </div>
              </Card>
            </div>
            <div className="flex flex-col gap-4">
              <p className="font-mono text-meta uppercase text-muted">Empty</p>
              <Card className="flex grow flex-col justify-between gap-8 p-6 md:p-8">
                <div>
                  <p className="text-title font-medium">No tickets yet.</p>
                  <p className="mt-3 text-small text-muted">
                    Seats you buy show up here with their QR codes, ready at the door.
                  </p>
                </div>
                <Button variant="secondary" size="sm" arrow className="self-start">
                  Browse shows
                </Button>
              </Card>
            </div>
            <div className="flex flex-col gap-4">
              <p className="font-mono text-meta uppercase text-muted">Error</p>
              <Card className="flex grow flex-col justify-between gap-8 p-6 md:p-8">
                <div>
                  <p className="font-mono text-meta uppercase text-muted">Error · 503</p>
                  <p className="mt-3 text-title font-medium">The box office is unreachable.</p>
                  <p className="mt-3 text-small text-muted">Your seats are safe. Try again in a moment.</p>
                </div>
                <Button variant="secondary" size="sm" className="self-start">
                  Try again
                </Button>
              </Card>
            </div>
          </div>
          <div className="mt-10">
            <p className="mb-4 font-mono text-meta uppercase text-muted">Toasts</p>
            <ToastDemo />
          </div>
        </Section>

        <Section index={8} eyebrow="Editorial list" title="One idea per line.">
          <ol className="border-t border-line">
            {[
              ["Row locks", "A hold takes SELECT … FOR UPDATE on every seat it wants, inside one transaction."],
              ["Ordered locking", "Seats are always locked in ascending id order, so two buyers can never deadlock."],
              ["Partial unique indexes", "The database itself refuses a second valid ticket for the same seat."],
            ].map(([title, body], i) => (
              <li key={title} className="grid grid-cols-[3rem_1fr] gap-4 border-b border-line py-6 md:grid-cols-[4rem_1fr_2fr]">
                <span className="font-mono text-meta text-muted">{String(i + 1).padStart(2, "0")}</span>
                <p className="text-title font-medium">{title}.</p>
                <p className="col-start-2 text-body text-muted md:col-start-3">{body}</p>
              </li>
            ))}
          </ol>
        </Section>
      </div>
    </div>
  );
}

function Section({
  index,
  eyebrow,
  title,
  children,
}: {
  index: number;
  eyebrow: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="col-span-12 grid grid-cols-12 gap-x-[inherit] gap-y-10">
      <div className="col-span-12 flex flex-col gap-4 lg:col-span-4">
        <Eyebrow index={index}>{eyebrow}</Eyebrow>
        <Heading level="title" as="h3">
          {title}
        </Heading>
      </div>
      <div className="col-span-12 min-w-0 lg:col-span-8">{children}</div>
    </section>
  );
}

function SwatchGrid({ items }: { items: readonly { token: string; role: string; className: string }[] }) {
  return (
    <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-5">
      {items.map((item) => (
        <li key={item.token} className="flex flex-col gap-3">
          <div className={`h-20 rounded-card ring-1 ring-inset ring-line ${item.className}`} />
          <div>
            <p className="font-mono text-meta text-fg">--{item.token}</p>
            <p className="text-small text-muted">{item.role}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Specimen({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-4 border-t border-line pt-4">
      <p className="font-mono text-meta uppercase text-muted">{label}</p>
      {children}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-4 border-t border-line pt-4">
      <p className="font-mono text-meta uppercase text-muted">{label}</p>
      <div className="flex flex-wrap items-center gap-4">{children}</div>
    </div>
  );
}
