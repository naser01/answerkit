import fs from "node:fs";
import { GoogleNotConfigured } from "../google/auth.ts";
import { CHECK_FILES, type FileCheckStore } from "../tracking/file-store.ts";
import { fetchSearchConsole, type SearchPost } from "../tracking/search-console.ts";
import type { Settings } from "../workspace/formats.ts";
import { fetchAnalytics, type AnalyticsPost } from "./analytics.ts";
import { fetchBing } from "./bing.ts";

/**
 * The search and visit numbers a check carries beside the answers, each
 * fetched once into the check's folder when it's set up: Google Search
 * (Search Console), AI visits (Google Analytics) and Bing. All free and
 * all optional; with none set up, a check is exactly the same without them.
 */
export type ExtrasOptions = { now?: Date; searchPost?: SearchPost; analyticsPost?: AnalyticsPost; bingFetcher?: typeof fetch };

export async function fetchExtras(store: FileCheckStore, id: string, settings: Pick<Settings, "searchConsole" | "analytics" | "bing">, options: ExtrasOptions = {}): Promise<string[]> {
  const lines: string[] = [];
  const once = async (name: string, label: string, configured: string | null, fetchIt: () => Promise<{ text: string; data: unknown }>, setup: string) => {
    if (!configured) return;
    const file = store.file(id, name);
    if (fs.existsSync(file)) return;
    try {
      const { text, data } = await fetchIt();
      fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
      lines.push(`${label}: ${text}`);
    } catch (error) {
      lines.push(`${label} left out: ${error instanceof GoogleNotConfigured ? setup : (error as Error).message.slice(0, 240)}`);
    }
  };
  const google = "no Google service account in .env (set GOOGLE_SERVICE_ACCOUNT_FILE)";
  await once(
    CHECK_FILES.searchConsole,
    "Google Search",
    settings.searchConsole,
    async () => {
      const data = await fetchSearchConsole(settings.searchConsole!, { now: options.now, post: options.searchPost });
      return { data, text: `${data.totals.clicks} clicks, ${data.totals.impressions} impressions (${data.range.start} to ${data.range.end})` };
    },
    google,
  );
  await once(
    CHECK_FILES.analytics,
    "AI visits (Google Analytics)",
    settings.analytics,
    async () => {
      const data = await fetchAnalytics(settings.analytics!, { now: options.now, post: options.analyticsPost });
      return { data, text: `${data.totals.aiSessions} of ${data.totals.sessions} visits came from AI assistants (${data.range.start} to ${data.range.end})` };
    },
    google,
  );
  await once(
    CHECK_FILES.bing,
    "Bing",
    settings.bing,
    async () => {
      const key = process.env.BING_WEBMASTER_API_KEY;
      if (!key) throw new Error("no BING_WEBMASTER_API_KEY in .env (Bing Webmaster Tools > Settings > API access)");
      const data = await fetchBing(settings.bing!, key, { now: options.now, fetcher: options.bingFetcher });
      return { data, text: `${data.totals.clicks} clicks, ${data.totals.impressions} impressions (${data.range.start} to ${data.range.end})` };
    },
    google,
  );
  return lines;
}
