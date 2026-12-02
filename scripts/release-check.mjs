// Checks that a release is consistent before it's tagged and published:
// the kit's release, both packages' versions and the command's dependency
// on the engine agree; the changelog has an entry; the setup file points at
// this release's files; and, given --tag, the tag matches.
//
//   node scripts/release-check.mjs [--tag v0.10.0] [--notes <file>]
//
// --notes writes this version's changelog entry, for the GitHub release.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({ options: { tag: { type: "string" }, notes: { type: "string" } } });
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const json = (file) => JSON.parse(read(file));

const core = json("packages/core/package.json");
const cli = json("packages/cli/package.json");
const version = cli.version;
const problems = [];
const kitRelease = /^release:\s*["']?([^\s"']+)/m.exec(read("kit.md"))?.[1];
if (core.version !== version) problems.push(`@answerkit/core is ${core.version}, answerkit is ${version}`);
if (cli.dependencies?.["@answerkit/core"] !== version) problems.push(`answerkit depends on @answerkit/core ${cli.dependencies?.["@answerkit/core"]}, not ${version}`);
if (kitRelease !== version) problems.push(`kit.md says release ${kitRelease}, the packages are ${version}`);
if (values.tag && values.tag !== `v${version}`) problems.push(`the tag is ${values.tag}, the version is ${version} (tag v${version})`);

const changelog = read("CHANGELOG.md");
const heading = new RegExp(`^## ${version.replace(/\./g, "\.")}(\s|$)`, "m");
const start = changelog.search(heading);
if (start === -1) problems.push(`CHANGELOG.md has no "## ${version}" entry`);

const setup = read("setup.md");
for (const file of [`answerkit-core-${version}.tgz`, `answerkit-${version}.tgz`]) {
  if (!setup.includes(`/releases/download/v${version}/${file}`)) problems.push(`setup.md doesn't point at ${file} of v${version}`);
}

if (problems.length) {
  console.error(`Release ${version} isn't ready:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
  process.exit(1);
}
if (values.notes) {
  const rest = changelog.slice(start).split("\n").slice(1);
  const end = rest.findIndex((line) => /^## /.test(line));
  fs.mkdirSync(path.dirname(path.resolve(values.notes)), { recursive: true });
  fs.writeFileSync(values.notes, `${(end === -1 ? rest : rest.slice(0, end)).join("\n").trim()}\n`);
}
console.log(`Release ${version} is consistent.`);
