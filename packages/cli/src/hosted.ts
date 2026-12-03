import fs from "node:fs";
import path from "node:path";
import { BundleError, bundleFiles, ConnectError, connectWorkspace, hostedUrl, packWorkspace, unpackBundle } from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";

const shown = (target: string) => {
  const relative = path.relative(process.cwd(), target);
  return relative.startsWith("..") ? target : relative || ".";
};
const size = (bytes: number) => (bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** `answerkit pack [file]`: the workspace as one file, keys left out. Nothing leaves the computer. */
export function pack(file: string | undefined, options: { dir?: string; withSources?: boolean }, version: string, style: Style) {
  const workspace = workspaceFrom(options.dir);
  let packed;
  try {
    packed = packWorkspace(workspace, { kit: version, withSources: options.withSources });
  } catch (error) {
    if (error instanceof BundleError) throw new CliError(error.message);
    throw error;
  }
  const target = path.resolve(file ?? `${path.basename(path.dirname(path.resolve(workspace)))}-answerkit-${new Date().toISOString().slice(0, 10)}.answerkit.gz`);
  fs.writeFileSync(target, packed.buffer);
  console.log(`${style.highlight("Packed")} ${packed.files.length} files (${size(packed.bytes)}) into ${shown(target)}.`);
  console.log(style.dim(`.env, key files and the cache are never in it${options.withSources ? "" : "; sources/ is left out (add --with-sources to include it)"}. Unpack it with: npx answerkit unpack ${shown(target)} <folder>`));
  return 0;
}

/** `answerkit unpack <file> [folder]`: a workspace back from a bundle (an export from a hosted account, say). */
export function unpack(file: string | undefined, folder: string | undefined, options: { overwrite?: boolean }, style: Style) {
  if (!file) throw new CliError("Name the bundle: npx answerkit unpack <file.answerkit.gz> [folder]", 2);
  if (!fs.existsSync(file)) throw new CliError(`There's no file ${file}.`, 2);
  const target = path.resolve(folder ?? "answerkit");
  try {
    const { bundle, written } = unpackBundle(fs.readFileSync(file), target, { overwrite: options.overwrite });
    console.log(`${style.highlight("Unpacked")} ${written.length} files into ${shown(target)} (packed ${bundle.createdAt.slice(0, 10)} by Answerkit ${bundle.kit}).`);
    console.log(style.dim(`Keys never travel in a bundle: copy .env.example to .env there and type them in. Then: npx answerkit doctor --dir ${shown(target)}`));
    return 0;
  } catch (error) {
    if (error instanceof BundleError) throw new CliError(error.message);
    throw error;
  }
}

/** `answerkit connect --code <code>`: moves the workspace into a Growth Avenue hosted account. */
export async function connect(options: { dir?: string; code?: string; withSources?: boolean; yes?: boolean }, version: string, style: Style) {
  const workspace = workspaceFrom(options.dir);
  const base = hostedUrl();
  const { files, secrets } = bundleFiles(workspace, { withSources: options.withSources });
  const bytes = files.reduce((sum, file) => sum + fs.statSync(path.join(workspace, file)).size, 0);
  if (!options.yes) {
    console.log(`This would send ${files.length} files (${size(bytes)}) to ${base ? `${base} ` : ""}your Growth Avenue hosted account: the settings, profile, facts, questions, checks and reports, the plan and the drafts.`);
    console.log(`Never sent: .env, key files and the cache${options.withSources ? "" : "; nor sources/ (add --with-sources to include the site copies and your evidence)"}.`);
    if (secrets.length) console.log(style.bold(`These look like they hold a key, so nothing can be sent until the key is taken out: ${secrets.join(", ")}`));
    if (!base) {
      console.log(style.bold("Growth Avenue's hosted plans aren't open yet, so there's nowhere to connect to. Nothing was sent."));
      return 1;
    }
    console.log(style.bold(`Nothing sent yet. With the connect code from your account: npx answerkit connect --code <code>${options.withSources ? " --with-sources" : ""} --yes`));
    return 0;
  }
  if (!options.code) throw new CliError("Give the connect code from your Growth Avenue account: --code <code>", 2);
  try {
    const sent = await connectWorkspace(workspace, { code: options.code, kit: version, withSources: options.withSources });
    console.log(`${style.highlight("Connected")}: ${sent.files} files (${size(sent.bytes)}) are in your hosted account${sent.account ? `: ${sent.account}` : ""}.`);
    console.log(style.dim("This folder stays as it was. Runs now happen on Growth Avenue; remove any schedule here with: npx answerkit schedule --remove"));
    return 0;
  } catch (error) {
    if (error instanceof ConnectError || error instanceof BundleError) throw new CliError(error.message);
    throw error;
  }
}
