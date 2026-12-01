import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sentencesOf, syllables, voiceStats } from "../src/voice.ts";

const PLAIN =
  "We keep your books in order. You send us your receipts each month. We send you clear reports. " +
  "Your accountant gets everything on time. You never chase a missing invoice again. " +
  "We answer your questions within a day. Your books stay clean all year.";

describe("voice measurements", () => {
  test("sentences, including Arabic punctuation and list lines", () => {
    assert.deepEqual(sentencesOf("One two three. Four five six! Seven eight nine?"), ["One two three.", "Four five six!", "Seven eight nine?"]);
    assert.equal(sentencesOf("هل تقدمون خدمة الرواتب؟ نعم نقدمها للشركات الصغيرة.").length, 2);
    assert.equal(sentencesOf("- Monthly books and VAT\n- Payroll for teams").length, 2);
    assert.equal(sentencesOf("Hi.").length, 0);
  });

  test("syllables are close enough for reading level", () => {
    assert.equal(syllables("books"), 1);
    assert.equal(syllables("receipts"), 2);
    assert.equal(syllables("accountant"), 3);
  });

  test("plain English reads as plain, and addresses the reader", () => {
    const stats = voiceStats([PLAIN], "en");
    assert.equal(stats.sentences, 7);
    assert.ok(stats.averageSentenceWords > 5 && stats.averageSentenceWords < 9, String(stats.averageSentenceWords));
    assert.ok(stats.readingEase !== null && stats.readingEase > 70, String(stats.readingEase));
    assert.ok(stats.grade !== null && stats.grade < 6, String(stats.grade));
    assert.ok(stats.youPer1000 > stats.wePer1000);
    assert.equal(stats.longSentenceShare, 0);
    assert.ok(stats.commonWords.length === 0 || stats.commonWords.every(([, count]) => count >= 2));
  });

  test("counts words and phrases the pages lean on", () => {
    const stats = voiceStats(["Monthly bookkeeping for online shops. Online shops need monthly bookkeeping. Bookkeeping done right."], "en");
    assert.deepEqual(stats.commonWords.slice(0, 3), [
      ["bookkeeping", 3],
      ["monthly", 2],
      ["online", 2],
    ]);
    assert.ok(stats.commonPhrases.some(([phrase]) => phrase === "online shops"));
  });

  test("no reading level outside English", () => {
    const stats = voiceStats(["نحن نحفظ دفاترك بانتظام. ترسل لنا الإيصالات كل شهر. نرسل لك تقارير واضحة."], "ar");
    assert.equal(stats.readingEase, null);
    assert.equal(stats.grade, null);
    assert.equal(stats.sentences, 3);
  });
});
