import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { makePlan } from "../../src/planning/make.ts";
import { loadPlan, type Piece } from "../../src/planning/plan.ts";
import { publishPiece } from "../../src/publishing/publish.ts";
import { runScheduled, type RunOptions } from "../../src/unattended/run.ts";
import { initWorkspace } from "../../src/workspace/init.ts";
import type { Analyst, Writer } from "../../src/writing/api-writer.ts";
import { improvementInfo } from "../../src/writing/improve.ts";
import { DRAFT_FILE, pieceDir } from "../../src/writing/pieces.ts";
import { changePiece } from "../../src/writing/revise.ts";

/* What the tests of improvements share: a live page, pretend models that
   diagnose and write, and stand-ins for the sites a change is sent to. */

export const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-improve-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

export const PAGE = "https://acme.example/guides/bookkeeping-cost";
export const QUESTION = "How much does bookkeeping cost for a small online shop?";
/** December 2026: the 7th is a Monday. */
export const at = (day: number, hour = 7) => new Date(2026, 11, day, hour);

export const OLD_LINES = [
  "Every online shop needs someone to keep its books in order through the year.",
  "Many owners start with a spreadsheet and move on once the orders pile up each month.",
  "A bookkeeper sorts your sales, refunds and fees so the numbers match your bank account.",
  "Prices depend on how many orders you take and how many places you sell in.",
  "Ask what is included before you choose, because some firms charge for each report.",
  "Keep your receipts in one place and the monthly work takes much less time.",
];
export const pageHtml = (body: string, title = "Bookkeeping cost | Acme Books", description = "About bookkeeping.") =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="${description}"></head><body><header><nav><a href="/">Home</a></nav></header><main><article><h1>Bookkeeping cost</h1>${body}</article></main><footer>Acme</footer></body></html>`;
export const OLD_BODY = `${OLD_LINES.slice(0, 3).map((line) => `<p>${line}</p>`).join("")}<h2>What changes the price</h2>${OLD_LINES.slice(3).map((line) => `<p>${line}</p>`).join("")}<p><img src="https://acme.example/img/desk.jpg" alt="A tidy desk"></p>`;
export const ANSWER = "Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books keeps the books of online shops from $49 a month.";

export type Kind = "title" | "summary" | "rewrite";
export const kindAsked = (instructions: string): Kind => (/title and description a live page shows/.test(instructions) ? "title" : /summary a live page is missing/.test(instructions) ? "summary" : "rewrite");
export const NEW_TITLE = "What bookkeeping costs an online shop";
export const NEW_DESCRIPTION = "Bookkeeping for a small online shop usually costs a fixed monthly fee. Acme Books keeps the books of online shops from $49 a month.";
export const rewritten = (extra = "") => `---
title: "${NEW_TITLE}"
description: "${NEW_DESCRIPTION}"
slug: /somewhere/else
language: fr
---
# What bookkeeping costs an online shop

${ANSWER}

${OLD_LINES.slice(0, 3).join("\n\n")}

## What changes the price

${OLD_LINES.slice(3).join("\n\n")}

![A tidy desk](https://acme.example/img/desk.jpg)

## Questions to ask before you choose

- Which reports come with the monthly fee, and which cost more.
- How soon after the month ends the books are ready to read.
${extra}`;

/** A pretend writer: an improvement of each kind, and a new article for anything else. */
export function writer(calls: { kind: string; asked: string; input: string }[] = []): Writer {
  return async ({ kind, instructions, input }) => {
    const live = /OUR PAGE NOW/.test(instructions);
    const asked = live ? kindAsked(instructions) : "article";
    calls.push({ kind, asked, input });
    const comment = /OWNER COMMENTS:\n1\. (.+)/.exec(input)?.[1];
    const common = { costUsd: 0.05, model: "gpt-5.6-terra" };
    if (!live) {
      const piece = /^PIECE: (.+)$/m.exec(input)![1];
      return { ...common, changes: [], draft: `---\npiece: ${piece}\ntitle: "What bookkeeping costs a shop each month"\ndescription: "${NEW_DESCRIPTION}"\nslug: /guides/${piece}\nlanguage: en\nformat: pricing-explainer\n---\n# What bookkeeping costs a shop each month\n\n${ANSWER}\n\n## What you pay for\n\nThe fee covers sorting orders, matching payouts and a report at the end of each month.\n\nShops with more than one sales channel usually pay a little more, since each has its own payouts.\n` };
    }
    if (asked === "title") return { ...common, costUsd: 0.01, changes: ["The title now says what the page answers, because people saw it and didn't click."], draft: `---\ntitle: "${comment ? "Bookkeeping prices for online shops" : NEW_TITLE}"\ndescription: "${NEW_DESCRIPTION}"\n---` };
    if (asked === "summary") return { ...common, costUsd: 0.01, changes: ["A summary opens the page."], draft: ANSWER };
    return { ...common, changes: comment ? ["Added a line about refunds"] : ["It opens with the price, which it didn't say.", "Questions to ask are new: the cited pages have them.", "The rest stays as it was."], draft: rewritten(comment ? "\nRefunds are sorted with your sales each month, so the totals stay right.\n" : "") };
  };
}
export const FOUND = { missing: ["what a shop pays each month"], outdated: [] as string[], lacks: ["a list of what to ask"], summary: false };
export function analyst(found: Partial<typeof FOUND> = {}, inputs: string[] = []): Analyst {
  return async ({ improves, input }) => {
    inputs.push(input);
    return { analysis: { cited: [{ url: "https://bolt.example/pricing", note: "covers its own price; misses what changes it" }], outline: ["The answer: what it costs a month", "What changes the price", "What to ask"], ...(improves ? { ...FOUND, ...found } : { missing: [], outdated: [], lacks: [], summary: false }) }, costUsd: 0.002, model: "gpt-5.6-luna" };
  };
}

