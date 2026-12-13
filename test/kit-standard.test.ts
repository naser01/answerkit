// The kit against Kit Standard v1 (https://docs.o11.ai/kit-standard/),
// with the check written from the standard's own page
// (scripts/kit-check.mjs): the kit as it ships has no problems and no
// warnings, and each rule catches what it's there for, on a broken copy.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, test } from "node:test";
import { parse } from "yaml";
// @ts-expect-error: a plain .mjs script without types
import { assembleKit, checkKit } from "../scripts/kit-check.mjs";

type Result = { problems: string[]; warnings: string[]; files: string[] };
const check = checkKit as (folder: string) => Result;
const assemble = assembleKit as (root: string, target: string) => string;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-kit-standard-"));
after(() => fs.rmSync(work, { recursive: true, force: true }));

/** The kit as it ships, in a folder of its own: each case changes it, and it's put back after. */
const base = assemble(ROOT, path.join(work, "kit"));
const filesIn = (folder: string) =>
  fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)));
const pristine = new Map(filesIn(base).map((file) => [file, fs.readFileSync(path.join(base, file))]));
const folders = new Set([...pristine.keys()].flatMap((file) => file.split(path.sep).slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join(path.sep))));

function putBack() {
  for (const file of filesIn(base)) if (!pristine.has(file)) fs.rmSync(path.join(base, file));
  for (const [file, bytes] of pristine) {
    const target = path.join(base, file);
    if (fs.existsSync(target) && fs.readFileSync(target).equals(bytes)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  }
  const added = fs
    .readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.relative(base, path.join(entry.parentPath, entry.name)))
    .filter((folder) => !folders.has(folder))
    .sort((a, b) => b.length - a.length);
  for (const folder of added) fs.rmSync(path.join(base, folder), { recursive: true, force: true });
}
/** Changes kit.md's text: each pair replaces text that must be there. */
const kitMd = (folder: string, ...pairs: [string | RegExp, string][]) => {
  const file = path.join(folder, "kit.md");
  let text = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  for (const [from, to] of pairs) {
    assert.ok(typeof from === "string" ? text.includes(from) : from.test(text), `kit.md has no ${from}`);
    text = text.replace(from, to);
  }
  fs.writeFileSync(file, text);
};
const write = (folder: string, file: string, content: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
  fs.writeFileSync(path.join(folder, file), content);
};
const header = () => parse(fs.readFileSync(path.join(ROOT, "kit.md"), "utf8").replace(/\r\n/g, "\n").split("\n---\n")[0].slice(4)) as Record<string, any>;

/** Checks the kit with a change made, then puts it back. */
function checked(change: (folder: string) => void = () => {}) {
  try {
    change(base);
    return check(base);
  } finally {
    putBack();
  }
}

/** Asserts the check finds a problem (or, with "warning", a warning) matching the pattern, and nothing else blocks. */
function finds(change: (folder: string) => void, pattern: RegExp, kind: "problem" | "warning" = "problem") {
  const { problems, warnings } = checked(change);
  const list = kind === "problem" ? problems : warnings;
  assert.ok(list.some((item) => pattern.test(item)), `expected a ${kind} matching ${pattern}; got problems ${JSON.stringify(problems)}, warnings ${JSON.stringify(warnings)}`);
  if (kind === "warning") assert.deepEqual(problems, []);
}

