import fs from "node:fs";
import path from "node:path";
import { isMap, isScalar, isSeq, parseDocument, type Document } from "yaml";
import type { Issue, Parsed } from "../workspace/formats.ts";
import { NO_CORRECTIONS, PAGE_KINDS, addressKey, SITE_KINDS, type Corrections, type SourcePageKind, type SiteKind } from "./kinds.ts";
import { nameKey } from "./mentions.ts";
import { matchKey } from "../audit/order.ts";

/**
 * tracking.yaml: the owner's answers to what tracking reads and proposes.
 * Corrections to the kind of a site or a page, brands that aren't
 * competitors, spellings that aren't one brand, proposed wrong
 * statements that aren't wrong, proposed questions turned down and
 * questions proposed for pausing that stay. The report reads it every
 * time, so an answer holds for every check, past and future.
 *
 *   kinds:
 *     sites:
 *       example.com: reviews
 *     pages:
 *       example.com/blog/best-tools: best-of
 *   not_competitors:
 *     - Notion
 *   not_aliases:
 *     - Acme = Acme Labs
 *   not_wrong:
 *     - "Plans start at $29 a month"
 *   not_questions:
 *     - "What are the best alternatives to Bolt?"
 *     - "intent: pricing"
 *   keep_asking:
 *     - "Which quote tool should I use?"
 *   not_topics:
 *     - topic: "bookkeeping for restaurants"
 *       why: not our customer
 *       on: "2027-01-04"
 *   leave_alone:
 *     - https://example.com/pricing
 */
export const TRACKING_FILE = "tracking.yaml";

export type TrackingDecisions = {
  corrections: Corrections;
  notCompetitors: string[];
  /** Pairs of names, each as written. */
  notAliases: [string, string][];
  notWrong: string[];
  /** Questions proposed and turned down, as proposed ("intent: pricing" for a gap with no text). */
  notQuestions: string[];
  /** Questions proposed for pausing that stay asked. */
  keepAsking: string[];
  /** Topics skipped in the content plan, and why: no reworded copy comes back, and the next topic pick is told. */
  notTopics: SkippedTopic[];
  /** Pages of the site the plan never proposes to change. */
  leaveAlone: string[];
};

/** A topic the owner skipped: what it was about, why in their words, and the day. */
export type SkippedTopic = { topic: string; why: string; on: string };
/** The reasons offered for skipping a piece; any other words do as well. */
export const SKIP_REASONS = ["not our customer", "we don't offer this", "already covered", "not now"] as const;
/** "Not now" holds this long; every other reason holds until it's taken back. */
export const NOT_NOW_DAYS = 56;
const isNotNow = (why: string) => why.trim().toLowerCase().replace(/[.!]+$/, "") === "not now";
/** Whether a skip still holds on a day (YYYY-MM-DD). */
export const skipHolds = (skip: { why: string; on: string }, today: string) => !isNotNow(skip.why) || !skip.on || Date.parse(today) - Date.parse(skip.on) < NOT_NOW_DAYS * 86_400_000;

export const NO_DECISIONS: TrackingDecisions = { corrections: NO_CORRECTIONS, notCompetitors: [], notAliases: [], notWrong: [], notQuestions: [], keepAsking: [], notTopics: [], leaveAlone: [] };

const HEADER = `# Your answers to what tracking reads and proposes. The report reads this
# file every time, so each answer holds for past checks and future ones.
# Change it by hand or with \`npx answerkit kind\`, \`competitors\`, \`statements\`
# and \`questions\`.
#
# kinds: the kind of a site (by domain) or a page (by address), where the
#   kit's reading was wrong. Sites: ${SITE_KINDS.join(", ")}.
#   Pages: ${PAGE_KINDS.join(", ")}.
# not_competitors: brands the answers recommend that you don't compete with.
# not_aliases: two spellings the kit proposed as one brand that aren't ("A = B").
# not_wrong: proposed wrong statements that are right, quoted as proposed.
# not_questions: questions proposed to add that you don't want, as proposed.
# keep_asking: questions proposed for pausing that you want asked still.
# not_topics: topics you skipped in the content plan, each with why and when.
#   Nothing on the same topic is proposed again ("not now" holds eight weeks).
# leave_alone: pages of your site the plan should never propose to change.
`;

