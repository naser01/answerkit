import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  parseCompetitors,
  parseFacts,
  parseLog,
  parseProfile,
  parseQuestions,
  parseSettings,
  type Issue,
} from "../src/workspace/formats.ts";
import { readTemplate } from "../src/workspace/load.ts";

const levels = (issues: Issue[]) => issues.map((issue) => issue.level);
const messages = (issues: Issue[]) => issues.map((issue) => issue.message).join("\n");

describe("templates", () => {
  test("every template reads with no problems", () => {
    const parsers = {
      "answerkit.yaml": parseSettings,
      "profile.yaml": parseProfile,
      "questions.yaml": parseQuestions,
      "competitors.yaml": parseCompetitors,
      "facts.md": parseFacts,
    } as const;
    for (const [file, parse] of Object.entries(parsers)) {
      const { issues } = parse(readTemplate(file));
      assert.ok(!levels(issues).includes("problem"), `${file}: ${messages(issues)}`);
      assert.ok(!levels(issues).includes("warn"), `${file}: ${messages(issues)}`);
    }
  });

  test("the settings template chooses the default assistants", () => {
    const { value } = parseSettings(readTemplate("answerkit.yaml"));
    assert.deepEqual(value.assistants, ["openai-luna-web", "or-perplexity-sonar", "or-gemini-web", "or-claude-web"]);
    assert.equal(value.answersPerQuestion, 2);
    assert.deepEqual(value.caps, { perRunUsd: 2, perMonthUsd: 10 });
  });

  test("the example facts in the template don't count as facts", () => {
    const { value, issues } = parseFacts(readTemplate("facts.md"));
    assert.equal(value.length, 0);
    assert.deepEqual(levels(issues), ["todo"]);
  });
});

