"use client";

import Link from "next/link";

import { FadeUp } from "@/components/motion/fade-up";
import { Arrow } from "@/components/ui/arrow";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Heading } from "@/components/ui/heading";
import { api } from "@/lib/api/endpoints";
import { formatRupees, formatShowDate } from "@/lib/format";
import { useQuery } from "@/lib/hooks/use-query";

import { FeatureCard, FeatureCardSkeleton } from "./feature-card";

const FEATURED = 3;

export function FeaturedShows() {
  const shows = useQuery("shows", (signal) => api.shows(signal));

  return (
    <section id="now-selling" className="page-grid scroll-mt-8 gap-y-10 pt-24 md:pt-32" aria-labelledby="now-selling-title">
      <div className="col-span-12 flex flex-col gap-6">
        <Eyebrow>Now selling</Eyebrow>
        <Heading id="now-selling-title" level="headline">
          Pick your seat.
        </Heading>
      </div>

      <div className="col-span-12 flex flex-col gap-6 md:gap-8" aria-busy={shows.status === "loading"}>
        {shows.status === "loading" ? (
          <>
            <FeatureCardSkeleton />
            <FeatureCardSkeleton />
          </>
        ) : shows.status === "error" ? (
          <Card className="flex flex-col items-start gap-6 p-8 md:p-12">
            <p className="font-mono text-meta uppercase text-muted">Error{shows.error.status ? ` · ${shows.error.status}` : ""}</p>
            <p className="text-title font-medium">The box office is unreachable.</p>
            <p className="measure text-body text-muted">
              Shows could not be loaded. Nothing you picked is lost; try again in a moment.
            </p>
            <Button variant="secondary" onClick={shows.retry}>
              Try again
            </Button>
          </Card>
        ) : shows.data.items.length === 0 ? (
          <Card className="flex flex-col items-start gap-4 p-8 md:p-12">
            <p className="text-title font-medium">Nothing on sale right now.</p>
            <p className="measure text-body text-muted">
              New shows appear here the moment an organiser publishes them, with their seat maps live from the first
              minute.
            </p>
          </Card>
        ) : (
          <>
            {shows.data.items.slice(0, FEATURED).map((show, i) => (
              <FadeUp key={show.id} index={i}>
                <FeatureCard show={show} index={i + 1} />
              </FadeUp>
            ))}
            {shows.data.items.length > FEATURED ? (
              <div className="mt-10">
                <p className="mb-4 font-mono text-meta uppercase text-muted">Also on sale</p>
                <ul className="border-t border-line">
                  {shows.data.items.slice(FEATURED).map((show) => (
                    <li key={show.id} className="border-b border-line">
                      <Link
                        href={`/shows/${show.slug}`}
                        className="group grid grid-cols-[1fr_auto] items-baseline gap-x-6 gap-y-1 py-4 md:grid-cols-[2fr_2fr_1fr_1fr_auto]"
                      >
                        <span className="font-medium">{show.title}</span>
                        <span className="hidden text-small text-muted md:block">{show.venue}</span>
                        <span className="font-mono text-small text-muted">{formatShowDate(show.starts_at)}</span>
                        <span className="hidden font-mono text-small md:block">
                          {show.min_price_paise === null ? "—" : `From ${formatRupees(show.min_price_paise)}`}
                        </span>
                        <Arrow className="hidden transition-transform duration-200 group-hover:translate-x-[3px] md:block" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
