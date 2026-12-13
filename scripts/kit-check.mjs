// Checks a kit folder against Kit Standard v1 (https://docs.o11.ai/kit-standard/),
// rule by rule as the standard's page states them: what blocks a kit from
// being listed (problems), and what its reviewers are warned about
// (warnings). Where the page leaves something open, the check says so in
// a comment and takes the stricter reading only as a warning.
//
//   node scripts/kit-check.mjs            the kit as it ships (kit.md, skills/, visuals/, shared/)
//   node scripts/kit-check.mjs <folder>   a kit folder, such as an installed answerkit/kit/
//
// Exits 1 when there are problems or warnings.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** What a kit is made of, in this repository: the parts the standard names. */
export const KIT_PARTS = ["kit.md", "skills", "visuals", "shared"];

/** Copies the kit's parts from the repository into a folder of their own (what ships, and what a catalogue reads). */
export function assembleKit(root, target) {
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  for (const part of KIT_PARTS) {
    const from = path.join(root, part);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(target, part), { recursive: true });
  }
  return target;
}

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const WORKFLOW_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SETTING_ID = /^[a-z][a-z0-9_]{0,39}$/;
const PATH_PART = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const HOST = /^(\*\.)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i;
const CATEGORIES = ["sales", "marketing", "video", "research", "engineering", "operations", "finance", "productivity"];
const EFFECTS = ["read", "write", "send", "spend", "publish"];
const SETTING_TYPES = ["text", "number", "boolean", "choice"];
const SCOPES = ["team", "person"];
const VISUAL_TYPES = ["png", "jpg", "jpeg", "webp"];
/** Hosts a kit may link to without declaring them. */
const FREE_HOSTS = ["o11.ai", "go.o11.ai", "agentskills.io", "github.com", "example.com"];
/** Zero-width, direction and tag characters. */
const HIDDEN_TEXT = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]|[\u{E0000}-\u{E007F}]/u;
const SCRIPT_FILE = /\.(sh|bash|zsh|ps1|bat|cmd|py|rb|pl|js|mjs|cjs|ts|mts|cts)$/i;

const LIMITS = { files: 300, textFile: 256 * 1024, text: 2 * 1024 * 1024, binaryFile: 10 * 1024 * 1024, binary: 50 * 1024 * 1024, depth: 8 };

/** The binary types the standard allows, each with a test of its first bytes. */
const starts = (bytes, ...signature) => signature.every((byte, index) => byte === null || bytes[index] === byte);
const ascii = (bytes, at, text) => bytes.subarray(at, at + text.length).toString("latin1") === text;
const isoMedia = (brands) => (bytes) => ascii(bytes, 4, "ftyp") && brands.some((brand) => ascii(bytes, 8, brand) || bytes.subarray(16, 64).toString("latin1").includes(brand));
const zip = (bytes) => starts(bytes, 0x50, 0x4b, 0x03, 0x04);
const BINARY = {
  png: (bytes) => starts(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
  jpg: (bytes) => starts(bytes, 0xff, 0xd8, 0xff),
  jpeg: (bytes) => starts(bytes, 0xff, 0xd8, 0xff),
  gif: (bytes) => ascii(bytes, 0, "GIF87a") || ascii(bytes, 0, "GIF89a"),
  webp: (bytes) => ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WEBP"),
  avif: isoMedia(["avif", "avis"]),
  ico: (bytes) => starts(bytes, 0x00, 0x00, 0x01, 0x00),
  pdf: (bytes) => ascii(bytes, 0, "%PDF-"),
  woff: (bytes) => ascii(bytes, 0, "wOFF"),
  woff2: (bytes) => ascii(bytes, 0, "wOF2"),
  ttf: (bytes) => starts(bytes, 0x00, 0x01, 0x00, 0x00) || ascii(bytes, 0, "true"),
  otf: (bytes) => ascii(bytes, 0, "OTTO") || starts(bytes, 0x00, 0x01, 0x00, 0x00),
  docx: zip,
  pptx: zip,
  xlsx: zip,
  key: zip,
  mp3: (bytes) => ascii(bytes, 0, "ID3") || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0),
  wav: (bytes) => ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WAVE"),
  m4a: isoMedia(["M4A ", "M4B ", "mp42", "isom", "mp41"]),
  ogg: (bytes) => ascii(bytes, 0, "OggS"),
  flac: (bytes) => ascii(bytes, 0, "fLaC"),
  aac: (bytes) => ascii(bytes, 0, "ADIF") || (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0),
  mp4: isoMedia(["isom", "iso2", "mp41", "mp42", "avc1", "M4V ", "dash"]),
  webm: (bytes) => starts(bytes, 0x1a, 0x45, 0xdf, 0xa3),
  mov: (bytes) => isoMedia(["qt  "])(bytes) || ascii(bytes, 4, "moov") || ascii(bytes, 4, "wide") || ascii(bytes, 4, "mdat"),
};
const extension = (file) => (/\.([A-Za-z0-9]+)$/.exec(file)?.[1] ?? "").toLowerCase();

