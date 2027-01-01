import { parseDocument } from "yaml";
import type { Market } from "../providers/types.ts";
import { DEFAULT_AUDIT_PAGES, MAX_AUDIT_PAGES } from "../audit/crawl.ts";
import { openRouterKey, SURFACES, type PriceCeiling } from "../surfaces.ts";
import { validProperty } from "../tracking/search-console.ts";
import { WORKSPACE_FORMAT } from "./files.ts";
import { placeKey, questionId, questionIdOf, questionKey } from "./question-id.ts";

/**
 * Readers for the workspace files. Each returns what it could read plus a
 * list of issues written for a person, not a parser:
 *   todo     not filled in yet
 *   warn     works, but probably not what you meant
 *   problem  can't be used until it's fixed
 */
export type Level = "todo" | "warn" | "problem";
export type Issue = { level: Level; message: string; fix?: string };
export type Parsed<T> = { value: T; issues: Issue[] };

export const INTENTS = ["recommendation", "comparison", "alternatives", "pricing", "problem"] as const;
export type Intent = (typeof INTENTS)[number];

export type Settings = {
  format: number;
  /** Assistants' keys, as in SURFACES, or a model's own (openRouterKey). */
  assistants: string[];
  /** The most each model named in the settings may charge, by its assistant's key; missing when none is named. */
  priceCeilings?: Record<string, PriceCeiling>;
  /** How many times each question is asked on each assistant per check. */
  answersPerQuestion: number;
  caps: {
    perRunUsd: number;
    perMonthUsd: number;
    /** The most answers asked in a calendar month (UTC), whatever they cost; missing when there's no such ceiling. */
    answersPerMonth?: number;
  };
  /** Google Search Console property, such as sc-domain:example.com (optional). */
  searchConsole: string | null;
  /**
   * The content plan's pace: pieces of writing a week, and the days they're planned for.
   * `improvementsPerWeek`: existing pages improved a week, on a pace of their own (missing: the runs
   * improve none, and they share the articles' days, as before there was such a setting).
   * `improvementsLive`: an approved improvement goes live on WordPress or Webflow at once, not as a waiting change.
   */
  content: { perWeek: number; days: string[]; improvementsPerWeek?: number; improvementsLive?: boolean };
  /** Days between readings of the site for the brand brief, once it has been read (missing or 0: only when asked). */
  briefEveryDays?: number;
  /** Where approved pieces go as drafts. Credentials live in .env. */
  publish: {
    /** format "html": a static page at <content_dir, default public>/<slug>/index.html, for sites without a Markdown blog. */
    repo: { path: string; contentDir: string | null; base: string | null; format: "markdown" | "html" } | null;
    wordpress: { url: string } | null;
    /** The collection drafts go to, the site its images go to (found from the token when left out) and the image field that takes the cover (found when left out). */
    webflow: { collectionId: string | null; siteId: string | null; imageField: string | null } | null;
    indexnow: boolean;
  };
  /** Running unattended (`answerkit run`, daily): which days do what. */
  schedule: {
    track: string[];
    /** Times of day (HH:MM, this computer's) on tracking days, in order: each is a check of its own. Missing: one check a day, whenever the run starts. */
    times?: string[];
    write: string[];
    writerModel: string;
    publish: string[];
    fix: string[];
    audit: string[];
  };
  /** Optional add-ons. Google Analytics 4 property id (digits), for AI visits per page. */
  analytics: string | null;
  /** Bing Webmaster Tools site, as Bing names it (https://www.example.com/). */
  bing: string | null;
  /**
   * Where the questions are asked from: one market per workspace (a country, and a region and city if
   * wanted), passed to each assistant whose access takes one and kept on each answer. Null: none given,
   * so each assistant uses its own default (ChatGPT's is the United States).
   */
  market?: Market | null;
  /** Keyword data (DataForSEO): where and in which language searches are counted. */
  keywords: { location: string; language: string | null; research: boolean; maxDifficulty: number; minVolume: number };
  /** Images for pieces: a cover drawn in the site's colours (svg) or none, and charts from the draft's tables. */
  images: { covers: "svg" | "none"; charts: boolean; colors: string[] };
  /** The one-line offer to host it on Growth Avenue, at four moments; false turns it off everywhere. */
  offers: boolean;
  /**
   * Alerts after each check (a clear fall in visibility, a competitor's clear rise, a wrong statement and so on):
   * at the top of the report and in the run's log. Optional; read as true unless `alerts: false`.
   */
  alerts?: boolean;
  /**
   * llms.txt and what AI may do with the pages: may assistants read them to answer people, may AI makers train on them
   * (null: not chosen, so robots.txt names no AI crawler), and how the files reach the site (ask: a draft pull request;
   * auto: committed without asking; off: written in the workspace only), and whether a site that can makes the file
   * itself from its own posts (live: a route on Next.js and Astro) rather than taking a copy.
   * Always set by parseSettings.
   */
  llms?: { aiAnswers: boolean | null; aiTraining: boolean | null; send: "ask" | "auto" | "off"; live: boolean };
  /** The site audit: how many pages its crawl reads at most (later crawls fetch only what changed). Always set by parseSettings. */
  audit?: { pages: number };
};

const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export type Profile = {
  name: string;
  aliases: string[];
  site: string;
  domains: string[];
  summary: string;
  audience: string;
  markets: string[];
  languages: string[];
  action: string;
  /** What an AI agent or a developer can use (an MCP server, an API, an agent card), as the owner lists it; left out when there's none. */
  forAgents?: { name: string; url: string; about: string }[];
  /** What is sold, one by one; left out when none is listed, as the three below are. Prices are facts (facts.md), in one place. */
  offers?: { name: string; about: string }[];
  /** The groups of people who buy: who they are, what they want to get done and what they ask first. */
  customers?: { name: string; who: string; wants: string; asks: string[] }[];
  /** Why customers choose the business, a line each. */
  whyUs?: string[];
  /** Who it isn't for, a line each. */
  notFor?: string[];
};

