import { expect, test } from "@playwright/test";

import { freeSeats, holdSeat, newBuyer, seriousViolations, signIn, smallShow } from "./support";

// Zero serious or critical axe violations on the landing, show and checkout
// pages, in both themes.
for (const colorScheme of ["dark", "light"] as const) {
  test.describe(`axe, ${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test("landing page", async ({ page }) => {
      await page.goto("/");
      await expect(page.locator('#now-selling a[href^="/shows/"]').first()).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });

    test("show page", async ({ page }) => {
      const show = await smallShow();
      await page.goto(`/shows/${show.slug}`);
      await expect(page.getByText("Live", { exact: true })).toBeVisible({ timeout: 15_000 });
      expect(await seriousViolations(page)).toEqual([]);
    });

    test("checkout page", async ({ page, context, baseURL }) => {
      const show = await smallShow();
      const [seat] = await freeSeats(show, 1);
      await signIn(context, await newBuyer(), baseURL!);
      await holdSeat(page, show, seat);
      await page.getByRole("link", { name: "Continue to payment" }).click();
      await expect(page.getByRole("heading", { name: "Pay for your seats." })).toBeVisible({ timeout: 15_000 });
      expect(await seriousViolations(page)).toEqual([]);
    });
  });
}