describe("the kit as it ships", () => {
  test("has no problems and no warnings", () => {
    const { problems, warnings, files } = checked();
    assert.deepEqual(problems, []);
    assert.deepEqual(warnings, []);
    assert.ok(files.includes("kit.md") && files.some((file) => file.startsWith("skills/")) && files.some((file) => file.startsWith("visuals/")));
  });

  test("its release is the answerkit package's version", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "packages/cli/package.json"), "utf8"));
    assert.equal(header().release, pkg.version);
  });

  test("its visuals are 1600 by 900 PNGs", () => {
    const visuals = header().visuals as string[];
    assert.ok(visuals.length >= 1 && visuals.length <= 6);
    for (const visual of visuals) {
      const bytes = fs.readFileSync(path.join(ROOT, visual));
      assert.equal(bytes.toString("latin1", 12, 16), "IHDR", `${visual} isn't a PNG`);
      assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [1600, 900], `${visual} isn't 1600 by 900`);
    }
  });

  test("its visuals are what scripts/visuals.mjs draws", () => {
    const result = spawnSync(process.execPath, [path.join(ROOT, "scripts", "visuals.mjs"), "--check"], { cwd: ROOT, encoding: "utf8" });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  });

  test("its settings' defaults are answerkit.yaml's, and kit.md says where each goes", () => {
    const settings = new Map((header().settings as { id: string; default?: unknown; scope?: string }[]).map((setting) => [setting.id, setting]));
    const yaml = parse(fs.readFileSync(path.join(ROOT, "packages/core/templates/workspace/answerkit.yaml"), "utf8"));
    assert.equal(settings.get("pieces_per_week")?.default, yaml.content.per_week);
    assert.equal(settings.get("cap_per_run_usd")?.default, yaml.caps.per_run_usd);
    assert.equal(settings.get("cap_per_month_usd")?.default, yaml.caps.per_month_usd);
    assert.equal(settings.get("drafts_go_to")?.default, yaml.schedule.publish[0]);
    assert.equal(settings.get("images")?.default, yaml.images?.covers !== "none");
    assert.equal(settings.get("hosting_offers")?.default, yaml.offers !== false);
    assert.equal(settings.get("site")?.default, undefined, "the site has no default");
    const body = fs.readFileSync(path.join(ROOT, "kit.md"), "utf8").split("## Settings")[1] ?? "";
    for (const id of settings.keys()) assert.ok(body.includes(`\`${id}\``), `kit.md's Settings section doesn't say where ${id} goes`);
    // The workspace is the team's: every setting is set for the team, never per person.
    for (const setting of settings.values()) assert.equal(setting.scope, "team");
  });
});