/**
 * `paused` questions stay in the file (and in past checks) but aren't asked in new checks.
 * `topic` (one) and `tags` (several) group questions in the report; setup drafts the topics.
 */
export type Question = {
  text: string;
  intent: Intent | null;
  language: string | null;
  source: string | null;
  paused: boolean;
  topic?: string | null;
  tags?: string[];
  /** Written once the question has been reworded: its first wording's, so its history stays one. Left out, it's worked out from the words. */
  id?: string;
  /** Its earlier wordings, oldest first. */
  was?: string[];
  /** Where this question is asked from, over `market:` in answerkit.yaml. */
  market?: Market;
};

export type Competitor = { name: string; aliases: string[]; domains: string[]; source: string | null };

/**
 * One line of the fact base. `never-claim` lines come from a section whose
 * heading says what you never claim; they are rules, not facts.
 */
export type Fact = {
  line: number;
  section: string;
  text: string;
  status: "sourced" | "unknown" | "to-confirm" | "unsourced" | "never-claim";
  source: string | null;
};

export type LogEntry = { at: string; command: string; [key: string]: unknown };

export const DEFAULT_SETTINGS: Settings = {
  format: WORKSPACE_FORMAT,
  assistants: [],
  answersPerQuestion: 2,
  caps: { perRunUsd: 2, perMonthUsd: 10 },
  searchConsole: null,
  content: { perWeek: 2, days: ["monday", "thursday"] },
  publish: { repo: null, wordpress: null, webflow: null, indexnow: false },
  schedule: { track: ["monday"], write: ["monday", "thursday"], writerModel: "gpt-5.6-terra", publish: ["document"], fix: [], audit: [] },
  analytics: null,
  bing: null,
  keywords: { location: "United States", language: null, research: true, maxDifficulty: 60, minVolume: 10 },
  images: { covers: "svg", charts: true, colors: [] },
  offers: true,
  alerts: true,
  llms: { aiAnswers: null, aiTraining: null, send: "ask", live: true },
  audit: { pages: DEFAULT_AUDIT_PAGES },
};

const LANGUAGE = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i;

const describe = (value: unknown) => (Array.isArray(value) ? "a list" : value === null ? "empty" : `${typeof value === "object" ? "a group of fields" : typeof value}`);

/** Parses YAML, turning syntax errors into issues. Undefined when the file can't be read. */
function parseYaml(text: string, issues: Issue[]): unknown {
  const doc = parseDocument(text, { prettyErrors: true, uniqueKeys: true });
  if (doc.errors.length) {
    for (const error of doc.errors) {
      issues.push({
        level: "problem",
        message: `isn't valid YAML: ${error.message.split("\n")[0]}`,
        fix: "Check the indentation and quotes on that line. Text containing a colon needs quotes.",
      });
    }
    return undefined;
  }
  return doc.toJS();
}

type Bag = Record<string, unknown>;

/** Reads typed fields from a YAML mapping, collecting issues as it goes. */
class Reader {
  readonly obj: Bag;
  readonly where: string;
  readonly issues: Issue[];
  readonly known = new Set<string>();

  constructor(obj: Bag, where: string, issues: Issue[]) {
    this.obj = obj;
    this.where = where;
    this.issues = issues;
  }

  problem(message: string, fix?: string) {
    this.issues.push({ level: "problem", message: `${this.where}${message}`, fix });
  }

  text(key: string): string {
    this.known.add(key);
    const value = this.obj[key];
    if (value === undefined || value === null) return "";
    if (typeof value === "string") return value.trim();
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    this.problem(`\`${key}\` should be text, but it is ${describe(value)}.`);
    return "";
  }

  list(key: string): string[] {
    this.known.add(key);
    const value = this.obj[key];
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
      this.problem(`\`${key}\` should be a list.`, `Write it as a list, for example: ${key}: [first, second]`);
      return [];
    }
    const out: string[] = [];
    for (const item of value) {
      if (typeof item === "string" && item.trim()) out.push(item.trim());
      else if (typeof item === "number") out.push(String(item));
      else if (item !== null && item !== "") this.problem(`\`${key}\` should list text only.`);
    }
    return [...new Set(out)];
  }

  number(key: string, fallback: number, check: { min: number; max?: number; integer?: boolean }): number {
    this.known.add(key);
    const value = this.obj[key];
    if (value === undefined || value === null) return fallback;
    const ok =
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= check.min &&
      (check.max === undefined || value <= check.max) &&
      (!check.integer || Number.isInteger(value));
    if (ok) return value;
    const range = check.max === undefined ? `${check.min} or more` : `from ${check.min} to ${check.max}`;
    this.problem(`\`${key}\` should be ${check.integer ? "a whole number" : "a number"} ${range}.`);
    return fallback;
  }

  /** Warns about fields this version doesn't know, which are usually typos. */
  unknownFields() {
    for (const key of Object.keys(this.obj)) {
      if (!this.known.has(key)) {
        this.issues.push({
          level: "warn",
          message: `${this.where}unknown field \`${key}\` is ignored.`,
          fix: "Check the spelling against the comments in the file.",
        });
      }
    }
  }
}

/** The top of a YAML file as a mapping. An empty file is an empty mapping. */
function mapping(data: unknown, issues: Issue[]): Bag | null {
  if (data === undefined) return null;
  if (data === null) return {};
  if (typeof data === "object" && !Array.isArray(data)) return data as Bag;
  issues.push({ level: "problem", message: `should hold \`name: value\` fields, but it holds ${describe(data)}.` });
  return null;
}

