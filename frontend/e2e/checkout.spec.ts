import { expect, test } from "@playwright/test";

import { freeSeats, holdSeat, newBuyer, seatStatus, signIn, smallShow } from "./support";

/*
 * With no Stripe keys configured (test mode on the local stack), checkout
 * offers the fake payment path: the API's dev route moves its fake
 * PaymentIntent and settles the order through the real webhook code. Only
 * the card form and the signature check are skipped.
 */
test("a buyer holds a seat and pays for it through the fake Stripe path", async ({ page, context, baseURL }) => {
  const show = await smallShow();
  const [seat] = await freeSeats(show, 1);
  await signIn(context, await newBuyer(), baseURL!);
  await holdSeat(page, show, seat);

  await page.getByRole("link", { name: "Continue to payment" }).click();
  await expect(page).toHaveURL(/\/checkout\/\d+$/);
  await expect(page.getByRole("heading", { name: "Pay for your seats." })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("timer")).toBeVisible();

  // A decline first: the order stays open and the buyer can pay again.
  await page.getByRole("button", { name: "Try a declined card" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Declined" })).toBeVisible({ timeout: 15_000 });

  await page.getByRole("button", { name: /^Pay ₹/ }).click();
  await expect(page).toHaveURL(/\/bookings\/\d+$/, { timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "You’re in." })).toBeVisible();

  const [row, number] = [seat.name.replace(/\d+$/, ""), seat.name.replace(/^[A-Z]+/, "")];
  const ticket = page.getByLabel(new RegExp(`row ${row}, seat ${number}$`));
  await expect(ticket).toBeVisible();
  await expect(ticket.getByRole("img", { name: /^QR code for ticket/ })).toBeVisible();

  expect(await seatStatus(show, seat.id)).toBe("booked");

  await page.goto("/bookings");
  await expect(page.getByRole("heading", { name: "Your bookings." })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: show.title })).toHaveCount(1);
});
