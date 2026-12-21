import Link from "next/link";

import { ThemeToggle } from "@/components/ui/theme-toggle";

const NAV_LINK =
  "text-small text-muted transition-colors duration-200 hover:text-fg " +
  "bg-[linear-gradient(currentColor,currentColor)] bg-[length:0%_1px] bg-[position:0_100%] bg-no-repeat " +
  "hover:bg-[length:100%_1px] [transition-property:color,background-size] duration-300";

export function SiteHeader() {
  return (
    <header className="page-grid items-center py-5">
      <a
        href="#main"
        className="sr-only rounded-full bg-accent px-4 py-2 text-small text-accent-ink focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-50"
      >
        Skip to content
      </a>
      <Link href="/" className="col-span-5 inline-flex items-center gap-2.5 justify-self-start" aria-label="SeatLock, home">
        <span aria-hidden="true" className="size-3 rounded-[3px] bg-accent ring-1 ring-inset ring-accent-edge" />
        <span className="text-small font-semibold tracking-tight">SeatLock</span>
      </Link>
      <nav aria-label="Primary" className="col-span-7 flex items-center justify-end gap-5 sm:gap-7">
        <Link href="/#now-selling" className={NAV_LINK}>
          Shows
        </Link>
        <Link href="/#how-it-works" className={`${NAV_LINK} hidden sm:inline`}>
          How it works
        </Link>
        <ThemeToggle />
      </nav>
    </header>
  );
}