function checkDomains(reader: Reader, key: string, domains: string[]) {
  for (const domain of domains) {
    if (/[/:]/.test(domain)) {
      reader.problem(`\`${key}\` has "${domain}", which isn't a bare domain.`, "Write the domain only, such as example.com, without https:// or a path.");
    } else if (!DOMAIN.test(domain)) {
      reader.problem(`\`${key}\` has "${domain}", which doesn't look like a domain.`);
    }
  }
  return domains.map((domain) => domain.toLowerCase().replace(/^www\./, ""));
}

const EXAMPLE_MODEL = "mistralai/mistral-large";
const CEILING_EXAMPLE = `In dollars per million tokens (openrouter.ai/models has each model's): price_ceilings: { "${EXAMPLE_MODEL}": { input: 2, output: 6 } }`;

export function parseSettings(text: string): Parsed<Settings> {
  const issues: Issue[] = [];
  const obj = mapping(parseYaml(text, issues), issues);
  if (!obj) return { value: { ...DEFAULT_SETTINGS }, issues };
  const reader = new Reader(obj, "", issues);

  reader.known.add("format");
  let format = WORKSPACE_FORMAT;
  if (obj.format === undefined) {
    reader.problem("`format` is missing.", `Add \`format: ${WORKSPACE_FORMAT}\` as the first line.`);
  } else if (obj.format !== WORKSPACE_FORMAT) {
    format = Number(obj.format);
    reader.problem(
      `\`format: ${String(obj.format)}\` isn't one this version of Answerkit reads (it reads format ${WORKSPACE_FORMAT}).`,
      "Update Answerkit: npx answerkit@latest doctor",
    );
  }

  // What a model named in `assistants` may charge: the kit has no list price for it, so the caps need one.
  reader.known.add("price_ceilings");
  const ceilings = new Map<string, PriceCeiling>();
  if (obj.price_ceilings !== undefined && obj.price_ceilings !== null) {
    if (typeof obj.price_ceilings !== "object" || Array.isArray(obj.price_ceilings)) reader.problem("`price_ceilings` should hold a model and its prices on each line.", CEILING_EXAMPLE);
    else
      for (const [model, value] of Object.entries(obj.price_ceilings as Record<string, unknown>)) {
        const { input, output } = (value ?? {}) as { input?: unknown; output?: unknown };
        const price = (amount: unknown): amount is number => typeof amount === "number" && Number.isFinite(amount) && amount >= 0 && amount <= 1000;
        if (price(input) && price(output)) ceilings.set(model.toLowerCase(), { input, output });
        else reader.problem(`\`price_ceilings\` for "${model}" needs \`input\` and \`output\`: dollars per million tokens, from 0 to 1000.`, CEILING_EXAMPLE);
      }
  }
  const priceCeilings: Record<string, PriceCeiling> = {};
  const assistants = reader.list("assistants").flatMap((name) => {
    if (Object.hasOwn(SURFACES, name)) return [name];
    if (name.startsWith("openrouter:")) {
      const named = openRouterKey(name);
      if (!named) {
        reader.problem(`\`assistants\` has "${name}", which doesn't name a model.`, "Write it as OpenRouter does: openrouter:<maker>/<model>, with @memory at the end to ask it without search.");
        return [];
      }
      const ceiling = ceilings.get(named.model);
      if (!ceiling) {
        reader.problem(`"${name}" has no price ceiling, so it isn't asked.`, `Say the most it may charge. ${CEILING_EXAMPLE.replace(EXAMPLE_MODEL, named.model)}`);
        return [];
      }
      priceCeilings[named.key] = ceiling;
      return [named.key];
    }
    reader.problem(`\`assistants\` has "${name}", which isn't an assistant Answerkit knows.`, `Use any of: ${Object.keys(SURFACES).join(", ")}, or openrouter:<maker>/<model>.`);
    return [];
  });
  if (!assistants.length && !issues.some((issue) => issue.message.includes("`assistants`"))) {
    issues.push({ level: "todo", message: "No assistants chosen.", fix: "List at least one under `assistants:`." });
  }

  const answersPerQuestion = reader.number("answers_per_question", DEFAULT_SETTINGS.answersPerQuestion, { min: 1, max: 10, integer: true });

  reader.known.add("caps");
  const caps = { ...DEFAULT_SETTINGS.caps };
  const rawCaps = obj.caps;
  if (rawCaps !== undefined && rawCaps !== null) {
    if (typeof rawCaps !== "object" || Array.isArray(rawCaps)) {
      reader.problem("`caps` should hold `per_run_usd` and `per_month_usd` (and `answers_per_month`, if wanted).");
    } else {
      const capReader = new Reader(rawCaps as Bag, "caps: ", issues);
      caps.perRunUsd = capReader.number("per_run_usd", caps.perRunUsd, { min: 0 });
      caps.perMonthUsd = capReader.number("per_month_usd", caps.perMonthUsd, { min: 0 });
      const answers = capReader.number("answers_per_month", -1, { min: 0, integer: true });
      // A ceiling that can't be read must not turn into none at all.
      if (answers >= 0) caps.answersPerMonth = answers;
      else if ((rawCaps as Bag).answers_per_month !== undefined && (rawCaps as Bag).answers_per_month !== null) caps.answersPerMonth = 0;
      capReader.unknownFields();
      if (caps.perRunUsd > caps.perMonthUsd) {
        issues.push({
          level: "warn",
          message: "caps: `per_run_usd` is higher than `per_month_usd`, so the monthly cap is the one that applies.",
        });
      }
    }
  }

  const searchConsole = reader.text("search_console") || null;
  if (searchConsole && !validProperty(searchConsole)) {
    reader.problem(
      `\`search_console\` is "${searchConsole}", which isn't a Search Console property.`,
      "Write it as Search Console names it: sc-domain:example.com for a domain property, or https://www.example.com/ for a URL-prefix one.",
    );
  }

  reader.known.add("content");
  const content: Settings["content"] = { ...DEFAULT_SETTINGS.content, days: [...DEFAULT_SETTINGS.content.days] };
  const rawContent = obj.content;
  if (rawContent !== undefined && rawContent !== null) {
    if (typeof rawContent !== "object" || Array.isArray(rawContent)) {
      reader.problem("`content` should hold `per_week` and `days`.");
    } else {
      const contentReader = new Reader(rawContent as Bag, "content: ", issues);
      content.perWeek = contentReader.number("per_week", content.perWeek, { min: 0, max: 21, integer: true });
      if ((rawContent as Bag).improvements_per_week !== undefined) content.improvementsPerWeek = contentReader.number("improvements_per_week", 0, { min: 0, max: 21, integer: true });
      const live = (rawContent as Bag).improvements_live;
      contentReader.known.add("improvements_live");
      if (live !== undefined && live !== null) {
        if (typeof live === "boolean") content.improvementsLive = live;
        else contentReader.problem("`improvements_live` should be true or false.", "true puts an approved improvement live on WordPress or Webflow at once; false leaves it there as a change to publish.");
      }
      const rawDays = (rawContent as Bag).days;
      const days = (typeof rawDays === "string" ? [rawDays] : contentReader.list("days")).map((day) => day.toLowerCase()).flatMap((day) => (day === "daily" ? WEEKDAY_NAMES : [day]));
      contentReader.known.add("days");
      for (const day of days.filter((item) => !WEEKDAY_NAMES.includes(item))) {
        contentReader.problem(`\`days\` has "${day}", which isn't a day of the week.`, "Write days in full, such as monday or thursday.");
      }
      const known = days.filter((day) => WEEKDAY_NAMES.includes(day));
      if (known.length) content.days = [...new Set(known)];
      contentReader.unknownFields();
    }
  }

  reader.known.add("brief");
  let briefEveryDays: number | undefined;
  const rawBrief = obj.brief;
  if (rawBrief !== undefined && rawBrief !== null) {
    if (typeof rawBrief !== "object" || Array.isArray(rawBrief)) reader.problem("`brief` should hold `every_days`.");
    else {
      const briefReader = new Reader(rawBrief as Bag, "brief: ", issues);
      briefEveryDays = briefReader.number("every_days", 0, { min: 0, max: 365, integer: true });
      briefReader.unknownFields();
    }
  }

  reader.known.add("publish");
  const publish: Settings["publish"] = { repo: null, wordpress: null, webflow: null, indexnow: false };
  const rawPublish = obj.publish;
  if (rawPublish !== undefined && rawPublish !== null) {
    if (typeof rawPublish !== "object" || Array.isArray(rawPublish)) {
      reader.problem("`publish` should hold `repo`, `wordpress`, `webflow` or `indexnow`.");
    } else {
      const publishReader = new Reader(rawPublish as Bag, "publish: ", issues);
      const section = (key: string) => {
        publishReader.known.add(key);
        const value = (rawPublish as Bag)[key];
        if (value === undefined || value === null) return null;
        if (typeof value !== "object" || Array.isArray(value)) {
          publishReader.problem(`\`${key}\` should hold its settings, indented below it.`);
          return null;
        }
        return new Reader(value as Bag, `publish: ${key}: `, issues);
      };
      const repo = section("repo");
      if (repo) {
        const repoPath = repo.text("path");
        const contentDir = repo.text("content_dir") || null;
        const base = repo.text("base") || null;
        const format = (repo.text("format") || "markdown").toLowerCase();
        if (format !== "markdown" && format !== "html") repo.problem(`\`format\` is "${format}".`, "Use markdown (a post file for the site's blog) or html (a static page, for sites without a Markdown blog).");
        if (!repoPath) repo.problem("`path` is missing.", "Set it to the site's repository folder, relative to this one, such as ../website");
        else publish.repo = { path: repoPath, contentDir, base, format: format === "html" ? "html" : "markdown" };
        repo.unknownFields();
      }
      const wordpress = section("wordpress");
      if (wordpress) {
        const url = wordpress.text("url");
        if (!/^https?:\/\/[^\s/]+/i.test(url)) wordpress.problem("`url` should be the site's address, such as https://example.com");
        else publish.wordpress = { url: url.replace(/\/+$/, "") };
        wordpress.unknownFields();
      }
      const webflow = section("webflow");
      if (webflow) {
        publish.webflow = { collectionId: webflow.text("collection_id") || null, siteId: webflow.text("site_id") || null, imageField: webflow.text("image_field") || null };
        webflow.unknownFields();
      }
      publishReader.known.add("indexnow");
      const indexnow = (rawPublish as Bag).indexnow;
      if (indexnow !== undefined && typeof indexnow !== "boolean") publishReader.problem("`indexnow` should be true or false.");
      publish.indexnow = indexnow === true;
      publishReader.unknownFields();
    }
  }

  reader.known.add("schedule");
  const schedule: Settings["schedule"] = { ...DEFAULT_SETTINGS.schedule };
  const rawSchedule = obj.schedule;
  if (rawSchedule !== undefined && rawSchedule !== null) {
    if (typeof rawSchedule !== "object" || Array.isArray(rawSchedule)) {
      reader.problem("`schedule` should hold `track`, `times`, `write`, `writer_model` or `publish`.");
    } else {
      const scheduleReader = new Reader(rawSchedule as Bag, "schedule: ", issues);
      const days = (key: string, extra: string[] = []) => {
        if (!(key in (rawSchedule as Bag))) return null;
        const raw = (rawSchedule as Bag)[key];
        scheduleReader.known.add(key);
        const list = (typeof raw === "string" ? [raw] : scheduleReader.list(key)).map((day) => day.toLowerCase()).flatMap((day) => (day === "daily" ? WEEKDAY_NAMES : [day]));
        const allowed = [...WEEKDAY_NAMES, ...extra];
        for (const day of list.filter((item) => !allowed.includes(item))) {
          scheduleReader.problem(`\`${key}\` has "${day}", which isn't a day of the week${extra.length ? ` or ${extra.join(", ")}` : ""}.`, `Write days in full, such as monday${extra.length ? `, or ${extra.join(", ")}` : ""}, or [] for never.`);
        }
        return list.filter((day) => allowed.includes(day));
      };
      // "rechecks": a check on the days a published piece's re-check falls due, instead of (or as well as) weekdays.
      schedule.track = days("track", ["rechecks"]) ?? schedule.track;
      const times = scheduleReader.list("times").flatMap((time) => {
        const [, hour, minute] = time.match(/^(\d{1,2}):(\d{2})$/) ?? [];
        if (hour !== undefined && Number(hour) < 24 && Number(minute) < 60) return [`${hour.padStart(2, "0")}:${minute}`];
        scheduleReader.problem(`\`times\` has "${time}", which isn't a time of day.`, "Write times on a 24-hour clock, such as [07:00, 19:00].");
        return [];
      });
      if (times.length) schedule.times = [...new Set(times)].sort();
      schedule.write = days("write") ?? schedule.write;
      // A fix a day (or on the days given), and re-audits to see which fixes have landed.
      schedule.fix = days("fix") ?? schedule.fix;
      schedule.audit = days("audit") ?? schedule.audit;
      schedule.writerModel = scheduleReader.text("writer_model") || schedule.writerModel;
      if ("publish" in (rawSchedule as Bag)) {
        const targets = scheduleReader.list("publish");
        for (const target of targets.filter((item) => !["repo", "wordpress", "webflow", "document"].includes(item))) {
          scheduleReader.problem(`\`publish\` has "${target}", which isn't a target.`, "Use repo, wordpress, webflow or document.");
        }
        schedule.publish = targets.filter((target) => ["repo", "wordpress", "webflow", "document"].includes(target));
      }
      scheduleReader.unknownFields();
    }
  }

  // Optional add-ons.
  let analytics = reader.text("analytics").replace(/^properties\//, "") || null;
  if (analytics && !/^\d{6,12}$/.test(analytics)) {
    reader.problem(`\`analytics\` is "${analytics}", which isn't a Google Analytics 4 property id.`, "Use the property's number, as in Admin > Property details, such as 123456789.");
    analytics = null;
  }
  let bing = reader.text("bing") || null;
  if (bing && !/^https?:\/\/[^\s/]+\/?(\S*)$/i.test(bing)) {
    reader.problem(`\`bing\` is "${bing}", which isn't a site address.`, "Write the site as Bing Webmaster Tools lists it, such as https://www.example.com/.");
    bing = null;
  } else if (bing && !bing.endsWith("/")) bing = `${bing}/`;
  reader.known.add("market");
  const market = parseMarket(obj.market, reader, "", issues);
  reader.known.add("keywords");
  const keywords: Settings["keywords"] = { ...DEFAULT_SETTINGS.keywords };
  const rawKeywords = obj.keywords;
  if (rawKeywords !== undefined && rawKeywords !== null) {
    if (typeof rawKeywords !== "object" || Array.isArray(rawKeywords)) {
      reader.problem("`keywords` should hold `location` and `language`.");
    } else {
      const keywordReader = new Reader(rawKeywords as Bag, "keywords: ", issues);
      keywords.location = keywordReader.text("location") || keywords.location;
      const language = keywordReader.text("language");
      if (language && !LANGUAGE.test(language)) keywordReader.problem(`\`language\` is "${language}", which isn't a language code.`, "Use a code such as en or de.");
      else keywords.language = language || null;
      const research = (rawKeywords as Bag).research;
      keywordReader.known.add("research");
      if (research !== undefined && typeof research !== "boolean") keywordReader.problem("`research` should be true or false.");
      keywords.research = research !== false;
      keywords.maxDifficulty = keywordReader.number("max_difficulty", keywords.maxDifficulty, { min: 0, max: 100, integer: true });
      keywords.minVolume = keywordReader.number("min_volume", keywords.minVolume, { min: 0, integer: true });
      keywordReader.unknownFields();
    }
  }

  reader.known.add("offers");
  const rawOffers = obj.offers;
  if (rawOffers !== undefined && rawOffers !== null && typeof rawOffers !== "boolean") reader.problem("`offers` should be true or false.");
  const offers = rawOffers !== false;

  reader.known.add("alerts");
  const rawAlerts = obj.alerts;
  const alertsOff = rawAlerts === false || (typeof rawAlerts === "string" && /^(off|no|none|false)$/i.test(rawAlerts.trim()));
  if (rawAlerts !== undefined && rawAlerts !== null && typeof rawAlerts !== "boolean" && !alertsOff) reader.problem("`alerts` should be true or false.");
  const alerts = !alertsOff;

  reader.known.add("images");
  const images: Settings["images"] = { ...DEFAULT_SETTINGS.images, colors: [] };
  const rawImages = obj.images;
  if (rawImages !== undefined && rawImages !== null) {
    if (typeof rawImages !== "object" || Array.isArray(rawImages)) {
      reader.problem("`images` should hold `covers`, `charts` or `colors`.");
    } else {
      const imageReader = new Reader(rawImages as Bag, "images: ", issues);
      const covers = (imageReader.text("covers") || images.covers).toLowerCase();
      if (covers === "svg" || covers === "none") images.covers = covers;
      else imageReader.problem(`\`covers\` is "${covers}".`, "Use svg (drawn in the site's colours) or none.");
      const charts = (rawImages as Bag).charts;
      imageReader.known.add("charts");
      if (charts !== undefined && typeof charts !== "boolean") imageReader.problem("`charts` should be true or false.");
      images.charts = charts !== false;
      for (const color of imageReader.list("colors")) {
        if (/^#[0-9a-f]{6}$/i.test(color)) images.colors.push(color.toLowerCase());
        else imageReader.problem(`\`colors\` has "${color}", which isn't a colour like #1a56db.`);
      }
      imageReader.unknownFields();
    }
  }

  reader.known.add("llms");
  const llms: NonNullable<Settings["llms"]> = { aiAnswers: null, aiTraining: null, send: "ask", live: true };
  const rawLlms = obj.llms;
  if (rawLlms !== undefined && rawLlms !== null) {
    if (typeof rawLlms !== "object" || Array.isArray(rawLlms)) {
      reader.problem("`llms` should hold `ai_answers`, `ai_training`, `send` or `live`.");
    } else {
      const llmsReader = new Reader(rawLlms as Bag, "llms: ", issues);
      const yesNo = (key: string): boolean | null => {
        llmsReader.known.add(key);
        const value = (rawLlms as Bag)[key];
        if (value === undefined || value === null || value === "") return null;
        if (typeof value === "boolean") return value;
        if (typeof value === "string" && /^(yes|no)$/i.test(value)) return value.toLowerCase() === "yes";
        llmsReader.problem(`\`${key}\` is "${String(value)}".`, "Use yes or no.");
        return null;
      };
      llms.aiAnswers = yesNo("ai_answers");
      llms.aiTraining = yesNo("ai_training");
      const send = (llmsReader.text("send") || "ask").toLowerCase();
      if (send === "ask" || send === "auto" || send === "off") llms.send = send;
      else llmsReader.problem(`\`send\` is "${send}".`, "Use ask (a draft pull request), auto (committed without asking) or off.");
      llms.live = yesNo("live") ?? true;
      llmsReader.unknownFields();
    }
  }

  reader.known.add("audit");
  const audit: NonNullable<Settings["audit"]> = { pages: DEFAULT_AUDIT_PAGES };
  const rawAudit = obj.audit;
  if (rawAudit !== undefined && rawAudit !== null) {
    if (typeof rawAudit !== "object" || Array.isArray(rawAudit)) {
      reader.problem("`audit` should hold `pages`.");
    } else {
      const auditReader = new Reader(rawAudit as Bag, "audit: ", issues);
      audit.pages = auditReader.number("pages", audit.pages, { min: 1, max: MAX_AUDIT_PAGES, integer: true });
      auditReader.unknownFields();
    }
  }

  reader.unknownFields();
  return {
    value: { format, assistants, answersPerQuestion, caps, ...(Object.keys(priceCeilings).length ? { priceCeilings } : {}), ...(market ? { market } : {}), searchConsole: searchConsole && validProperty(searchConsole) ? searchConsole : null, content, ...(briefEveryDays === undefined ? {} : { briefEveryDays }), publish, schedule, analytics, bing, keywords, images, offers, alerts, llms, audit },
    issues,
  };
}

export function parseProfile(text: string): Parsed<Profile> {
  const issues: Issue[] = [];
  const empty: Profile = { name: "", aliases: [], site: "", domains: [], summary: "", audience: "", markets: [], languages: [], action: "" };
  const obj = mapping(parseYaml(text, issues), issues);
  if (!obj) return { value: empty, issues };
  const reader = new Reader(obj, "", issues);

  const profile: Profile = {
    name: reader.text("name"),
    aliases: reader.list("aliases"),
    site: reader.text("site"),
    domains: [],
    summary: reader.text("summary"),
    audience: reader.text("audience"),
    markets: reader.list("markets"),
    languages: reader.list("languages").map((code) => code.toLowerCase()),
    action: reader.text("action"),
  };
  profile.domains = checkDomains(reader, "domains", reader.list("domains"));

  reader.known.add("for_agents");
  const rawDoors = obj.for_agents;
  if (rawDoors !== undefined && rawDoors !== null) {
    if (!Array.isArray(rawDoors)) reader.problem("`for_agents` should be a list, with each item starting with \"- \".");
    else {
      const doors: NonNullable<Profile["forAgents"]> = [];
      rawDoors.forEach((item, index) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          reader.problem(`\`for_agents\` item ${index + 1} should hold \`name\`, \`url\` and \`about\`.`);
          return;
        }
        const doorReader = new Reader(item as Bag, `for_agents ${index + 1}: `, issues);
        const door = { name: doorReader.text("name"), url: doorReader.text("url"), about: doorReader.text("about") };
        doorReader.unknownFields();
        try {
          if (!/^https?:$/.test(new URL(door.url).protocol)) throw new Error("not http");
        } catch {
          doorReader.problem(`\`url\` is "${door.url}", which isn't a web address.`, "Write the full address, such as https://example.com/mcp");
          return;
        }
        doors.push(door);
      });
      if (doors.length) profile.forAgents = doors;
    }
  }

  /** A list of groups of fields; an item that isn't one, or has no name, is a problem. */
  const groups = <T>(key: string, holds: string, read: (item: Reader) => T & { name: string }): T[] | undefined => {
    reader.known.add(key);
    const raw = obj[key];
    if (raw === undefined || raw === null) return undefined;
    if (!Array.isArray(raw)) {
      reader.problem(`\`${key}\` should be a list, with each item starting with "- ".`);
      return undefined;
    }
    const out = raw.flatMap((item, index) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        reader.problem(`\`${key}\` item ${index + 1} should hold ${holds}.`);
        return [];
      }
      const itemReader = new Reader(item as Bag, `${key} ${index + 1}: `, issues);
      const value = read(itemReader);
      itemReader.unknownFields();
      if (!value.name) {
        itemReader.problem("`name` is missing.");
        return [];
      }
      return [value];
    });
    return out.length ? out : undefined;
  };
  const offers = groups("offers", "`name` and `about`", (item) => ({ name: item.text("name"), about: item.text("about") }));
  const customers = groups("customers", "`name`, `who`, `wants` and `asks`", (item) => ({ name: item.text("name"), who: item.text("who"), wants: item.text("wants"), asks: item.list("asks") }));
  if (offers) profile.offers = offers;
  if (customers) profile.customers = customers;
  const whyUs = reader.list("why_us");
  const notFor = reader.list("not_for");
  if (whyUs.length) profile.whyUs = whyUs;
  if (notFor.length) profile.notFor = notFor;

  const todo = (message: string, fix: string) => issues.push({ level: "todo", message, fix });
  if (!profile.name) todo("No brand name yet.", "Set `name` to your brand as buyers write it.");
  if (!profile.site) {
    todo("No website yet.", "Set `site` to your home page, such as https://example.com");
  } else {
    try {
      const url = new URL(profile.site);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("not http");
    } catch {
      reader.problem(`\`site\` is "${profile.site}", which isn't a web address.`, "Write the full address, such as https://example.com");
    }
  }
  if (!profile.summary) todo("No summary of what you sell yet.", "Set `summary` to a sentence or two.");
  if (!profile.audience) todo("No audience yet.", "Set `audience` to who buys from you.");
  if (!profile.action) todo("No buyer action yet.", "Set `action` to what you want a buyer to do, such as \"book a demo\".");
  if (!profile.languages.length) {
    todo("No languages yet.", "Set `languages` to the codes your site is written in, such as [en] or [en, ar].");
  }
  for (const code of profile.languages) {
    if (!LANGUAGE.test(code)) reader.problem(`\`languages\` has "${code}", which isn't a language code.`, "Use codes such as en, ar or pt-br.");
  }

  reader.unknownFields();
  return { value: profile, issues };
}