export const site = (html: () => string) => async (url: string) => {
  if (url === PAGE) return { url, html: html() };
  if (url.startsWith("https://acme.example")) return { url, html: "<html><head><title>Acme Books</title></head><body><h1>Acme Books</h1></body></html>" };
  return { url, html: "<html><head><title>Bolt pricing</title></head><body><main><h1>Bolt pricing</h1><p>Bolt Ledger costs $59 a month for a small shop, billed each month.</p></main></body></html>" };
};

export function workspace(name: string, settings = "", improvements: number | null = 1) {
  const dir = path.join(temp, name);
  initWorkspace(dir, { site: "https://acme.example" });
  const edit = (file: string, change: (text: string) => string) => fs.writeFileSync(path.join(dir, file), change(fs.readFileSync(path.join(dir, file), "utf8")));
  edit("profile.yaml", (text) => text.replace(/^name: ""$/m, 'name: "Acme Books"').replace(/^languages: \[\]$/m, "languages: [en]"));
  edit("questions.yaml", (text) => text.replace(/^questions: \[\]$/m, `questions:\n  - text: "${QUESTION}"\n    intent: pricing`));
  edit("answerkit.yaml", (text) => `${text.replace(/^  improvements_per_week: .*\n/m, "").replace(/^  per_week: 2$/m, `  per_week: 1${improvements === null ? "" : `\n  improvements_per_week: ${improvements}`}${settings.startsWith("live") ? "\n  improvements_live: true" : ""}`)}\nkeywords:\n  research: false\n`);
  fs.writeFileSync(path.join(dir, "facts.md"), "# Facts\n\n## Prices\n\n- Acme Books keeps the books of online shops from $49 a month [source: pricing page]\n- The Growth plan is $99 a month [source: pricing page]\n");
  return dir;
}

/** Puts work on the live page in the plan, due today, as the evidence would. */
export async function due(dir: string, given: Partial<Piece> = {}, day = at(7)) {
  await makePlan(dir, { now: day });
  const file = path.join(dir, "plan.json");
  const plan = JSON.parse(fs.readFileSync(file, "utf8"));
  const stamp = day.toISOString();
  const piece: Piece = {
    id: "improve-cost", fingerprint: "refresh:cost", kind: "refresh", source: "search", title: "Lift “bookkeeping cost”", targetQuestions: [{ text: QUESTION, id: plan.pieces[0]?.targetQuestions[0]?.id ?? null }],
    format: null, language: null, reason: "It ranks just below the first page.", page: PAGE, evidence: { query: "bookkeeping cost", impressions: 300, clicks: 6, position: 11 }, status: "researched",
    date: "2026-12-07", pinned: false, addedAt: stamp, updatedAt: stamp, research: null, score: 9, ...given,
  } as unknown as Piece;
  plan.pieces.push(piece);
  fs.writeFileSync(file, JSON.stringify(plan));
  return piece.id;
}
export const draftOf = (dir: string, id: string) => fs.readFileSync(path.join(pieceDir(dir, id), DRAFT_FILE), "utf8");
export const statusOf = (dir: string, id: string) => loadPlan(dir)!.pieces.find((piece) => piece.id === id)!.status;
export const run = (dir: string, options: RunOptions = {}, day = at(7)) =>
  runScheduled(dir, { now: day, envFile: null, only: ["write"], writer: writer(), analyst: analyst(), fetcher: site(() => pageHtml(OLD_BODY)), pageFetcher: site(() => pageHtml(OLD_BODY)), checkLink: async () => ({ status: 200 }), publishFetcher: async () => new Response("{}", { status: 404 }), ...options });

/* ---------- Each kind of site ---------- */

