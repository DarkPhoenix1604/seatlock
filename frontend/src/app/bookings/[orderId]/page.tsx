import type { Metadata } from "next";
import { Suspense } from "react";

import { OrderDetail, OrderSkeleton } from "@/components/bookings/order-detail";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";

export const metadata: Metadata = { title: "Booking", robots: { index: false } };

export default function BookingPage({ params }: PageProps<"/bookings/[orderId]">) {
  return (
    <>
      <SiteHeader />
      <main id="main">
        <Suspense fallback={<OrderSkeleton />}>
          {params.then(({ orderId }) => (
            <OrderDetail orderId={Number(orderId)} />
          ))}
        </Suspense>
      </main>
      <SiteFooter />
    </>
  );
}
