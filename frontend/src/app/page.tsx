import Link from "next/link";

import { Button, ButtonArrow } from "@/components/ui/button";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Heading } from "@/components/ui/heading";
import { ThemeToggle } from "@/components/ui/theme-toggle";

export default function Home() {
  return (
    <main className="page-grid min-h-dvh content-center gap-y-10 py-24">
      <div className="col-span-12 flex justify-end">
        <ThemeToggle />
      </div>
      <Eyebrow className="col-span-12">SeatLock</Eyebrow>
      <Heading level="display" className="col-span-12">
        Seats,
        <br />
        sold once.
      </Heading>
      <div className="col-span-12">
        <Button asChild variant="secondary" size="lg">
          <Link href="/styleguide">
            Open the styleguide
            <ButtonArrow />
          </Link>
        </Button>
      </div>
    </main>
  );
}
