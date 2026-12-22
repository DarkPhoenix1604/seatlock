import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Heading } from "@/components/ui/heading";

import { AuthForm } from "./auth-form";

const COPY = {
  login: {
    eyebrow: "Account",
    title: "Sign in.",
    lead: "Seats are held against an account, so two tabs, two phones or two people can never pay for the same one.",
  },
  register: {
    eyebrow: "New account",
    title: "Make an account.",
    lead: "An email and a password is all it takes. The account holds your seats while you pay and keeps your tickets.",
  },
} as const;

const POINTS = [
  "Hold up to ten seats for five minutes while you pay.",
  "Pay with a Stripe test card. No real money moves.",
  "Keep tickets with a signed QR code in Bookings.",
];

/** The editorial frame shared by the sign-in and registration pages. */
export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const copy = COPY[mode];
  return (
    <>
      <SiteHeader />
      <main id="main" className="page-grid gap-y-12 pt-12 md:pt-20">
        <div className="col-span-12 flex flex-col gap-8 lg:col-span-6">
          <Eyebrow>{copy.eyebrow}</Eyebrow>
          <Heading level="headline" as="h1">
            {copy.title}
          </Heading>
          <p className="measure text-lead text-muted">{copy.lead}</p>
          <ol className="measure divide-y divide-line border-y border-line">
            {POINTS.map((point, i) => (
              <li key={point} className="grid grid-cols-[2.5rem_1fr] items-baseline gap-4 py-4">
                <span className="font-mono text-meta text-fg">{String(i + 1).padStart(2, "0")}</span>
                <span className="text-small text-muted">{point}</span>
              </li>
            ))}
          </ol>
        </div>
        <div className="col-span-12 lg:col-span-5 lg:col-start-8 lg:pt-12">
          <div className="rounded-card bg-raised p-6 ring-1 ring-inset ring-line md:p-8">
            <AuthForm mode={mode} />
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
