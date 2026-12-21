"use client";

import { CountUp } from "@/components/count-up";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api/endpoints";
import { useQuery } from "@/lib/hooks/use-query";

const ITEMS = [
  { key: "shows", label: "Shows on sale" },
  { key: "seats_sold", label: "Seats sold" },
  { key: "holds_active", label: "Holds open right now" },
] as const;

export function StatsStrip() {
  const stats = useQuery("stats", (signal) => api.stats(signal));
  return (
    <section aria-label="Live numbers" className="border-y border-line">
      <dl className="page-grid gap-y-8 py-10 md:py-14">
        {ITEMS.map((item) => (
          <div key={item.key} className="col-span-12 flex flex-col gap-3 sm:col-span-4">
            <dt className="font-mono text-meta uppercase text-muted">{item.label}</dt>
            <dd className="font-mono text-headline leading-none font-medium tracking-tight">
              {stats.status === "success" ? (
                <CountUp value={stats.data[item.key]} />
              ) : stats.status === "loading" ? (
                <Skeleton className="h-[0.9em] w-[2.5ch]" />
              ) : (
                <span className="text-muted" title="Live numbers are unavailable right now.">
                  —
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
