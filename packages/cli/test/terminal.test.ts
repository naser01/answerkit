import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { colourSupport, makeStyle } from "../src/terminal.ts";

describe("terminal style", () => {
  test("plain text when output isn't a terminal or NO_COLOR is set", () => {
    assert.equal(colourSupport({ isTTY: false }, {}), "none");
    assert.equal(colourSupport({ isTTY: true }, { NO_COLOR: "1" }), "none");
    assert.equal(colourSupport({ isTTY: true }, { TERM: "dumb" }), "none");
    assert.equal(makeStyle("none").highlight("All set."), "All set.");
  });

  test("the highlighter is signal lime with obsidian ink", () => {
    assert.equal(colourSupport({ isTTY: true }, { COLORTERM: "truecolor" }), "truecolor");
    assert.equal(colourSupport({ isTTY: true }, { WT_SESSION: "x" }), "truecolor");
    assert.equal(makeStyle("truecolor").highlight("ok"), "\u001b[48;2;200;255;61m\u001b[38;2;10;10;11m ok \u001b[0m");
  });

  test("terminals without 24-bit colour get the nearest lime", () => {
    assert.equal(colourSupport({ isTTY: true }, { TERM: "xterm-256color" }), "256");
    assert.match(makeStyle("256").highlight("ok"), /\u001b\[48;5;191m/);
  });
});
