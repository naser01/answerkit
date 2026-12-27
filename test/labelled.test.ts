import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

type Score = { answers: number; precision: number; recall: number };

test("on the labelled answers, the reading on file is at least 95% precise and no worse than the one before it", () => {
  const script = fileURLToPath(new URL("../scripts/labelled.mjs", import.meta.url));
  const scores = JSON.parse(execFileSync(process.execPath, [script, "--json"], { encoding: "utf8" })) as Record<string, Score>;
  const { Before: before, "Reading 3": now } = scores;
  assert.ok(now.answers >= 150);
  assert.equal(before.answers, now.answers);
  assert.ok(now.precision >= 0.95, `precision ${now.precision}`);
  assert.ok(now.precision >= before.precision && now.recall >= before.recall, JSON.stringify({ before, now }));
  for (const language of ["en", "ar", "ru", "ja"]) assert.ok(scores[language].precision >= 0.95, language);
});

test("every labelled answer is on file, and names only brands of its group", () => {
  const read = (name: string) => fs.readFileSync(new URL(`./fixtures/labelled/${name}`, import.meta.url), "utf8");
  const groups = JSON.parse(read("brands.json")) as Record<string, { brands: { name: string }[] }>;
  const labels = JSON.parse(read("labels.json")) as Record<string, string[]>;
  const answers = read("answers.jsonl").trim().split("\n").map((line) => JSON.parse(line) as { id: string; group: string });
  assert.deepEqual(answers.map((answer) => answer.id).sort(), Object.keys(labels).sort());
  for (const answer of answers) for (const name of labels[answer.id]) assert.ok(groups[answer.group].brands.some((brand) => brand.name === name), `${answer.id}: ${name}`);
});
