import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

/**
 * A workspace as one file, for `answerkit connect` (up to a hosted
 * account) and for exports coming back: every file's path, size,
 * checksum and contents, gzipped JSON. Keys never go in it: `.env` files,
 * `*.key.json` and the cache are left out (so are the Word documents
 * `publish --to document` makes, which hold PNG copies of the images and
 * are made again from the draft at any time), and if any other file looks
 * like it holds a key, nothing is packed. Unpacking checks every path, so
 * a crafted name can't write outside the folder, and every checksum, so a
 * bundle comes back exactly as it went.
 */

export const BUNDLE_FORMAT = "answerkit-bundle";
export const BUNDLE_VERSION = 1;
const MAX_FILE = 20 * 1024 * 1024;
const MAX_TOTAL = 200 * 1024 * 1024;

export type BundleFile = { path: string; size: number; sha256: string; data: string };
export type Bundle = { format: typeof BUNDLE_FORMAT; version: number; kit: string; createdAt: string; name: string; files: BundleFile[] };

export class BundleError extends Error {}

/** Never packed, whatever is asked. */
const NEVER = [/(^|\/)\.env(\..*)?$/i, /\.key\.json$/i, /^cache\//, /(^|\/)\.git\//, /(^|\/)node_modules\//];
/** Left out unless asked for: copies of the web and private evidence. */
const OPTIONAL = [/^sources\//];
/** Left out when packing, but taken from an older bundle: made again from the workspace whenever wanted (a piece's Word document). */
const REMADE = [/^content\/[^/]+\/[^/]+\.docx$/i, /^crawl\/unfinished\.jsonl$/];
/** A kept crawl; a bundle takes only the latest. */
const CRAWL_FILE = /^crawl\/\d{4}-\d{2}-\d{2}\.jsonl$/;
/** Lets .env.example through, which has names but no values. */
const ALLOWED = [/(^|\/)\.env\.example$/i];

/** Text that looks like a key: the kit's own key names with a value, common token shapes, private keys. */
const SECRET = [
  /\b(OPENAI_API_KEY|OPENROUTER_API_KEY|DATAFORSEO_PASSWORD|BING_WEBMASTER_API_KEY|GITHUB_TOKEN|GITLAB_TOKEN|BITBUCKET_TOKEN|WEBFLOW_API_TOKEN|WORDPRESS_APP_PASSWORD)\s*=\s*\S{8,}/,
  /\bsk-(?:proj-|or-v1-)?[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /"private_key"\s*:\s*"-----BEGIN/,
];

const looksLikeKey = (text: string) => SECRET.some((pattern) => pattern.test(text));

const posix = (file: string) => file.split(path.sep).join("/");

export function bundlePathAllowed(file: string, withSources = false) {
  if (ALLOWED.some((pattern) => pattern.test(file))) return true;
  if (NEVER.some((pattern) => pattern.test(file))) return false;
  if (!withSources && OPTIONAL.some((pattern) => pattern.test(file))) return false;
  return true;
}

/** Whether packing takes a file: allowed, and not one the workspace makes again whenever wanted. */
const packed = (file: string, withSources = false) => bundlePathAllowed(file, withSources) && !REMADE.some((pattern) => pattern.test(file));

/** The files a bundle of this workspace would hold, and those that look like they hold a key. */
export function bundleFiles(workspace: string, options: { withSources?: boolean } = {}) {
  const root = path.resolve(workspace);
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const relative = posix(path.relative(root, full));
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (bundlePathAllowed(`${relative}/`, options.withSources) || bundlePathAllowed(`${relative}/x`, options.withSources)) walk(full);
      } else if (entry.isFile() && packed(relative, options.withSources)) files.push(relative);
    }
  };
  walk(root);
  // Crawls (crawl/<date>.jsonl): only the latest goes, and not if it's over the size limit; the next audit makes a new one.
  const crawls = files.filter((file) => CRAWL_FILE.test(file)).sort();
  const left = new Set(crawls.slice(0, -1));
  for (const file of crawls.slice(-1)) if (fs.statSync(path.join(root, file)).size > MAX_FILE) left.add(file);
  const kept = files.filter((file) => !left.has(file));
  const secrets = kept.filter((file) => looksLikeKey(fs.readFileSync(path.join(root, file)).toString("utf8")));
  return { files: kept, secrets };
}

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** Packs the workspace. Refuses if any file looks like it holds a key. */
export function packWorkspace(workspace: string, options: { kit: string; withSources?: boolean; now?: Date }) {
  const root = path.resolve(workspace);
  const { files, secrets } = bundleFiles(root, options);
  if (secrets.length) throw new BundleError(`These files look like they hold a key, so nothing was packed: ${secrets.join(", ")}. Take the key out (keys belong in .env only), then try again.`);
  let total = 0;
  const entries: BundleFile[] = files.map((file) => {
    const data = fs.readFileSync(path.join(root, file));
    if (data.length > MAX_FILE) throw new BundleError(`${file} is over ${MAX_FILE / 1024 / 1024} MB.`);
    total += data.length;
    return { path: file, size: data.length, sha256: sha256(data), data: data.toString("base64") };
  });
  if (total > MAX_TOTAL) throw new BundleError(`The workspace is over ${MAX_TOTAL / 1024 / 1024} MB.`);
  const bundle: Bundle = { format: BUNDLE_FORMAT, version: BUNDLE_VERSION, kit: options.kit, createdAt: (options.now ?? new Date()).toISOString(), name: path.basename(root), files: entries };
  return { buffer: gzipSync(JSON.stringify(bundle)), files: entries.map(({ path: file, size, sha256: hash }) => ({ path: file, size, sha256: hash })), bytes: total };
}

