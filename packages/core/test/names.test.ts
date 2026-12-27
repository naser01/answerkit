import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkingUsd, extractionUsd } from "../src/pricing.ts";
import { answerParts } from "../src/tracking/dashboard-html.ts";
import { buildDashboard, looksAlike } from "../src/tracking/dashboard.ts";
import { FileCheckStore } from "../src/tracking/file-store.ts";
import { findCandidates, matchBrand, nameKey, textNames, trackedList, uniqueMentions, withoutSources, type Checker, type Mention, type TrackedBrand } from "../src/tracking/mentions.ts";
import { quoteReparse, reparse, reparseJobs } from "../src/tracking/reparse.ts";
import { buildReport } from "../src/tracking/report.ts";
import { brandsFromWorkspace, createRun, processCheck, type Asker, type Extractor } from "../src/tracking/run.ts";
import { recordsByJob, spendOf, type ExtractionRecord } from "../src/tracking/store.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-names-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
let counter = 0;
const freshStore = () => new FileCheckStore(fs.mkdtempSync(path.join(temp, `ws${++counter}-`)));

/** The key as it was before other scripts were kept: what's stored on every past mention. */
const oldKey = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\.(com|io|ai|co|net|org|tech|app)\b/g, " ")
    .replace(/\b(inc|llc|ltd|gmbh|corp|corporation|limited|plc)\b\.?/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+(ai|agency|group|digital|hq)$/g, "")
    .trim()
    .replace(/^([a-z0-9]{5,})ai$/, "$1");

const brand = (name: string, aliases: string[] = []) => ({ name, aliases });

describe("a key in any script", () => {
  test("Arabic, Chinese, Japanese and Cyrillic names each have a key of their own", () => {
    const keys = ["سلة", "زد", "有赞", "微盟", "メルカリ", "ラクスル", "Яндекс", "Битрикс24", "노션", "ร้านค้า", "מאנדיי", "फ्लिपकार्ट"].map(nameKey);
    assert.ok(keys.every(Boolean), keys.join("|"));
    assert.equal(new Set(keys).size, keys.length);
    assert.notEqual(nameKey("سلة"), nameKey("سلسلة"));
    assert.notEqual(nameKey("Мой Склад"), nameKey("Мои Склад"));
  });

  test("the ways one name is typed share a key", () => {
    for (const spellings of [
      ["سلة", "سلّة", "سَلّة", "سلـــة", "سله"],
      ["أبجد", "ابجد", "إبجد"],
      ["متجر ٢٤", "متجر 24"],
      ["Алёнка", "АЛЕНКА", "аленка"],
      ["メルカリ", "ﾒﾙｶﾘ", "メルカリ".normalize("NFD")],
      ["ベース", "ベース".normalize("NFD")],
      ["网易 有道", "网易有道"],
      ["노션", "노션".normalize("NFD")],
      ["ΣΚΡΟΥΤΖ ΣΑΣ", "Σκρουτζ Σας"],
    ])
      assert.equal(new Set(spellings.map(nameKey)).size, 1, spellings.map((name) => `${name}=${nameKey(name)}`).join(" "));
    assert.equal(nameKey("ベース"), "ベース");
  });

  test("a Latin name's key is what it always was", () => {
    const names = ["Siege Media, Inc.", "Otterly.AI", "OtterlyAI", "Café Créme Ltd.", "Ørsted", "Łódź Tools", "Hawaiʻi Air", "Weiß & Söhne GmbH", "❤️ Notion ™", "❶ Notion", "Ａｃｍｅ", "monday.com", "G2", "1️⃣ Crate", "İstanbul", "naïve\u200dapp", "Acme – HQ"];
    for (const name of names) assert.equal(nameKey(name), oldKey(name), name);
    // And for any mix of Latin letters, digits, accents, signs and emoji.
    const pieces = [..."abcxyzAIQ019 .,-&'()/éüñçßøæł™®①½❤🚀€"].concat("\ufe0f", "\u200d", "\u0301", "\u00a0", " ai", ".com", " Inc.", " HQ");
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let round = 0; round < 20_000; round++) {
      const name = Array.from({ length: 1 + Math.floor(random() * 9) }, () => pieces[Math.floor(random() * pieces.length)]).join("");
      assert.equal(nameKey(name), oldKey(name), JSON.stringify(name));
    }
  });

  test("every key stored in the fixtures is unchanged", () => {
    const file = fileURLToPath(new URL("./fixtures/portal-parity/checks/2026-11-30/mentions.jsonl", import.meta.url));
    const stored = fs.readFileSync(file, "utf8").trim().split("\n").flatMap((line) => (JSON.parse(line) as ExtractionRecord).mentions);
    assert.ok(stored.length > 10);
    for (const mention of stored) assert.equal(nameKey(mention.name), mention.key);
  });

  test("two Arabic brands are two brands: matched, listed and compared apart", () => {
    const brands: TrackedBrand[] = [
      { name: "سلة", aliases: ["Salla"], domains: ["salla.sa"], role: "self" },
      { name: "زد", aliases: ["Zid"], domains: ["zid.sa"], role: "competitor" },
    ];
    assert.equal(matchBrand(nameKey("سلّة"), brands)?.name, "سلة");
    assert.equal(matchBrand(nameKey("زد"), brands)?.name, "زد");
    const mention = (name: string): Mention => ({ name, kind: "platform", recommended: true, snippet: "" });
    assert.deepEqual(uniqueMentions([mention("زد"), mention("سلة"), mention("سَلة")]).map((item) => item.name), ["زد", "سلة"]);
    assert.ok(!looksAlike("سلة", "زد"));
    assert.ok(looksAlike("Битрикс 24", "Битрикс24"));
  });
});

