import { expect, test } from "@playwright/test";

import { newBuyer, signIn } from "./support";

test.describe("/admin", () => {
  test("sends a signed-in non-admin home, with no Admin link to follow", async ({ page, context, baseURL }) => {
    await signIn(context, await newBuyer(), baseURL!);
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Primary" });
    await expect(nav.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Admin", exact: true })).toHaveCount(0);

    await page.goto("/admin");
    await expect(page).toHaveURL(`${baseURL}/`);
    await expect(page.getByRole("heading", { name: "Box office." })).toHaveCount(0);
  });

  test("still sends a non-admin home when they forge the admin hint cookie", async ({ page, context, baseURL }) => {
    await signIn(context, await newBuyer(), baseURL!);
    await context.addCookies([{ name: "seatlock_session", value: "admin", url: baseURL! }]);
    // Notes, on every page this context opens, whether the console heading
    // was ever in the document, even for a moment before a redirect.
    await context.addInitScript(() => {
      const flags = window as Window & { consoleShown?: boolean };
      new MutationObserver(() => {
        if ([...document.querySelectorAll("h1")].some((h) => h.textContent?.includes("Box office."))) flags.consoleShown = true;
      }).observe(document, { subtree: true, childList: true });
    });

    // The proxy trusts the hint and lets the request through; the page reads
    // the role from the token, which says user.
    await page.goto("/admin");
    await expect(page).toHaveURL(`${baseURL}/`);
    expect(await page.evaluate(() => (window as Window & { consoleShown?: boolean }).consoleShown === true)).toBe(false);
    // Refreshing the session also put the hint back to the token's role.
    await expect
      .poll(async () => (await context.cookies()).find((cookie) => cookie.name === "seatlock_session")?.value)
      .toBe("user");
  });

  test("asks a signed-out visitor to sign in first", async ({ page, baseURL }) => {
    await page.goto("/admin");
    await expect(page).toHaveURL(`${baseURL}/login?next=%2Fadmin`);
  });
});
