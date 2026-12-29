/**
 * The kit's public example (examples/plausible): a workspace with an
 * audit, a check, a plan and a draft waiting for review. The suites that
 * need a brand with a past copy it.
 */
import fs from "node:fs";
import path from "node:path";
import { editPiece, loadPlan, setPieceStatus } from "@answerkit/core";
import { ROOT } from "../lib/env.ts";

export const EXAMPLE = {
  key: "plausible",
  name: "Plausible Analytics",
  website: "https://plausible.io/",
  dir: path.join(ROOT, "..", "..", "examples", "plausible", "answerkit"),
};

/** Copies the example into a workspace's folder. */
export function copyExample(dir: string) {
  if (!fs.existsSync(path.join(EXAMPLE.dir, "answerkit.yaml"))) throw new Error(`The kit's example isn't at ${EXAMPLE.dir}.`);
  fs.cpSync(EXAMPLE.dir, dir, { recursive: true, filter: (file) => path.basename(file) !== ".env.example" });
}

/** The copy's draft, checked by the editor as it is today (offline) and waiting for review; its id. */
export async function reviewDraft(dir: string, now = new Date()): Promise<string> {
  const piece = loadPlan(dir)?.pieces.find((item) => item.status === "review" && fs.existsSync(path.join(dir, "content", item.id, "draft.md")));
  if (!piece) throw new Error("The example has no draft waiting for review.");
  const edited = await editPiece(dir, piece.id, { offline: true, now });
  setPieceStatus(dir, piece.id, edited.scorecard.passes ? "review" : "writing", now, "the test");
  if (!edited.scorecard.passes) {
    const failed = edited.scorecard.checks.filter((check) => check.status === "fail").map((check) => `${check.id}: ${check.details.map((detail) => detail.text).join("; ")}`);
    throw new Error(`The example's draft no longer passes the editor: ${failed.join(" | ")}`);
  }
  return piece.id;
}
