import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { api, newBuyer, revealAll, settle, signIn, type Buyer, type Seat, type Show } from "./support";

/*
 * Design-QA captures for docs/screenshots/ (the README uses them): landing,
 * a show page with nothing picked and with a hold, checkout, the success
 * page, booking history and admin, at 375 and 1440px in both themes. Run on
 * a freshly seeded stack with `npm run screenshots`. Admin needs
 * E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD (the seed's admin); without them
 * the admin captures are skipped. FULL_PAGE_DIR, if set, also gets a
 * full-page copy of every capture for reviewing below the fold.
 */
const OUT = path.join(__dirname, "..", "..", "docs", "screenshots");
const FULL = process.env.FULL_PAGE_DIR;
const SIZES = [
  { width: 1440, height: 900 },
  { width: 375, height: 812 },
] as const;
const THEMES = ["dark", "light"] as const;

type Order = { id: number; status: string };
type Hold = { id: number };

/** `count` seats side by side near the middle of a row: the front one, or `skipRows` behind it. */
async function goodSeats(show: Show, count: number, skipRows = 0): Promise<number[]> {
  const { seats } = await api<{ seats: Seat[] }>(`/shows/${show.id}/seats`);
  const rows = [...new Set(seats.map((seat) => seat.row_label))];
  const row = rows[Math.min(skipRows, rows.length - 1)];
  const inRow = seats.filter((seat) => seat.row_label === row && seat.status === "available");
  const middle = Math.max(0, Math.floor(inRow.length / 2) - Math.floor(count / 2));
  return inRow.slice(middle, middle + count).map((seat) => seat.id);
}

/** Seats held and paid for on the fake payment path, as the checkout button does it. */
async function book(token: string, show: Show, seatIds: number[]): Promise<number> {
  const { id: holdId } = await api<Hold>(`/shows/${show.id}/holds`, {
    method: "POST",
    token,
    body: { seat_ids: seatIds },
    idempotencyKey: randomUUID(),
  });
  const order = await api<Order>("/orders", { method: "POST", token, body: { hold_id: holdId }, idempotencyKey: randomUUID() });
  await api(`/dev/orders/${order.id}/pay`, { method: "POST", token, body: { outcome: "succeeded" } });
  await expect.poll(async () => (await api<Order>(`/orders/${order.id}`, { token })).status).toBe("paid");
  return order.id;
}

async function capture(page: Page, name: string): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
  const size = page.viewportSize()!;
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  const file = `${name}-${size.width}-${theme}.png`;
  await page.screenshot({ path: path.join(OUT, file) });
  if (FULL) await page.screenshot({ path: path.join(FULL, file), fullPage: true });
}

test("design-QA screenshots", async ({ browser, baseURL }) => {
  mkdirSync(OUT, { recursive: true });
  if (FULL) mkdirSync(FULL, { recursive: true });

  // The seeded shows by size: the largest is booked, the middle one has a
  // booking and a live hold, the smallest stays untouched.
  const { items } = await api<{ items: Show[] }>("/shows");
  const shows = items.filter((show) => show.status === "scheduled").sort((a, b) => b.seats_total - a.seats_total);
  expect(shows.length).toBeGreaterThanOrEqual(3);
  const [large, middle, small] = shows;

  const buyer: Buyer = await newBuyer();
  const { access_token: token } = await api<{ access_token: string }>("/auth/login", { method: "POST", body: buyer });
  const paid = await book(token, large, await goodSeats(large, 2));
  await book(token, middle, await goodSeats(middle, 1, 3));

  const context = await browser.newContext({ baseURL });
  await signIn(context, buyer, baseURL!);
  const page = await context.newPage();

  // The live hold is placed in this tab, through "Best available", so every
  // later visit to the show page resumes it as a buyer's reload would.
  await page.goto(`/shows/${middle.slug}`);
  await expect(page.getByText("Live", { exact: true })).toBeVisible({ timeout: 15_000 });
  const count = page.getByLabel("Seats to pick");
  while (Number(await count.innerText()) < 2) await page.getByRole("button", { name: "One seat more" }).click();
  while (Number(await count.innerText()) > 2) await page.getByRole("button", { name: "One seat fewer" }).click();
  await page.getByRole("button", { name: "Pick 2 seats" }).click();
  await page.getByRole("button", { name: "Hold 2 seats" }).click();
  const toCheckout = page.getByRole("link", { name: "Continue to payment" });
  await expect(toCheckout).toBeVisible();
  const checkoutPath = (await toCheckout.getAttribute("href"))!;

  for (const size of SIZES) {
    for (const colorScheme of THEMES) {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme });

      await page.goto("/");
      await expect(page.locator('#now-selling a[href^="/shows/"]').first()).toBeVisible();
      await revealAll(page);
      // The stats strip counts up once, on first view.
      await page.waitForTimeout(1_500);
      await capture(page, "landing");

      await page.goto(`/shows/${small.slug}`);
      await expect(page.getByText("Live", { exact: true })).toBeVisible({ timeout: 15_000 });
      await capture(page, "show");

      await page.goto(`/shows/${middle.slug}`);
      await expect(page.getByRole("link", { name: "Continue to payment" })).toBeVisible({ timeout: 15_000 });
      // The map with the hold bar under it. On a desktop the title would be
      // cut through at the top edge, so the frame starts at the spec rows.
      if (size.width >= 1024) {
        await page.locator("main dl").first().evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 32));
      } else {
        await page.locator("svg[role=grid]").scrollIntoViewIfNeeded();
      }
      await capture(page, "show-hold");

      await page.goto(checkoutPath);
      await expect(page.getByRole("heading", { name: "Pay for your seats." })).toBeVisible({ timeout: 15_000 });
      await capture(page, "checkout");

      await page.goto(`/bookings/${paid}`);
      await expect(page.getByRole("heading", { name: "You’re in." })).toBeVisible({ timeout: 15_000 });
      await capture(page, "success");

      await page.goto("/bookings");
      await expect(page.getByRole("heading", { name: "Your bookings." })).toBeVisible();
      await expect(page.getByRole("listitem").filter({ hasText: large.title })).toBeVisible();
      await capture(page, "history");
    }
  }
  await context.close();

  const admin = { email: process.env.E2E_ADMIN_EMAIL, password: process.env.E2E_ADMIN_PASSWORD };
  test.skip(!admin.email || !admin.password, "set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD for the admin captures");
  const adminContext = await browser.newContext({ baseURL });
  await signIn(adminContext, admin as Buyer, baseURL!);
  const adminPage = await adminContext.newPage();
  for (const size of SIZES) {
    for (const colorScheme of THEMES) {
      await adminPage.setViewportSize(size);
      await adminPage.emulateMedia({ colorScheme });
      await adminPage.goto("/admin");
      await expect(adminPage.getByRole("heading", { name: "Every show." })).toBeVisible({ timeout: 15_000 });
      await capture(adminPage, "admin");
    }
  }
  await adminContext.close();
});
