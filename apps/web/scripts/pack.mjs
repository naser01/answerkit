// Makes the app `answerkit open` runs: one .tgz that needs no install, for
// every system Node.js runs on, and app.json beside it, which says its size
// and checksum. The command's package carries app.json, so what it fetches
// on first use is what was built with it.
//
//   npm run pack                      build, then pack into .pack/
//   npm run pack -- --out <folder>    and put the two files there too
//   npm run pack -- --no-build        pack the last such build again
//
// In .pack/app/ is the same app unpacked: ANSWERKIT_APP_DIR=<that folder>
// makes `answerkit open` run it as it is.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";

const APP = path.resolve(import.meta.dirname, "..");
const REPO = path.resolve(APP, "../..");
const OUT = path.join(APP, ".pack");
const STAGE = path.join(OUT, "app");
const { values } = parseArgs({ options: { out: { type: "string" }, "no-build": { type: "boolean" } } });
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const version = json(path.join(REPO, "packages/cli/package.json")).version;

if (!values["no-build"]) {
  // None of this computer's settings: those that start with NEXT_PUBLIC_ would be built in.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(NEXT_PUBLIC_|SITE_URL$|ANSWERKIT_|DATABASE_|SUPABASE_)/.test(name)));
  const built = spawnSync(process.execPath, [path.join(APP, "node_modules/next/dist/bin/next"), "build"], { cwd: APP, stdio: "inherit", env: { ...env, ANSWERKIT_PACK: "1", NEXT_TELEMETRY_DISABLED: "1" } });
  if (built.status !== 0) process.exit(built.status ?? 1);
}
const standalone = path.join(APP, ".next/standalone");
if (!fs.existsSync(path.join(standalone, "server.js"))) throw new Error("There's no build to pack. Run it without --no-build.");

fs.rmSync(STAGE, { recursive: true, force: true });
fs.mkdirSync(STAGE, { recursive: true });
/** Real copies: a link would point into this computer. */
const copy = (from, to, filter) => fs.cpSync(from, path.join(STAGE, to), { recursive: true, dereference: true, filter });

// The server as Next.js traced it. Its image tools are for one system and the app draws no images with them; the
// folders it adds for safety (the source, read through paths made at run time) are put back below, only what's read.
const LEFT_OUT = /^node_modules[\\/](sharp|@img|@emnapi|detect-libc|semver|@answerkit|@electric-sql)([\\/]|$)/;
copy(path.join(standalone, "node_modules"), "node_modules", (from) => !LEFT_OUT.test(path.relative(standalone, from)));
copy(path.join(standalone, ".next"), ".next", (from) => path.relative(standalone, from) !== path.join(".next", "node_modules"));
copy(path.join(APP, ".next/static"), ".next/static");
if (fs.existsSync(path.join(APP, "public"))) copy(path.join(APP, "public"), "public");
fs.copyFileSync(path.join(standalone, "server.js"), path.join(STAGE, "server.js"));
fs.copyFileSync(path.join(standalone, "package.json"), path.join(STAGE, "package.json"));

// The packages loaded at run time, whole: the kit's engine with its templates and fonts, and the database.
const installed = path.join(APP, "node_modules");
const core = json(path.join(installed, "@answerkit/core/package.json"));
if (core.version !== version) throw new Error(`node_modules has @answerkit/core ${core.version}, the command is ${version}: run npm run kit first.`);
for (const name of ["package.json", "LICENSE", ...core.files]) if (fs.existsSync(path.join(installed, "@answerkit/core", name))) copy(path.join(installed, "@answerkit/core", name), `node_modules/@answerkit/core/${name}`, (from) => !/\.d\.ts$|\.map$/.test(from));
for (const name of Object.keys(core.dependencies)) copy(path.join(installed, name), `node_modules/${name}`);
const pglite = path.join(installed, "@electric-sql/pglite");
copy(pglite, "node_modules/@electric-sql/pglite", (from) => {
  const inside = path.relative(pglite, from).replaceAll("\\", "/");
  // Its engine and its file systems; none of its extensions, maps, types or CommonJS twins.
  return inside === "" || ["package.json", "LICENSE", "dist", "dist/fs"].includes(inside) || /^dist\/(fs\/)?[\w.-]+\.(js|wasm|data)$/.test(inside);
});