describe("a name in the text, in any script", () => {
  test("Arabic: whole words, with what is written onto their front", () => {
    const salla = brand("سلة");
    for (const text of ["جرّب سلة اليوم", "سلة", "زد وسلة هما الأشهر", "ابدأ بسلة.", "بالنسبة للسلة فهي أسهل", "(سلّة)", "منصتا زد و«سلة»", "فلسلة مزايا"]) assert.ok(textNames(text, salla), text);
    for (const text of ["سلسلة متاجر", "سلسلة", "وسلسلة", "السلة فارغة", "سلتك", "مراسلة"]) assert.ok(!textNames(text, salla), text);
    // The article's first letter goes after "for".
    assert.ok(textNames("للمتجر الذكي مزايا", brand("المتجر الذكي")));
  });

  test("a name's grammatical forms are candidates to check, not matches", () => {
    const candidate = (text: string, name: string) => findCandidates(text, [brand(name)]).length;
    for (const [text, name] of [["За что ругают Тильду", "Тильда"], ["Счёт в Точке", "Точка"], ["Клиенты Сбера", "Сбер"], ["الجرير: أجهزة موثوقة", "جرير"]]) {
      assert.equal(candidate(text, name), 1, text);
      assert.ok(!textNames(text, brand(name)), text);
    }
    for (const [text, name] of [["Матильда", "Тильда"], ["точечный", "Точка"], ["سلسلة", "سلة"]]) assert.equal(candidate(text, name), 0, text);
  });

  test("Cyrillic and Greek: whole words", () => {
    assert.ok(textNames("Попробуйте «Тильда» или Wix", brand("Тильда")));
    assert.ok(!textNames("Матильда рекомендует", brand("Тильда")));
    assert.ok(textNames("ТИЛЬДА — лучший выбор", brand("Тильда")));
  });

  test("scripts without spaces: found wherever it stands, and Latin names inside them too", () => {
    assert.ok(textNames("推荐使用有赞开店", brand("有赞")));
    assert.ok(textNames("フリマならメルカリが便利です", brand("メルカリ")));
    assert.ok(textNames("我们用Notion管理项目", brand("Notion")));
    assert.ok(textNames("노션은 편리합니다", brand("노션")));
  });

  test("an answer's sources aren't what it says", () => {
    const answer = "Use Bolt ([acme.example](https://acme.example/blog?utm_source=x)). See [Crate](https://crate.example/a_(b)) and https://delta.example/x.";
    assert.equal(withoutSources(answer).replace(/\s+/g, " "), "Use Bolt . See [Crate] and ");
    assert.deepEqual(findCandidates(answer, [brand("Acme"), brand("Crate"), brand("Delta")]).map((item) => item.brand.name), ["Crate"]);
    // Said by its address alone, in the sentence: a candidate.
    assert.deepEqual(findCandidates("You can sign up at acme.example.", [{ ...brand("Acme Analytics"), domains: ["acme.example"] }]).length, 1);
  });

  test("a report marks the name where it is, not inside another word", () => {
    const marked = (text: string, name: string) =>
      answerParts(text, [{ name, you: true, color: null }]).flat(3).filter((part) => (part as { brand?: unknown }).brand).length;
    assert.equal(marked("سلسلة", "سلة"), 0);
    assert.equal(marked("زد وسلة", "سلة"), 1);
    assert.equal(marked("用有赞开店", "有赞"), 1);
    assert.equal(marked("Try Acme, not Acmeist or acme.example", "Acme"), 1);
  });
});

