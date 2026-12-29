import type { MetadataRoute } from "next";

/** A portal behind a sign-in has nothing for search engines. A deployment with a site of its own replaces this file. */
export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: "*", disallow: "/" }] };
}
