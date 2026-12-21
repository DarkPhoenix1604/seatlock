import Link from "next/link";

import { Button, ButtonArrow } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Heading } from "@/components/ui/heading";
import { Skeleton } from "@/components/ui/skeleton";

/** A seat-map-shaped placeholder: the frame plus faint rows of seats. */
export function SeatMapSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="flex h-[clamp(18rem,58vw,40rem)] flex-col items-center justify-center gap-[1.2%] rounded-card bg-sunken p-[6%] ring-1 ring-inset ring-line"
    >
      <Skeleton className="mb-[3%] h-1 w-1/2" />
      {Array.from({ length: 9 }, (_, r) => (
        <div key={r} className="flex w-full justify-center gap-[0.6%]">
          {Array.from({ length: 18 + (r % 3) * 2 }, (_, s) => (
            <Skeleton key={s} className="aspect-square w-[3%] rounded-[3px]" />
          ))}
        </div>
      ))}
    </div>
  );
}

export function ShowSkeleton() {
  return (
    <div className="page-grid gap-y-10 pt-10 md:pt-16" aria-busy="true" aria-label="Loading the show">
      <Skeleton className="col-span-12 h-4 w-32" />
      <div className="col-span-12 flex flex-col gap-4 lg:col-span-10">
        <Skeleton className="h-[clamp(2.5rem,5.5vw,5rem)] w-full" />
        <Skeleton className="h-[clamp(2.5rem,5.5vw,5rem)] w-2/3" />
      </div>
      <div className="col-span-12 grid grid-cols-2 gap-6 md:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex flex-col gap-2">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-5 w-28" />
          </div>
        ))}
      </div>
      <div className="col-span-12 flex flex-col gap-5">
        <div className="flex gap-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10 w-44 rounded-full" />
          ))}
        </div>
        <SeatMapSkeleton />
      </div>
    </div>
  );
}

export function ShowNotFound() {
  return (
    <div className="page-grid gap-y-8 pt-16 md:pt-24">
      <Eyebrow className="col-span-12">404</Eyebrow>
      <Heading level="headline" as="h1" className="col-span-12">
        This show is not on sale.
      </Heading>
      <p className="measure col-span-12 text-lead text-muted md:col-span-7">
        The link may be mistyped, or the show was taken down. Everything on sale right now is on the front page.
      </p>
      <div className="col-span-12">
        <Button asChild variant="secondary" size="lg">
          <Link href="/#now-selling">
            See what is on
            <ButtonArrow />
          </Link>
        </Button>
      </div>
    </div>
  );
}

export function ShowError({ status, onRetry }: { status: number; onRetry: () => void }) {
  return (
    <div className="page-grid gap-y-8 pt-16 md:pt-24">
      <Card className="col-span-12 flex flex-col items-start gap-6 p-8 md:p-12 lg:col-span-8">
        <p className="font-mono text-meta uppercase text-muted">Error{status ? ` · ${status}` : ""}</p>
        <Heading level="title" as="h1">
          The box office is unreachable.
        </Heading>
        <p className="measure text-body text-muted">
          This show could not be loaded. Nothing has been held or charged. Try again in a moment.
        </p>
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      </Card>
    </div>
  );
}