/* ---------- Reading 3 ---------- */

const BRANDS: TrackedBrand[] = [
  { name: "Notion", aliases: [], domains: ["notion.so"], role: "self", about: "A workspace for notes, documents and projects." },
  { name: "Linear", aliases: ["Linear App"], domains: ["linear.app"], role: "competitor" },
  { name: "Mercury", aliases: [], domains: ["mercury.com"], role: "competitor", about: "Online banking for startups." },
];
const NOW = new Date("2026-12-28T09:00:00.000Z");

type Read = Partial<Mention> & { name: string };
/** One check of one question per answer, read by a pretend model that says what each answer's list has. */
async function checkOf(answers: { text: string; reads: Read[] }[], check?: Checker, brands = BRANDS) {
  const store = freshStore();
  const questions = answers.map((_, index) => ({ id: `q-${index}`, text: `Question ${index}?`, intent: null, language: "en" }));
  const run = createRun({ id: "2026-12-28", brands, questions, plan: [{ surface: "openai-luna-web", attempts: 1, questions: questions.map((question) => question.id) }], now: NOW });
  await store.saveCheck(run);
  const ask: Asker = async (surface, question) => ({
    model: surface.model, text: answers[Number(question.match(/\d+/)![0])].text, citations: [], usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1, reasoningTokens: 0 }, searchCalls: 0, costUsd: 0.01, costSource: "estimate", latencyMs: 1, raw: {},
  });
  const extract: Extractor = async ({ question }) => ({
    costUsd: 0.001,
    mentions: answers[Number(question.match(/\d+/)![0])].reads.map((read) => ({ kind: "software", recommended: true, snippet: "", tone: "neutral", points: [], ...read })),
  });
  const result = await processCheck(store, run.id, { budgetUsd: 2, concurrency: 1, ask, extract, check, now: () => NOW });
  const records = await store.records(run.id);
  const found = answers.map((_, index) => recordsByJob(records).extractions.get(`openai-luna-web/q-${index}/1`)!);
  const dashboard = () => buildDashboard({ id: run.id, checks: [{ run, records, statements: null }], now: NOW });
  return { store, run, records, found, result, dashboard };
}
const verdicts = (map: Record<string, "named" | "not" | "unsure">, seen: string[][] = []): Checker => async ({ candidates }) => {
  seen.push(candidates.map((item) => item.brand.name));
  return { costUsd: 0.0002, verdicts: candidates.flatMap((item) => (map[item.brand.name] ? [{ brand: item.brand.name, verdict: map[item.brand.name] }] : [])) };
};
const namedIn = (d: ReturnType<Awaited<ReturnType<typeof checkOf>>["dashboard"]>, name: string) => d.brands.find((row) => row.name === name)!.visibility.n;