/** Items of the one list a YAML file holds, such as `questions:`. */
function listOf(data: unknown, key: string, issues: Issue[]): unknown[] | null {
  const obj = mapping(data, issues);
  if (!obj) return null;
  const reader = new Reader(obj, "", issues);
  reader.known.add(key);
  reader.unknownFields();
  const items = obj[key];
  if (items === undefined || items === null) return [];
  if (!Array.isArray(items)) {
    issues.push({ level: "problem", message: `\`${key}\` should be a list, with each item starting with "- ".` });
    return null;
  }
  return items;
}

/** A `market:` block: a country, and a region, city and language if wanted. */
function parseMarket(raw: unknown, reader: Reader, where: string, issues: Issue[]): Market | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    reader.problem("`market` should hold `country`, and `region`, `city` and `language` if wanted.", "For example: market: { country: GB, city: London, language: en }");
    return null;
  }
  const marketReader = new Reader(raw as Bag, `${where}market: `, issues);
  const country = marketReader.text("country").toUpperCase();
  const region = marketReader.text("region");
  const city = marketReader.text("city");
  const language = marketReader.text("language").toLowerCase();
  marketReader.unknownFields();
  if (!/^[A-Z]{2}$/.test(country)) marketReader.problem(country ? `\`country\` is "${country}", which isn't a two-letter country code.` : "has no `country`.", "Use the two-letter code, such as US, GB or DE.");
  else if (language && !LANGUAGE.test(language)) marketReader.problem(`\`language\` is "${language}", which isn't a language code.`, "Use a code such as en or de.");
  else return { country, region: region || null, city: city || null, language: language || null };
  return null;
}

