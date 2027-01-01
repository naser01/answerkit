import { checkStructuredData } from "../audit/structured-data.ts";
import type { PageFacts } from "../audit/page.ts";
import { keywords } from "../planning/research.ts";
import { textNames } from "../tracking/mentions.ts";
import { voiceStats, type VoiceStats } from "../voice.ts";
import type { Fact, Profile } from "../workspace/formats.ts";
import { linksOf, parseDraft, plain, sentences, wordCount, type Block, type Draft } from "./draft.ts";
import { checkRequirement, formatId, type Format } from "./formats.ts";

/* ---------------------------------------------------------------
   The automatic editor: what can be checked exactly, checked before a
   person reads the draft. Every claim about the business must trace to
   the fact base or be marked [to confirm]; nothing it says may be
   invented. The result is a scorecard: a draft passes when no check
   fails. Warnings are for the agent and the owner to look at.
   --------------------------------------------------------------- */

export type EditorStatus = "pass" | "warn" | "fail";
export type EditorCheck = { id: string; title: string; status: EditorStatus; details: { line?: number; text: string }[] };

export type Scorecard = {
  checkedAt: string;
  mode: "draft" | "refresh";
  words: number;
  passes: boolean;
  counts: Record<EditorStatus, number>;
  /** Sentences marked [to confirm] or [unknown]: the owner must settle them before publishing. */
  toConfirm: number;
  /** A translation, or anything else a person must review before publishing. */
  humanReview: boolean;
  checks: EditorCheck[];
};

export type LinkStatus = { status: number; error?: string };

export type EditorInput = {
  text: string;
  mode?: "draft" | "refresh";
  piece?: { targetQuestions: { text: string }[]; format: string | null } | null;
  profile: Pick<Profile, "name" | "aliases" | "site" | "domains" | "languages">;
  facts: Fact[];
  formats: Map<string, Format>;
  /** The business's pages (from `learn`), to catch drafts that repeat them. */
  ownPages?: { url: string; text: string }[];
  otherDrafts?: { id: string; text: string }[];
  /** Addresses on the site known to exist (learned pages, the latest audit). */
  knownPages?: string[];
  /**
   * An improvement of a live page: the page as it is now. What it already says is the owner's, so a claim kept from it
   * is a warning, not a failure; `small`: only what changed is given, so the whole page's checks don't apply;
   * `stale`: what the facts no longer say, which must be gone.
   */
  improves?: { before: string; small: boolean; stale: string[] };
  voice?: VoiceStats | null;
  openComments?: number;
  /** Checks a link's status; omit to work offline. */
  checkLink?: (url: string) => Promise<LinkStatus>;
  now?: Date;
};

/* ---------- Claims ---------- */

