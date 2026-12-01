/**
 * Measures how a business's pages are written, so voice.md can be based on
 * numbers rather than impressions: sentence length, reading level (English
 * only), how much the pages say "you" and "we", and the words they lean on.
 */

export type VoiceStats = {
  pages: number;
  words: number;
  sentences: number;
  averageSentenceWords: number;
  /** Share of sentences over 25 words, 0 to 1. */
  longSentenceShare: number;
  /** Flesch reading ease (higher is easier; 60 to 70 is plain English). English only. */
  readingEase: number | null;
  /** Flesch-Kincaid grade level. English only. */
  grade: number | null;
  /** Uses of you/your per 1,000 words. */
  youPer1000: number;
  /** Uses of we/our/us per 1,000 words. */
  wePer1000: number;
  exclamationsPer1000: number;
  /** Most used content words, with counts. */
  commonWords: [string, number][];
  /** Most used two-word phrases, with counts. */
  commonPhrases: [string, number][];
};

const STOPWORDS = new Set(
  (
    "a about above after again against all am an and any are as at be because been before being below between both but by can could did do does " +
    "doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is it its itself " +
    "just me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such than " +
    "that the their theirs them themselves then there these they this those through to too under until up very was we were what when where " +
    "which while who whom why will with would you your yours yourself yourselves also get got can't don't won't it's we're you're they're " +
    "let us one two new use used using make makes may might must need every much many well etc via"
  ).split(" "),
);

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

/** Splits text into sentences, including Arabic punctuation and one-line list items. */
export function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?؟।。])\s+|\n+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => (sentence.match(WORD) ?? []).length >= 3);
}

/** English syllable estimate, good enough for a reading-level average. */
export function syllables(word: string): number {
  const clean = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!clean) return 0;
  if (clean.length <= 3) return 1;
  const trimmed = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "");
  return Math.max(1, (trimmed.match(/[aeiouy]{1,2}/g) ?? []).length);
}

const round = (value: number, places = 1) => Math.round(value * 10 ** places) / 10 ** places;

function top(counts: Map<string, number>, limit: number, minimum = 2): [string, number][] {
  return [...counts.entries()]
    .filter(([, count]) => count >= minimum)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit);
}

export function voiceStats(texts: string[], language: string): VoiceStats {
  const english = language.toLowerCase().startsWith("en");
  const sentences = texts.flatMap(sentencesOf);
  const sentenceWords = sentences.map((sentence) => sentence.match(WORD) ?? []);
  const words = sentenceWords.flat();
  const lower = words.map((word) => word.toLowerCase().replace(/’/g, "'"));
  const total = Math.max(1, words.length);
  const per1000 = (count: number) => round((count / total) * 1000);

  const wordCounts = new Map<string, number>();
  const phraseCounts = new Map<string, number>();
  for (const sentence of sentenceWords) {
    const tokens = sentence.map((word) => word.toLowerCase().replace(/’/g, "'"));
    tokens.forEach((token, index) => {
      if (token.length >= 3 && !STOPWORDS.has(token) && !/^\d+$/.test(token)) wordCounts.set(token, (wordCounts.get(token) ?? 0) + 1);
      const next = tokens[index + 1];
      if (next && !STOPWORDS.has(token) && !STOPWORDS.has(next) && token.length > 2 && next.length > 2) {
        const phrase = `${token} ${next}`;
        phraseCounts.set(phrase, (phraseCounts.get(phrase) ?? 0) + 1);
      }
    });
  }

  const sentenceCount = Math.max(1, sentences.length);
  const wordsPerSentence = words.length / sentenceCount;
  let readingEase: number | null = null;
  let grade: number | null = null;
  if (english && words.length >= 30) {
    const syllablesPerWord = words.reduce((sum, word) => sum + syllables(word), 0) / total;
    readingEase = round(206.835 - 1.015 * wordsPerSentence - 84.6 * syllablesPerWord);
    grade = round(0.39 * wordsPerSentence + 11.8 * syllablesPerWord - 15.59);
  }

  return {
    pages: texts.length,
    words: words.length,
    sentences: sentences.length,
    averageSentenceWords: round(wordsPerSentence),
    longSentenceShare: round(sentenceWords.filter((sentence) => sentence.length > 25).length / sentenceCount, 2),
    readingEase,
    grade,
    youPer1000: per1000(lower.filter((word) => word === "you" || word === "your" || word === "you're" || word === "yours").length),
    wePer1000: per1000(lower.filter((word) => word === "we" || word === "our" || word === "us" || word === "we're" || word === "ours").length),
    exclamationsPer1000: per1000(texts.reduce((sum, text) => sum + (text.match(/!/g) ?? []).length, 0)),
    commonWords: top(wordCounts, 15),
    commonPhrases: top(phraseCounts, 10),
  };
}