describe("a text match is checked, not counted", () => {
  test("a common word doesn't name the brand; a real mention the reading missed does, once checked", async () => {
    const seen: string[][] = [];
    const word = await checkOf([{ text: "Drop the notion that tools matter; progress isn't linear.", reads: [] }], verdicts({ Notion: "not", Linear: "not" }, seen));
    assert.deepEqual(seen, [["Notion", "Linear"]], "one call an answer, yours and competitors' together");
    assert.equal(word.found[0].named, false);
    assert.deepEqual(word.found[0].found, [{ brand: "Notion", how: "rejected" }, { brand: "Linear", how: "rejected" }]);
    assert.deepEqual([namedIn(word.dashboard(), "Notion"), namedIn(word.dashboard(), "Linear")], [0, 0]);
    assert.deepEqual(word.dashboard().possible, { you: 0, rivals: 0 });

    const missed = await checkOf([{ text: "Keep the notes in Notion and the issues in Linear.", reads: [] }], verdicts({ Notion: "named", Linear: "named" }));
    assert.equal(missed.found[0].named, true);
    assert.equal(missed.found[0].position, null);
    assert.deepEqual([namedIn(missed.dashboard(), "Notion"), namedIn(missed.dashboard(), "Linear")], [1, 1]);
    assert.equal(buildReport(missed.run, missed.records).totals.named, 1);
  });

  test("unsure isn't counted, and is said", async () => {
    const { found, dashboard } = await checkOf([{ text: "Notion? Linear?", reads: [] }], verdicts({ Notion: "unsure" }));
    assert.deepEqual(found[0].found, [{ brand: "Notion", how: "unsure" }, { brand: "Linear", how: "unsure" }], "one the check leaves out is unsure");
    assert.equal(found[0].named, false);
    const d = dashboard();
    assert.deepEqual([namedIn(d, "Notion"), namedIn(d, "Linear")], [0, 0]);
    assert.deepEqual(d.possible, { you: 1, rivals: 1 });
    assert.ok(d.method.notes.some((note) => note.startsWith("Possible mentions not counted: 1 of you and 1 of your competitors")));
  });

  test("nothing left to check costs nothing more", async () => {
    const seen: string[][] = [];
    const { records, found } = await checkOf([{ text: "Notion is good.", reads: [{ name: "Notion", tracked: "Notion" }] }, { text: "Use paper.", reads: [] }], verdicts({}, seen));
    assert.deepEqual(seen, []);
    assert.deepEqual(found.map((item) => item.found), [[{ brand: "Notion", how: "listed" }], []]);
    assert.equal(records.calls.length, 4);
  });

  test("the check is written down before it's paid for; when it fails the reading is kept and reparse offers it again", async () => {
    const failing: Checker = async () => {
      throw new Error("OpenAI 500");
    };
    const { store, run, records, found, result } = await checkOf([{ text: "Notion works.", reads: [] }], failing);
    assert.equal(result.status, "done");
    assert.equal(found[0].unchecked, true);
    assert.deepEqual(found[0].found, [{ brand: "Notion", how: "unsure" }]);
    assert.equal(records.failures.length, 1);
    assert.equal(records.failures[0].call, found[0].checkCall);
    const held = records.calls.filter((call) => call.stage === "extract").map((call) => call.maxUsd);
    assert.equal(held[1], checkingUsd(run.extractModel));
    assert.equal((held[0] + held[1]).toFixed(8), extractionUsd(run.extractModel, "worst").toFixed(8));
    assert.equal(spendOf(records).unrecorded, 0);

    const jobs = reparseJobs(run, records);
    assert.equal(jobs.length, 1);
    await reparse(store, jobs, { budgetUsd: 1, now: () => NOW, extract: async () => ({ costUsd: 0.001, mentions: [] }), check: verdicts({ Notion: "named" }) });
    const later = await store.records(run.id);
    assert.equal(recordsByJob(later).extractions.get(jobs[0].job)!.named, true);
    assert.equal(later.extractions.length, 2, "the first reading stays beside it");
    assert.deepEqual(reparseJobs(run, later), []);
    assert.equal(spendOf(later).extraction.toFixed(4), "0.0022");
  });

  test("a competitor tracked later is only possible in answers that never checked it", async () => {
    const { run, records } = await checkOf([{ text: "Try Crate.", reads: [] }]);
    const crate: TrackedBrand = { name: "Crate", aliases: [], domains: [], role: "competitor" };
    const d = buildDashboard({ id: run.id, checks: [{ run, records, statements: null }], now: NOW, brands: [...BRANDS, crate] });
    assert.equal(namedIn(d, "Crate"), 0);
    assert.deepEqual(d.possible, { you: 0, rivals: 1 });
  });
});

