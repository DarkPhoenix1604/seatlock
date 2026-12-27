# Design QA

The frontend checked against the design brief: the principles, the
anti-bland checklist and the empty, loading and error states. The
screenshots below were taken by `frontend/e2e/screenshots.spec.ts` on a
freshly seeded local stack, so anyone can retake them (see the end). The
same pages from the live demo, which the README shows, are in
`screenshots/live/`; there checkout carries Stripe's real card form instead
of the local payment simulator.

## Screenshots

Every page at 375px and 1440px, in both themes, in `screenshots/`:

| Page | Desktop | Phone |
|---|---|---|
| Landing | [dark](screenshots/landing-1440-dark.png) · [light](screenshots/landing-1440-light.png) | [dark](screenshots/landing-375-dark.png) · [light](screenshots/landing-375-light.png) |
| Show page, nothing picked | [dark](screenshots/show-1440-dark.png) · [light](screenshots/show-1440-light.png) | [dark](screenshots/show-375-dark.png) · [light](screenshots/show-375-light.png) |
| Show page with a hold | [dark](screenshots/show-hold-1440-dark.png) · [light](screenshots/show-hold-1440-light.png) | [dark](screenshots/show-hold-375-dark.png) · [light](screenshots/show-hold-375-light.png) |
| Checkout | [dark](screenshots/checkout-1440-dark.png) · [light](screenshots/checkout-1440-light.png) | [dark](screenshots/checkout-375-dark.png) · [light](screenshots/checkout-375-light.png) |
| Success (tickets) | [dark](screenshots/success-1440-dark.png) · [light](screenshots/success-1440-light.png) | [dark](screenshots/success-375-dark.png) · [light](screenshots/success-375-light.png) |
| Booking history | [dark](screenshots/history-1440-dark.png) · [light](screenshots/history-1440-light.png) | [dark](screenshots/history-375-dark.png) · [light](screenshots/history-375-light.png) |
| Admin | [dark](screenshots/admin-1440-dark.png) · [light](screenshots/admin-1440-light.png) | [dark](screenshots/admin-375-dark.png) · [light](screenshots/admin-375-light.png) |

The design-system reference (every token, button, card, spec row and seat
state) is the `/styleguide` page, captured in `screenshots/styleguide/`.

## Review against the brief

What the screenshots show, for each rule in the anti-bland checklist:

- **No default component styling.** Every colour, radius and border comes
  from the theme tokens; Tailwind's default palette and shadow scale are
  removed, so stock styles cannot be used by accident.
- **No gradient blobs, glass or glow.** Show cards carry generated
  seat-grid artwork drawn from each show's own seat map.
- **No centred hero with three feature cards.** The landing is a
  left-aligned editorial page: a two-line display headline, a stats strip,
  numbered show cards with spec rows, and the six defences as a numbered
  list.
- **Type.** Geist and Geist Mono only; body text 18px (16px at the
  smallest); mono with tabular numerals for prices, codes and timers.
- **No pure black or white, no drop shadows.** Warm ink and paper
  backgrounds, 1px hairlines and inset rings.
- **Skeletons, not spinners,** and designed empty, loading and error states
  on every screen.

Fixed during this review:

- A seat lost on a 409 stayed red for as long as the conflict note was
  open. It now shakes, then settles into its real state (someone else's
  hold), as the brief's seat-state table asks. Test 19 checks it.
- Booking history on a phone cut venues short ("Harbourline Stadi…"),
  dropping the city. The line now wraps, as the admin show list already
  did.

Looked at and kept: on a phone the map's zoom controls overlap the stage
line at the top of the map. The controls sit on their own raised surface
above the map, and that strip has no seats in it.

## Lighthouse

The landing page, desktop preset, measured three times on 23 December 2026.
The numbers are as measured, not rounded up.

| Run | Performance | Accessibility | Best practices | SEO | FCP | LCP | TBT | CLS |
|---|---|---|---|---|---|---|---|---|
| 1 | 99 | 100 | 100 | 100 | 0.3 s | 0.9 s | 0 ms | 0 |
| 2 | 99 | 100 | 100 | 100 | 0.2 s | 0.8 s | 0 ms | 0 |
| 3 | 100 | 100 | 100 | 100 | 0.2 s | 0.7 s | 0 ms | 0 |

Run 2's full report is in [lighthouse/landing-desktop.html](lighthouse/landing-desktop.html).

How it was measured: Lighthouse 12.8.2 (`--preset=desktop`, with its
simulated throttling) in headless Chromium. The target was the production
build (`next start`) on localhost, talking to the local Docker Compose API.
The machine was an Apple M4 with 16 GB of RAM, on macOS 27.0.1.

These are local numbers. The deployed site adds real network latency and
free-tier cold starts, so measure it again once it is live. The remaining
suggestions are small: about 26 KiB of unused JavaScript, and text
compression, which `next start` on localhost does not apply but a CDN does.

## Retaking the screenshots

With the stack up and freshly seeded, and the app built (see
`frontend/README.md`):

```sh
cd frontend
E2E_ADMIN_EMAIL=<seeded admin> E2E_ADMIN_PASSWORD=<its password> npm run screenshots
```

Use a fresh seed: the run registers a buyer, books seats on two shows and
leaves a live hold, so the captures show real bookings and a running
countdown.