export function parseQuestions(text: string): Parsed<Question[]> {
  const issues: Issue[] = [];
  const items = listOf(parseYaml(text, issues), "questions", issues);
  if (!items) return { value: [], issues };

  const questions: Question[] = [];
  const seen = new Set<string>();
  items.forEach((item, index) => {
    const where = `question ${index + 1}: `;
    if (item === null) return;
    const reader = new Reader(typeof item === "object" && !Array.isArray(item) ? (item as Bag) : { text: item }, where, issues);
    const textValue = reader.text("text");
    const intent = reader.text("intent").toLowerCase();
    const language = reader.text("language").toLowerCase();
    const source = reader.text("source");
    const topic = reader.text("topic");
    const tags = [...new Set(reader.list("tags").map((tag) => tag.trim()).filter(Boolean))];
    reader.known.add("paused");
    const paused = typeof item === "object" && item !== null && !Array.isArray(item) ? (item as Bag).paused : undefined;
    if (paused !== undefined && paused !== null && typeof paused !== "boolean") reader.problem("`paused` should be true or false.");
    reader.known.add("market");
    const market = parseMarket(typeof item === "object" && !Array.isArray(item) ? (item as Bag).market : undefined, reader, where, issues);
    let id = reader.text("id");
    if (id && !/^[A-Za-z0-9][\w.-]{0,63}$/.test(id)) {
      reader.problem(`\`id\` is "${id}", which isn't one Answerkit can use.`, "Leave it out, or use letters, numbers and dashes. Rewording a question keeps its id: npx answerkit questions --reword.");
      id = "";
    }
    const was = reader.list("was").map((wording) => wording.trim()).filter(Boolean);
    if (typeof item === "object" && !Array.isArray(item)) reader.unknownFields();
    if (!textValue) {
      reader.problem("has no text.", "Each question needs `text:`.");
      return;
    }
    if (intent && !(INTENTS as readonly string[]).includes(intent)) {
      reader.problem(`intent "${intent}" isn't one Answerkit knows.`, `Use one of: ${INTENTS.join(", ")}.`);
    }
    if (language && !LANGUAGE.test(language)) reader.problem(`"${language}" isn't a language code.`);
    // The same words asked from another country are another question.
    const key = `${questionKey(textValue)}\n${placeKey(market)}`;
    if (seen.has(key)) {
      issues.push({ level: "warn", message: `${where}is a repeat of an earlier question.`, fix: "Remove one of them." });
      return;
    }
    seen.add(key);
    questions.push({
      text: textValue,
      intent: (INTENTS as readonly string[]).includes(intent) ? (intent as Intent) : null,
      language: language || null,
      source: source || null,
      paused: paused === true,
      ...(topic ? { topic } : {}),
      ...(tags.length ? { tags } : {}),
      ...(id ? { id } : {}),
      ...(was.length ? { was } : {}),
      ...(market ? { market } : {}),
    });
  });

  // One id, one question: a reworded question's comes first, and one whose words it used to have gets its own.
  const taken = new Set<string>();
  for (const question of [...questions.filter((item) => item.id || item.was), ...questions.filter((item) => !item.id && !item.was)]) {
    if (taken.has(questionIdOf(question))) {
      if (question.id) issues.push({ level: "warn", message: `"${question.text}" has another question's id.`, fix: "Remove its `id`, unless one of them should go." });
      for (let n = 2; taken.has(questionIdOf(question)); n++) question.id = questionId(`${question.text}\n${n}`, question.market);
    }
    taken.add(questionIdOf(question));
  }

  if (!questions.length && !issues.some((issue) => issue.level === "problem")) {
    issues.push({
      level: "todo",
      message: "No buyer questions yet.",
      fix: "Add 10 to 25 questions buyers ask AI assistants while choosing a provider like you.",
    });
  } else if (questions.length && questions.every((question) => question.paused)) {
    issues.push({ level: "todo", message: "Every question is paused, so checks have nothing to ask.", fix: "Remove `paused: true` from the questions to ask." });
  }
  return { value: questions, issues };
}

