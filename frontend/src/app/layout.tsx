import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";

import { MotionProvider } from "@/components/motion/motion-provider";
import { WakeBanner } from "@/components/site/wake-banner";
import { Toaster } from "@/components/ui/toaster";
import { themeBootScript } from "@/lib/theme";

import "./globals.css";

// next/font downloads these at build time and serves them from our own origin.
const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "SeatLock — Seats, sold once.", template: "%s · SeatLock" },
  description: "Live seat maps for Indian venues, where every seat is sold exactly once.",
};

// <meta name="theme-color"> cannot read CSS variables, so these two literals
// mirror --bg in globals.css; keep them in step if the palette changes.
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#100e0b" },
    { media: "(prefers-color-scheme: light)", color: "#f4f0e7" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // data-theme="dark" is the no-JS fallback; the boot script corrects it
    // before first paint, hence suppressHydrationWarning on this element only.
    <html
      lang="en-IN"
      data-theme="dark"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body className="min-h-dvh bg-bg text-fg">
        <WakeBanner />
        <MotionProvider>{children}</MotionProvider>
        <Toaster />
      </body>
    </html>
  );
}
