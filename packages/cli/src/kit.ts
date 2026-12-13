import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CliError, workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";

/**
 * `answerkit kit`: copies the kit (kit.md and its skills) that matches
 * this version into the workspace's kit/ folder, so any coding agent can
 * read it there. Its visuals/ are for catalogues, not agents, and stay out
 * of the workspace (often the site's repository). --claude also puts the skills where Claude Code finds
 * them (.claude/skills/ in the project). The kit's files are ours: they're
 * replaced each time, and nothing else in the workspace is touched.
 */

export const KIT_DIR = "kit";

/** Where the kit is: bundled in the package when installed, the repository root in a checkout. */
export function kitSource() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const candidate of [path.resolve(here, "..", "kit"), path.resolve(here, "..", "..", "..")]) {
    if (fs.existsSync(path.join(candidate, "kit.md")) && fs.existsSync(path.join(candidate, "skills"))) return candidate;
  }
  throw new CliError("This copy of Answerkit has no kit files (kit.md and skills/). Reinstall it, or read the kit at https://github.com/naser01/answerkit.");
}

/** The release named in a kit.md header. */
export function kitRelease(file: string) {
  try {
    return /^release:\s*["']?([^\s"']+)/m.exec(fs.readFileSync(file, "utf8"))?.[1] ?? null;
  } catch {
    return null;
  }
}

const skillNames = (source: string) =>
  fs
    .readdirSync(path.join(source, "skills"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

export function installKit(workspace: string, options: { claude?: boolean } = {}) {
  const source = kitSource();
  const target = path.join(workspace, KIT_DIR);
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(path.join(source, "kit.md"), path.join(target, "kit.md"));
  fs.cpSync(path.join(source, "skills"), path.join(target, "skills"), { recursive: true });
  const skills = skillNames(source);
  let claude: string | null = null;
  if (options.claude) {
    // Claude Code reads a project's skills from <project>/.claude/skills/<name>/SKILL.md.
    claude = path.join(path.dirname(workspace), ".claude", "skills");
    fs.mkdirSync(claude, { recursive: true });
    for (const name of skills) {
      fs.rmSync(path.join(claude, name), { recursive: true, force: true });
      fs.cpSync(path.join(source, "skills", name), path.join(claude, name), { recursive: true });
    }
  }
  return { release: kitRelease(path.join(target, "kit.md")), target, skills, claude };
}

export function kit(options: { dir?: string; claude?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const result = installKit(workspace, options);
  const shown = (target: string) => {
    const relative = path.relative(process.cwd(), target);
    return relative.startsWith("..") ? target : relative || ".";
  };
  console.log(`${style.highlight("Kit copied")}: release ${result.release} into ${shown(result.target)} (kit.md and ${result.skills.length} skills).`);
  if (result.claude) console.log(`Claude Code: the skills are also in ${shown(result.claude)}, so it can use them in this project.`);
  console.log(`Agents: read ${shown(path.join(result.target, "kit.md"))} first; it says which skill does what.`);
  return 0;
}
