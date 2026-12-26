// The proof as saved: `latestProof` reads back the newest `saveProof`
// wrote, skips one that doesn't read, and works nothing out again.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { buildProof, latestProof, PROOF_DIR, saveProof } from "../src/proof/proof.ts";
import { initWorkspace } from "../src/workspace/init.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-proof-saved-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

test("latestProof: none before the first, then the newest saved, never one that doesn't read", async () => {
  const dir = path.join(temp, "ws");
  initWorkspace(dir, { site: "https://acme.example" });
  assert.equal(latestProof(dir), null, "no proof folder yet");

  const older = await buildProof(dir, new Date("2026-03-01T10:00:00Z"));
  saveProof(dir, older);
  const newer = await buildProof(dir, new Date("2026-03-08T10:00:00Z"));
  saveProof(dir, newer);
  assert.deepEqual(latestProof(dir), JSON.parse(JSON.stringify(newer)), "the newest, as saved");

  fs.writeFileSync(path.join(dir, PROOF_DIR, "2026-03-09.json"), "{ not json");
  fs.writeFileSync(path.join(dir, PROOF_DIR, "2026-03-10.json"), JSON.stringify({ something: "else" }));
  fs.writeFileSync(path.join(dir, PROOF_DIR, "notes.json"), JSON.stringify(older));
  assert.equal(latestProof(dir)?.createdAt, newer.createdAt, "files that don't read, or aren't a proof, are passed over");

  const before = fs.readdirSync(path.join(dir, PROOF_DIR)).sort();
  latestProof(dir);
  assert.deepEqual(fs.readdirSync(path.join(dir, PROOF_DIR)).sort(), before, "reading writes nothing");
});
