/** The public address of the site (SITE_URL), without a trailing slash. Set it before building for production. */
export function siteUrl() {
  return (process.env.SITE_URL ?? "http://localhost:3100").replace(/\/$/, "");
}