export function parseCompetitors(text: string): Parsed<Competitor[]> {
  const issues: Issue[] = [];
  const items = listOf(parseYaml(text, issues), "competitors", issues);
  if (!items) return { value: [], issues };

  const competitors: Competitor[] = [];
  items.forEach((item, index) => {
    if (item === null) return;
    const where = `competitor ${index + 1}: `;
    const isObject = typeof item === "object" && !Array.isArray(item);
    const reader = new Reader(isObject ? (item as Bag) : { name: item }, where, issues);
    const name = reader.text("name");
    const aliases = reader.list("aliases");
    const domains = checkDomains(reader, "domains", reader.list("domains"));
    const source = reader.text("source");
    if (isObject) reader.unknownFields();
    if (!name) {
      reader.problem("has no name.", "Each competitor needs `name:`.");
      return;
    }
    competitors.push({ name, aliases, domains, source: source || null });
  });

  if (!competitors.length && !issues.some((issue) => issue.level === "problem")) {
    issues.push({ level: "todo", message: "No competitors yet.", fix: "Add the businesses buyers compare you with." });
  }
  return { value: competitors, issues };
}

const MARKER = /\[(source:\s*([^\]]+)|unknown|to confirm)\]\s*$/i;

/**
 * Reads the fact base: one fact per list item, each ending with where it
 * came from ([source: ...]) or what is known of it ([unknown], [to confirm]).
 * Items starting with "Example:" and anything inside code blocks are skipped.
 */