/** Text, a length between min and max (in characters). */
const text = (value, min, max) => typeof value === "string" && [...value].length >= min && [...value].length <= max;

/** A YAML header between --- lines at the very start, and the rest. */
function header(source) {
  const match = source.replace(/^﻿/, "").replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/);
  if (!match) return { error: "has no YAML header between --- lines at its start" };
  const document = parseDocument(match[1], { uniqueKeys: true });
  if (document.errors.length) return { error: `has a header that doesn't parse (${document.errors[0].message.split("\n")[0]})` };
  const value = document.toJS();
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "has a header that isn't a set of fields" };
  return { value, body: match[2] };
}

/** Every file in the folder, by its path with / between parts (links aren't followed). */
function walk(folder) {
  const files = [];
  const links = [];
  const visit = (relative) => {
    for (const entry of fs.readdirSync(path.join(folder, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) links.push(child);
      else if (entry.isDirectory()) visit(child);
      else files.push(child);
    }
  };
  visit("");
  return { files, links };
}

/** `requires` and `related`: up to 10 kit names, each alone or as { kit, why }. */
function kitList(field, value, problems) {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > 10) return problems.push(`kit.md: ${field} should be a list of at most 10 kits`);
  for (const item of value) {
    const name = typeof item === "string" ? item : item && typeof item === "object" ? item.kit : undefined;
    if (!text(name, 1, 64) || !NAME.test(name)) problems.push(`kit.md: ${field} has an entry that isn't a kit name (${JSON.stringify(item)})`);
    else if (typeof item === "object" && item.why !== undefined && typeof item.why !== "string") problems.push(`kit.md: ${field}: ${name}'s why should be text`);
  }
}

/**
 * Checks a kit folder. Returns the problems (each would block the kit
 * from being listed) and the warnings (each goes to a reviewer).
 */
