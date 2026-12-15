import { INTENTS, type Intent } from "../workspace/formats.ts";
import { textNames, type TrackedBrand } from "./mentions.ts";
import type { SearchConsoleData } from "./search-console.ts";
import { coverage, searchWanted, searchWords } from "./search-states.ts";

/* ---------------------------------------------------------------
   Questions worth adding. Candidates, each with what it rests on:
     searches    what the assistants searched while answering, in two
                 answers or more
     console     question-shaped searches Google shows your site for
     competitor  "alternatives to X" and "X or you", for the
                 competitors named most
     gap         an intent with no question asked, or a topic with one:
                 no text, for the agent to word
   None repeats a question already in questions.yaml (paused ones too),
   and none turned down returns. Where a Search Console search matches,
   its real impressions go with it; otherwise no volume is given.
   Nothing is added here: `answerkit questions --add` does, on a yes.
   --------------------------------------------------------------- */

export type QuestionOnFile = { text: string; intent?: string | null; topic?: string | null; paused?: boolean };

export type QuestionCandidate = {
  /** As proposed, and as `not_questions` keeps it: the question, or "intent: pricing" / "topic: teams" for a gap. */
  key: string;
  /** The question, as a buyer would ask it; null for a gap, which the owner or the agent words. */
  text: string | null;
  intent: Intent | null;
  topic: string | null;
  from: "searches" | "console" | "competitor" | "gap";
  evidence: string;
  /** Google impressions over Search Console's 28 days for the matching search; null when none matches. */
  impressions: number | null;
  /** It names you, so the report counts it apart. */
  branded: boolean;
};

export type RivalSeen = Pick<TrackedBrand, "name" | "aliases"> & { named: number; answers: number };

export const MAX_CANDIDATES = 10;
const FROM_SEARCHES = 4;
const FROM_CONSOLE = 3;
const FROM_COMPETITORS = 4;
const FROM_GAPS = 3;
/** A Search Console search needs this many impressions in its 28 days to be proposed. */
export const MIN_IMPRESSIONS = 10;

/** Proposals are compared without case, spaces or a closing question mark. */
export const proposalKey = (text: string) => text.toLowerCase().replace(/[?!.]+$/, "").replace(/\s+/g, " ").trim();

/** A search written as a question: how, what, which, best, top and the like, or a question mark. */
export function questionShaped(query: string) {
  return /\?\s*$/.test(query) || /^(how|what|which|who|whom|whose|why|where|when|is|are|can|could|does|do|should|will|would|best|top)\b/i.test(query.trim());
}

/** The intent a question most likely has, by its words. */
export function guessIntent(text: string): Intent {
  const lower = text.toLowerCase();
  if (/\balternatives?\b|\binstead of\b|\breplace(ment)?\b/.test(lower)) return "alternatives";
  if (/\bvs\.?\b|\bversus\b|\bcompare|\bcomparison\b|\bor\b.*\bwhich\b|\bbetter than\b|\bdifference between\b/.test(lower)) return "comparison";
  if (/\b(cost|costs|price|prices|pricing|how much|cheap|cheapest|afford|fee|fees|budget)\b/.test(lower)) return "pricing";
  if (/^(how (do|can|to)|why)\b|\b(stop|fix|avoid|problem|struggle)\b/.test(lower)) return "problem";
  return "recommendation";
}

/** A search as a question to add: capitalised, with its question mark where it reads as one. */
function asQuestion(query: string) {
  const text = query.trim().replace(/\s+/g, " ");
  const first = text.charAt(0).toUpperCase() + text.slice(1);
  return questionShaped(text) && !/\?$/.test(first) && /^(how|what|which|who|whom|whose|why|where|when|is|are|can|could|does|do|should|will|would)\b/i.test(first) ? `${first}?` : first;
}

