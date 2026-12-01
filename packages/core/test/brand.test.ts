import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, test } from "node:test";
import { BRAND, COLORS, tokensCss, WORDMARK } from "../src/brand.ts";

describe("Growth Avenue look", () => {
  test("the palette matches the Growth Avenue site", () => {
    assert.equal(COLORS.porcelain, "#f4f3ef");
    assert.equal(COLORS.paper, "#fbfaf7");
    assert.equal(COLORS.obsidian, "#0a0a0b");
    assert.equal(COLORS.signal, "#c8ff3d");
    assert.equal(COLORS.electric, "#5b7cff");
    assert.equal(COLORS.cobalt, "#3653d4");
    assert.equal(COLORS.inkSoft, "#4f4f54");
    assert.equal(COLORS.inkMuted, "#6b6b70");
  });

  test("CSS tokens use the site's names, so a report can inline them", () => {
    const css = tokensCss();
    assert.match(css, /^:root \{/);
    assert.match(css, /--color-signal: #c8ff3d;/);
    assert.match(css, /--color-ink-muted: #6b6b70;/);
    assert.match(css, /--color-signal-hover: #d5ff68;/);
    assert.match(css, /--font-sans: "Geist", .*sans-serif;/);
    assert.match(css, /--font-mono: "Geist Mono", .*monospace;/);
    assert.equal((css.match(/--color-/g) ?? []).length, Object.keys(COLORS).length);
  });

  test("both wordmarks ship with the package as PNG files", () => {
    for (const file of [WORDMARK.onLight, WORDMARK.onDark]) {
      const bytes = fs.readFileSync(file);
      assert.deepEqual([...bytes.subarray(1, 4)], [0x50, 0x4e, 0x47], `${file} isn't a PNG`);
    }
  });

  test("the credit line", () => {
    assert.equal(BRAND.credit, "Answerkit by Growth Avenue");
  });
});
