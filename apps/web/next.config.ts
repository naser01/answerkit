import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // `npm run pack` builds the app that `answerkit open` runs: one folder that needs no install.
  ...(process.env.ANSWERKIT_PACK === "1" ? { output: "standalone" as const } : {}),
  // postgres.js opens raw TCP sockets, and Answerkit's core reads its
  // templates from its own folder (import.meta.url): both are loaded from
  // node_modules at runtime rather than bundled. (The core is installed as
  // a copy, not a link: see .npmrc.)
  serverExternalPackages: ["postgres", "@answerkit/core"],
  // This folder, not the repository's: the packages above it have their own lockfile.
  turbopack: { root: import.meta.dirname },
  images: {
    unoptimized: true,
  },
  experimental: {
    // A page visited in the last 30 seconds is shown again at once when you
    // go back to it. Every action clears this, so nobody sees a page from
    // before their own change. Still an experimental setting in Next.js 16:
    // drop it if a page ever shows stale after an action.
    staleTimes: { dynamic: 30 },
  },
};

export default nextConfig;
