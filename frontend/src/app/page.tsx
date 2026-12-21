import { Defences } from "@/components/landing/defences";
import { FeaturedShows } from "@/components/landing/featured-shows";
import { Hero } from "@/components/landing/hero";
import { StatsStrip } from "@/components/landing/stats-strip";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";

/*
 * The page shell is static; shows and numbers load in the browser behind
 * skeletons. A sleeping free-tier API therefore never holds up the first
 * paint, and the wake banner explains the wait instead of an error.
 */
export default function Home() {
  return (
    <>
      <SiteHeader />
      <main id="main">
        <Hero />
        <StatsStrip />
        <FeaturedShows />
        <Defences />
      </main>
      <SiteFooter />
    </>
  );
}
