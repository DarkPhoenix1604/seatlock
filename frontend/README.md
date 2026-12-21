# SeatLock frontend

Next.js (App Router) + TypeScript + Tailwind CSS v4 + Motion. Dark-first with a
light theme; every show time is displayed in Asia/Kolkata.

```sh
npm ci
npm run dev        # http://localhost:3000
npm run lint
npm run typecheck
npm run build
```

Open `/styleguide` to see every token, button, card, spec row and seat state
rendered in both themes.

## Layout

```
src/app/              routes (App Router); /styleguide is the design reference
src/components/ui/    primitives: Button, Card, SpecList, Eyebrow, Heading, Skeleton, Toaster, ThemeToggle
src/components/seat/  seat glyphs, states and legend shared by the map and the legend
src/components/       generated show art, motion helpers
src/lib/              formatting (₹ from paise, IST dates), theme boot script, hashing
```

## Design rules the code enforces

- **Tokens only.** `src/app/globals.css` declares every colour once per theme
  and resets Tailwind's default palette and shadow scale, so `bg-red-500` or
  `shadow-lg` do not exist. Components use `bg-bg`, `text-muted`,
  `ring-line`, `bg-accent`, `fill-seat-held-other` and so on.
- **One accent** (signal lime), only as a fill under ink text: primary actions
  and the viewer's own seats. The four `seat-*` colours are used for seat
  states and nowhere else; errors elsewhere are an ink "Error" label.
- **Two typefaces**: Geist and Geist Mono, self-hosted through `next/font`.
  Mono carries numbers, codes, prices and timers with tabular numerals.
- **Hairlines, not shadows**: 1px inset rings at low opacity.
- **Theme**: an inline script in `<head>` sets `data-theme` before first paint
  from the stored choice, else `prefers-color-scheme`. Nothing is stored until
  the visitor toggles.
- **Motion** respects `prefers-reduced-motion`: Motion's `reducedMotion="user"`
  drops transforms and a global CSS rule shortens animations.
