import { expect, test, type Page, type Route } from "@playwright/test";

import { buyerPage, freeSeats, openShow, seatCell, seatStatus, smallShow } from "./support";

const HOLDS = /\/shows\/\d+\/holds$/;

/** Records on the page whether the seat ever showed as lost (the red shake). */
async function watchForLost(page: Page, name: string): Promise<void> {
  await page.evaluate((label) => {
    const flags = window as Window & { sawLost?: boolean };
    flags.sawLost = false;
    const grid = document.querySelector("svg[role=grid]");
    if (!grid) throw new Error("no seat map on the page");
    new MutationObserver(() => {
      const cell = grid.querySelector(`[role=gridcell][aria-label^="${label},"]`);
      if (cell?.getAttribute("data-state") === "lost") flags.sawLost = true;
    }).observe(grid, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-state"] });
  }, name);
}

const sawLost = (page: Page) => page.evaluate(() => (window as Window & { sawLost?: boolean }).sawLost === true);
const holding = (page: Page) => page.getByRole("link", { name: "Continue to payment" }).isVisible();

/**
 * Holds back each page's hold request until every page has sent one, then
 * lets them all go together, so the API really does get them at once.
 * Without this, the first hold can reach the other page over the live feed
 * before its own press lands (the second test covers that path).
 */
async function releaseTogether(pages: Page[]): Promise<number[]> {
  const waiting: Route[] = [];
  const statuses: number[] = [];
  let allIn: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => (allIn = resolve));
  for (const page of pages) {
    page.on("response", (response) => {
      if (HOLDS.test(response.url()) && response.request().method() === "POST") statuses.push(response.status());
    });
    await page.route(HOLDS, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      waiting.push(route);
      if (waiting.length === pages.length) allIn();
      await ready;
      await route.continue();
    });
  }
  return statuses;
}

test("two buyers press Hold on one seat at once: one holds it, the other sees it lost, then taken", async ({
  browser,
  baseURL,
}) => {
  const show = await smallShow();
  const [seat] = await freeSeats(show, 1);
  const pages = await Promise.all([buyerPage(browser, baseURL!), buyerPage(browser, baseURL!)]);

  for (const page of pages) {
    await openShow(page, show);
    await seatCell(page, seat.name).click();
    await expect(seatCell(page, seat.name)).toHaveAttribute("data-state", "selected");
    await watchForLost(page, seat.name);
  }
  const statuses = await releaseTogether(pages);
  await Promise.all(pages.map((page) => page.getByRole("button", { name: "Hold 1 seat" }).click()));

  // The API took both and let exactly one through.
  await expect.poll(() => [...statuses].sort()).toEqual([201, 409]);
  await expect.poll(async () => (await Promise.all(pages.map(holding))).filter(Boolean).length).toBe(1);
  const [winner, loser] = (await holding(pages[0])) ? pages : [pages[1], pages[0]];

  await expect(seatCell(winner, seat.name)).toHaveAttribute("data-state", "held-mine");
  await expect(winner.getByRole("timer")).toBeVisible();

  // The loser's seat shakes red, the note says it went, and then it shows
  // as someone else's hold, all without a reload.
  await expect.poll(() => sawLost(loser)).toBe(true);
  await expect(loser.getByRole("alert").filter({ hasText: `Seat ${seat.name} was just taken.` })).toBeVisible();
  await expect(seatCell(loser, seat.name)).toHaveAttribute("data-state", "held-other");
  expect(await holding(loser)).toBe(false);

  // The server agrees: the seat is held, once.
  expect(await seatStatus(show, seat.id)).toBe("held");

  for (const page of pages) await page.context().close();
});

test("a seat picked in one browser and held in another flips live: shake, notice, then taken", async ({
  browser,
  baseURL,
}) => {
  const show = await smallShow();
  const [seat] = await freeSeats(show, 1);
  const [holder, watcher] = await Promise.all([buyerPage(browser, baseURL!), buyerPage(browser, baseURL!)]);
  await openShow(watcher, show);
  await seatCell(watcher, seat.name).click();
  await expect(seatCell(watcher, seat.name)).toHaveAttribute("data-state", "selected");
  await watchForLost(watcher, seat.name);

  await openShow(holder, show);
  await seatCell(holder, seat.name).click();
  await holder.getByRole("button", { name: "Hold 1 seat" }).click();
  await expect(seatCell(holder, seat.name)).toHaveAttribute("data-state", "held-mine");

  // Pushed over the WebSocket: the watcher never reloads or presses anything.
  await expect.poll(() => sawLost(watcher), { timeout: 5_000 }).toBe(true);
  await expect(watcher.getByText(`Seat ${seat.name} was just taken`)).toBeVisible();
  await expect(seatCell(watcher, seat.name)).toHaveAttribute("data-state", "held-other");
  await expect(watcher.getByRole("button", { name: "Hold 1 seat" })).toHaveCount(0);

  for (const page of [holder, watcher]) await page.context().close();
});
