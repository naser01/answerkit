// Copies the kit (kit.md, skills/ and visuals/) into packages/cli/kit/
// before the command is packed, so `answerkit kit` can hand an agent the
// skills that match the installed version, and the package holds a whole
// Kit Standard v1 kit. Runs as the CLI package's "prepack", and stops the
// pack if the kit has a problem the standard would block it for.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assembleKit, checkKit } from "./kit-check.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = assembleKit(ROOT, path.join(ROOT, "packages", "cli", "kit"));
const { problems, warnings } = checkKit(target);
for (const warning of warnings) console.warn(`Kit warning: ${warning}`);
if (problems.length) {
  console.error(`The kit isn't ready to ship (node scripts/kit-check.mjs):\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
  process.exit(1);
}
console.log(`Bundled the kit into ${path.relative(ROOT, target)}`);
