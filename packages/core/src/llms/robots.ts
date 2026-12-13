import { parseRobots } from "../audit/robots.ts";

/* ---------------------------------------------------------------
   robots.txt alongside llms.txt: each AI crawler named, the owner's
   choice on AI use stated, and a line pointing to the files. The
   choice (may assistants read the pages to answer people; may AI
   makers train on them) is asked at setup and never assumed: until it
   is made, only the pointer lines are added. Search engines (Googlebot,
   Bingbot) are never touched, and a crawler the file already names is
   left as the owner set it. Everything else in the file stays as it is;
   the kit's lines sit in one block it can find and replace.
   --------------------------------------------------------------- */

export type AiUse = { answers: boolean | null; training: boolean | null };

/** Crawlers that read pages to answer people (AI search and assistants fetching a page for someone). */
export const ANSWER_CRAWLERS = ["OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot", "Claude-User", "PerplexityBot", "Perplexity-User"];
/** Crawlers that gather pages to train models (Google-Extended is a robots.txt name only: it governs Gemini's use, not Google Search). */
export const TRAINING_CRAWLERS = ["GPTBot", "ClaudeBot", "Google-Extended", "Applebot-Extended", "CCBot", "Meta-ExternalAgent", "Bytespider"];

export const BLOCK_START = "# Answerkit: AI crawlers and the files for them";
export const BLOCK_END = "# End of Answerkit's lines";

/** The file without the kit's block. */
export function withoutBlock(text: string) {
  const start = text.indexOf(BLOCK_START);
  if (start === -1) return text;
  const end = text.indexOf(BLOCK_END, start);
  return `${text.slice(0, start)}${end === -1 ? "" : text.slice(end + BLOCK_END.length)}`.replace(/\n{3,}/g, "\n\n");
}

export type RobotsForAi = { text: string; notes: string[]; changed: boolean };

/** The site's robots.txt with the kit's block for AI crawlers and the llms files. */
export function robotsForAi(live: string | null, choice: AiUse, site: string, files: { llms: boolean; full: boolean }): RobotsForAi {
  const notes: string[] = [];
  const base = withoutBlock(live?.replace(/\r\n/g, "\n") ?? "").trim() || "User-agent: *\nAllow: /";
  const robots = parseRobots(base);
  const named = new Set(robots.groups.flatMap((group) => group.agents.map((agent) => agent.toLowerCase())));
  const star = robots.groups.filter((group) => group.agents.includes("*")).flatMap((group) => group.rules);
  const allowRules = star.length ? star.map((rule) => `${rule.allow ? "Allow" : "Disallow"}: ${rule.pattern}`) : ["Allow: /"];

  const block: string[] = [BLOCK_START];
  const group = (tokens: string[], allowed: boolean, what: string) => {
    const left = tokens.filter((token) => named.has(token.toLowerCase()));
    if (left.length) notes.push(`robots.txt already names ${left.join(", ")}; left as it is.`);
    const ours = tokens.filter((token) => !named.has(token.toLowerCase()));
    if (!ours.length) return;
    block.push(`# ${what}: ${allowed ? "allowed" : "not allowed"}`, ...ours.map((token) => `User-agent: ${token}`), ...(allowed ? allowRules : ["Disallow: /"]), "");
  };
  if (choice.answers !== null) group(ANSWER_CRAWLERS, choice.answers, "AI assistants reading pages to answer people");
  if (choice.training !== null) group(TRAINING_CRAWLERS, choice.training, "AI makers training models");
  const signals = [choice.answers === null ? null : `ai-input=${choice.answers ? "yes" : "no"}`, choice.training === null ? null : `ai-train=${choice.training ? "yes" : "no"}`].filter(Boolean);
  if (signals.length) block.push("# The same choice as a content signal (contentsignals.org)", "User-agent: *", `Content-Signal: ${signals.join(", ")}`, "");
  if (choice.answers === null || choice.training === null) notes.push("What AI may do with the pages isn't chosen yet (llms: ai_answers and ai_training in answerkit.yaml), so no crawler is named.");
  const root = site.replace(/\/+$/, "");
  if (files.llms) block.push(`# A summary of the site for AI: ${root}/llms.txt`);
  if (files.full) block.push(`# Its key pages in one file: ${root}/llms-full.txt`);
  block.push(BLOCK_END);
  const text = `${base}\n\n${block.join("\n")}\n`;
  return { text, notes, changed: (live ?? "").replace(/\r\n/g, "\n").trim() !== text.trim() };
}