describe("answerkit.yaml", () => {
  test("a missing or unknown format is a problem", () => {
    assert.match(messages(parseSettings("assistants: [openai-luna-web]").issues), /`format` is missing/);
    assert.match(messages(parseSettings("format: 2\nassistants: [openai-luna-web]").issues), /reads format 1/);
  });

  test("an unknown assistant is a problem that names the known ones", () => {
    const { value, issues } = parseSettings("format: 1\nassistants: [openai-luna-web, chatgpt]");
    assert.deepEqual(value.assistants, ["openai-luna-web"]);
    const problem = issues.find((issue) => issue.level === "problem");
    assert.match(problem!.message, /"chatgpt"/);
    assert.match(problem!.fix!, /or-perplexity-sonar/);
  });

  test("numbers out of range are problems; a typo'd field is a warning", () => {
    const { issues } = parseSettings("format: 1\nassistants: [or-claude-web]\nanswers_per_question: 0\ncaps:\n  per_run_usd: -1\nassistant: [x]");
    assert.match(messages(issues), /answers_per_question/);
    assert.match(messages(issues), /caps: `per_run_usd`/);
    assert.ok(issues.some((issue) => issue.level === "warn" && /`assistant`/.test(issue.message)));
  });

  test("audit: pages: sets the crawl's size, from 1 to 5000", () => {
    assert.deepEqual(parseSettings("format: 1\n").value.audit, { pages: 500 });
    const set = parseSettings("format: 1\naudit:\n  pages: 40\n");
    assert.deepEqual(set.value.audit, { pages: 40 });
    assert.ok(!set.issues.some((issue) => /audit/.test(issue.message)));
    for (const pages of ["0", "5001", "2.5", "many"]) {
      const wrong = parseSettings(`format: 1\naudit:\n  pages: ${pages}\n`);
      assert.deepEqual(wrong.value.audit, { pages: 500 }, pages);
      assert.match(messages(wrong.issues), /audit: `pages` should be a whole number from 1 to 5000/);
    }
    assert.match(messages(parseSettings("format: 1\naudit: 300\n").issues), /`audit` should hold `pages`/);
    assert.ok(parseSettings("format: 1\naudit:\n  page: 30\n").issues.some((issue) => issue.level === "warn" && /`page`/.test(issue.message)));
  });

  test("broken YAML is a problem with the line number", () => {
    const { issues } = parseSettings("format: 1\nassistants: [openai-luna-web\n");
    assert.equal(issues[0].level, "problem");
    assert.match(issues[0].message, /isn't valid YAML.*line/);
  });
});

describe("profile.yaml", () => {
  test("a filled-in profile has no issues", () => {
    const { value, issues } = parseProfile(
      [
        'name: "Acme"',
        "aliases: [Acme Inc]",
        "site: https://www.acme.io",
        "domains: [www.acme.io, blog.acme.io]",
        "summary: Bookkeeping for online shops",
        "audience: Shop owners in the UAE",
        "markets: [UAE]",
        "languages: [en, AR]",
        "action: book a call",
      ].join("\n"),
    );
    assert.deepEqual(issues, []);
    assert.deepEqual(value.domains, ["acme.io", "blog.acme.io"]);
    assert.deepEqual(value.languages, ["en", "ar"]);
  });

  test("addresses where domains belong, and bad language codes, are problems", () => {
    const { issues } = parseProfile('name: Acme\nsite: acme\ndomains: ["https://acme.io/"]\nlanguages: [english]');
    const text = messages(issues);
    assert.match(text, /`site` is "acme"/);
    assert.match(text, /isn't a bare domain/);
    assert.match(text, /"english", which isn't a language code/);
  });

  test("a list written as text is a problem", () => {
    const { issues } = parseProfile("name: Acme\nmarkets: UAE");
    assert.match(messages(issues), /`markets` should be a list/);
  });
});

describe("questions.yaml", () => {
  test("reads full items and plain strings", () => {
    const { value, issues } = parseQuestions(
      'questions:\n  - text: "Best CRM for agencies?"\n    intent: recommendation\n    source: calls\n  - "How much does a CRM cost?"\n',
    );
    assert.ok(!levels(issues).includes("problem"), messages(issues));
    assert.deepEqual(value, [
      { text: "Best CRM for agencies?", intent: "recommendation", language: null, source: "calls", paused: false },
      { text: "How much does a CRM cost?", intent: null, language: null, source: null, paused: false },
    ]);
  });

  test("paused questions are read; a paused field that isn't true or false is a problem", () => {
    const { value, issues } = parseQuestions('questions:\n  - text: "Best CRM?"\n    paused: true\n  - text: "CRM cost?"\n');
    assert.ok(!levels(issues).includes("problem"), messages(issues));
    assert.deepEqual(value.map((question) => question.paused), [true, false]);
    assert.match(messages(parseQuestions('questions:\n  - text: "A?"\n    paused: yes please\n').issues), /`paused` should be true or false/);
    const allPaused = parseQuestions('questions:\n  - text: "A?"\n    paused: true\n').issues;
    assert.ok(allPaused.some((issue) => issue.level === "todo" && /Every question is paused/.test(issue.message)));
  });

  test("unknown intents are problems; repeats are warnings", () => {
    const { issues } = parseQuestions('questions:\n  - text: "A?"\n    intent: buy\n  - text: "a?"\n');
    assert.ok(issues.some((issue) => issue.level === "problem" && /intent "buy"/.test(issue.message)));
    assert.ok(issues.some((issue) => issue.level === "warn" && /repeat/.test(issue.message)));
  });

  test("a mapping where the list belongs is a problem", () => {
    assert.match(messages(parseQuestions("questions:\n  text: A?").issues), /should be a list/);
  });
});

describe("competitors.yaml", () => {
  test("reads names, aliases and domains", () => {
    const { value } = parseCompetitors("competitors:\n  - name: Acme\n    aliases: [Acme Inc]\n    domains: [acme.io]\n  - Globex\n");
    assert.deepEqual(value, [
      { name: "Acme", aliases: ["Acme Inc"], domains: ["acme.io"], source: null },
      { name: "Globex", aliases: [], domains: [], source: null },
    ]);
  });

  test("a competitor with no name is a problem", () => {
    assert.match(messages(parseCompetitors("competitors:\n  - domains: [acme.io]").issues), /competitor 1: has no name/);
  });
});

describe("facts.md", () => {
  test("reads sources, unknowns and rules; flags facts with no source", () => {
    const { value, issues } = parseFacts(
      [
        "# Facts",
        "## Prices",
        "- Starter is $49 a month. [source: https://acme.io/pricing]",
        "- Customers: [unknown]",
        "- Founded in 2019 [to confirm]",
        "- We are the best.",
        "```",
        "- not a fact",
        "```",
        "## Never claim",
        "- Guaranteed results",
      ].join("\n"),
    );
    assert.deepEqual(
      value.map((fact) => [fact.line, fact.status, fact.source]),
      [
        [3, "sourced", "https://acme.io/pricing"],
        [4, "unknown", null],
        [5, "to-confirm", null],
        [6, "unsourced", null],
        [11, "never-claim", null],
      ],
    );
    assert.equal(value[0].text, "Starter is $49 a month.");
    assert.deepEqual(levels(issues), ["warn"]);
    assert.match(issues[0].message, /1 fact has no source \(line 6\)/);
  });
});

describe("log.jsonl", () => {
  test("reads entries and points at broken lines", () => {
    const { value, issues } = parseLog('{"at":"2026-12-01T00:00:00Z","command":"init"}\n\nnot json\n{"at":1}\n');
    assert.equal(value.length, 1);
    assert.match(issues[0].message, /lines 3, 4 aren't valid log entries/);
  });
});
