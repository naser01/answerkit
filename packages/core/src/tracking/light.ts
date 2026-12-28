import fs from "node:fs";
import path from "node:path";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";
import { findCandidates, type BrandToFind } from "./mentions.ts";
import { textNames } from "./names.ts";
import type { AnswerRecord, CheckRecords, ExtractionRecord } from "./store.ts";

/* ---------------------------------------------------------------
   A finished check's compact rows: one line an answer with what the
   reports count, and where the answer itself is in answers.jsonl. A
   report over a month of daily checks reads these, and an answer's
   text (or the words around a brand's name) only when it shows it.

   They live in cache/ and hold nothing of their own: lost, changed or
   out of date, they're made again from the stored answers.
   --------------------------------------------------------------- */

const LIGHT_FORMAT = 1;
const LIGHT_DIR = path.join("cache", "rows");
/** A text no longer than this is kept in the row itself (an AI Overview that wasn't shown, a refusal). */
const SHORT = 200;

export const lightFile = (workspace: string, id: string) => path.join(workspace, LIGHT_DIR, `${id}.jsonl.br`);

type Header = {
  format: number;
  /** Size and time of each file they were made from. */
  sources: Stamp[];
  /** The brands looked for in every answer's text. */
  brands: string[];
  damaged: number;
};
/** An answer without its text and the provider's reply; `line` is its place in answers.jsonl, `c` and `n` the brands (by their place in the header) found in it. */
type Row = { answer: Omit<AnswerRecord, "text" | "raw">; line: [number, number]; text?: string; searches?: unknown; c?: number[]; n?: number[] };

const brandId = (brand: BrandToFind) => JSON.stringify([brand.name, brand.aliases, brand.domains ?? []]);

/** A reading without its mentions' snippets; `line` is its place in mentions.jsonl. */
type ReadingRow = { reading: ExtractionRecord; line?: [number, number] };

/** What is known of an answer's text without reading it. */
type Known = { long: boolean; searched: ReadonlySet<string>; candidates: ReadonlySet<string>; names: ReadonlySet<string> };
const known = new WeakMap<AnswerRecord, Known>();

/** Whether the answer's text is exactly this (a short one). */
export function textIs(answer: AnswerRecord, text: string) {
  return known.get(answer)?.long ? false : answer.text === text;
}

/** The brands among these whose names are somewhere in the answer, its sources aside (findCandidates). */
export function brandsInText(answer: AnswerRecord, brands: BrandToFind[]): BrandToFind[] {
  const facts = known.get(answer);
  const unsearched = facts ? brands.filter((brand) => !facts.searched.has(brandId(brand))) : brands;
  const found = new Set(unsearched.length ? findCandidates(answer.text ?? "", unsearched).map((item) => item.brand) : []);
  return brands.filter((brand) => found.has(brand) || facts?.candidates.has(brandId(brand)));
}

/** Whether the answer's text has the brand's name (textNames). */
export function answerNames(answer: AnswerRecord, brand: BrandToFind) {
  const facts = known.get(answer);
  return facts?.searched.has(brandId(brand)) ? facts.names.has(brandId(brand)) : textNames(answer.text ?? "", brand);
}

type Stamp = [number, number] | null;
/** A file as it is now: rows made from it hold only while this stays the same. */
export const stamp = (file: string): Stamp => {
  try {
    const stat = fs.statSync(file);
    return [stat.size, stat.mtimeMs];
  } catch {
    return null;
  }
};

/** One line of a file, by its place. */
function readLine(file: string, [start, length]: [number, number]) {
  const bytes = Buffer.alloc(length);
  const handle = fs.openSync(file, "r");
  try {
    fs.readSync(handle, bytes, 0, length, start);
  } finally {
    fs.closeSync(handle);
  }
  return bytes.toString("utf8");
}

/** The stored record whose line was here; found by its call if the file has changed since. */
function storedRecord<T extends { call: string }>(file: string, line: [number, number], call: string): T {
  try {
    const record = JSON.parse(readLine(file, line)) as T;
    if (record.call === call) return record;
  } catch {}
  for (const text of fs.readFileSync(file, "utf8").split("\n")) {
    if (!text.includes(call)) continue;
    try {
      const record = JSON.parse(text) as T;
      if (record.call === call) return record;
    } catch {}
  }
  throw new Error(`${file} no longer has the record ${call}.`);
}

/** The compact rows as records, or null when they can't be used as they are. */
export function readLight(target: string, sources: string[], brands: BrandToFind[]): CheckRecords | null {
  try {
    const [first, ...lines] = brotliDecompressSync(fs.readFileSync(target)).toString("utf8").trimEnd().split("\n");
    const header = JSON.parse(first) as Header;
    if (header.format !== LIGHT_FORMAT || JSON.stringify(header.sources) !== JSON.stringify(sources.map(stamp))) return null;
    const searched = new Set(header.brands);
    if (brands.some((brand) => brand.name && !searched.has(brandId(brand)))) return null;
    const records: CheckRecords = { calls: [], answers: [], extractions: [], failures: [], damaged: header.damaged };
    for (const line of lines) {
      const item = JSON.parse(line) as { row: Row } | ReadingRow | { rest: Pick<CheckRecords, "calls" | "failures" | "posted"> };
      if ("row" in item) records.answers.push(fromRow(item.row, sources[0], header.brands, searched));
      else if ("reading" in item) records.extractions.push(fromReading(item, sources[1]));
      else Object.assign(records, item.rest);
    }
    return records;
  } catch {
    return null;
  }
}

