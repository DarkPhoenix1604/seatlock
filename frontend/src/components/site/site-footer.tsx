export function SiteFooter() {
  return (
    <footer className="mt-24 border-t border-line md:mt-32">
      <div className="page-grid gap-y-3 py-10">
        <p className="col-span-12 font-mono text-meta uppercase text-muted md:col-span-4">SeatLock</p>
        <p className="col-span-12 text-small text-muted md:col-span-8 md:text-right">
          A portfolio project. Payments run in Stripe test mode, and no real tickets are sold.
        </p>
      </div>
    </footer>
  );
}