export function suggestQuestions(params: {
  /** questions.yaml as it is now, paused ones included. */
  questions: QuestionOnFile[];
  /** The searches assistants ran in the period, with the questions they answered. */
  searches: { query: string; times: number; questions: string[] }[];
  console: SearchConsoleData | null;
  self: Pick<TrackedBrand, "name" | "aliases"> | null;
  /** Your competitors, with how often the period's answers name them. */
  rivals: RivalSeen[];
  /** Every brand the period's answers name, tracked or not: a search naming one is a look at that brand. */
  brandNames: string[];
  /** not_questions in tracking.yaml. */
  rejected: string[];
}): QuestionCandidate[] {
  const onFile = params.questions.map((question) => ({ ...question, words: searchWords(question.text) }));
  const asked = onFile.filter((question) => !question.paused);
  const turnedDown = new Set(params.rejected.map(proposalKey));
  const taken = new Set<string>();
  const takenWords: string[][] = [];
  // A repeat: most of its words are in a question on file (or one already proposed), and most of that
  // question's are in it ("quote software for small teams" repeats "Best quote tool for small teams?").
  const repeats = (text: string) => {
    const words = searchWords(text);
    const set = new Set(words);
    return [...onFile.map((question) => question.words), ...takenWords].some((other) => Math.min(coverage(words, new Set(other)), coverage(other, set)) >= 0.6);
  };
  const consoleRows = (params.console?.queries ?? []).map((row) => ({ row, words: new Set(searchWords(row.key)) }));
  const impressionsFor = (text: string) => {
    const words = searchWords(text);
    let best: { impressions: number; score: number } | null = null;
    for (const { row, words: rowWords } of consoleRows) {
      const score = Math.min(coverage(words, rowWords), coverage([...rowWords], new Set(words)));
      if (score >= 0.6 && row.impressions > 0 && (!best || score > best.score || (score === best.score && row.impressions > best.impressions))) best = { impressions: row.impressions, score };
    }
    return best?.impressions ?? null;
  };
  const brands = params.brandNames.filter(Boolean).map((name) => ({ name, aliases: [] as string[] }));
  const namesABrand = (text: string) => (params.self ? textNames(text, params.self) : false) || params.rivals.some((rival) => textNames(text, rival)) || brands.some((brand) => textNames(text, brand));
  const branded = (text: string) => (params.self ? textNames(text, params.self) : false);
  const topicOf = (texts: string[]) => {
    for (const text of texts) {
      const question = onFile.find((item) => proposalKey(item.text) === proposalKey(text));
      if (question?.topic) return question.topic;
    }
    return null;
  };
  const fresh = (key: string) => !turnedDown.has(proposalKey(key)) && !taken.has(proposalKey(key));
  const quote = (text: string) => `“${text}”`;

  const out: QuestionCandidate[] = [];
  const take = (candidate: QuestionCandidate) => {
    taken.add(proposalKey(candidate.key));
    // A search still to word counts by its own words; a gap has none.
    if (candidate.text || candidate.from === "searches") takenWords.push(searchWords(candidate.text ?? candidate.key));
    out.push(candidate);
  };

  /* What the assistants searched, in two answers or more */
  let fromSearches = 0;
  for (const search of [...params.searches].sort((a, b) => b.times - a.times || (a.query < b.query ? -1 : 1))) {
    if (fromSearches >= FROM_SEARCHES) break;
    const words = searchWords(search.query);
    if (search.times < 2 || words.length < 2 || search.query.split(/\s+/).length > 12 || !searchWanted(search.query) || namesABrand(search.query) || repeats(search.query)) continue;
    // A search written as keywords is proposed to word, like a gap: asked as it is, it isn't a buyer's question.
    const shaped = questionShaped(search.query);
    const text = shaped ? asQuestion(search.query) : null;
    const key = text ?? search.query.trim().replace(/\s+/g, " ");
    if (!fresh(key)) continue;
    const asking = search.questions.slice(0, 2).map(quote);
    take({
      key,
      text,
      intent: guessIntent(key),
      topic: topicOf(search.questions),
      from: "searches",
      evidence: `Assistants searched ${quote(search.query)} in ${search.times} answers, answering ${asking.join(" and ")}${search.questions.length > 2 ? " and more" : ""}; no question asks it.${shaped ? "" : " It's written as a search: word it as a buyer would ask it."}`,
      impressions: impressionsFor(search.query),
      branded: false,
    });
    fromSearches += 1;
  }

  /* Question-shaped searches Google shows your site for */
  let fromConsole = 0;
  for (const { row } of [...consoleRows].sort((a, b) => b.row.impressions - a.row.impressions || (a.row.key < b.row.key ? -1 : 1))) {
    if (fromConsole >= FROM_CONSOLE) break;
    if (row.impressions < MIN_IMPRESSIONS || !questionShaped(row.key) || searchWords(row.key).length < 2 || !searchWanted(row.key) || namesABrand(row.key) || repeats(row.key)) continue;
    const text = asQuestion(row.key);
    if (!fresh(text)) continue;
    take({
      key: text,
      text,
      intent: guessIntent(text),
      topic: null,
      from: "console",
      evidence: `Google showed your site for ${quote(row.key)} ${row.impressions.toLocaleString("en")} times in 28 days (position ${row.position.toFixed(1).replace(/\.0$/, "")}); no question asks it.`,
      impressions: row.impressions,
      branded: false,
    });
    fromConsole += 1;
  }

  /* The competitors named most: alternatives to each, and each against you */
  const named = params.rivals.filter((rival) => rival.named > 0).sort((a, b) => b.named - a.named || (a.name < b.name ? -1 : 1)).slice(0, 3);
  const competitor: QuestionCandidate[] = [];
  const seen = (rival: RivalSeen) => `${rival.name} is named in ${rival.named} of ${rival.answers} answers in the period`;
  named.forEach((rival, index) => {
    const alternativesAsked = onFile.some((question) => textNames(question.text, rival) && (question.intent === "alternatives" || /\balternatives?\b|\binstead of\b/i.test(question.text)));
    const alternatives = `What are the best alternatives to ${rival.name}?`;
    if (!alternativesAsked && !repeats(alternatives) && fresh(alternatives)) {
      competitor.push({ key: alternatives, text: alternatives, intent: "alternatives", topic: null, from: "competitor", evidence: `${seen(rival)}; no question asks for alternatives to it.`, impressions: impressionsFor(alternatives), branded: false });
    }
    if (params.self?.name && index < 2) {
      const versusAsked = onFile.some((question) => textNames(question.text, rival) && textNames(question.text, params.self!));
      const versus = `${rival.name} or ${params.self.name}: which is better?`;
      if (!versusAsked && fresh(versus)) {
        competitor.push({ key: versus, text: versus, intent: "comparison", topic: null, from: "competitor", evidence: `${seen(rival)}; no question compares it with you. It names you, so the report counts it apart.`, impressions: impressionsFor(versus), branded: true });
      }
    }
  });
  for (const candidate of competitor.slice(0, FROM_COMPETITORS)) take(candidate);

  /* Intents with no question asked, topics with one: gaps for the agent to word */
  const gaps: QuestionCandidate[] = [];
  const proposedIntents = new Set(out.map((candidate) => candidate.intent));
  if (asked.length) {
    for (const intent of INTENTS) {
      if (asked.some((question) => question.intent === intent) || proposedIntents.has(intent)) continue;
      const key = `intent: ${intent}`;
      if (!fresh(key)) continue;
      gaps.push({ key, text: null, intent, topic: null, from: "gap", evidence: `No question asked has the intent “${intent}”. Word one as a buyer would ask it.`, impressions: null, branded: false });
    }
    const byTopic = new Map<string, QuestionOnFile[]>();
    for (const question of asked) if (question.topic) byTopic.set(question.topic, [...(byTopic.get(question.topic) ?? []), question]);
    for (const [topic, questions] of byTopic) {
      if (questions.length !== 1) continue;
      const key = `topic: ${topic}`;
      if (!fresh(key)) continue;
      gaps.push({ key, text: null, intent: null, topic, from: "gap", evidence: `Only one question asked is on “${topic}”: ${quote(questions[0].text)}. A second, asked another way, makes its rate steadier.`, impressions: null, branded: false });
    }
  }
  for (const candidate of gaps.slice(0, FROM_GAPS)) take(candidate);

  return out.slice(0, MAX_CANDIDATES);
}
