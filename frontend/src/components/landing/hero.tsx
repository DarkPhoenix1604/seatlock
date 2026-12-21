import Link from "next/link";
import type { CSSProperties } from "react";

import { Button, ButtonArrow } from "@/components/ui/button";
import { Eyebrow } from "@/components/ui/eyebrow";

const LINES = [["Seats,"], ["sold", "once."]];

export function Hero() {
  let index = 0;
  return (
    <section className="page-grid pt-14 pb-20 md:pt-24 md:pb-28" aria-labelledby="hero-title">
      <Eyebrow className="col-span-12">Now selling · Live seat maps</Eyebrow>
      <h1 id="hero-title" className="col-span-12 mt-8 text-display font-semibold md:mt-10">
        {LINES.map((line, l) => (
          <span key={l} className="block">
            {line.map((word, w) => (
              <span key={word}>
                <span className="word-rise" style={{ "--i": index++ } as CSSProperties}>
                  {word}
                </span>
                {/* A space after every word but the last keeps the heading's
                    accessible name "Seats, sold once."; at a line end it collapses. */}
                {w < line.length - 1 || l < LINES.length - 1 ? " " : null}
              </span>
            ))}
          </span>
        ))}
      </h1>
      <p className="measure col-span-12 mt-10 text-lead text-muted md:col-span-7 md:mt-12">
        Pick a seat on a live map and it is locked for you in the database before it turns yours. Two people can
        never pay for the same chair, however hard they race for it.
      </p>
      <div className="col-span-12 mt-10 flex flex-wrap items-center gap-x-8 gap-y-4">
        <Button asChild size="lg">
          <Link href="#now-selling">
            Pick a seat
            <ButtonArrow />
          </Link>
        </Button>
        <Button asChild variant="link">
          <Link href="#how-it-works">How it stays correct</Link>
        </Button>
      </div>
    </section>
  );
}
