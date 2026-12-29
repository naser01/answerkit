// Builds the core beside this app (../../packages/core) and puts it in
// node_modules, in place of the copy `npm ci` made there.
//
//   npm run kit
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const app = path.resolve(import.meta.dirname, "..");
const root = path.resolve(app, "../..");
const core = path.join(root, "packages/core");
const target = path.join(app, "node_modules/@answerkit/core");

const built = spawnSync("npm", ["run", "build"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
if (built.status !== 0) process.exit(built.status ?? 1);
if (!fs.existsSync(target)) throw new Error("Run npm install here first: it installs the core and what it needs.");
for (const name of ["package.json", ...JSON.parse(fs.readFileSync(path.join(core, "package.json"), "utf8")).files]) fs.cpSync(path.join(core, name), path.join(target, name), { recursive: true });
console.log("The app has the core as it is now. Restart the app if it is running.");
