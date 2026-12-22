import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  async headers() {
    return [
      {
        // The Stripe Payment Element is an iframe on js.stripe.com. It loads
        // Geist from this origin to match the page, and font requests are
        // CORS requests, so the files must say that origin may read them.
        source: "/_next/static/media/:file*",
        headers: [{ key: "Access-Control-Allow-Origin", value: "https://js.stripe.com" }],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
