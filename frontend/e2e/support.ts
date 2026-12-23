import { randomBytes, randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";

/** The API of the local stack (docker compose publishes it on port 8000). */
export const API_URL = process.env.E2E_API_URL ?? "http://localhost:8000";

type Call = { method?: string; body?: unknown; token?: string; idempotencyKey?: string };

/** Calls the API directly, for setup and for checking what the server holds. */
export async function api<T>(path: string, { method = "GET", body, token, idempotencyKey }: Call = {}): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${await response.text()}`);
  return (await response.json()) as T;
}

export type Buyer = { email: string; password: string };

/** A fresh account for each test, so no two tests share holds or bookings. */
export async function newBuyer(): Promise<Buyer> {
  const buyer = { email: `e2e-${randomUUID().slice(0, 8)}@example.com`, password: randomBytes(12).toString("hex") };
  await api("/auth/register", { method: "POST", body: buyer });
  return buyer;
}

/**
 * Signs a browser context in through the app's own session route, as the
 * sign-in form does: the refresh cookie lands in the context, and each page
 * trades it for an access token when it loads.
 */
export async function signIn(context: BrowserContext, buyer: Buyer, baseURL: string): Promise<void> {
  const response = await context.request.post("/api/session/login", { data: buyer, headers: { Origin: baseURL } });
  expect(response.ok(), await response.text()).toBe(true);
}

/** A signed-in buyer in a context of their own, as a second browser would be. */
export async function buyerPage(browser: Browser, baseURL: string): Promise<Page> {
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  await signIn(context, await newBuyer(), baseURL);
  return context.newPage();
}

export type Show = { id: number; slug: string; title: string; status: string; seats_total: number; seats_available: number };
export type Seat = { id: number; row_label: string; seat_number: number; status: string; tier: string };
export type SeatRef = { id: number; name: string };

/**
 * The smallest show on sale. Its whole hall fits the map at desktop width,
 * so any seat on it can be clicked where it is drawn.
 */
export async function smallShow(): Promise<Show> {
  const { items } = await api<{ items: Show[] }>("/shows");
  const open = items
    .filter((show) => show.status === "scheduled" && show.seats_available >= 4)
    .sort((a, b) => a.seats_total - b.seats_total);
  expect(open.length, "the stack needs a seeded show on sale").toBeGreaterThan(0);
  return open[0];
}

/** Seats free right now, from the back of the house. */
export async function freeSeats(show: Show, count: number): Promise<SeatRef[]> {
  const { seats } = await api<{ seats: Seat[] }>(`/shows/${show.id}/seats`);
  const free = seats.filter((seat) => seat.status === "available").slice(-count);
  expect(free.length).toBe(count);
  return free.map((seat) => ({ id: seat.id, name: `${seat.row_label}${seat.seat_number}` }));
}

export async function seatStatus(show: Show, seatId: number): Promise<string | undefined> {
  const { seats } = await api<{ seats: Seat[] }>(`/shows/${show.id}/seats`);
  return seats.find((seat) => seat.id === seatId)?.status;
}

/** A seat on the map, by its row and number ("C12"). */
export const seatCell = (page: Page, name: string) => page.locator(`[role=gridcell][aria-label^="${name},"]`);

/** Opens a show page and waits until its live feed is connected. */
export async function openShow(page: Page, show: Show): Promise<void> {
  await page.goto(`/shows/${show.slug}`);
  await expect(page.getByText("Live", { exact: true })).toBeVisible({ timeout: 15_000 });
  await page.locator("svg[role=grid]").scrollIntoViewIfNeeded();
}

/** Picks one seat and holds it, ending with the hold on screen. */
export async function holdSeat(page: Page, show: Show, seat: SeatRef): Promise<void> {
  await openShow(page, show);
  await seatCell(page, seat.name).click();
  await page.getByRole("button", { name: "Hold 1 seat" }).click();
  await expect(seatCell(page, seat.name)).toHaveAttribute("data-state", "held-mine");
  await expect(page.getByRole("link", { name: "Continue to payment" })).toBeVisible();
}

/**
 * Waits for the page to come to rest: no requests in flight and no finite
 * animation running, so a scan or a screenshot sees what a visitor sees once
 * things settle. Looping animations (skeleton shimmer) are left alone, and
 * so are transitions: a hold's countdown ring eases between its one-second
 * ticks, so while a hold is on screen some transition is always running.
 */
export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== "running" ||
          animation instanceof CSSTransition ||
          animation.effect?.getComputedTiming().iterations === Infinity,
      ),
  );
}

/** Scrolls the whole page past the viewport, so content that fades in on view is shown. */
export async function revealAll(page: Page): Promise<void> {
  await page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += window.innerHeight / 2) {
      window.scrollTo(0, y);
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    window.scrollTo(0, 0);
  });
}

/** WCAG 2.x A and AA rules that axe reports as serious or critical. */
export async function seriousViolations(page: Page): Promise<string[]> {
  await revealAll(page);
  await settle(page);
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`);
}