export function parseTracking(text: string): Parsed<TrackingDecisions> {
  const issues: Issue[] = [];
  const doc = parseDocument(text, { uniqueKeys: true });
  if (doc.errors.length) return { value: NO_DECISIONS, issues: [{ level: "problem", message: `isn't valid YAML: ${doc.errors[0].message.split("\n")[0]}` }] };
  const data = doc.toJS() as Record<string, unknown> | null;
  if (data === null || data === undefined) return { value: NO_DECISIONS, issues };
  if (typeof data !== "object" || Array.isArray(data)) return { value: NO_DECISIONS, issues: [{ level: "problem", message: "should hold `kinds:`, `not_competitors:`, `not_aliases:`, `not_wrong:`, `not_questions:`, `keep_asking:`, `not_topics:` or `leave_alone:`." }] };

  const known = new Set(["kinds", "not_competitors", "not_aliases", "not_wrong", "not_questions", "keep_asking", "not_topics", "leave_alone"]);
  for (const key of Object.keys(data)) if (!known.has(key)) issues.push({ level: "warn", message: `has \`${key}\`, which Answerkit doesn't read.`, fix: `Use ${[...known].map((name) => `\`${name}\``).join(", ")}.` });

  const textList = (key: string) => {
    const value = data[key];
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
      issues.push({ level: "problem", message: `\`${key}\` should be a list.` });
      return [];
    }
    return value.flatMap((item) => (typeof item === "string" || typeof item === "number" ? [String(item).trim()] : (issues.push({ level: "problem", message: `\`${key}\` should list text only.` }), []))).filter(Boolean);
  };

  const sites: Record<string, SiteKind> = {};
  const pages: Record<string, SourcePageKind> = {};
  const kinds = data.kinds;
  if (kinds !== undefined && kinds !== null) {
    if (typeof kinds !== "object" || Array.isArray(kinds)) issues.push({ level: "problem", message: "`kinds` should hold `sites:` and `pages:`." });
    else {
      const bag = kinds as Record<string, unknown>;
      for (const [part, allowed, into] of [
        ["sites", SITE_KINDS, sites],
        ["pages", PAGE_KINDS, pages],
      ] as const) {
        const entries = bag[part];
        if (entries === undefined || entries === null) continue;
        if (typeof entries !== "object" || Array.isArray(entries)) {
          issues.push({ level: "problem", message: `\`kinds.${part}\` should map each address to a kind.` });
          continue;
        }
        for (const [address, kind] of Object.entries(entries as Record<string, unknown>)) {
          const value = String(kind ?? "").trim().toLowerCase();
          if (!(allowed as readonly string[]).includes(value)) {
            issues.push({ level: "problem", message: `\`kinds.${part}\` gives ${address} the kind "${value}".`, fix: `Use one of: ${allowed.join(", ")}.` });
            continue;
          }
          // Domains are case-blind; a page's path isn't.
          (into as Record<string, string>)[part === "sites" ? address.trim().toLowerCase() : address.trim()] = value;
        }
      }
    }
  }

  const notAliases: [string, string][] = [];
  for (const item of textList("not_aliases")) {
    const [a, b] = item.split("=").map((part) => part.trim());
    if (a && b) notAliases.push([a, b]);
    else issues.push({ level: "problem", message: `\`not_aliases\` has "${item}".`, fix: 'Write each as two names with "=" between them: "Acme = Acme Labs".' });
  }

  const notTopics: SkippedTopic[] = [];
  const skipped = data.not_topics;
  if (skipped !== undefined && skipped !== null) {
    if (!Array.isArray(skipped)) issues.push({ level: "problem", message: "`not_topics` should be a list." });
    else {
      for (const item of skipped as unknown[]) {
        // A topic on its own, without a reason, holds too.
        const entry = (item && typeof item === "object" ? item : { topic: item }) as { topic?: unknown; why?: unknown; on?: unknown };
        const on = entry.on instanceof Date ? entry.on.toISOString().slice(0, 10) : String(entry.on ?? "").trim();
        const topic = String(entry.topic ?? "").trim();
        if (topic) notTopics.push({ topic, why: String(entry.why ?? "").trim(), on: /^\d{4}-\d{2}-\d{2}$/.test(on) ? on : "" });
        else issues.push({ level: "problem", message: "`not_topics` has an entry with no `topic`.", fix: 'Write each as `- topic: "..."`, with `why:` and `on:` below it.' });
      }
    }
  }

  return {
    value: { corrections: { sites, pages }, notCompetitors: textList("not_competitors"), notAliases, notWrong: textList("not_wrong"), notQuestions: textList("not_questions"), keepAsking: textList("keep_asking"), notTopics, leaveAlone: textList("leave_alone") },
    issues,
  };
}

