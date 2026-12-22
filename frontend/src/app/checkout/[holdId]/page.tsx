import type { Metadata } from "next";
import { Suspense } from "react";

import { CheckoutExperience, CheckoutSkeleton } from "@/components/checkout/checkout-experience";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";

export const metadata: Metadata = { title: "Checkout", robots: { index: false } };

export default function CheckoutPage({ params }: PageProps<"/checkout/[holdId]">) {
  return (
    <>
      <SiteHeader />
      <main id="main">
        <Suspense fallback={<CheckoutSkeleton />}>
          {params.then(({ holdId }) => (
            <CheckoutExperience holdId={Number(holdId)} />
          ))}
        </Suspense>
      </main>
      <SiteFooter />
    </>
  );
}