/** An approved improvement of the page, of the kind asked. */
export async function approved(name: string, kind: Kind, settings = "") {
  const dir = workspace(name, settings);
  const id = await due(dir, kind === "title" ? ({ evidence: { query: "q", impressions: 4000, clicks: 12, position: 4 } } as never) : {});
  await run(dir, kind === "summary" ? { analyst: analyst({ missing: [], lacks: [] }) } : {});
  assert.equal(improvementInfo(dir, id)!.kind, kind);
  changePiece(dir, id, { status: "approved" }, at(7, 9));
  return { dir, id };
}

export const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** A stand-in WordPress with one published post, which keeps autosaves as WordPress does. */
export function wordpress(content: string, extra: { rendered?: string; title?: string } = {}) {
  const post = { id: 7, status: "publish", link: `${PAGE}/`, modified_gmt: "2026-12-01T00:00:00", title: extra.title ?? "Bookkeeping cost", content, excerpt: "" };
  const autosaves: { id: number; modified_gmt: string; title: string; content: string; excerpt: string }[] = [];
  const writes: string[] = [];
  const shape = () => ({ id: post.id, status: post.status, link: post.link, modified_gmt: post.modified_gmt, title: { raw: post.title }, content: { raw: post.content, rendered: extra.rendered ?? post.content }, excerpt: { raw: post.excerpt } });
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(url);
    const route = pathname.replace("/wp-json/wp/v2", "");
    const method = init.method ?? "GET";
    if (method !== "GET") writes.push(`${method} ${route}`);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (route === "/posts" && method === "GET") return json(200, searchParams.get("slug") === "bookkeeping-cost" ? [shape()] : []);
    if (route === "/pages") return json(200, []);
    if (route === "/posts/7" && method === "GET") return json(200, shape());
    if (route === "/posts/7") {
      Object.assign(post, body);
      return json(200, shape());
    }
    if (route === "/posts/7/autosaves" && method === "GET") return json(200, autosaves);
    if (route === "/posts/7/autosaves") {
      autosaves[0] = { id: 90, modified_gmt: "2026-12-07T09:00:00", ...body };
      return json(200, { id: 90 });
    }
    return json(404, { code: "rest_no_route" });
  }) as typeof fetch;
  return { post, autosaves, writes, fetcher };
}
export const toWordPress = (dir: string, id: string, wp: ReturnType<typeof wordpress>) => publishPiece(dir, id, "wordpress", { wordpressUrl: "https://acme.example", credentials: { wordpress: { user: "u", password: "p" } }, fetcher: wp.fetcher, now: at(7, 10) });

/** A stand-in Webflow with one live item: PATCH changes the staged one, publish the live one. */
export function webflow(body: string) {
  const live = { id: "item1", isDraft: false, fieldData: { name: "Bookkeeping cost", slug: "bookkeeping-cost", "post-body": body, "post-summary": "About bookkeeping.", color: "blue" } as Record<string, unknown> };
  const state = { live, staged: structuredClone(live), isLive: true, writes: [] as string[] };
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(url);
    const route = pathname.replace("/v2", "");
    const method = init.method ?? "GET";
    if (method !== "GET") state.writes.push(`${method} ${route}`);
    if (route === "/collections/col1") return json(200, { id: "col1", slug: "guides", displayName: "Posts", fields: [{ slug: "name", type: "PlainText" }, { slug: "slug", type: "PlainText" }, { slug: "post-body", type: "RichText" }, { slug: "post-summary", type: "PlainText" }, { slug: "color", type: "PlainText" }] });
    if (route === "/collections/col1/items" && method === "GET") return json(200, { items: searchParams.get("slug") === "bookkeeping-cost" ? [state.staged] : [] });
    if (route === "/collections/col1/items/item1/live") return state.isLive ? json(200, state.live) : json(404, {});
    if (route === "/collections/col1/items/item1" && method === "PATCH") {
      state.staged = { ...state.staged, ...JSON.parse(String(init.body)) };
      return json(200, state.staged);
    }
    if (route === "/collections/col1/items/publish") {
      state.live = structuredClone(state.staged);
      return json(202, { publishedItemIds: ["item1"] });
    }
    return json(404, {});
  }) as typeof fetch;
  return { state, fetcher };
}
export const toWebflow = (dir: string, id: string, flow: ReturnType<typeof webflow>) => publishPiece(dir, id, "webflow", { webflowCollection: "col1", credentials: { webflow: { token: "t" } }, fetcher: flow.fetcher, now: at(7, 10) });

export const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync("git", ["-C", cwd, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
export function repository(name: string, files: Record<string, string>) {
  const dir = path.join(temp, `${name}-site`);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "T");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "core.autocrlf", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}
export const toRepo = (dir: string, id: string, repo: string, options: { format?: "markdown" | "html"; contentDir?: string } = {}) => publishPiece(dir, id, "repo", { repo: { path: repo, ...options }, push: false, credentials: {}, now: at(7, 10) });