/** A safe relative path inside the workspace, or null: no absolute paths, drive letters, "..", empty parts or odd characters. */
export function safeBundlePath(file: unknown) {
  if (typeof file !== "string" || !file || file.length > 400) return null;
  if (file.startsWith("/") || file.startsWith("\\") || /^[a-z]:/i.test(file) || file.includes("\\") || file.includes("\0")) return null;
  const parts = file.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || !/^[\p{L}\p{N} ._()@+,=-]+$/u.test(part))) return null;
  return parts.join("/");
}

export function readBundle(buffer: Buffer): Bundle {
  let bundle: Bundle;
  try {
    bundle = JSON.parse(gunzipSync(buffer).toString("utf8")) as Bundle;
  } catch {
    throw new BundleError("That isn't an Answerkit bundle (it doesn't unpack).");
  }
  if (bundle?.format !== BUNDLE_FORMAT || !Array.isArray(bundle.files)) throw new BundleError("That isn't an Answerkit bundle.");
  if (bundle.version > BUNDLE_VERSION) throw new BundleError(`The bundle is format ${bundle.version}; update Answerkit to read it.`);
  return bundle;
}

/**
 * The files in a bundle that look like they hold a key, by the same test
 * `pack` uses. For a service that receives bundles: check this before
 * writing anything, so a key someone left in a file never lands on disk.
 */
export function bundleSecrets(bundle: Bundle) {
  return bundle.files.filter((file) => looksLikeKey(Buffer.from(String(file.data ?? ""), "base64").toString("utf8"))).map((file) => String(file.path));
}

/**
 * Recreates the workspace in `target`. Every path is checked before
 * anything is written; key files are never written; every checksum must
 * match. An existing file is only replaced with `overwrite`.
 */
export function unpackBundle(buffer: Buffer, target: string, options: { overwrite?: boolean } = {}) {
  const bundle = readBundle(buffer);
  const root = path.resolve(target);
  const checked = bundle.files.map((file) => {
    const safe = safeBundlePath(file.path);
    if (!safe) throw new BundleError(`The bundle has an unsafe file name (${JSON.stringify(String(file.path).slice(0, 80))}), so nothing was written.`);
    if (!bundlePathAllowed(safe, true) || /(^|\/)\.env(\..*)?$/i.test(safe) && !/\.env\.example$/i.test(safe)) throw new BundleError(`The bundle has a file Answerkit never writes (${safe}), so nothing was written.`);
    const data = Buffer.from(String(file.data ?? ""), "base64");
    if (data.length !== file.size || sha256(data) !== file.sha256) throw new BundleError(`${safe} doesn't match its checksum, so nothing was written.`);
    const full = path.resolve(root, safe);
    if (path.relative(root, full).startsWith("..") || path.isAbsolute(path.relative(root, full))) throw new BundleError(`${safe} would land outside the folder, so nothing was written.`);
    return { safe, full, data };
  });
  const clashes = checked.filter((file) => fs.existsSync(file.full) && !fs.readFileSync(file.full).equals(file.data));
  if (clashes.length && !options.overwrite) throw new BundleError(`${clashes.length} file(s) in ${target} differ from the bundle (${clashes.slice(0, 3).map((file) => file.safe).join(", ")}${clashes.length > 3 ? ", ..." : ""}). Unpack into an empty folder, or replace them on purpose.`);
  for (const file of checked) {
    fs.mkdirSync(path.dirname(file.full), { recursive: true });
    fs.writeFileSync(file.full, file.data);
  }
  return { bundle, written: checked.map((file) => file.safe) };
}