const CLAIM_PATTERNS = [
  /[$€£¥₹]\s?\d[\d,.]*(?:\s?(?:k|m|bn)\b)?/gi,
  /\b\d[\d,.]*\s?(?:usd|eur|gbp|aed|sar|dollars?|euros?|pounds?|dirhams?|riyals?)\b/gi,
  /\b\d[\d,.]*\s?(?:%|percent\b|per cent\b)/gi,
  /\b\d[\d,.]*\+?\s?(?:k\+?\s)?(?:customers|clients|users|companies|teams|studios|agencies|businesses|brands|countries|languages|projects|reviews|downloads|members|employees|people|years|hours|days|minutes|weeks|months|integrations|templates|offices|locations)\b/gi,
  /\b\d+(?:\.\d+)?\s?(?:x|times)\s+(?:faster|more|less|cheaper|better|higher|lower|quicker)\b/gi,
];
const YEAR = /\b(?:19|20)\d{2}\b/g;
const SUPERLATIVE = /\b(the best|#1|number one|no\.? ?1|leading|the only|the first|fastest|cheapest|most (?:popular|trusted|affordable|advanced|reliable)|award[- ]winning|guaranteed?|guarantees|unmatched|unrivall?ed|world-class|industry-leading)\b/i;
const NOT_SUPERLATIVE = /\b(best for|best if|best when|best way|best fit|best suited|best option for)\b/i;
/** "The first page", "the only reason": counting, not boasting. */
const COUNTING = /\bthe (?:first|only) (?:page|step|case|time|visit|session|screen|row|column|line|sentence|paragraph|reason|thing|part|question|one|two|three|few|day|week|month|year)s?\b/gi;
/** A sentence that says the business does not do something. */
const DENIES = /\b(?:without(?! (?:a )?(?:doubt|question))|never|neither|not(?! (?:just|only|merely))|no(?! (?:doubt|question|other|one)))\b|n['’]t\b/i;
const FIRST_PERSON = /\b(we|we're|we've|we'll|our|ours|us)\b|(?:^|\s)(نحن|لدينا|خدماتنا|عملاؤنا)(?:\s|$)/i;
const MARKED = /\[(to confirm|unknown)[^\]]*\]/i;

/** A claim marker in one form: "$1,299.00" → "$1299", "120+ customers" → "120customers". */
export function normaliseMarker(marker: string) {
  return marker
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/(?<=\d),(?=\d{3})/g, "")
    .replace(/\+/g, "")
    .replace(/\.00(?!\d)/, "")
    .replace(/percent|percent/g, "%");
}

export function claimMarkers(text: string, includeYears: boolean): string[] {
  const found = new Set<string>();
  for (const pattern of CLAIM_PATTERNS) for (const match of text.matchAll(pattern)) found.add(match[0].trim());
  if (includeYears) for (const match of text.matchAll(YEAR)) found.add(match[0]);
  // "$49" inside "$49 a month" is one claim, not two.
  return [...found].filter((marker, _, all) => !all.some((other) => other !== marker && other.includes(marker) && /^[$€£¥₹]/.test(marker) === /^[$€£¥₹]/.test(other)));
}

function customerNames(sentence: string): string[] {
  const lists = [...sentence.matchAll(/\b(?:customers|clients|brands|teams|companies|studios|agencies)\s+(?:like|such as|including)\s+([^.;:]+)/gi), ...sentence.matchAll(/\b(?:used|trusted|loved|chosen)\s+by\s+([^.;:]+)/gi)].map((match) => match[1]);
  const names = lists.flatMap((list) => list.match(/\b[A-Z][\w&'.-]*(?:\s+[A-Z][\w&'.-]*)*/g) ?? []);
  return names.filter((name) => !/^(The|Our|We|And|Many|Some|Teams|Studios|Agencies|Companies|Brands)$/.test(name));
}

/**
 * A sentence without the phrases that are true of the business though a
 * "never claim" line shares their words: "never that it's free (it has a
 * free trial)" leaves "a free trial" to be said. A phrase is two words in
 * a row that the line's own brackets or a fact holds, and that the line
 * itself, outside its brackets, doesn't.
 */
function withoutAllowed(sentence: string, rule: string, facts: string) {
  const words = (text: string) => text.toLowerCase().normalize("NFKD").match(/[\p{L}\p{N}]+/gu) ?? [];
  const pairs = (text: string) => {
    const all = words(text);
    return new Set(all.slice(1).map((word, index) => `${all[index]} ${word}`).filter((pair) => pair.split(" ").every((word) => keywords(word).length)));
  };
  const forbidden = pairs(rule.replace(/\([^)]*\)/g, " | "));
  const allowed = new Set([...(rule.match(/\([^)]*\)/g) ?? []), ...facts.split("\n")].flatMap((text) => [...pairs(text)]).filter((pair) => !forbidden.has(pair)));
  const all = words(sentence);
  return all.filter((word, index) => !allowed.has(`${all[index - 1]} ${word}`) && !allowed.has(`${word} ${all[index + 1]}`)).join(" ");
}

