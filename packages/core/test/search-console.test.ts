import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { fetchSearchConsole, searchRange, validProperty } from "../src/tracking/search-console.ts";
import { parseSettings } from "../src/workspace/formats.ts";

describe("Google Search Console", () => {
  test("28 days, ending three days before the check", () => {
    assert.deepEqual(searchRange(new Date("2026-12-01T10:00:00.000Z")), { start: "2026-11-01", end: "2026-11-28" });
    assert.deepEqual(searchRange(new Date("2026-03-02T23:59:00.000Z")), { start: "2026-01-31", end: "2026-02-27" });
  });

  test("properties are written as Search Console names them", () => {
    assert.ok(validProperty("sc-domain:example.com"));
    assert.ok(validProperty("https://www.example.com/"));
    assert.ok(validProperty("https://example.com/blog/"));
    assert.ok(!validProperty("example.com"));
    assert.ok(!validProperty("https://example.com"));
    const ok = parseSettings("format: 1\nassistants: [openai-luna-web]\nsearch_console: sc-domain:example.com\n");
    assert.equal(ok.value.searchConsole, "sc-domain:example.com");
    assert.deepEqual(ok.issues, []);
    const bad = parseSettings("format: 1\nassistants: [openai-luna-web]\nsearch_console: example.com\n");
    assert.equal(bad.value.searchConsole, null);
    assert.match(bad.issues[0].message, /isn't a Search Console property/);
  });

  test("totals, top pages and top searches from saved responses", async () => {
    const requests: { url: string; body: Record<string, unknown> }[] = [];
    const data = await fetchSearchConsole("sc-domain:example.com", {
      now: new Date("2026-12-01T10:00:00.000Z"),
      post: async (url, body) => {
        requests.push({ url, body: body as Record<string, unknown> });
        const dimensions = (body as { dimensions?: string[] }).dimensions;
        if (!dimensions) return { rows: [{ clicks: 120, impressions: 4000, ctr: 0.03, position: 14.2 }] };
        if (dimensions[0] === "page") {
          return { rows: [{ keys: ["https://example.com/pricing"], clicks: 80, impressions: 1500, ctr: 0.0533, position: 6.1 }] };
        }
        if (dimensions.length === 2) return { rows: [{ keys: ["example pricing", "https://example.com/pricing"], clicks: 40, impressions: 300, ctr: 0.1333, position: 2.4 }] };
        return { rows: [{ keys: ["example pricing"], clicks: 40, impressions: 300, ctr: 0.1333, position: 2.4 }, { keys: ["analytics for shops"], impressions: 900 }] };
      },
    });
    // And the pages of the two 28 days before, to compare with: next to these days, never over them.
    assert.equal(requests.length, 6);
    assert.deepEqual(requests.slice(4).map(({ body }) => [body.startDate, body.endDate, body.dimensions]), [["2026-10-04", "2026-10-31", ["page"]], ["2026-09-06", "2026-10-03", ["page"]]]);
    assert.deepEqual(data.earlier!.map((period) => [period.range.end, period.pages[0].clicks]), [["2026-10-31", 80], ["2026-10-03", 80]]);
    assert.deepEqual(requests[3].body, { startDate: "2026-11-01", endDate: "2026-11-28", type: "web", dimensions: ["query", "page"], rowLimit: 50 });
    assert.deepEqual(data.pairs, [{ query: "example pricing", page: "https://example.com/pricing", clicks: 40, impressions: 300, position: 2.4 }]);
    assert.equal(requests[0].url, "https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query");
    assert.deepEqual(requests[1].body, { startDate: "2026-11-01", endDate: "2026-11-28", type: "web", dimensions: ["page"], rowLimit: 50 });
    assert.deepEqual(data.totals, { clicks: 120, impressions: 4000, ctr: 0.03, position: 14.2 });
    assert.equal(data.pages[0].key, "https://example.com/pricing");
    assert.deepEqual(data.queries[1], { key: "analytics for shops", clicks: 0, impressions: 900, ctr: 0, position: 0 });
  });
});