// Turbopack asks for these packages by names of its own (postgres-<hash>), which are links in the build.
for (const [from, to] of links(path.join(APP, ".next/node_modules"))) {
  const name = path.relative(installed, fs.realpathSync(from)).split(path.sep).at(-1) === "postgres" ? "postgres" : "@answerkit/core";
  fs.cpSync(path.join(STAGE, "node_modules", name), path.join(STAGE, ".next/node_modules", to), { recursive: true });
}
function links(folder, under = "") {
  return fs.readdirSync(path.join(folder, under), { withFileTypes: true }).flatMap((entry) => {
    const inside = path.join(under, entry.name);
    return entry.name.startsWith("@") ? links(folder, inside) : [[path.join(folder, inside), inside]];
  });
}

// What the app reads from its own folder: the database's making, the content API's examples, and the example workspace.
copy(path.join(APP, "supabase/migrations"), "supabase/migrations");
copy(path.join(APP, "hosted/local/supabase-stand-in.sql"), "hosted/local/supabase-stand-in.sql");
copy(path.join(APP, "content"), "content", (from) => !/\.tsx?$/.test(from) || from.includes(`${path.sep}content-api${path.sep}`));
copy(path.join(REPO, "examples/plausible/answerkit"), "example", (from) => !/[\\/](cache|sources|\.env)$/.test(from));
copy(path.join(APP, "LICENSE"), "LICENSE");
copy(path.join(APP, "scripts/start.mjs"), "start.mjs");

/* ---------- One file of it ---------- */

const files = fs
  .readdirSync(STAGE, { recursive: true, withFileTypes: true })
  .filter((entry) => !entry.isDirectory())
  .map((entry) => {
    const full = path.join(entry.parentPath, entry.name);
    if (!entry.isFile()) throw new Error(`${full} isn't a plain file.`);
    if (/\.node$|(^|[\\/])\.env($|\.(?!example))/.test(full)) throw new Error(`${full} can't go in the app.`);
    return path.relative(STAGE, full).replaceAll("\\", "/");
  })
  .sort();
const bytes = gzipSync(tar(files), { level: 9 });
const name = `answerkit-app-${version}.tgz`;
const about = { version, file: name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
for (const folder of [OUT, ...(values.out ? [path.resolve(values.out)] : [])]) {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, name), bytes);
  fs.writeFileSync(path.join(folder, "app.json"), `${JSON.stringify(about, null, 2)}\n`);
}
console.log(`${name}: ${files.length} files, ${(bytes.length / 1e6).toFixed(1)} MB, in ${path.relative(process.cwd(), values.out ? path.resolve(values.out) : OUT) || "."}`);

/** A plain tar (ustar) of plain files, no owner and no dates: the same build gives the same file. */
function tar(names) {
  const blocks = [];
  for (const file of names) {
    const content = fs.readFileSync(path.join(STAGE, file));
    const header = Buffer.alloc(512);
    let base = file;
    let prefix = "";
    if (Buffer.byteLength(base) > 100) {
      const cut = [...file.matchAll(/\//g)].map((match) => match.index).find((at) => Buffer.byteLength(file.slice(at + 1)) <= 100);
      if (cut === undefined || Buffer.byteLength(file.slice(0, cut)) > 155) throw new Error(`${file} has too long a name for the archive.`);
      prefix = file.slice(0, cut);
      base = file.slice(cut + 1);
    }
    header.write(base, 0, 100, "utf8");
    header.write("0000644\0", 100, "latin1");
    header.write("0000000\0", 108, "latin1");
    header.write("0000000\0", 116, "latin1");
    header.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124, "latin1");
    header.write("00000000000\0", 136, "latin1");
    header.write("        ", 148, "latin1");
    header.write("0", 156, "latin1");
    header.write("ustar\0" + "00", 257, "latin1");
    header.write(prefix, 345, 155, "utf8");
    header.write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148, "latin1");
    blocks.push(header, content, Buffer.alloc((512 - (content.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}
