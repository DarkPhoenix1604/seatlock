"use client";

import Link from "next/link";

import { ShowArt } from "@/components/show-art";
import { Arrow } from "@/components/ui/arrow";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { SpecList } from "@/components/ui/spec-list";
import { api } from "@/lib/api/endpoints";
import type { Show } from "@/lib/api/types";
import { formatCount, formatRupees, formatShowDate, formatShowTime } from "@/lib/format";
import { useQuery } from "@/lib/hooks/use-query";

import { occupancy, rowsFromSeatMap, rowsFromTotal } from "./show-rows";

/** A featured show: generated art from its own seat map beside its spec rows. */
export function FeatureCard({ show, index }: { show: Show; index: number }) {
  const seatMap = useQuery(`seat-map:${show.id}`, (signal) => api.seatMap(show.id, signal));
  const soldOut = show.seats_available === 0;

  return (
    <Card interactive className="group overflow-hidden">
      <div className="grid lg:grid-cols-12">
        <div className="relative aspect-[16/10] overflow-hidden lg:col-span-7 lg:aspect-auto lg:min-h-[26rem]">
          {seatMap.status === "loading" ? (
            <Skeleton className="absolute inset-0 rounded-none" />
          ) : (
            <ShowArt
              seed={show.slug}
              rows={seatMap.status === "success" ? rowsFromSeatMap(seatMap.data) : rowsFromTotal(show)}
              occupancy={occupancy(show)}
              className="absolute inset-0"
            />
          )}
        </div>
        <div className="flex flex-col justify-between gap-10 p-6 md:p-10 lg:col-span-5">
          <div className="flex flex-col gap-5">
            <span className="font-mono text-meta text-muted">{String(index).padStart(2, "0")}</span>
            <h3 className="text-title font-medium text-balance">
              {/*
                The title is the link, so its name is what it says (WCAG
                2.5.3). Its overlay stretches it over the whole card, and the
                focus ring is drawn on the overlay, just inside the edge,
                because the card clips whatever falls outside it.
              */}
              <Link
                href={`/shows/${show.slug}`}
                className="after:absolute after:inset-0 after:rounded-card after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
              >
                {show.title}
              </Link>
            </h3>
          </div>
          <SpecList
            specs={[
              { label: "Venue", value: show.venue },
              { label: "Date", value: formatShowDate(show.starts_at), mono: true },
              { label: "Time", value: formatShowTime(show.starts_at), mono: true },
              {
                label: "From",
                value: show.min_price_paise === null ? "—" : formatRupees(show.min_price_paise),
                mono: true,
              },
              {
                label: "Seats left",
                value: soldOut ? "Sold out" : `${formatCount(show.seats_available)} of ${formatCount(show.seats_total)}`,
                mono: !soldOut,
                emphasis: true,
              },
            ]}
          />
          <span aria-hidden="true" className="inline-flex items-center gap-2 text-small font-medium">
            {soldOut ? "See the seat map" : "Pick seats"}
            <Arrow className="transition-transform duration-200 ease-out-soft group-hover:translate-x-[3px]" />
          </span>
        </div>
      </div>
    </Card>
  );
}

export function FeatureCardSkeleton() {
  return (
    <Card className="grid overflow-hidden lg:grid-cols-12" aria-hidden="true">
      <Skeleton className="aspect-[16/10] rounded-none lg:col-span-7 lg:aspect-auto lg:min-h-[26rem]" />
      <div className="flex flex-col gap-8 p-6 md:p-10 lg:col-span-5">
        <Skeleton className="h-4 w-8" />
        <Skeleton className="h-9 w-4/5" />
        <div className="flex flex-col gap-4">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-5 w-full" />
          ))}
        </div>
      </div>
    </Card>
  );
}