function fromRow(row: Row, file: string, brands: string[], searched: ReadonlySet<string>): AnswerRecord {
  let text = row.text;
  const answer = { ...row.answer, ...(row.searches ? { raw: { searches: row.searches } } : {}) } as AnswerRecord;
  Object.defineProperty(answer, "text", { enumerable: true, configurable: true, get: () => (text ??= storedRecord<AnswerRecord>(file, row.line, row.answer.call).text ?? "") });
  const named = (places: number[] = []) => new Set(places.map((place) => brands[place]));
  known.set(answer, { long: row.text === undefined, searched, candidates: named(row.c), names: named(row.n) });
  return answer;
}

function fromReading({ reading, line }: ReadingRow, file: string): ExtractionRecord {
  if (!line) return reading;
  let whole: ExtractionRecord | undefined;
  reading.mentions.forEach((mention, index) =>
    Object.defineProperty(mention, "snippet", { enumerable: true, configurable: true, get: () => (whole ??= storedRecord<ExtractionRecord>(file, line, reading.call)).mentions[index]?.snippet ?? "" }),
  );
  return reading;
}

/** Writes a check's compact rows, and gives its records for reading. `stamps` are its files' from before the records were read. A folder that can't be written to only means they're made again next time. */
export function writeLight(target: string, sources: string[], stamps: Stamp[], wanted: BrandToFind[], records: CheckRecords): CheckRecords {
  const brands = [...new Map(wanted.filter((brand) => brand.name).map((brand) => [brandId(brand), brand])).values()];
  const ids = brands.map(brandId);
  const header: Header = { format: LIGHT_FORMAT, sources: stamps, brands: ids, damaged: records.damaged };
  const lines: string[] = [JSON.stringify(header)];
  const places = linePlaces(sources[0]);
  const readingPlaces = linePlaces(sources[1]);
  const answered = new Set(records.answers.map((answer) => answer.job));
  const newest = new Map(records.extractions.map((reading) => [reading.job, reading]));
  for (const { text, raw, ...answer } of records.answers) {
    const line = places.get(answer.call);
    // An answer that can't be found again by its place: the whole records are used instead.
    if (!line) return records;
    const full = { ...answer, text } as AnswerRecord;
    const brandPlaces = (test: (brand: BrandToFind) => boolean) => brands.flatMap((brand, index) => (test(brand) ? [index] : []));
    const candidates = new Set(brandsInText(full, brands));
    const row: Row = { answer, line, ...((text ?? "").length <= SHORT ? { text: text ?? "" } : {}), ...(raw?.searches ? { searches: raw.searches } : {}), c: brandPlaces((brand) => candidates.has(brand)), n: brandPlaces((brand) => answerNames(full, brand)) };
    lines.push(JSON.stringify({ row }));
  }
  for (const reading of records.extractions) {
    // An earlier reading, or one of an answer that isn't there, only counts for what it cost.
    if (newest.get(reading.job) === reading && answered.has(reading.job)) {
      const line = readingPlaces.get(reading.call);
      const mentions = reading.mentions.map(({ snippet, ...mention }) => (line ? mention : { ...mention, snippet }));
      lines.push(JSON.stringify({ reading: { ...reading, mentions }, ...(line ? { line } : {}) }));
    } else lines.push(JSON.stringify({ reading: { call: reading.call, job: reading.job, at: reading.at, model: reading.model, costUsd: reading.costUsd, ...(reading.checkCall ? { checkCall: reading.checkCall } : {}), named: false, position: null, mentions: [] } }));
  }
  const settled = new Set([...records.answers, ...records.extractions, ...records.failures.filter((failure) => !failure.charged)].flatMap((record) => [record.call, "checkCall" in record ? record.checkCall : undefined]));
  lines.push(JSON.stringify({ rest: { calls: records.calls.filter((call) => !settled.has(call.call)), failures: records.failures, ...(records.posted ? { posted: records.posted } : {}) } }));
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temp, brotliCompressSync(`${lines.join("\n")}\n`, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }));
    fs.renameSync(temp, target);
  } catch {
    return records;
  }
  return readLight(target, sources, wanted) ?? records;
}

/** Where each record's line is in its file, in bytes, by its call. */
function linePlaces(file: string) {
  const places = new Map<string, [number, number]>();
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(file);
  } catch {
    return places;
  }
  for (let start = 0; start < bytes.length; ) {
    const next = bytes.indexOf(0x0a, start);
    const end = next < 0 ? bytes.length : next;
    if (end > start) {
      try {
        const { call } = JSON.parse(bytes.toString("utf8", start, end)) as { call?: string };
        if (call) places.set(call, [start, end - start]);
      } catch {}
    }
    start = end + 1;
  }
  return places;
}
