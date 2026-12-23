import { FadeUp } from "@/components/motion/fade-up";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Heading } from "@/components/ui/heading";

/*
 * Each line names the mechanism as it exists in the backend, so the copy can
 * be checked against the code: constraint names, the lock statement, the
 * table that deduplicates Stripe events.
 */
const DEFENCES = [
  {
    title: "Row locks",
    body: "A hold locks every seat it wants inside one transaction. A second buyer reaching for the same seat waits, then finds it taken.",
    mechanism: "SELECT … FOR UPDATE",
  },
  {
    title: "Ordered locking",
    body: "Every transaction takes its locks in one global order, seats by ascending id, so two buyers with overlapping picks can never deadlock.",
    mechanism: "ORDER BY id FOR UPDATE",
  },
  {
    title: "Partial unique indexes",
    body: "Postgres itself refuses a second active hold for the same buyer and show, a second live payment for one hold and a second valid ticket for one seat, whatever the code above it does.",
    mechanism: "uq_tickets_one_valid_per_seat",
  },
  {
    title: "Idempotency keys",
    body: "Retrying a hold or an order with the same key replays the first answer instead of doing the work twice, so a flaky network cannot double-charge.",
    mechanism: "Idempotency-Key",
  },
  {
    title: "Webhook dedupe",
    body: "Each Stripe event is recorded and applied in the same transaction. A delivery that arrives twice, or late, is applied exactly once.",
    mechanism: "INSERT … ON CONFLICT DO NOTHING",
  },
  {
    title: "Lazy expiry",
    body: "A hold ends the moment its five minutes are up, whether or not the sweeper has visited. Money that arrives after that is refunded automatically.",
    mechanism: "expires_at <= now",
  },
];

export function Defences() {
  return (
    <section id="how-it-works" className="page-grid scroll-mt-8 pt-24 md:pt-32" aria-labelledby="how-it-works-title">
      <div className="col-span-12 flex flex-col gap-6">
        <Eyebrow>How it stays correct</Eyebrow>
        <Heading id="how-it-works-title" level="headline">
          How a seat stays
          <br />
          sold once.
        </Heading>
      </div>
      <ol className="col-span-12 mt-14 border-t border-line md:mt-20">
        {DEFENCES.map((defence, i) => (
          <FadeUp
            as="li"
            key={defence.title}
            index={i % 3}
            className="grid grid-cols-[2.5rem_1fr] gap-x-4 gap-y-3 border-b border-line py-8 md:grid-cols-[4rem_minmax(0,5fr)_minmax(0,7fr)] md:gap-x-8 md:py-10"
          >
            <span className="pt-1 font-mono text-meta text-muted">{String(i + 1).padStart(2, "0")}</span>
            <h3 className="text-title font-medium">{defence.title}.</h3>
            <div className="col-start-2 flex min-w-0 flex-col gap-4 md:col-start-3">
              <p className="measure text-body text-muted">{defence.body}</p>
              {/* A long identifier breaks where it must on a 320px phone, rather than push the page sideways. */}
              <code className="max-w-full self-start rounded-sm bg-sunken px-2 py-1 font-mono text-meta text-fg ring-1 ring-inset ring-line wrap-anywhere">
                {defence.mechanism}
              </code>
            </div>
          </FadeUp>
        ))}
      </ol>
    </section>
  );
}
