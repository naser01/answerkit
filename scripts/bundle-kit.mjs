// Copies the kit (kit.md and skills/) into packages/cli/kit/ before the
// command is packed, so `answerkit kit` can hand an agent the skills that
// match the installed version. Runs as the CLI package's "prepack".
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(ROOT, "packages", "cli", "kit");
fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
fs.copyFileSync(path.join(ROOT, "kit.md"), path.join(target, "kit.md"));
fs.cpSync(path.join(ROOT, "skills"), path.join(target, "skills"), { recursive: true });
console.log(`Bundled the kit into ${path.relative(ROOT, target)}`);