const normaliseText = (text: string) => text.toLowerCase().replace(/[“”"'‘’]/g, "").replace(/\s+/g, " ").trim();

function checkClaims(draft: Draft, input: EditorInput): { check: EditorCheck; toConfirm: EditorCheck } {
  const real = input.facts.filter((fact) => fact.status !== "never-claim");
  const never = input.facts.filter((fact) => fact.status === "never-claim");
  const factText = normaliseText(real.map((fact) => fact.text).join("\n"));
  const index = new Map<string, Fact[]>();
  for (const fact of real) {
    for (const marker of claimMarkers(fact.text, true)) {
      const key = normaliseMarker(marker);
      index.set(key, [...(index.get(key) ?? []), fact]);
    }
  }
  const moneyFacts = real.filter((fact) => /[$€£¥₹]\s?\d/.test(fact.text));
  const brand = { name: input.profile.name, aliases: input.profile.aliases };
  const external = (block: Block) => linksOf([block]).some((link) => /^https?:\/\//i.test(link.url) && !isOwnUrl(link.url, input.profile));

  const fails: EditorCheck["details"] = [];
  const warns: EditorCheck["details"] = [];
  const marked: EditorCheck["details"] = [];
  // Kept from the live page: the owner's own words, to be looked at, not a claim this draft makes up.
  const standing = input.improves ? normaliseText(plain(input.improves.before)) : "";
  const stale = new Set((input.improves?.stale ?? []).map(normaliseMarker));
  const stood = new Set(input.improves ? claimMarkers(plain(input.improves.before), true).map(normaliseMarker) : []);
  const kept = (marker: string) => stood.has(normaliseMarker(marker)) && !stale.has(normaliseMarker(marker));
  for (const sentence of sentences(draft.blocks)) {
    if (MARKED.test(sentence.text)) {
      marked.push({ line: sentence.line, text: sentence.text });
      continue;
    }
    const sourced = external(sentence.block);
    // About the business: it names the business or speaks as it, or its paragraph names the business and cites no one else.
    const namesBrand = (text: string) => Boolean(brand.name) && textNames(text, brand);
    const own = namesBrand(sentence.text) || FIRST_PERSON.test(sentence.text) || (!sourced && namesBrand(sentence.block.text));
    const markers = claimMarkers(sentence.text, Boolean(own));
    for (const marker of markers) {
      const facts = index.get(normaliseMarker(marker)) ?? [];
      if (own) {
        if (stale.has(normaliseMarker(marker))) {
          fails.push({ line: sentence.line, text: `"${marker}" is what the page said before the fact base changed: ${sentence.text}` });
        } else if (!facts.length && kept(marker)) {
          warns.push({ line: sentence.line, text: `"${marker}" was already on the page but isn't in the fact base: check it's still true.` });
        } else if (!facts.length) {
          const money = /^[$€£¥₹]|\d\s?(usd|eur|gbp|aed|sar|dollar|euro|pound)/i.test(marker) && moneyFacts.length;
          fails.push({
            line: sentence.line,
            text: `"${marker}" isn't in the fact base${money ? ` (it has ${moneyFacts.map((fact) => `${claimMarkers(fact.text, false).filter((item) => /[$€£¥₹]/.test(item)).join(", ")} on line ${fact.line}`).join("; ")})` : ""}: ${sentence.text}`,
          });
        } else if (!facts.some((fact) => fact.status === "sourced")) {
          warns.push({ line: sentence.line, text: `"${marker}" rests on a fact without a source (facts.md line ${facts[0].line}): confirm it before publishing.` });
        }
      } else if (!sourced && !facts.length) {
        warns.push({ line: sentence.line, text: `"${marker}" has no source: link the page it comes from in the same paragraph.` });
      }
    }
    if (own) {
      const superlative = sentence.text.replace(COUNTING, "").match(SUPERLATIVE);
      if (superlative && !NOT_SUPERLATIVE.test(sentence.text) && !factText.includes(superlative[1].toLowerCase())) {
        (standing.includes(superlative[1].toLowerCase()) ? warns : fails).push({ line: sentence.line, text: `"${superlative[1]}" is a claim the fact base doesn't support: ${sentence.text}` });
      }
      for (const rule of never) {
        const terms = keywords(rule.text);
        const said = keywords(withoutAllowed(sentence.text, rule.text, real.map((fact) => fact.text).join("\n")));
        const hits = terms.filter((term) => said.includes(term)).length;
        // What's in the line's brackets is what's true: a sentence made only of that isn't the claim.
        const core = keywords(rule.text.replace(/\([^)]*\)/g, " ")).filter((term) => !textNames(term, brand) && !keywords([brand.name ?? "", ...brand.aliases].join(" ")).includes(term));
        if (terms.length && (!core.length || core.some((term) => said.includes(term))) && hits >= Math.max(1, Math.ceil(terms.length * 0.6))) {
          // "Without tracking visitors" isn't the claim that it tracks them: for a person to look at.
          const before = sentence.text.slice(0, sentence.text.search(DENIES) + 1);
          const denied = before && !DENIES.test(rule.text) && !keywords(before).some((word) => terms.includes(word) && !textNames(word, brand));
          if (denied) warns.push({ line: sentence.line, text: `seems to say the opposite of what facts.md says never to claim ("${rule.text}", line ${rule.line}): check it reads that way: ${sentence.text}` });
          else fails.push({ line: sentence.line, text: `makes a claim facts.md says never to make ("${rule.text}", line ${rule.line}): ${sentence.text}` });
        }
      }
    }
    for (const name of customerNames(sentence.text)) {
      if (factText.includes(name.toLowerCase()) || standing.includes(name.toLowerCase()) || (!own && sourced)) continue;
      (own || /^(used|trusted|loved|chosen) by/i.test(sentence.text) ? fails : warns).push({ line: sentence.line, text: `names "${name}" as a customer or user, which the fact base doesn't: ${sentence.text}` });
    }
    for (const match of sentence.raw.matchAll(/[“"]([^”"]{25,})[”"]/g)) {
      if (match[1].split(/\s+/).length < 6 || factText.includes(normaliseText(match[1])) || standing.includes(normaliseText(match[1])) || sourced) continue;
      fails.push({ line: sentence.line, text: `a quote the fact base doesn't hold and no source backs: "${match[1].slice(0, 80)}"` });
    }
  }
  const unique = (list: EditorCheck["details"]) => list.filter((item, index) => list.findIndex((other) => other.line === item.line && other.text === item.text) === index);
  return {
    check: {
      id: "claims",
      title: "Every claim traced to the fact base",
      status: fails.length ? "fail" : warns.length ? "warn" : "pass",
      details: [...unique(fails), ...unique(warns)],
    },
    toConfirm: {
      id: "to-confirm",
      title: "Nothing unverified left unmarked",
      status: marked.length ? "warn" : "pass",
      details: marked.map((item) => ({ ...item, text: `marked for the owner: ${item.text}` })),
    },
  };
}

/* ---------- The business, presented in a page that compares ---------- */

/** How many sourced facts a page that compares or recommends needs, to present the business fairly. */
export const BRAND_FACTS_NEEDED = 3;

/** The facts with a source: what a page may state about the business. */
export function sourcedFacts(facts: Fact[]) {
  return facts.filter((fact) => fact.status === "sourced").length;
}

/** A sentence that says the business can't be assessed, recommended or compared: the page is then no use to it. */
const CANT_PRESENT =
  /\b(?:can(?:not|'t|’t)|could(?:n't|n’t| not)|unable to|isn't able to|is not able to)\s+(?:be\s+)?(?:assess|recommend|evaluat|verif|compar|review|rank|includ)|\bno (?:verified|confirmed|reliable)\s+(?:product|pricing|price|customer|use|facts?|information|details)/i;

/**
 * A comparison, an alternatives page or a "best for" guide is written to
 * get the business named. It must present the business itself: from
 * enough sourced facts, in a section of its own (or across the page), and
 * without saying it can't be judged. Without the facts, the page would
 * recommend the competitors and leave the business out.
 */
function checkBrandPresented(draft: Draft, input: EditorInput, format: Format): EditorCheck {
  const name = input.profile.name;
  const fails: EditorCheck["details"] = [];
  const sourced = sourcedFacts(input.facts);
  if (sourced < BRAND_FACTS_NEEDED) {
    fails.push({
      text: `the fact base has ${sourced} sourced fact${sourced === 1 ? "" : "s"}; a ${format.name.toLowerCase()} needs at least ${BRAND_FACTS_NEEDED} about ${name} (what it sells, its prices, why customers choose it) to present it. Add them to facts.md, each with its source`,
    });
  }
  const brand = { name, aliases: input.profile.aliases };
  // A section about it (the main title naming it doesn't present it), or enough of the page.
  const inHeading = draft.blocks.some((block) => block.kind === "heading" && (block.level ?? 1) >= 2 && textNames(block.text, brand));
  const paragraphs = draft.blocks.filter((block) => block.kind !== "heading" && block.kind !== "code" && textNames(block.text, brand)).length;
  if (!inHeading && paragraphs < 2) {
    fails.push({ text: `${name} isn't presented: give it a section of its own, with what the fact base says it offers` });
  }
  for (const sentence of sentences(draft.blocks)) {
    if (textNames(sentence.text, brand) && CANT_PRESENT.test(sentence.text)) {
      fails.push({ line: sentence.line, text: `it says ${name} can't be presented: add the facts it needs, or don't compare it. "${sentence.text.slice(0, 160)}"` });
    }
  }
  return result("brand", `${name} is presented from its facts`, fails);
}

/* ---------- The rest ---------- */

function isOwnUrl(url: string, profile: EditorInput["profile"]) {
  if (!/^https?:\/\//i.test(url)) return true;
  try {
    const host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
    const own = [profile.site ? new URL(profile.site).hostname.replace(/^www\./, "").toLowerCase() : "", ...profile.domains].filter(Boolean);
    return own.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

const CLICHES = [
  "in today's fast-paced world", "in today's digital age", "in the ever-evolving", "ever-changing landscape", "navigate the complexities", "delve", "deep dive", "dive deep",
  "unlock the power", "unlock the potential", "unleash", "game-changer", "game changer", "revolutionize", "revolutionise", "cutting-edge", "state-of-the-art", "seamless", "seamlessly",
  "leverage", "elevate", "empower", "harness the power", "it's important to note", "it is important to note", "it's worth noting", "in conclusion", "tapestry", "embark",
  "look no further", "take it to the next level", "to the next level", "plethora", "myriad", "realm", "synergy", "holistic", "paradigm", "best-in-class", "world-class", "one-stop shop", "supercharge", "skyrocket",
];

function shingles(text: string, size = 6) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const out = new Set<string>();
  for (let index = 0; index + size <= words.length; index++) out.add(words.slice(index, index + size).join(" "));
  return out;
}

const result = (id: string, title: string, fails: EditorCheck["details"], warns: EditorCheck["details"] = []): EditorCheck => ({
  id,
  title,
  status: fails.length ? "fail" : warns.length ? "warn" : "pass",
  details: [...fails, ...warns],
});

export async function runEditor(input: EditorInput): Promise<Scorecard> {
  const mode = input.mode ?? "draft";
  // A small improvement gives only what it changes: the checks on a whole page don't apply to it.
  const whole = mode === "draft" && !input.improves?.small;
  const draft = parseDraft(input.text);
  const meta = draft.meta;
  const bodyText = draft.blocks.filter((block) => block.kind !== "code").map((block) => block.text).join("\n");
  const words = wordCount(bodyText);
  const language = (meta.language ?? input.profile.languages[0] ?? "en").toLowerCase();
  const format = input.formats.get(formatId(meta.format ?? input.piece?.format ?? null) ?? "") ?? null;
  const checks: EditorCheck[] = [];

  // The header: title, description, address, language, images.
  if (mode === "draft") {
    const fails: EditorCheck["details"] = [];
    const warns: EditorCheck["details"] = [];
    if (!draft.hasMeta) fails.push({ line: 1, text: "there's no header (title, description, slug, language) between --- lines at the top" });
    if (draft.metaError) fails.push({ line: 1, text: `the header isn't valid YAML: ${draft.metaError}` });
    const title = typeof meta.title === "string" ? meta.title.trim() : "";
    if (!title) fails.push({ line: 1, text: "no `title`" });
    else if (title.length < 30 || title.length > 65) warns.push({ line: 1, text: `the title is ${title.length} characters; 30 to 65 shows whole in search results` });
    const description = typeof meta.description === "string" ? meta.description.trim() : "";
    if (!description) warns.push({ line: 1, text: "no `description`" });
    else if (description.length < 110 || description.length > 165) warns.push({ line: 1, text: `the description is ${description.length} characters; aim for 110 to 165` });
    if (input.improves) {
      // The page keeps the address it has.
    } else if (!meta.slug) warns.push({ line: 1, text: "no `slug` (the page's address)" });
    else if (!/^\/?[a-z0-9][a-z0-9/-]*$/.test(String(meta.slug))) fails.push({ line: 1, text: `the slug "${meta.slug}" should be lowercase letters, digits, hyphens and slashes` });
    if (!meta.target_questions?.length && !input.piece?.targetQuestions.length) warns.push({ line: 1, text: "no `target_questions`" });
    const images = Array.isArray(meta.images) ? meta.images : [];
    if (!images.length && !input.improves) warns.push({ line: 1, text: "no image suggestions (`images` with description and alt)" });
    images.forEach((image, index) => {
      if (!image?.alt) fails.push({ line: 1, text: `image ${index + 1} has no alt text` });
    });
    checks.push(result("header", "Title, description, address and images", fails, warns));
  }

  // Language, and translations.
  {
    const fails: EditorCheck["details"] = [];
    const warns: EditorCheck["details"] = [];
    if (mode === "draft" && !meta.language) warns.push({ line: 1, text: `no \`language\`; assuming ${language}` });
    if (input.profile.languages.length && !input.profile.languages.includes(language) && !input.profile.languages.includes(language.split("-")[0])) {
      fails.push({ line: 1, text: `"${language}" isn't one of the site's languages (${input.profile.languages.join(", ")})` });
    }
    if (meta.translation_of && !meta.reviewed_by) warns.push({ line: 1, text: `a translation of ${meta.translation_of}: a person who reads ${language} must review it before publishing, then add \`reviewed_by\`` });
    checks.push(result("language", "Language", fails, warns));
  }

  // Structure: one main heading, the format's parts.
  if (whole) {
    const fails: EditorCheck["details"] = [];
    const warns: EditorCheck["details"] = [];
    const h1 = draft.blocks.filter((block) => block.kind === "heading" && block.level === 1);
    if (h1.length !== 1) fails.push({ line: h1[1]?.line ?? draft.bodyLine, text: h1.length ? `${h1.length} main headings (#); use one` : "no main heading (# ...)" });
    if (!format && !input.improves) warns.push({ line: 1, text: `the format "${meta.format ?? input.piece?.format ?? "none"}" isn't one the editor knows; checked as an answer page` });
    for (const requirement of format?.requires ?? []) {
      const missing = checkRequirement(requirement, draft.blocks);
      if (missing) (input.improves ? warns : fails).push({ text: `a ${format!.name} needs ${missing}` });
    }
    const sections = draft.blocks.filter((block) => block.kind === "heading" && block.level === 2).length;
    if ((format?.words[0] ?? 600) >= 800 && sections < 3) warns.push({ text: `${sections} sections (##); headings that follow the buyer's sub-questions help readers and assistants` });
    checks.push(result("structure", `Structure of a ${format?.name ?? "page"}`, fails, warns));
  }

  // The opening answers the question.
  if (whole) {
    const warns: EditorCheck["details"] = [];
    const h1 = draft.blocks.findIndex((block) => block.kind === "heading" && block.level === 1);
    const opening = draft.blocks.slice(h1 + 1).find((block) => block.kind !== "heading" && block.kind !== "code");
    const questions = [...(meta.target_questions ?? []), ...(input.piece?.targetQuestions.map((question) => question.text) ?? [])];
    if (!opening) warns.push({ text: "no opening paragraph under the main heading" });
    else {
      const openingWords = wordCount(opening.text);
      if (openingWords > 90) warns.push({ line: opening.line, text: `the opening is ${openingWords} words; give the direct answer in the first two or three sentences` });
      if (questions.length) {
        const terms = keywords(questions.join(" "));
        const used = new Set(keywords(opening.text));
        const covered = terms.filter((term) => used.has(term));
        if (terms.length && covered.length / terms.length < 0.4) {
          const missing = questionWords(questions.join(" ")).filter((word) => !used.has(keywords(word)[0]));
          warns.push({
            line: opening.line,
            text: `the opening doesn't use the question's own words (it leaves out ${listWords(missing)}): answer the question in its first sentence or two`,
          });
        }
      }
    }
    checks.push(result("opening", "The opening answers the question", [], warns));
  }

  const claims = checkClaims(draft, input);
  checks.push(claims.check, claims.toConfirm);

  if (whole && format?.compares && input.profile.name) checks.push(checkBrandPresented(draft, input, format));

  // Repeating the business's own pages, or another draft. A change to an existing page repeats it by design.
  if (whole) {
    const fails: EditorCheck["details"] = [];
    const warns: EditorCheck["details"] = [];
    const mine = shingles(bodyText);
    if (mine.size >= 20) {
      for (const other of [...(input.ownPages ?? []).map((page) => ({ name: page.url, text: page.text })), ...(input.otherDrafts ?? []).map((item) => ({ name: `the draft ${item.id}`, text: item.text }))]) {
        const theirs = shingles(other.text);
        const shared = [...mine].filter((item) => theirs.has(item)).length / mine.size;
        if (shared > 0.3) fails.push({ text: `${Math.round(shared * 100)}% of it repeats ${other.name}; improve that page instead, or say something new` });
        else if (shared > 0.1) warns.push({ text: `${Math.round(shared * 100)}% of it repeats ${other.name}` });
      }
    }
    checks.push(result("overlap", "Not a copy of a page or draft you have", fails, warns));
  }

  // An improvement keeps what the page already carries: its pictures, its links, its length.
  if (whole && input.improves) {
    const before = parseDraft(input.improves.before);
    const pictures = (text: string) => [...text.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)/g)].map((match) => match[1]);
    // The same address with the site's name in it or without.
    const bare = (url: string) => url.replace(/^https?:\/\/[^/]+(?=\/)/i, "");
    const now = new Set(pictures(draft.body).map(bare));
    const fails = pictures(before.body).filter((src, index, all) => all.indexOf(src) === index && !now.has(bare(src))).map((src) => ({ text: `the page's picture ${src} is gone: keep its line, ![...](${src})` }));
    const links = new Set(linksOf(draft.blocks).map((link) => bare(link.url)));
    // A link to one of the page's own sections (its table of contents) goes with the section.
    const lostLinks = [...new Set(linksOf(before.blocks).map((link) => link.url))].filter((url) => !links.has(bare(url)) && !(url.includes("#") && (url.startsWith("#") || pathOf(url) === pathOf(String(before.meta.slug ?? "")))));
    const warns: EditorCheck["details"] = [];
    if (lostLinks.length) warns.push({ text: `${lostLinks.length} of the page's links ${lostLinks.length === 1 ? "is" : "are"} gone: ${lostLinks.slice(0, 4).join(", ")}${lostLinks.length > 4 ? " and more" : ""}` });
    const was = wordCount(before.blocks.filter((block) => block.kind !== "code").map((block) => block.text).join("\n"));
    if (was >= 200 && words < was * 0.6) fails.push({ text: `${words} words, where the page has ${was}: an improvement keeps what the page already covers` });
    checks.push(result("kept", "Keeps what the page already has", fails, warns));
  }

  // Links: they work; the page links to the business's own pages and to its sources.
  {
    const fails: EditorCheck["details"] = [];
    const warns: EditorCheck["details"] = [];
    const links = linksOf(draft.blocks).filter((link) => !/^(mailto:|tel:|#)/i.test(link.url));
    const internal = links.filter((link) => isOwnUrl(link.url, input.profile));
    const known = new Set((input.knownPages ?? []).map((url) => pathOf(url)));
    // A link the live page already has is the owner's, and isn't news.
    const standing = new Set(input.improves ? linksOf(parseDraft(input.improves.before).blocks).map((link) => pathOf(link.url)) : []);
    if (whole && !internal.length) warns.push({ text: "no links to your own pages; link the pages a reader should go to next" });
    for (const link of internal) {
      if (known.size && !known.has(pathOf(link.url)) && !standing.has(pathOf(link.url)) && !input.checkLink) warns.push({ line: link.line, text: `${link.url} isn't among the pages read from your site; check it exists` });
    }
    if (input.checkLink) {
      const site = input.profile.site ? new URL(input.profile.site) : null;
      for (const link of links) {
        if (!/^https?:\/\//i.test(link.url) && !site) continue;
        const absolute = /^https?:\/\//i.test(link.url) ? link.url : new URL(link.url, site!).toString();
        if (!/^https?:\/\//i.test(link.url) && known.has(pathOf(absolute))) continue;
        const status = await input.checkLink(absolute);
        if (status.status === 404 || status.status === 410 || status.status >= 500 || (status.status === 0 && /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|not a web address/i.test(status.error ?? ""))) {
          fails.push({ line: link.line, text: `${link.url} is broken (${status.status || status.error})` });
        } else if (status.status >= 400 || status.status === 0) {
          warns.push({ line: link.line, text: `${link.url} couldn't be checked (${status.status || status.error})` });
        }
      }
    }
    checks.push(result("links", "Links work and lead somewhere useful", fails, warns));
  }

  // Structured data.
  if ((mode === "draft" && !input.improves) || (meta.schema && !input.improves?.small)) {
    const fails: EditorCheck["details"] = [];
    const warns: EditorCheck["details"] = [];
    if (meta.schema === undefined || meta.schema === null || meta.schema === "") {
      warns.push({ line: 1, text: "no structured data (`schema`); an Article, and an FAQPage when there's an FAQ, help assistants read the page" });
    } else {
      const raw = typeof meta.schema === "string" ? meta.schema : JSON.stringify(meta.schema);
      let value: unknown;
      let error: string | undefined;
      try {
        value = typeof meta.schema === "string" ? JSON.parse(meta.schema) : meta.schema;
      } catch (problem) {
        error = (problem as Error).message;
      }
      const facts = { jsonLd: [{ raw, value, error }], visibleText: plain(draft.body).toLowerCase(), otherMarkup: false } as unknown as PageFacts;
      for (const finding of checkStructuredData([{ url: "draft", kind: "other", facts }]).findings) {
        for (const page of finding.pages) (finding.severity === "high" ? fails : warns).push({ line: 1, text: page.detail ?? finding.title });
      }
    }
    checks.push(result("structured-data", "Structured data is valid and matches the page", fails, warns));
  }

  // Filler and clichés (English).
  if (language.startsWith("en")) {
    const warns: EditorCheck["details"] = [];
    for (const sentence of sentences(draft.blocks)) {
      for (const phrase of CLICHES) {
        if (new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(sentence.text)) warns.push({ line: sentence.line, text: `"${phrase}": say it plainly` });
      }
    }
    checks.push(result("cliches", "No filler or AI clichés", [], warns));
  }

  // Length for the format (an improvement's is the page's own, checked above).
  if (whole && !input.improves) {
    const [least, most] = format?.words ?? [600, 1500];
    const fails = words < least * 0.4 ? [{ text: `${words} words; a ${format?.name ?? "page"} needs about ${least} to ${most}` }] : [];
    const warns = !fails.length && (words < least * 0.7 || words > most * 1.3) ? [{ text: `${words} words; a ${format?.name ?? "page"} is usually ${least} to ${most}` }] : [];
    checks.push(result("length", "Length fits the question", fails, warns));
  }

  // Voice, against the measurements of the business's own pages.
  if (input.voice && words >= 150) {
    const mine = voiceStats([bodyText], language);
    const theirs = input.voice;
    const warns: EditorCheck["details"] = [];
    if (theirs.averageSentenceWords && Math.abs(mine.averageSentenceWords - theirs.averageSentenceWords) / theirs.averageSentenceWords > 0.4) {
      warns.push({ text: `sentences average ${mine.averageSentenceWords} words; the site's pages average ${theirs.averageSentenceWords}` });
    }
    if (mine.readingEase !== null && theirs.readingEase !== null && Math.abs(mine.readingEase - theirs.readingEase) > 15) {
      warns.push({ text: `reading ease ${mine.readingEase}; the site's pages are ${theirs.readingEase}` });
    }
    if (theirs.youPer1000 >= 10 && mine.youPer1000 < 3) warns.push({ text: `the site talks to the reader ("you" ${theirs.youPer1000} per 1,000 words); this draft hardly does (${mine.youPer1000})` });
    checks.push(result("voice", "Sounds like the business", [], warns));
  }

  if (input.openComments) {
    checks.push(result("comments", "Comments answered", [], [{ text: `${input.openComments} open comment${input.openComments === 1 ? "" : "s"} in comments.md` }]));
  }

  const counts: Record<EditorStatus, number> = { pass: 0, warn: 0, fail: 0 };
  for (const check of checks) counts[check.status]++;
  return {
    checkedAt: (input.now ?? new Date()).toISOString(),
    mode,
    words,
    passes: counts.fail === 0,
    counts,
    toConfirm: claims.toConfirm.details.length,
    humanReview: Boolean(meta.translation_of && !meta.reviewed_by),
    checks,
  };
}

/** The words of a question that carry its meaning, as written (each once): "Which tool lets clients pick a time?" → tool, clients, pick, time. */
function questionWords(text: string) {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const word of text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []) {
    const key = keywords(word)[0];
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(word.replace(/['’]s$/, ""));
  }
  return out;
}

/** "a", "a and b", "a, b and c" (at most eight, then "and N more"). */
function listWords(words: string[]) {
  if (!words.length) return "most of them";
  const shown = words.slice(0, 8).map((word) => `"${word}"`);
  const more = words.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  return shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

const pathOf = (url: string) => {
  try {
    return new URL(url, "https://site.invalid").pathname.replace(/\/+$/, "") || "/";
  } catch {
    return url;
  }
};
