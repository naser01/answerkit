// The docs that are generated from the command stay in step with it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
// @ts-expect-error: a plain .mjs script without types
import { commandsDoc } from "../scripts/commands-doc.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("docs/commands.md matches `answerkit help` (run scripts/commands-doc.mjs)", () => {
  assert.equal(fs.readFileSync(path.join(ROOT, "docs", "commands.md"), "utf8").replace(/\r\n/g, "\n"), commandsDoc());
});

test("the docs link to files that exist", () => {
  for (const file of fs.readdirSync(path.join(ROOT, "docs")).filter((name) => name.endsWith(".md"))) {
    const text = fs.readFileSync(path.join(ROOT, "docs", file), "utf8");
    for (const [, target] of text.matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)[^)]*\)/g)) {
      assert.ok(fs.existsSync(path.resolve(ROOT, "docs", target)), `docs/${file} links to ${target}, which doesn't exist`);
    }
  }
});