export function loadTracking(workspace: string): Parsed<TrackingDecisions> {
  try {
    return parseTracking(fs.readFileSync(path.join(workspace, TRACKING_FILE), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { value: NO_DECISIONS, issues: [] };
    throw error;
  }
}

/* ---------- Changing it, keeping the owner's comments ---------- */

function openDoc(workspace: string): Document {
  let text = HEADER;
  try {
    text = fs.readFileSync(path.join(workspace, TRACKING_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const doc = parseDocument(text, { uniqueKeys: true });
  if (doc.errors.length) throw new Error(`${TRACKING_FILE} isn't valid YAML (${doc.errors[0].message.split("\n")[0]}); fix it first.`);
  if (doc.contents === null) (doc as Document).contents = doc.createNode({});
  else if (!isMap(doc.contents)) throw new Error(`${TRACKING_FILE} should hold a mapping (kinds:, not_competitors: ...); fix it first.`);
  // An empty mapping written as "{}" by hand: what's added goes in as lists, one item a line.
  else if (!doc.contents.items.length) doc.contents.flow = false;
  return doc;
}

function save(workspace: string, doc: Document) {
  // With every answer taken back, the file keeps its comments and no "{}".
  const empty = isMap(doc.contents) && !doc.contents.items.length;
  const text = empty ? doc.toString({ lineWidth: 0 }).replace(/\{\}\s*$/, "") : doc.toString({ lineWidth: 0 });
  const check = parseTracking(text);
  const problem = check.issues.find((issue) => issue.level === "problem");
  if (problem) throw new Error(`${TRACKING_FILE} ${problem.message}`);
  fs.writeFileSync(path.join(workspace, TRACKING_FILE), text.startsWith("#") ? text : `${HEADER}${text}`);
}

function addToList(workspace: string, key: string, item: string, same: (a: string, b: string) => boolean) {
  const doc = openDoc(workspace);
  const node = doc.get(key);
  const items = isSeq(node) ? (node.toJSON() as unknown[]).map(String) : [];
  if (items.some((existing) => same(existing, item))) return false;
  if (isSeq(node)) node.add(item);
  else doc.set(key, doc.createNode([item]));
  save(workspace, doc);
  return true;
}

/** The lists of answers tracking.yaml keeps, by their key in the file. */
export type DecisionList = "not_competitors" | "not_aliases" | "not_wrong" | "not_questions" | "keep_asking" | "leave_alone";

const questionKey = (text: string) => text.toLowerCase().replace(/[?!.]+$/, "").replace(/\s+/g, " ").trim();
const pairKey = (text: string) => text.split("=").map((part) => nameKey(part)).sort().join("=");
const saysKey = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/** When two items of a list are the same answer. */
const SAME: Record<DecisionList, (a: string, b: string) => boolean> = {
  not_competitors: (a, b) => nameKey(a) === nameKey(b),
  not_aliases: (a, b) => pairKey(a) === pairKey(b),
  not_wrong: (a, b) => saysKey(a) === saysKey(b),
  not_questions: (a, b) => questionKey(a) === questionKey(b),
  keep_asking: (a, b) => questionKey(a) === questionKey(b),
  leave_alone: (a, b) => matchKey(a) === matchKey(b),
};

/** Remembers a brand as not a competitor. False when it already was. */
export function rejectCompetitor(workspace: string, name: string) {
  return addToList(workspace, "not_competitors", name.trim(), SAME.not_competitors);
}

/** Remembers two spellings as not one brand. */
export function rejectAlias(workspace: string, a: string, b: string) {
  return addToList(workspace, "not_aliases", `${a.trim()} = ${b.trim()}`, SAME.not_aliases);
}

/** Remembers a proposed wrong statement as right. */
export function rejectStatement(workspace: string, says: string) {
  return addToList(workspace, "not_wrong", says.trim(), SAME.not_wrong);
}

/** Remembers a proposed question as not wanted (its text, or "intent: pricing" for a gap). */
export function rejectQuestion(workspace: string, proposed: string) {
  return addToList(workspace, "not_questions", proposed.trim(), SAME.not_questions);
}

/** Remembers a question proposed for pausing as one to keep asking. */
export function keepAsking(workspace: string, text: string) {
  return addToList(workspace, "keep_asking", text.trim(), SAME.keep_asking);
}

/** Remembers a page as one to leave alone. */
export function leavePageAlone(workspace: string, url: string) {
  return addToList(workspace, "leave_alone", url.trim(), SAME.leave_alone);
}

/** Remembers a topic skipped in the plan, with why; the same topic skipped again takes the new reason. */
export function rejectTopic(workspace: string, skip: SkippedTopic) {
  const doc = openDoc(workspace);
  const node = doc.get("not_topics");
  const entry = doc.createNode({ topic: skip.topic.trim(), why: skip.why.trim(), on: skip.on });
  if (isSeq(node)) {
    node.items = node.items.filter((item) => topicOf(item) !== questionKey(skip.topic));
    node.add(entry);
  } else doc.set("not_topics", doc.createNode([entry]));
  save(workspace, doc);
}
const topicOf = (node: unknown) => questionKey(String(isMap(node) ? (node.get("topic") ?? "") : isScalar(node) ? node.value : ""));

/** Takes back skipped topics that match; how many there were. */
export function takeBackTopics(workspace: string, matches: (topic: string) => boolean) {
  if (!fs.existsSync(path.join(workspace, TRACKING_FILE))) return 0;
  const doc = openDoc(workspace);
  const node = doc.get("not_topics");
  if (!isSeq(node)) return 0;
  const kept = node.items.filter((item) => !matches(String(isMap(item) ? (item.get("topic") ?? "") : isScalar(item) ? item.value : "")));
  const gone = node.items.length - kept.length;
  if (!gone) return 0;
  if (kept.length) node.items = kept;
  else doc.delete("not_topics");
  save(workspace, doc);
  return gone;
}

/**
 * Takes an answer back: removes it from its list in tracking.yaml, so what
 * it turned down can be proposed again. Two spellings are given as
 * "A = B". False when the list didn't have it.
 */
export function takeBack(workspace: string, list: DecisionList, item: string) {
  if (!(list in SAME)) throw new Error(`tracking.yaml has no list called ${list}.`);
  if (!fs.existsSync(path.join(workspace, TRACKING_FILE))) return false;
  const doc = openDoc(workspace);
  const node = doc.get(list);
  if (!isSeq(node)) return false;
  const kept = node.items.filter((entry) => !SAME[list](String(isScalar(entry) ? entry.value : entry), item.trim()));
  if (kept.length === node.items.length) return false;
  if (kept.length) node.items = kept;
  else doc.delete(list);
  save(workspace, doc);
  return true;
}

/** Where a kind is kept for an address: a site by its domain, a page by its address. */
function kindPlace(address: string): { part: "sites" | "pages"; key: string } {
  const raw = address.trim();
  let url: URL;
  try {
    url = new URL(raw.includes("://") ? raw : `https://${raw}`);
  } catch {
    throw new Error(`"${address}" isn't a domain or a web address.`);
  }
  const isPage = url.pathname.replace(/\/+$/, "") !== "" || url.search !== "";
  return isPage ? { part: "pages", key: addressKey(url.toString()) } : { part: "sites", key: url.hostname.toLowerCase().replace(/^www\./, "") };
}

/**
 * Sets the kind of a site (a bare domain) or a page (an address with a
 * path). Returns what was set, as it is kept.
 */
export function setKind(workspace: string, address: string, kind: string): { part: "sites" | "pages"; key: string; kind: string } {
  const value = kind.trim().toLowerCase();
  const { part, key } = kindPlace(address);
  const allowed: readonly string[] = part === "pages" ? PAGE_KINDS : SITE_KINDS;
  if (!allowed.includes(value)) throw new Error(`"${kind}" isn't a kind of ${part === "pages" ? "page" : "site"}. Use one of: ${allowed.join(", ")}.`);
  const doc = openDoc(workspace);
  if (!doc.hasIn(["kinds"]) || !isMap(doc.getIn(["kinds"]))) doc.set("kinds", doc.createNode({}));
  if (!doc.hasIn(["kinds", part]) || !isMap(doc.getIn(["kinds", part]))) doc.setIn(["kinds", part], doc.createNode({}));
  doc.setIn(["kinds", part, key], value);
  save(workspace, doc);
  return { part, key, kind: value };
}

/**
 * Takes back a kind set for a site or a page: the kit's own reading of it
 * holds again. False when none was set.
 */
export function clearKind(workspace: string, address: string) {
  const { part, key } = kindPlace(address);
  if (!fs.existsSync(path.join(workspace, TRACKING_FILE))) return false;
  const doc = openDoc(workspace);
  const node = doc.getIn(["kinds", part]);
  if (!isMap(node) || !node.has(key)) return false;
  node.delete(key);
  if (!node.items.length) doc.deleteIn(["kinds", part]);
  const kinds = doc.get("kinds");
  if (isMap(kinds) && !kinds.items.length) doc.delete("kinds");
  save(workspace, doc);
  return true;
}