export function checkKit(folder) {
  const problems = [];
  const warnings = [];
  const { files, links } = walk(folder);
  for (const link of links) problems.push(`${link} is a link; a kit holds only files`);

  // ---- Files: paths, counts and sizes, text and binary.
  const textFiles = [];
  let textBytes = 0;
  let binaryBytes = 0;
  if (files.length > LIMITS.files) problems.push(`the kit has ${files.length} files; at most ${LIMITS.files}`);
  for (const file of files) {
    const parts = file.split("/");
    if (parts.length > LIMITS.depth) problems.push(`${file}: more than ${LIMITS.depth} levels deep`);
    for (const part of parts) {
      if (!PATH_PART.test(part) || part === "." || part === "..") problems.push(`${file}: "${part}" isn't allowed in a kit path (a letter, digit or _ first, then letters, digits, ., _ or -; no hidden files)`);
    }
    const bytes = fs.readFileSync(path.join(folder, file));
    const kind = extension(file);
    if (BINARY[kind]) {
      binaryBytes += bytes.length;
      if (bytes.length > LIMITS.binaryFile) problems.push(`${file} is over 10 MB`);
      if (!BINARY[kind](bytes)) problems.push(`${file} isn't a .${kind} file (its bytes say otherwise)`);
      continue;
    }
    textBytes += bytes.length;
    if (bytes.length > LIMITS.textFile) problems.push(`${file} is over 256 KB`);
    const decoded = new TextDecoder("utf-8", { fatal: true });
    let content;
    try {
      content = decoded.decode(bytes);
    } catch {
      content = null;
    }
    if (content === null || content.includes("\u0000")) {
      problems.push(`${file} isn't text, and .${kind || "(no extension)"} isn't one of the binary types a kit may hold`);
      continue;
    }
    textFiles.push({ file, content });
    if (HIDDEN_TEXT.test(content)) problems.push(`${file} has zero-width, direction or tag characters`);
    if (/\.(md|markdown|mdx)$/i.test(file)) {
      const outsideCode = content.replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm, "").replace(/`[^`\n]*`/g, "");
      if (outsideCode.includes("<!--")) problems.push(`${file} has an HTML comment outside code`);
    }
    if (SCRIPT_FILE.test(file)) warnings.push(`${file}: the kit includes a script (a reviewer reads it before release)`);
  }
  if (textBytes > LIMITS.text) problems.push(`the kit's text is ${Math.round(textBytes / 1024)} KB; at most 2 MB`);
  if (binaryBytes > LIMITS.binary) problems.push(`the kit's binary files are ${Math.round(binaryBytes / 1024 / 1024)} MB; at most 50 MB`);

  // ---- Skills.
  const skillsFolder = path.join(folder, "skills");
  const skills = fs.existsSync(skillsFolder)
    ? fs.readdirSync(skillsFolder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
    : [];
  if (!skills.length) problems.push("the kit has no skills (skills/<name>/SKILL.md)");
  const validSkills = new Set();
  for (const skill of skills) {
    if (!NAME.test(skill) || skill.length > 64) problems.push(`skills/${skill}: a skill's folder name is 1 to 64 lowercase letters, digits and single hyphens`);
    const file = path.join(skillsFolder, skill, "SKILL.md");
    if (!fs.existsSync(file)) {
      problems.push(`skills/${skill} has no SKILL.md`);
      continue;
    }
    const source = fs.readFileSync(file, "utf8");
    const skillHeader = header(source);
    if (skillHeader.error) {
      problems.push(`skills/${skill}/SKILL.md ${skillHeader.error}`);
      continue;
    }
    const { name, description, compatibility } = skillHeader.value;
    let valid = true;
    if (name !== skill) (valid = false), problems.push(`skills/${skill}/SKILL.md: its name (${JSON.stringify(name)}) must match its folder`);
    if (!text(description, 1, 1024)) (valid = false), problems.push(`skills/${skill}/SKILL.md: description should be 1 to 1024 characters`);
    if (compatibility !== undefined && !text(compatibility, 1, 500)) (valid = false), problems.push(`skills/${skill}/SKILL.md: compatibility should be at most 500 characters`);
    if (valid) validSkills.add(skill);
    const lines = source.split("\n").length;
    if (lines > 500) warnings.push(`skills/${skill}/SKILL.md has ${lines} lines; over 500 goes to a reviewer`);
  }

  // ---- kit.md.
  const kitFile = path.join(folder, "kit.md");
  if (!fs.existsSync(kitFile)) {
    problems.push("the kit has no kit.md");
    return { problems, warnings, files, textBytes, binaryBytes };
  }
  const parsed = header(fs.readFileSync(kitFile, "utf8"));
  if (parsed.error) {
    problems.push(`kit.md ${parsed.error}`);
    return { problems, warnings, files, textBytes, binaryBytes };
  }
  const kit = parsed.value;
  if (kit.kit !== 1) problems.push("kit.md: kit should be 1");
  if (!text(kit.name, 1, 64) || !NAME.test(kit.name)) problems.push("kit.md: name should be 1 to 64 lowercase letters, digits and single hyphens");
  if (!text(kit.title, 1, 60)) problems.push("kit.md: title should be 1 to 60 characters");
  if (!text(kit.summary, 1, 300)) problems.push("kit.md: summary should be 1 to 300 characters");
  if (typeof kit.release !== "string" || !SEMVER.test(kit.release)) problems.push("kit.md: release should be a version such as 1.0.0 (as text)");
  if (!text(kit.license, 1, 60)) problems.push("kit.md: license should be 1 to 60 characters, such as MIT");
  if (kit.category !== undefined && !CATEGORIES.includes(kit.category)) problems.push(`kit.md: category should be one of ${CATEGORIES.join(", ")}`);

  // visuals: 1 to 6 PNG, JPEG or WebP files in the kit.
  if (!Array.isArray(kit.visuals) || kit.visuals.length < 1 || kit.visuals.length > 6) problems.push("kit.md: visuals should list 1 to 6 images");
  else {
    const seen = new Set();
    for (const visual of kit.visuals) {
      if (typeof visual !== "string" || !VISUAL_TYPES.includes(extension(visual))) problems.push(`kit.md: visual ${JSON.stringify(visual)} should be a PNG, JPEG or WebP file`);
      else if (!files.includes(visual)) problems.push(`kit.md: visual ${visual} isn't in the kit`);
      else if (seen.has(visual)) problems.push(`kit.md: visual ${visual} is listed twice`);
      seen.add(visual);
    }
  }
  if (files.some((file) => file.startsWith("visuals/")) && Array.isArray(kit.visuals)) {
    for (const file of files.filter((item) => item.startsWith("visuals/") && !kit.visuals.includes(item))) warnings.push(`${file} is in visuals/ but kit.md doesn't list it`);
  }

  if (kit.entry !== undefined && !validSkills.has(kit.entry)) problems.push(`kit.md: entry names ${JSON.stringify(kit.entry)}, which isn't a skill in the kit`);
  kitList("requires", kit.requires, problems);
  kitList("related", kit.related, problems);
  if (Array.isArray(kit.requires) && kit.requires.some((item) => (typeof item === "string" ? item : item?.kit) === kit.name)) problems.push("kit.md: a kit can't require itself");

  // workflows: up to 20, each naming a skill in the kit.
  if (kit.workflows !== undefined) {
    if (!Array.isArray(kit.workflows) || kit.workflows.length > 20) problems.push("kit.md: workflows should be a list of at most 20");
    else {
      const ids = new Set();
      for (const workflow of kit.workflows) {
        const id = workflow?.id;
        const label = `kit.md: workflow ${JSON.stringify(id)}`;
        if (typeof id !== "string" || !WORKFLOW_ID.test(id)) problems.push(`${label}: id should be 1 to 40 lowercase letters, digits and hyphens`);
        else if (ids.has(id)) problems.push(`${label} is listed twice`);
        ids.add(id);
        if (workflow?.title !== undefined && !text(workflow.title, 1, 40)) problems.push(`${label}: title should be 1 to 40 characters`);
        // The page doesn't mark `skill` required, but a workflow names the skill that runs it, and one naming no skill is refused.
        if (!validSkills.has(workflow?.skill)) problems.push(`${label} names ${JSON.stringify(workflow?.skill)}, which isn't a skill in the kit`);
        if (workflow?.summary !== undefined && !text(workflow.summary, 0, 300)) problems.push(`${label}: summary should be at most 300 characters`);
      }
    }
  }

  // settings: up to 30, each with an id, label and type; choices only for a choice.
  if (kit.settings !== undefined) {
    if (!Array.isArray(kit.settings) || kit.settings.length > 30) problems.push("kit.md: settings should be a list of at most 30");
    else {
      const ids = new Set();
      for (const setting of kit.settings) {
        const id = setting?.id;
        const label = `kit.md: setting ${JSON.stringify(id)}`;
        if (typeof id !== "string" || !SETTING_ID.test(id)) problems.push(`${label}: id should start with a lowercase letter, then lowercase letters, digits and underscores, at most 40`);
        else if (ids.has(id)) problems.push(`${label} is listed twice`);
        ids.add(id);
        if (!text(setting?.label, 1, 80)) problems.push(`${label}: label should be 1 to 80 characters`);
        if (!SETTING_TYPES.includes(setting?.type)) problems.push(`${label}: type should be one of ${SETTING_TYPES.join(", ")}`);
        if (setting?.type === "choice") {
          const choices = setting.choices;
          if (!Array.isArray(choices) || choices.length < 2 || choices.length > 20 || !choices.every((choice) => text(choice, 1, 80))) problems.push(`${label}: choices should be 2 to 20 options of 1 to 80 characters`);
          else if (new Set(choices).size !== choices.length) problems.push(`${label}: a choice is listed twice`);
        } else if (setting?.choices !== undefined) problems.push(`${label}: choices are only for a setting of type choice`);
        const value = setting?.default;
        if (value !== undefined && !(text(value, 0, 500) || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)))) problems.push(`${label}: default should be text (at most 500 characters), a number, or true or false`);
        // The page doesn't say a default must match its type; one that doesn't is surely a slip, so it's a warning.
        if (value !== undefined && SETTING_TYPES.includes(setting?.type)) {
          const fits =
            setting.type === "number" ? typeof value === "number" : setting.type === "boolean" ? typeof value === "boolean" : setting.type === "choice" ? Array.isArray(setting.choices) && setting.choices.includes(value) : typeof value === "string";
          if (!fits) warnings.push(`${label}: default ${JSON.stringify(value)} doesn't fit its type (${setting.type})`);
        }
        if (setting?.scope !== undefined && !SCOPES.includes(setting.scope)) problems.push(`${label}: scope should be team or person`);
        if (setting?.help !== undefined && !text(setting.help, 0, 300)) problems.push(`${label}: help should be at most 300 characters`);
      }
    }
  }

  // uses: tools, hosts and effects.
  const uses = kit.uses ?? {};
  if (typeof uses !== "object" || Array.isArray(uses)) problems.push("kit.md: uses should hold tools, hosts and effects");
  else {
    if (uses.tools !== undefined && (!Array.isArray(uses.tools) || uses.tools.length > 100 || !uses.tools.every((tool) => text(tool, 1, 120)))) problems.push("kit.md: uses.tools should be at most 100 names of 1 to 120 characters");
    if (uses.hosts !== undefined && (!Array.isArray(uses.hosts) || uses.hosts.length > 100)) problems.push("kit.md: uses.hosts should be a list of at most 100 host names");
    for (const host of Array.isArray(uses.hosts) ? uses.hosts : []) if (typeof host !== "string" || !HOST.test(host)) problems.push(`kit.md: uses.hosts: ${JSON.stringify(host)} isn't a host name (such as api.example.com or *.example.com)`);
    // The page lists five effects; one outside them can't be shown, so it's refused.
    if (uses.effects !== undefined && !Array.isArray(uses.effects)) problems.push("kit.md: uses.effects should be a list");
    for (const effect of Array.isArray(uses.effects) ? uses.effects : []) if (!EFFECTS.includes(effect)) problems.push(`kit.md: uses.effects: ${JSON.stringify(effect)} isn't one of ${EFFECTS.join(", ")}`);
  }

  // Every http(s) site the kit links to is declared (or one the standard lets through).
  const hosts = (Array.isArray(uses?.hosts) ? uses.hosts : []).filter((host) => typeof host === "string").map((host) => host.toLowerCase());
  const declared = (host) => FREE_HOSTS.includes(host) || hosts.some((pattern) => (pattern.startsWith("*.") ? host.endsWith(pattern.slice(1)) : host === pattern));
  const undeclared = new Map();
  for (const { file, content } of textFiles) {
    for (const match of content.matchAll(/https?:\/\/[^\s)>"'`\]<]+/g)) {
      let host;
      try {
        // A link's closing punctuation (a full stop, a comma) isn't part of it.
        host = new URL(match[0].replace(/[.,;:!?]+$/, "")).hostname.toLowerCase();
      } catch {
        continue;
      }
      if (!declared(host) && !undeclared.has(host)) undeclared.set(host, file);
    }
  }
  for (const [host, file] of undeclared) warnings.push(`${file} links to ${host}, which isn't in uses.hosts`);

  return { problems, warnings, files, textBytes, binaryBytes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let folder = process.argv[2];
  let temporary = null;
  if (!folder) {
    temporary = fs.mkdtempSync(path.join(os.tmpdir(), "kit-check-"));
    folder = assembleKit(ROOT, path.join(temporary, "kit"));
  }
  try {
    const { problems, warnings, files, textBytes, binaryBytes } = checkKit(path.resolve(folder));
    for (const problem of problems) console.log(`problem  ${problem}`);
    for (const warning of warnings) console.log(`warning  ${warning}`);
    console.log(
      problems.length || warnings.length
        ? `${problems.length} problem(s), ${warnings.length} warning(s).`
        : `Kit Standard v1: no problems, no warnings (${files.length} files; ${Math.round(textBytes / 1024)} KB of text, ${Math.round(binaryBytes / 1024)} KB of images).`,
    );
    process.exitCode = problems.length || warnings.length ? 1 : 0;
  } finally {
    if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
  }
}
