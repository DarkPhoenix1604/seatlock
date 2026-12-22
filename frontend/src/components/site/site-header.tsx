import Link from "next/link";

import { ThemeToggle } from "@/components/ui/theme-toggle";

import { AccountNav } from "./account-nav";

const NAV_LINK =
  "whitespace-nowrap text-small text-muted transition-colors duration-200 hover:text-fg " +
  "bg-[linear-gradient(currentColor,currentColor)] bg-[length:0%_1px] bg-[position:0_100%] bg-no-repeat " +
  "hover:bg-[length:100%_1px] [transition-property:color,background-size] duration-300";

export function SiteHeader() {
  // Under 360px (the oldest small phones) Bookings, Sign out and the theme
  // toggle need every pixel, so the wordmark folds to its mark and the nav
  // takes the rest of the row. The link keeps its name and a 24px target.
  return (
    <header className="page-grid items-center py-5 max-[359px]:grid-cols-[auto_minmax(0,1fr)]">
      <a
        href="#main"
        className="sr-only rounded-full bg-accent px-4 py-2 text-small text-accent-ink focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-50"
      >
        Skip to content
      </a>
      <Link
        href="/"
        className="col-span-4 inline-flex min-h-6 min-w-6 items-center gap-2.5 justify-self-start max-[359px]:col-span-1"
        aria-label="SeatLock, home"
      >
        <span aria-hidden="true" className="size-3 rounded-[3px] bg-accent ring-1 ring-inset ring-accent-edge" />
        <span className="text-small font-semibold tracking-tight max-[359px]:hidden">SeatLock</span>
      </Link>
      <nav aria-label="Primary" className="col-span-8 flex items-center justify-end gap-4 sm:gap-7 max-[359px]:col-span-1">
        {/* On a phone the wordmark already leads home, where the shows are. */}
        <Link href="/#now-selling" className={`${NAV_LINK} hidden sm:inline`}>
          Shows
        </Link>
        <Link href="/#how-it-works" className={`${NAV_LINK} hidden lg:inline`}>
          How it works
        </Link>
        <AccountNav linkClassName={NAV_LINK} />
        <ThemeToggle compact />
      </nav>
    </header>
  );
}
