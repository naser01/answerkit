import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { findWorkspace, isWorkspace } from "../src/workspace/files.ts";
import { initWorkspace, InitError, normaliseSite } from "../src/workspace/init.ts";
import { loadWorkspace } from "../src/workspace/load.ts";
import { competitorsYaml, questionsYaml, writeCompetitors, writeProfile, writeQuestions, WriteError } from "../src/workspace/write.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-test-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const fresh = (name: string) => fs.mkdtempSync(path.join(temp, `${name}-`));

describe("init", () => {
  test("creates every file, including the dotfiles npm can't ship", () => {
    const dir = path.join(fresh("init"), "answerkit");
    const result = initWorkspace(dir, { now: new Date("2026-12-01T09:00:00Z") });
    assert.deepEqual(result.kept, []);
    for (const file of ["answerkit.yaml", "profile.yaml", "facts.md", "voice.md", "questions.yaml", "competitors.yaml", ".env.example", ".gitignore", "log.jsonl"]) {
      assert.ok(fs.existsSync(path.join(dir, file)), file);
    }
    assert.match(fs.readFileSync(path.join(dir, ".gitignore"), "utf8"), /^\.env$/m);
    const log = JSON.parse(fs.readFileSync(path.join(dir, "log.jsonl"), "utf8"));
    assert.equal(log.at, "2026-12-01T09:00:00.000Z");
    assert.equal(log.command, "init");
  });

  test("never overwrites, and restores missing files", () => {
    const dir = fresh("again");
    initWorkspace(dir);
    fs.writeFileSync(path.join(dir, "profile.yaml"), 'name: "Mine"\n');
    fs.rmSync(path.join(dir, "voice.md"));
    const result = initWorkspace(dir);
    assert.deepEqual(result.created, ["voice.md"]);
    assert.equal(fs.readFileSync(path.join(dir, "profile.yaml"), "utf8"), 'name: "Mine"\n');
    assert.equal(fs.readFileSync(path.join(dir, "log.jsonl"), "utf8").trim().split("\n").length, 2);
  });

  test("--site fills in the address and domain", () => {
    const dir = fresh("site");
    initWorkspace(dir, { site: "www.acme.io" });
    const { profile, reports } = loadWorkspace(dir);
    assert.equal(profile.site, "https://www.acme.io/");
    assert.deepEqual(profile.domains, ["acme.io"]);
    assert.ok(!reports.find((report) => report.file === "profile.yaml")!.issues.some((issue) => /site/.test(issue.message)));
  });

  test("a bad --site is refused in plain words", () => {
    assert.throws(() => normaliseSite("not a site"), InitError);
    assert.throws(() => normaliseSite("ftp://acme.io"), /isn't a web address/);
  });
});

describe("finding the workspace", () => {
  test("from the workspace, its parent project, or a folder below either", () => {
    const project = fresh("project");
    const dir = path.join(project, "answerkit");
    initWorkspace(dir);
    const deep = path.join(project, "src", "pages");
    fs.mkdirSync(deep, { recursive: true });
    assert.ok(isWorkspace(dir));
    assert.equal(findWorkspace(dir), dir);
    assert.equal(findWorkspace(project), dir);
    assert.equal(findWorkspace(deep), dir);
  });

  test("null when there is none", () => {
    assert.equal(findWorkspace(fresh("empty")), null);
  });
});

describe("loading a workspace", () => {
  test("a new workspace has things to do but no problems", () => {
    const dir = fresh("load");
    initWorkspace(dir);
    const workspace = loadWorkspace(dir);
    const problems = workspace.reports.flatMap((report) => report.issues.filter((issue) => issue.level === "problem"));
    assert.deepEqual(problems, []);
    assert.equal(workspace.log.length, 1);
  });

  test("a missing file is a problem that says how to restore it", () => {
    const dir = fresh("missing");
    initWorkspace(dir);
    fs.rmSync(path.join(dir, "questions.yaml"));
    const report = loadWorkspace(dir).reports.find((item) => item.file === "questions.yaml")!;
    assert.equal(report.exists, false);
    assert.match(report.issues[0].fix!, /answerkit init/);
  });

  test("questions naming your own brand are flagged", () => {
    const dir = fresh("brand");
    initWorkspace(dir);
    fs.writeFileSync(path.join(dir, "profile.yaml"), "name: Acme\naliases: [Acme.io]\nlanguages: [en]\n");
    fs.writeFileSync(
      path.join(dir, "questions.yaml"),
      'questions:\n  - "Is Acme any good?"\n  - "Which bookkeeping firm is best?"\n  - text: "Mejor contador?"\n    language: es\n',
    );
    const report = loadWorkspace(dir).reports.find((item) => item.file === "questions.yaml")!;
    const text = report.issues.map((issue) => issue.message).join("\n");
    assert.match(text, /question 1 names your own brand/);
    assert.doesNotMatch(text, /question 2/);
    assert.match(text, /question 3 is in "es"/);
  });
});

describe("writing the brand files", () => {
  test("what is written loads back the same, with the template's comments kept", () => {
    const dir = path.join(fresh("write"), "answerkit");
    initWorkspace(dir);
    const questions = [
      { text: 'Which "best" CRM: one for agencies?', intent: "recommendation" as const, language: "en", source: "sales call: November", paused: false },
      { text: "How much does a CRM cost?", intent: null, language: null, source: null, paused: true },
    ];
    const competitors = [
      { name: "Bolt", aliases: ["Bolt HQ", "bolt.io"], domains: ["bolt.io"], source: null },
      { name: "Crate #1", aliases: [], domains: [], source: "named on calls" },
    ];
    const profile = { ...loadWorkspace(dir).profile, name: "Acme: Analytics", aliases: ["Acme"], site: "https://acme.example/", domains: ["acme.example"], summary: "Line one.\nLine two, with 'quotes'.", languages: ["en", "ar"] };
    writeQuestions(dir, questions);
    writeCompetitors(dir, competitors);
    writeProfile(dir, profile);
    const loaded = loadWorkspace(dir);
    assert.deepEqual(loaded.questions, questions);
    assert.deepEqual(loaded.competitors, competitors);
    assert.deepEqual(loaded.profile, profile);
    for (const file of ["questions.yaml", "competitors.yaml", "profile.yaml"]) {
      const report = loaded.reports.find((item) => item.file === file)!;
      assert.ok(!report.issues.some((issue) => issue.level === "problem"), `${file}: ${report.issues.map((issue) => issue.message).join("; ")}`);
      assert.match(fs.readFileSync(path.join(dir, file), "utf8"), /^# /, `${file} keeps its comments`);
    }
    writeQuestions(dir, []);
    assert.deepEqual(loadWorkspace(dir).questions, []);
  });

  test("a list that wouldn't load is refused before anything is written", () => {
    assert.throws(() => questionsYaml([{ text: "", intent: null, language: null, source: null, paused: false }]), WriteError);
    assert.throws(() => competitorsYaml([{ name: "Bolt", aliases: [], domains: ["https://bolt.io"], source: null }]), WriteError);
  });
});