describe("who a name really is", () => {
  test("another company of the same name isn't the brand, keeps its place, and isn't proposed", async () => {
    const answer = { text: "Mercury makes outboard motors. Notion is a workspace.", reads: [{ name: "Mercury", tracked: "none" }, { name: "Notion", tracked: "Notion" }] };
    const { run, records, found, dashboard } = await checkOf([answer, answer]);
    assert.deepEqual(found[0].mentions[0].not, { brand: "Mercury", why: "same name" });
    assert.equal(found[0].mentions[0].brand, null);
    assert.equal(found[0].position, 2);
    const d = dashboard();
    assert.equal(namedIn(d, "Mercury"), 0);
    assert.equal(namedIn(d, "Notion"), 2);
    assert.deepEqual(d.untracked, []);
    assert.deepEqual(d.aliases, []);
    assert.deepEqual(d.possible, { you: 0, rivals: 0 });
    assert.deepEqual(buildReport(run, records).leaderboard.map((row) => row.name), ["Mercury (another of that name)", "Notion"]);
  });

  test("an answer that knows nothing about the brand doesn't name it", async () => {
    const { run, records, found, dashboard } = await checkOf([{ text: "I have no information about Notion. Linear is good.", reads: [{ name: "Notion", tracked: "Notion", no_information: true }, { name: "Linear", tracked: "Linear" }] }]);
    assert.equal(found[0].named, false);
    assert.equal(found[0].position, null);
    assert.deepEqual(found[0].mentions[0].not, { brand: "Notion", why: "no information" });
    const d = dashboard();
    assert.equal(namedIn(d, "Notion"), 0);
    assert.equal(namedIn(d, "Linear"), 1);
    assert.deepEqual(buildReport(run, records).leaderboard.map((row) => row.name), ["Linear"]);
  });

  test("a brand the reading takes from the question isn't in the answer; one only inside a longer name is checked", async () => {
    const seen: string[][] = [];
    const { found } = await checkOf(
      [
        { text: "It can feel slow, and offline access is limited.", reads: [{ name: "Notion", tracked: "Notion" }] },
        { text: "Mercury Insurance sells car cover.", reads: [{ name: "Mercury Insurance", tracked: "none" }, { name: "Mercury", tracked: "Mercury" }] },
      ],
      verdicts({ Mercury: "not" }, seen),
    );
    assert.equal(found[0].named, false);
    assert.deepEqual(found[0].found, []);
    assert.deepEqual(seen, [["Mercury"]]);
    assert.deepEqual(found[1].found, [{ brand: "Mercury", how: "rejected" }]);
    assert.deepEqual(found[1].mentions.map((mention) => mention.name), ["Mercury Insurance"]);
  });

  test("named by its address alone, it counts; by a spelling not on file, it's proposed", async () => {
    const { found, dashboard } = await checkOf([
      { text: "Sign up at notion.so.", reads: [{ name: "notion.so", tracked: "Notion" }] },
      { text: "نوشن أداة جيدة", reads: [{ name: "نوشن", tracked: "Notion" }] },
    ]);
    assert.equal(found[0].named, true);
    assert.equal(found[1].named, false);
    assert.deepEqual(dashboard().aliases, [{ brand: "Notion", alias: "نوشن", answers: 1 }]);
  });

  test("the reading is told what each brand is", () => {
    assert.equal(trackedList(BRANDS).split("\n")[0], "- Notion: A workspace for notes, documents and projects.; site: notion.so");
    assert.equal(trackedList([{ name: "Bolt", aliases: ["Bolt HQ"] }]), "- Bolt (also: Bolt HQ)");
    const profile = { name: "Acme", aliases: [], site: "https://acme.example", domains: [], summary: "Quotes for studios.", audience: "", markets: [], languages: [], action: "" };
    assert.equal(brandsFromWorkspace({ profile, competitors: [] })[0].about, "Quotes for studios.");
  });

  test("answers read before reading 3 count as they did, and are offered again with a quote", async () => {
    const { run, records } = await checkOf([{ text: "Linear is quick.", reads: [] }]);
    const before = { ...records, extractions: records.extractions.map(({ found: _found, unchecked: _unchecked, ...rest }) => ({ ...rest, reading: 2 })) };
    const d = buildDashboard({ id: run.id, checks: [{ run, records: before, statements: null }], now: NOW });
    assert.equal(namedIn(d, "Linear"), 1);
    assert.deepEqual(d.possible, { you: 0, rivals: 0 });
    const jobs = reparseJobs(run, before);
    const quote = quoteReparse(jobs, run.extractModel);
    assert.equal(quote.answers, 1);
    assert.equal(quote.maxUsd, extractionUsd(run.extractModel, "worst"));
  });
});