export function parseFacts(text: string): Parsed<Fact[]> {
  const issues: Issue[] = [];
  const facts: Fact[] = [];
  let section = "";
  let fence: string | null = null;

  text.split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1;
    const fenceMatch = raw.match(/^\s*(```|~~~)/);
    if (fenceMatch) {
      fence = fence === null ? fenceMatch[1] : fence === fenceMatch[1] ? null : fence;
      return;
    }
    if (fence) return;
    const heading = raw.match(/^#{2,6}\s+(.*?)\s*#*\s*$/);
    if (heading) {
      section = heading[1];
      return;
    }
    const item = raw.match(/^\s*[-*+]\s+(.*\S)\s*$/);
    if (!item || /^example:/i.test(item[1])) return;

    const body = item[1];
    if (/never\s+claim/i.test(section)) {
      facts.push({ line, section, text: body, status: "never-claim", source: null });
      return;
    }
    const marker = body.match(MARKER);
    const factText = marker ? body.slice(0, marker.index).trim() : body;
    if (!marker) facts.push({ line, section, text: factText, status: "unsourced", source: null });
    else if (marker[2]) facts.push({ line, section, text: factText, status: "sourced", source: marker[2].trim() });
    else facts.push({ line, section, text: factText, status: /unknown/i.test(marker[1]) ? "unknown" : "to-confirm", source: null });
  });

  const real = facts.filter((fact) => fact.status !== "never-claim");
  if (!real.length) {
    issues.push({ level: "todo", message: "No facts yet.", fix: "Add what you sell, prices and proof, one per line, each with [source: where it came from]." });
  }
  const unsourced = real.filter((fact) => fact.status === "unsourced");
  if (unsourced.length) {
    const lines = unsourced.slice(0, 5).map((fact) => fact.line).join(", ");
    issues.push({
      level: "warn",
      message: `${unsourced.length} ${unsourced.length === 1 ? "fact has" : "facts have"} no source (line ${lines}${unsourced.length > 5 ? ", ..." : ""}).`,
      fix: "End each fact with [source: where it came from], or mark it [unknown] or [to confirm].",
    });
  }
  return { value: facts, issues };
}

/** Reads the run log: one JSON object per line, each with `at` and `command`. */
export function parseLog(text: string): Parsed<LogEntry[]> {
  const issues: Issue[] = [];
  const entries: LogEntry[] = [];
  const bad: number[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    if (!raw.trim()) return;
    try {
      const entry = JSON.parse(raw) as LogEntry;
      if (entry && typeof entry === "object" && typeof entry.at === "string" && typeof entry.command === "string") {
        entries.push(entry);
        return;
      }
    } catch {
      // Reported below.
    }
    bad.push(index + 1);
  });
  if (bad.length) {
    issues.push({
      level: "problem",
      message: `${bad.length === 1 ? "line" : "lines"} ${bad.slice(0, 5).join(", ")} ${bad.length === 1 ? "isn't a" : "aren't"} valid log ${bad.length === 1 ? "entry" : "entries"}.`,
      fix: "The log is written by Answerkit; remove lines that were edited by hand.",
    });
  }
  return { value: entries, issues };
}
