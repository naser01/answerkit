/**
 * robots.txt, read the way the Robots Exclusion Protocol (RFC 9309)
 * says crawlers read it: rules are grouped by user agent; a crawler
 * follows the group naming it (by product token, ignoring case) or else
 * the `*` group; within a group the longest matching rule wins, and
 * `allow` wins a tie. `*` matches any characters and `$` ends a pattern.
 */

export type RobotsRule = { allow: boolean; pattern: string };
export type RobotsGroup = { agents: string[]; rules: RobotsRule[] };
export type Robots = { groups: RobotsGroup[]; sitemaps: string[] };

/**
 * The lines in robots.txt that say how AI may use the content rather
 * than what may be crawled: Content-Signal (search, ai-input, ai-train)
 * and the IETF draft's Content-Usage. Reported as written; not rules.
 */
export function aiUseLines(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/\r?\n|\r/)
        .map((line) => line.replace(/#.*$/, "").trim())
        .filter((line) => /^(content-signal|content-usage)\s*:/i.test(line))
        .map((line) => line.replace(/\s+/g, " ").slice(0, 200)),
    ),
  ].slice(0, 10);
}

export function parseRobots(text: string): Robots {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n|\r/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const match = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (key === "sitemap") {
      if (value) sitemaps.push(value);
      continue;
    }
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if ((key === "allow" || key === "disallow") && current) {
      // An empty Disallow allows everything; it adds no rule.
      if (value) current.rules.push({ allow: key === "allow", pattern: value });
    }
  }
  return { groups, sitemaps };
}

/** The groups a crawler obeys: those naming it, else those for `*` (merged, as RFC 9309 says). */
export function groupsFor(robots: Robots, token: string): RobotsGroup[] {
  const name = token.toLowerCase();
  const named = robots.groups.filter((group) => group.agents.includes(name));
  return named.length ? named : robots.groups.filter((group) => group.agents.includes("*"));
}

function patternToRegex(pattern: string) {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

/** Percent-encoding normalised, so /caf%C3%A9 and /café match the same rule. */
function normalisePath(path: string) {
  try {
    return encodeURI(decodeURI(path));
  } catch {
    return path;
  }
}

/** The rule that decides a path for a crawler, or null when nothing matches (allowed). */
export function decidingRule(robots: Robots, token: string, path: string): RobotsRule | null {
  const target = normalisePath(path || "/");
  let best: RobotsRule | null = null;
  for (const group of groupsFor(robots, token)) {
    for (const rule of group.rules) {
      if (!patternToRegex(normalisePath(rule.pattern)).test(target)) continue;
      const length = rule.pattern.length;
      if (!best || length > best.pattern.length || (length === best.pattern.length && rule.allow && !best.allow)) best = rule;
    }
  }
  return best;
}

export function isAllowed(robots: Robots, token: string, path: string): boolean {
  if (path === "/robots.txt") return true;
  const rule = decidingRule(robots, token, path);
  return !rule || rule.allow;
}

/**
 * The crawlers the audit checks. `search` crawlers decide whether you can
 * appear in a search engine or an AI assistant's answers; `user` fetchers
 * read a page when a person asks an assistant to; `training` crawlers
 * collect pages to train models, which is the owner's choice to allow.
 * Tokens with no `userAgent` are robots.txt names only: nothing fetches
 * pages under them.
 */
export type CrawlerKind = "search" | "user" | "training";
export type Crawler = { token: string; name: string; kind: CrawlerKind; owner: string; userAgent?: string };

const BOT = (name: string, version: string, info: string) =>
  `Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ${name}/${version}; +${info})`;

export const CRAWLERS: Crawler[] = [
  { token: "Googlebot", name: "Google Search", kind: "search", owner: "Google", userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" },
  { token: "Bingbot", name: "Bing (and Copilot)", kind: "search", owner: "Microsoft", userAgent: "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)" },
  { token: "OAI-SearchBot", name: "ChatGPT search", kind: "search", owner: "OpenAI", userAgent: BOT("OAI-SearchBot", "1.0", "https://openai.com/searchbot") },
  { token: "PerplexityBot", name: "Perplexity", kind: "search", owner: "Perplexity", userAgent: BOT("PerplexityBot", "1.0", "https://perplexity.ai/perplexitybot") },
  { token: "Claude-SearchBot", name: "Claude search", kind: "search", owner: "Anthropic", userAgent: BOT("Claude-SearchBot", "1.0", "https://www.anthropic.com") },
  { token: "ChatGPT-User", name: "ChatGPT reading a page for a person", kind: "user", owner: "OpenAI", userAgent: BOT("ChatGPT-User", "1.0", "https://openai.com/bot") },
  { token: "Claude-User", name: "Claude reading a page for a person", kind: "user", owner: "Anthropic", userAgent: BOT("Claude-User", "1.0", "https://www.anthropic.com") },
  { token: "Perplexity-User", name: "Perplexity reading a page for a person", kind: "user", owner: "Perplexity", userAgent: BOT("Perplexity-User", "1.0", "https://perplexity.ai/perplexity-user") },
  { token: "GPTBot", name: "OpenAI model training", kind: "training", owner: "OpenAI", userAgent: BOT("GPTBot", "1.1", "https://openai.com/gptbot") },
  { token: "ClaudeBot", name: "Anthropic model training", kind: "training", owner: "Anthropic", userAgent: BOT("ClaudeBot", "1.0", "claudebot@anthropic.com") },
  { token: "Google-Extended", name: "Gemini training and grounding (a robots.txt name only; Google Search is unaffected)", kind: "training", owner: "Google" },
];
