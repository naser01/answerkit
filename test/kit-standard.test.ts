// Checks the kit (kit.md and skills/) against Kit Standard v1
// (https://docs.o11.ai/kit-standard/): the header fields, skill folders,
// file limits, hidden text, and declared hosts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { parse } from "yaml";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const PATH_PART = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const HIDDEN_TEXT = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]|[\u{E0000}-\u{E007F}]/u;
const EFFECTS = ["read", "write", "send", "spend", "publish"];
const FREE_HOSTS = ["o11.ai", "go.o11.ai", "agentskills.io", "github.com", "example.com"];

type Header = Record<string, unknown>;

function frontmatter(file: string): { header: Header; body: string } {
  const text = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const match = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(match, `${path.relative(ROOT, file)} must start with a YAML header between --- lines`);
  return { header: parse(match[1]) as Header, body: match[2] };
}

/** Every file in the kit: kit.md and everything under skills/. */
function kitFiles(): string[] {
  const out = ["kit.md"];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const relative = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(relative);
      else out.push(relative);
    }
  };
  walk("skills");
  return out;
}

const textLength = (value: unknown) => (typeof value === "string" ? value.length : -1);
const skills = fs.readdirSync(path.join(ROOT, "skills"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
const { header: kit } = frontmatter(path.join(ROOT, "kit.md"));

describe("kit.md header", () => {
  test("required fields", () => {
    assert.equal(kit.kit, 1);
    assert.match(String(kit.name), NAME);
    assert.ok(textLength(kit.name) >= 1 && textLength(kit.name) <= 64);
    assert.ok(textLength(kit.title) >= 1 && textLength(kit.title) <= 60, "title: 1 to 60 characters");
    assert.ok(textLength(kit.summary) >= 1 && textLength(kit.summary) <= 300, "summary: 1 to 300 characters");
    assert.match(String(kit.release), SEMVER);
    assert.ok(textLength(kit.license) >= 1 && textLength(kit.license) <= 60);
  });

  test("the release matches the answerkit package version", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "packages/cli/package.json"), "utf8"));
    assert.equal(kit.release, pkg.version);
  });

  test("entry and workflows name skills that exist", () => {
    if (kit.entry !== undefined) assert.ok(skills.includes(String(kit.entry)), `entry ${kit.entry} isn't a skill`);
    const workflows = (kit.workflows ?? []) as Header[];
    assert.ok(Array.isArray(workflows) && workflows.length <= 20);
    const ids = new Set<string>();
    for (const workflow of workflows) {
      assert.match(String(workflow.id), /^[a-z0-9][a-z0-9-]{0,39}$/);
      assert.ok(!ids.has(String(workflow.id)), `workflow id ${workflow.id} is repeated`);
      ids.add(String(workflow.id));
      if (workflow.title !== undefined) assert.ok(textLength(workflow.title) >= 1 && textLength(workflow.title) <= 40);
      assert.ok(skills.includes(String(workflow.skill)), `workflow ${workflow.id}: skill ${workflow.skill} isn't in skills/`);
      if (workflow.summary !== undefined) assert.ok(textLength(workflow.summary) <= 300);
    }
  });

  test("uses: hosts and effects", () => {
    const uses = (kit.uses ?? {}) as { hosts?: string[]; effects?: string[]; tools?: string[] };
    assert.ok((uses.hosts ?? []).length <= 100);
    for (const effect of uses.effects ?? []) assert.ok(EFFECTS.includes(effect), `unknown effect ${effect}`);
    assert.ok((uses.tools ?? []).length <= 100);
  });
});

describe("skills", () => {
  test("there is at least one", () => assert.ok(skills.length >= 1));

  for (const skill of skills) {
    test(`${skill}: SKILL.md header and size`, () => {
      assert.match(skill, NAME);
      assert.ok(skill.length <= 64);
      const file = path.join(ROOT, "skills", skill, "SKILL.md");
      const { header } = frontmatter(file);
      assert.equal(header.name, skill, "name must match the folder name");
      assert.ok(textLength(header.description) >= 1 && textLength(header.description) <= 1024, "description: 1 to 1024 characters");
      if (header.compatibility !== undefined) assert.ok(textLength(header.compatibility) <= 500);
      const lines = fs.readFileSync(file, "utf8").split("\n").length;
      assert.ok(lines < 500, `SKILL.md has ${lines} lines; keep it under 500`);
    });
  }
});

describe("kit files", () => {
  const files = kitFiles();

  test("count, size and path rules", () => {
    assert.ok(files.length <= 300);
    let total = 0;
    for (const file of files) {
      const parts = file.split("/");
      assert.ok(parts.length <= 8, `${file}: more than 8 levels deep`);
      for (const part of parts) assert.match(part, PATH_PART, `${file}: "${part}" isn't allowed in a kit path`);
      const size = fs.statSync(path.join(ROOT, file)).size;
      assert.ok(size <= 256 * 1024, `${file} is over 256 KB`);
      total += size;
    }
    assert.ok(total <= 2 * 1024 * 1024, "the kit is over 2 MB");
  });

  test("text only, with no hidden characters and no HTML comments in Markdown", () => {
    for (const file of files) {
      const text = fs.readFileSync(path.join(ROOT, file), "utf8");
      assert.ok(!text.includes("\u0000"), `${file} isn't a text file`);
      assert.ok(!HIDDEN_TEXT.test(text), `${file} has zero-width, tag or direction characters`);
      if (file.endsWith(".md")) {
        const outsideCode = text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, "").replace(/`[^`\n]*`/g, "");
        assert.ok(!outsideCode.includes("<!--"), `${file} has an HTML comment`);
      }
    }
  });

  test("every linked site is declared in uses.hosts", () => {
    const hosts = ((kit.uses as { hosts?: string[] } | undefined)?.hosts ?? []).map((host) => host.toLowerCase());
    const declared = (host: string) =>
      FREE_HOSTS.includes(host) ||
      hosts.some((pattern) => (pattern.startsWith("*.") ? host.endsWith(pattern.slice(1)) : host === pattern));
    for (const file of files) {
      const text = fs.readFileSync(path.join(ROOT, file), "utf8");
      for (const match of text.matchAll(/https?:\/\/[^\s)>"'`\]]+/g)) {
        const host = new URL(match[0]).hostname.toLowerCase();
        assert.ok(declared(host), `${file} links to ${host}, which isn't in uses.hosts`);
      }
    }
  });
});
