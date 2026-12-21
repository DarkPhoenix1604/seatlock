import { Suspense } from "react";

import { ShowExperience } from "@/components/show/show-experience";
import { ShowSkeleton } from "@/components/show/show-states";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";

export default function ShowPage({ params }: PageProps<"/shows/[slug]">) {
  return (
    <>
      <SiteHeader />
      <main id="main">
        {/* The slug is request-time data: the shell is prerendered, the show streams in. */}
        <Suspense fallback={<ShowSkeleton />}>{params.then(({ slug }) => <ShowExperience slug={slug} />)}</Suspense>
      </main>
      <SiteFooter />
    </>
  );
}