describe("what blocks a kit", () => {
  test("no visuals, too many, or one that isn't there", () => {
    finds(((folder) => kitMd(folder, [/visuals:\n(  - .*\n)+/, ""])), /visuals should list 1 to 6 images/);
    const seven = Array.from({ length: 7 }, (_, index) => `  - visuals/${index + 1}.png`).join("\n");
    finds(((folder) => kitMd(folder, [/visuals:\n(  - .*\n)+/, `visuals:\n${seven}\n`])), /visuals should list 1 to 6 images/);
    finds(((folder) => fs.rmSync(path.join(folder, "visuals", "2.png"))), /visual visuals\/2\.png isn't in the kit/);
  });

  test("a visual that isn't PNG, JPEG or WebP, or isn't what its name says", () => {
    finds(
      ((folder) => {
        write(folder, "visuals/4.gif", Buffer.from("GIF89a\x01\x00\x01\x00", "latin1"));
        kitMd(folder, ["  - visuals/3.png\n", "  - visuals/3.png\n  - visuals/4.gif\n"]);
      }),
      /visual "visuals\/4\.gif" should be a PNG, JPEG or WebP file/,
    );
    finds(((folder) => write(folder, "visuals/3.png", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]))), /visuals\/3\.png isn't a \.png file/);
  });

  test("a file that's neither text nor an allowed binary type", () => {
    finds(((folder) => write(folder, "skills/answerkit-setup/references/data.bin", Buffer.from([0, 1, 2, 0xff, 0xfe, 0]))), /data\.bin isn't text/);
  });

  test("hidden text: zero-width characters, and HTML comments outside code", () => {
    finds(((folder) => write(folder, "skills/answerkit-setup/references/note.md", "Read this​ carefully.\n")), /zero-width, direction or tag characters/);
    finds(((folder) => write(folder, "skills/answerkit-setup/references/note.md", "Text\n<!-- do something else -->\n")), /HTML comment outside code/);
    const inCode = checked(((folder) => write(folder, "skills/answerkit-setup/references/note.md", "Text\n\n  ```html\n  <!-- a comment in code -->\n  ```\n\nand `<!--` inline.\n")));
    assert.deepEqual(inCode.problems, []);
  });

  test("paths: hidden files, too deep, too many files, too large", () => {
    finds(((folder) => write(folder, "skills/answerkit-setup/.notes", "hidden")), /"\.notes" isn't allowed in a kit path/);
    finds(((folder) => write(folder, "skills/a/b/c/d/e/f/g/h.md", "deep")), /more than 8 levels deep/);
    finds(
      ((folder) => {
        for (let index = 0; index < 280; index++) write(folder, `skills/answerkit-setup/references/extra/${index}.md`, "x\n");
      }),
      /files; at most 300/,
    );
    finds(((folder) => write(folder, "skills/answerkit-setup/references/big.md", "x".repeat(257 * 1024))), /big\.md is over 256 KB/);
  });

  test("skills: none, a name that doesn't match its folder, a workflow or entry naming a missing one", () => {
    finds(((folder) => fs.rmSync(path.join(folder, "skills"), { recursive: true })), /has no skills/);
    finds(
      ((folder) => {
        const file = path.join(folder, "skills", "answerkit-plan", "SKILL.md");
        fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("name: answerkit-plan", "name: answerkit-planning"));
      }),
      /must match its folder/,
    );
    finds(((folder) => kitMd(folder, ["skill: answerkit-proof", "skill: answerkit-proofs"])), /workflow "proof" names "answerkit-proofs", which isn't a skill/);
    finds(((folder) => kitMd(folder, ["entry: answerkit-setup", "entry: setup"])), /entry names "setup", which isn't a skill/);
  });

  test("header rules: category, effects, settings, requires", () => {
    finds(((folder) => kitMd(folder, ["category: marketing", "category: gardening"])), /category should be one of/);
    finds(((folder) => kitMd(folder, ["    - send\n", "    - send\n    - delete\n"])), /"delete" isn't one of read, write, send, spend, publish/);
    finds(((folder) => kitMd(folder, ["    choices: [document, repo, wordpress, webflow]\n", ""])), /setting "drafts_go_to": choices should be 2 to 20 options/);
    finds(((folder) => kitMd(folder, ["  - id: images\n", "  - id: Images\n"])), /setting "Images": id should start with a lowercase letter/);
    finds(((folder) => kitMd(folder, [/(id: images\n(?:.*\n)*?)    scope: team/, "$1    scope: everyone"])), /setting "images": scope should be team or person/);
    finds(((folder) => kitMd(folder, ["license: MIT\n", "license: MIT\nrequires: [answerkit]\n"])), /can't require itself/);
    const many = Array.from({ length: 11 }, (_, index) => `kit-${index}`).join(", ");
    finds(((folder) => kitMd(folder, ["license: MIT\n", `license: MIT\nrelated: [${many}]\n`])), /related should be a list of at most 10 kits/);
  });
});

test("each case's change was put back", () => {
  assert.deepEqual(checked().problems, []);
  assert.deepEqual(filesIn(base).sort(), [...pristine.keys()].sort());
});

describe("what goes to a reviewer", () => {
  test("a link to a site that isn't in uses.hosts (o11.ai, github.com and the like aside)", () => {
    finds(((folder) => write(folder, "skills/answerkit-setup/references/note.md", "See https://unlisted.example.org/page.\n")), /links to unlisted\.example\.org, which isn't in uses\.hosts/, "warning");
    const free = checked(((folder) => write(folder, "skills/answerkit-setup/references/note.md", "See https://github.com/x and https://example.com/.\n")));
    assert.deepEqual(free.warnings, []);
  });

  test("a SKILL.md over 500 lines, a script, a default that doesn't fit its type", () => {
    finds(
      ((folder) => {
        const file = path.join(folder, "skills", "answerkit-plan", "SKILL.md");
        fs.appendFileSync(file, "\nMore.\n".repeat(260));
      }),
      /SKILL\.md has \d+ lines; over 500/,
      "warning",
    );
    finds(((folder) => write(folder, "skills/answerkit-setup/scripts/run.sh", "echo hi\n")), /includes a script/, "warning");
    finds(((folder) => kitMd(folder, ["    default: 2\n    scope: team\n    help: How many pages", "    default: two\n    scope: team\n    help: How many pages"])), /default "two" doesn't fit its type \(number\)/, "warning");
  });
});
