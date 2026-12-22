import type { Metadata } from "next";

import { BookingHistory } from "@/components/bookings/booking-history";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";

export const metadata: Metadata = { title: "Bookings", robots: { index: false } };

export default function BookingsPage() {
  return (
    <>
      <SiteHeader />
      <main id="main">
        <BookingHistory />
      </main>
      <SiteFooter />
    </>
  );
}
