import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { checkGoogle, type AccessResult } from "./access.ts";
import { APP_PRICE } from "./providers/dataforseo.ts";
import { loadEnv, readEnvFile, resolveFromEnv, useEnvFile } from "./env.ts";
import { allProviders, FREE_CHECK_SURFACES, getSurface, MODES, surfaceOf, type Mode, type Provider } from "./surfaces.ts";
import { FILES, findWorkspace, isWorkspace } from "./workspace/files.ts";
import { parseLog, type Issue } from "./workspace/formats.ts";
import { loadWorkspace, type FileReport } from "./workspace/load.ts";
import { SITE_DIR, SOURCES_DIR } from "./workspace/sources.ts";
import { CHECK_FILES, FileCheckStore } from "./tracking/file-store.ts";
import { jobStates } from "./tracking/run.ts";
import { loadStatements } from "./tracking/statements.ts";
import { spendOf } from "./tracking/store.ts";
import { AUDIT_DIR } from "./audit/audit.ts";
import { findBrowser } from "./audit/browser.ts";
import { loadPlan } from "./planning/plan.ts";
import { allPublished } from "./publishing/publish.ts";
import { rendererWorks } from "./images/png.ts";
import { localDay } from "./tracking/run.ts";

/**
 * `answerkit doctor`: checks the setup and says what to fix, in plain
 * words. Never prints a key, never spends money (the online checks are
 * free calls), and never writes to the workspace.
 *
 *   ok        works
 *   todo      not set up yet; needed for the kit's main jobs
 *   optional  not set up; only needed for something optional
 *   warn      works, but probably not what you meant
 *   problem   must be fixed (the command exits with code 1)
 */
export type Status = "ok" | "todo" | "optional" | "warn" | "problem";
export type Finding = { id: string; status: Status; title: string; details?: string[]; fix?: string };

export type DoctorReport = {
  node: string;
  platform: string;
  workspace: string | null;
  envFile: string | null;
  online: boolean;
  findings: Finding[];
  counts: Record<Status, number>;
  /** False when any finding is a problem. */
  ok: boolean;
};

export type DoctorOptions = {
  /** Folder to start from; defaults to the current folder. */
  cwd?: string;
  /** A workspace folder to check instead of searching for one. */
  dir?: string;
  /** Check that keys work with free calls (default true). */
  online?: boolean;
};

export const MIN_NODE_MAJOR = 22;

const GOOGLE_KEYS = ["GOOGLE_SERVICE_ACCOUNT_FILE", "GOOGLE_SERVICE_ACCOUNT_JSON"] as const;

const list = (items: string[]) => new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(items);

const namesOf = (keys: string[]) => list([...new Set(keys.map((key) => surfaceOf(key)?.assistant ?? key))]);

const HOW: Record<Mode, string> = { app: "as people see it in the app", search: "with web search", memory: "from memory" };

/** A provider's assistants by how they're asked, which take a country, and what an answer costs. */
function whatItCanDo(provider: Provider) {
  const ways = MODES.flatMap((mode) => {
    const of = provider.surfaces.filter((surface) => provider.mode(surface) === mode);
    return of.length ? [`${namesOf(of.map((surface) => surface.key))} ${HOW[mode]}`] : [];
  });
  const takes = provider.surfaces.filter((surface) => provider.takesMarket(surface));
  const country = !takes.length ? "takes no country" : takes.length === provider.surfaces.length ? "takes a country" : `takes a country for ${namesOf(takes.map((surface) => surface.key))}`;
  const costs = provider.surfaces.map((surface) => provider.typicalUsd(surface)).sort((a, b) => a - b);
  const usd = (value: number) => `$${value.toFixed(3)}`;
  const cost = !costs.length ? "" : costs[0] === costs.at(-1) ? `; usually ${usd(costs[0])} an answer` : `; usually ${usd(costs[0])} to ${usd(costs.at(-1)!)} an answer`;
  return `${provider.label} can ask ${ways.join("; ")}${provider.surfaceFor ? "; and any model you name" : ""}; ${country}${cost}.`;
}

/** What a provider's own check of its key or login came to, in doctor's words. `source`: where the key came from, " (from .env)". */
function accessFinding(provider: Provider, result: AccessResult, needs: string[], source = ""): Finding {
  const name = provider.keys[0];
  const id = `key:${name}`;
  const what = `${provider.label} ${provider.access}`;
  if (result.status === "ok") {
    const models = new Set(result.models ?? []);
    const missing = [...new Set(needs.map((key) => getSurface(key).model))].filter((model) => models.size && !models.has(model));
    const balance = result.balance;
    if (missing.length) {
      return { id, status: "warn", title: `${what} works${source}, but it can't use ${missing.join(", ")}.`, fix: "Check the key's project and model access on platform.openai.com, or choose other assistants in answerkit.yaml." };
    }
    if (typeof balance === "number" && balance < (provider.minBalance ?? 0.05)) {
      return {
        id,
        status: "warn",
        title: `${what} works${source}, but its balance is $${balance.toFixed(2)}.`,
        fix: `Add credit at ${provider.topUp ?? provider.createAt}, or answers through it will be ${provider.minBalance === undefined ? "refused" : "skipped"}.`,
      };
    }
    const inside = [source.replace(/^ \(|\)$/g, ""), typeof balance === "number" ? `balance $${balance.toFixed(2)}` : ""].filter(Boolean).join("; ");
    return { id, status: "ok", title: `${what} works${inside ? ` (${inside})` : ""}.` };
  }
  if (result.status === "rejected") {
    return {
      id,
      status: "problem",
      title: `${provider.label} rejected the ${provider.access}${source}: ${result.detail}.`,
      fix: provider.access === "key" ? `Create a new key at ${provider.createAt} and replace ${name} with it.` : `Use the API login and password from ${provider.createAt}.`,
    };
  }
  return {
    id,
    status: "warn",
    title: `Couldn't confirm the ${what}: ${result.detail}.`,
    fix: result.status === "unreachable" ? "Check your internet connection, or run `npx answerkit doctor --offline`." : undefined,
  };
}

/** Tests one provider's key or login as doctor does, spending nothing. `chosen`: the workspace's assistants. */
export async function testProvider(provider: Provider, chosen: string[] = []): Promise<Finding> {
  return accessFinding(provider, await provider.check(), chosen.filter((key) => surfaceOf(key)?.provider === provider.id));
}

const LEVEL_RANK: Record<Status, number> = { ok: 0, optional: 1, todo: 2, warn: 3, problem: 4 };

export function checkNode(version: string): Finding {
  const major = Number(version.split(".")[0]);
  return major >= MIN_NODE_MAJOR
    ? { id: "node", status: "ok", title: `Node.js ${version}` }
    : {
        id: "node",
        status: "problem",
        title: `Node.js ${version} is too old; Answerkit needs ${MIN_NODE_MAJOR} or newer.`,
        fix: "Install the current LTS version from https://nodejs.org",
      };
}

/** Whether git would keep a file out of commits. "no-git" when there's no git or no repository. */
export function gitState(file: string): "tracked" | "ignored" | "not-ignored" | "no-git" {
  const dir = path.dirname(file);
  const name = path.basename(file);
  const git = (args: string[]) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true });
  const inside = git(["rev-parse", "--is-inside-work-tree"]);
  if (inside.error || inside.status !== 0 || inside.stdout.trim() !== "true") return "no-git";
  if (git(["ls-files", "--error-unmatch", "--", name]).status === 0) return "tracked";
  return git(["check-ignore", "-q", "--", name]).status === 0 ? "ignored" : "not-ignored";
}

function fileFinding(report: FileReport, shown: string): Finding {
  const worst = report.issues.reduce<Status>((status, issue) => (LEVEL_RANK[issue.level] > LEVEL_RANK[status] ? issue.level : status), "ok");
  const count = (level: Issue["level"]) => report.issues.filter((issue) => issue.level === level).length;
  const title =
    worst === "ok"
      ? `${shown} is valid.`
      : worst === "problem"
        ? `${shown} has ${count("problem") === 1 ? "a problem" : `${count("problem")} problems`}.`
        : worst === "warn"
          ? `${shown} has ${count("warn") === 1 ? "a warning" : `${count("warn")} warnings`}.`
          : `${shown} isn't filled in yet.`;
  return {
    id: `file:${report.file}`,
    status: worst,
    title,
    details: report.issues.map((issue) => (issue.fix ? `${issue.message} ${issue.fix}` : issue.message)),
  };
}

/** Published pieces' re-checks: how many are due, and when the next one is. */
function recheckFinding(workspace: string): Finding | null {
  const records = allPublished(workspace);
  if (!records.length) return null;
  const today = localDay(new Date());
  const open = records.flatMap((record) => record.rechecks.filter((recheck) => !recheck.check).map((recheck) => ({ piece: record.piece, due: recheck.due })));
  const due = open.filter((item) => item.due <= today);
  const next = open.filter((item) => item.due > today).sort((a, b) => a.due.localeCompare(b.due))[0];
  return {
    id: "rechecks",
    status: due.length ? "todo" : "ok",
    title: `${records.length} piece${records.length === 1 ? "" : "s"} sent out; ${due.length ? `${due.length} re-check${due.length === 1 ? "" : "s"} due` : "no re-check due"}${next ? `, next on ${next.due}` : ""}.`,
    ...(due.length ? { fix: "Run the check (npx answerkit check), then npx answerkit rechecks shows before and after." } : {}),
  };
}

/** The last unattended run (`answerkit run`), if any: when, what it did, and whether something failed. */
function runFinding(workspace: string): Finding | null {
  let text = "";
  try {
    text = fs.readFileSync(path.join(workspace, FILES.log), "utf8");
  } catch {
    return null;
  }
  const last = parseLog(text).value.filter((entry) => entry.command === "run").at(-1);
  if (!last) return null;
  const steps = Array.isArray(last.steps) ? (last.steps as { job: string; outcome: string; detail: string }[]) : [];
  const failed = steps.filter((step) => step.outcome === "failed");
  const age = Math.floor((Date.now() - Date.parse(last.at)) / 86_400_000);
  const spent = typeof last.spentUsd === "number" ? `, $${last.spentUsd.toFixed(2)} spent` : "";
  const title = `Last unattended run ${String(last.day ?? last.at.slice(0, 10))}: ${steps.length} step${steps.length === 1 ? "" : "s"}${spent}${typeof last.waiting === "number" && last.waiting ? `; ${last.waiting} draft${last.waiting === 1 ? "" : "s"} waiting for you` : ""}.`;
  if (failed.length) return { id: "run", status: "warn", title, details: failed.map((step) => `${step.job}: ${step.detail}`), fix: "See what happened: npx answerkit status" };
  if (age > 2) return { id: "run", status: "warn", title, details: [`That was ${age} days ago; the schedule runs it daily.`], fix: "Check the schedule: npx answerkit schedule" };
  return { id: "run", status: "ok", title };
}

/** This engine's version; the kit in a workspace should be the same release. */
export const CORE_VERSION = (() => {
  try {
    return (JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
  } catch {
    return null;
  }
})();

/** The kit copied into the workspace (`answerkit kit`): there, and the same release as the command. */
function kitFinding(workspace: string): Finding | null {
  const file = path.join(workspace, "kit", "kit.md");
  if (!fs.existsSync(file)) return null;
  const release = /^release:\s*["']?([^\s"']+)/m.exec(fs.readFileSync(file, "utf8"))?.[1] ?? null;
  if (release && CORE_VERSION && release !== CORE_VERSION) {
    return { id: "kit", status: "warn", title: `The kit in kit/ is release ${release}, but this Answerkit is ${CORE_VERSION}.`, fix: "Copy the matching skills: npx answerkit kit" };
  }
  return { id: "kit", status: "ok", title: `Kit ${release ?? "(no release)"} in kit/ for your agent.` };
}

/** The content plan, if any: how many pieces are open and what's next. */
function planFinding(workspace: string): Finding {
  let plan;
  try {
    plan = loadPlan(workspace);
  } catch (error) {
    return { id: "plan", status: "problem", title: (error as Error).message };
  }
  if (!plan) return { id: "plan", status: "optional", title: "No content plan yet.", fix: "After a check, plan what to publish: npx answerkit plan" };
  const open = plan.pieces.filter((piece) => piece.status !== "published" && piece.status !== "dismissed");
  const next = open.filter((piece) => piece.date).sort((a, b) => a.date!.localeCompare(b.date!))[0];
  return {
    id: "plan",
    status: "ok",
    title: `Content plan: ${open.length} open piece${open.length === 1 ? "" : "s"}${next ? `; next on ${next.date}: ${next.title.length > 60 ? `${next.title.slice(0, 59)}…` : next.title}` : ""}.`,
  };
}

/** The latest site audit, if any. */
function auditFinding(workspace: string): Finding {
  const dir = path.join(workspace, AUDIT_DIR);
  const latest = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort().at(-1);
  if (!latest) return { id: "audit", status: "optional", title: "The site hasn't been audited yet.", fix: "See what search engines and AI crawlers can read: npx answerkit audit (free)" };
  try {
    const result = JSON.parse(fs.readFileSync(path.join(dir, latest), "utf8")) as { score?: number; counts?: Record<string, number> };
    const counts = result.counts ?? {};
    const urgent = (counts.critical ?? 0) + (counts.high ?? 0);
    return {
      id: "audit",
      status: "ok",
      title: `Last audit ${latest.slice(0, 10)}: readiness ${result.score ?? "?"}/100, ${urgent} critical or high item${urgent === 1 ? "" : "s"} to fix.`,
    };
  } catch {
    return { id: "audit", status: "warn", title: `${latest} in ${AUDIT_DIR}/ can't be read.`, fix: "Run the audit again: npx answerkit audit" };
  }
}

/** The latest AI visibility check: finished, waiting to be finished, or damaged. */
async function checkFindings(workspace: string, show: (target: string) => string): Promise<Finding[]> {
  const store = new FileCheckStore(workspace);
  let ids: string[];
  try {
    ids = await store.listChecks();
  } catch (error) {
    return [{ id: "checks", status: "problem", title: `${show(store.root)} can't be read: ${(error as Error).message}` }];
  }
  if (!ids.length) {
    return [{ id: "checks", status: "todo", title: "No AI visibility check yet.", fix: "See what one would cost: npx answerkit check" }];
  }
  const id = ids.at(-1)!;
  const findings: Finding[] = [];
  try {
    const run = (await store.loadCheck(id))!;
    const records = await store.light(id);
    const states = jobStates(run, records);
    const done = states.filter((job) => job.state === "done").length;
    const spent = spendOf(records).total;
    const summary = `${done} of ${states.length} answers, $${spent.toFixed(2)}`;
    if (run.status === "done") {
      findings.push({ id: "checks", status: "ok", title: `Last check ${id}: done (${summary}).` });
    } else {
      findings.push({
        id: "checks",
        status: run.status === "failed" ? "warn" : "todo",
        title: `Last check ${id} isn't finished (${run.status}${run.notes ? `: ${run.notes}` : ""}; ${summary}).`,
        fix: "Finish it, within the caps: npx answerkit check --yes",
      });
    }
    if (records.damaged) {
      findings.push({
        id: "checks-damaged",
        status: "warn",
        title: `Check ${id} has ${records.damaged} line(s) that couldn't be read, probably cut off by a crash; they are left out.`,
      });
    }
    const statements = await loadStatements(store, id);
    if (statements?.issues.length) {
      const worst = statements.issues.some((issue) => issue.level === "problem") ? "problem" : "warn";
      findings.push({
        id: "statements",
        status: worst,
        title: `${show(store.file(id, CHECK_FILES.statements))} has ${statements.issues.length === 1 ? "an issue" : `${statements.issues.length} issues`}.`,
        details: statements.issues.map((issue) => (issue.fix ? `${issue.message} ${issue.fix}` : issue.message)),
      });
    }
  } catch (error) {
    findings.push({ id: "checks", status: "problem", title: `Check ${id} can't be read: ${(error as Error).message}` });
  }
  return findings;
}

/** Runs every check and returns the findings; printing is up to the caller. */
export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorReport> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const online = options.online ?? true;
  const findings: Finding[] = [];
  const add = (finding: Finding) => findings.push(finding);
  const show = (target: string) => {
    const relative = path.relative(cwd, target);
    return relative === "" ? "." : relative.startsWith("..") || path.isAbsolute(relative) ? target : relative;
  };

  add(checkNode(process.versions.node));

  // Images go out as PNG copies drawn here: the renderer and font ship with the kit, so this works offline.
  const drawing = await rendererWorks();
  add(
    drawing.ok
      ? { id: "images", status: "ok", title: "PNG copies of images can be made (the bundled renderer and Geist font)." }
      : {
          id: "images",
          status: "problem",
          title: `PNG copies of images can't be made here: ${drawing.reason}.`,
          fix: "Pieces would go out without their cover and charts. Reinstall Answerkit (for npx: npm cache clean --force, then run it again), and if it persists, open an issue with this message.",
        },
  );

  // The workspace and its files.
  let workspace: string | null = null;
  if (options.dir) {
    const dir = path.resolve(cwd, options.dir);
    if (isWorkspace(dir)) workspace = dir;
    else {
      add({
        id: "workspace",
        status: "problem",
        title: `There's no workspace at ${show(dir)}.`,
        fix: `Check the path, or create one there: npx answerkit init ${options.dir}`,
      });
    }
  } else {
    workspace = findWorkspace(cwd);
    if (!workspace) {
      add({
        id: "workspace",
        status: "todo",
        title: "No workspace in this folder or any folder above it.",
        fix: "Create one in your site's folder (or a folder of its own): npx answerkit init",
      });
    }
  }

  let chosen = [...FREE_CHECK_SURFACES];
  let searchConsole: string | null = null;
  let addons: { analytics: string | null; bing: string | null } = { analytics: null, bing: null };
  if (workspace) {
    add({ id: "workspace", status: "ok", title: `Workspace: ${show(workspace)}` });
    const loaded = loadWorkspace(workspace);
    for (const report of loaded.reports) {
      if (report.exists || report.issues.length) add(fileFinding(report, show(path.join(workspace, report.file))));
    }
    chosen = loaded.settings.assistants;
    searchConsole = loaded.settings.searchConsole;
    addons = { analytics: loaded.settings.analytics, bing: loaded.settings.bing };
  }

  // Where keys come from: the real environment first, then the workspace's .env.
  const envFile = path.join(workspace ?? cwd, FILES.env);
  const fileValues = readEnvFile(envFile);
  const fromEnvironment = new Set(
    [...allProviders().flatMap((provider) => provider.keys), ...GOOGLE_KEYS].filter((name: string) => process.env[name]) as string[],
  );
  useEnvFile(fileValues ? envFile : null);
  loadEnv();
  const sourceOf = (name: string) => (fromEnvironment.has(name) ? "from the environment" : `from ${show(envFile)}`);
  const envShown = show(envFile);

  if (workspace) {
    const state = gitState(envFile);
    if (state === "tracked") {
      add({
        id: "env",
        status: "problem",
        title: `${envShown} is committed to git, so your keys are in its history.`,
        fix: `Run \`git rm --cached ${envShown}\`, commit, then replace every key in it with a new one.`,
      });
    } else if (state === "not-ignored") {
      add({
        id: "env",
        status: "problem",
        title: `git doesn't ignore ${envShown}, so your keys could be committed.`,
        fix: `Add the line ".env" to ${show(path.join(workspace, FILES.gitignore))} (\`npx answerkit init\` restores that file if it's gone).`,
      });
    } else if (!fileValues) {
      add({
        id: "env",
        status: "todo",
        title: `No ${envShown} file yet.`,
        fix: `Copy ${show(path.join(workspace, FILES.envExample))} to ${envShown} and type your keys into it yourself. Don't paste keys into a chat.`,
      });
    } else {
      add({ id: "env", status: "ok", title: `Keys file: ${envShown}${state === "ignored" ? " (ignored by git)" : ""}` });
    }

    // Pages read from the site, and evidence such as call notes.
    const sources = path.join(workspace, SOURCES_DIR);
    if (fs.existsSync(sources)) {
      const sourcesState = gitState(sources);
      if (sourcesState === "tracked" || sourcesState === "not-ignored") {
        add({
          id: "sources",
          status: "problem",
          title: `git ${sourcesState === "tracked" ? "has committed" : "doesn't ignore"} ${show(sources)}, which can hold private call notes and emails.`,
          fix:
            sourcesState === "tracked"
              ? `Run \`git rm -r --cached ${show(sources)}\`, then add the line "sources/" to ${show(path.join(workspace, FILES.gitignore))}.`
              : `Add the line "sources/" to ${show(path.join(workspace, FILES.gitignore))}.`,
        });
      }
    }
    const siteIndex = path.join(workspace, SITE_DIR, "index.json");
    if (fs.existsSync(siteIndex)) {
      try {
        const index = JSON.parse(fs.readFileSync(siteIndex, "utf8")) as { fetchedAt?: string; pages?: unknown[] };
        add({ id: "site", status: "ok", title: `Site read on ${String(index.fetchedAt ?? "").slice(0, 10)}: ${index.pages?.length ?? 0} pages in ${show(path.join(workspace, SITE_DIR))}.` });
      } catch {
        add({ id: "site", status: "warn", title: `${show(siteIndex)} can't be read.`, fix: "Read the site again: npx answerkit learn" });
      }
    } else {
      add({
        id: "site",
        status: "optional",
        title: "Your site hasn't been read yet.",
        fix: "npx answerkit learn reads your key pages so your agent can draft the brand files from them.",
      });
    }

    for (const finding of await checkFindings(workspace, show)) add(finding);
    add(auditFinding(workspace));
    add(planFinding(workspace));
    const kitCopy = kitFinding(workspace);
    if (kitCopy) add(kitCopy);
    const recheck = recheckFinding(workspace);
    if (recheck) add(recheck);
    const lastRun = runFinding(workspace);
    if (lastRun) add(lastRun);
  }

  // Each provider of the assistants: its key or login, and what it can do.
  const ready: string[] = [];
  for (const provider of allProviders()) {
    const needs = chosen.filter((key) => surfaceOf(key)?.provider === provider.id);
    const name = provider.keys[0];
    const id = `key:${name}`;
    const what = `${provider.label} ${provider.access}`;
    const assistants = namesOf(needs);
    if (!provider.keys.every((key) => process.env[key])) {
      if (needs.length) {
        const add_ = `Add ${list(provider.keys)} ${provider.access === "key" ? "" : `(${provider.createAt}) `}to`;
        const create = provider.access === "key" ? ` (create one at ${provider.createAt})` : "";
        add({
          id,
          status: "todo",
          title: `No ${what}, so ${assistants} can't be asked.`,
          fix: workspace ? `${add_} ${envShown} yourself${create}, or take ${list(needs)} out of answerkit.yaml.` : `Once you've created a workspace, add ${list(provider.keys)} to its .env file${create}.`,
        });
      } else if (provider.suggested) {
        add({ id, status: "optional", title: `No ${what} (none of your chosen assistants needs one).` });
      }
      continue;
    }
    const source = provider.access === "key" ? ` (${sourceOf(name)})` : "";

    if (!online) {
      add({ id, status: "ok", title: `${what} is set${source}; not checked online.` });
      ready.push(...needs);
      continue;
    }

    const result = await provider.check();
    add(accessFinding(provider, result, needs, source));
    if (result.status === "ok" || result.status === "limited") ready.push(...needs);
    if (result.status === "ok") {
      add({ id: `can:${provider.id}`, status: "ok", title: whatItCanDo(provider) });
      const apps = ["chatgpt-app", "gemini-app"];
      if (provider.id === "dataforseo" && workspace && !chosen.some((key) => apps.includes(key))) {
        add({ id: "apps", status: "optional", title: "ChatGPT and Gemini can be asked as people see them in the app, too.", fix: `Add ${list(apps)} under \`assistants:\` in answerkit.yaml: about $${APP_PRICE} an answer each. Reports then count what the apps say in the headline.` });
      }
    }
  }

  if (chosen.length) {
    add(
      ready.length
        ? { id: "assistants", status: "ok", title: `Assistants ready: ${namesOf(ready)} (${ready.length} of ${chosen.length}).` }
        : {
            id: "assistants",
            status: "todo",
            title: "No assistant can be asked yet.",
            fix: "Add OPENAI_API_KEY or OPENROUTER_API_KEY to your workspace's .env file.",
          },
    );
  }

  // Google Search Console and Analytics (optional).
  const googleSet = GOOGLE_KEYS.find((name) => process.env[name]);
  if (!googleSet) {
    add(
      searchConsole
        ? {
            id: "google",
            status: "todo",
            title: `answerkit.yaml asks for Search Console data (${searchConsole}), but there's no Google service account to read it with.`,
            fix: "Set GOOGLE_SERVICE_ACCOUNT_FILE in your workspace's .env, or remove `search_console` from answerkit.yaml.",
          }
        : {
            id: "google",
            status: "optional",
            title: "No Google service account, so Search Console and Analytics data will be left out.",
            fix: "Optional: set GOOGLE_SERVICE_ACCOUNT_FILE in your workspace's .env when you want that data.",
          },
    );
  } else {
    if (workspace && !searchConsole) {
      add({
        id: "search-console",
        status: "optional",
        title: "No Search Console property in answerkit.yaml, so checks leave Google Search out.",
        fix: "Optional: add `search_console: sc-domain:example.com` (your property, as Search Console names it).",
      });
    }
    const result = await checkGoogle({ online });
    const who = result.account ? ` as ${result.account}` : "";
    if (result.status === "ok") {
      add({
        id: "google",
        status: "ok",
        title: online ? `Google service account signs in${who} (${sourceOf(googleSet)}).` : `Google service account key reads correctly${who}; sign-in not checked online.`,
      });
    } else {
      add({
        id: "google",
        status: result.status === "unreachable" ? "warn" : "problem",
        title: `Google service account${who}: ${result.detail}.`,
        fix:
          result.status === "unreachable"
            ? "Check your internet connection, or run `npx answerkit doctor --offline`."
            : "Download a new JSON key for the service account in Google Cloud and point GOOGLE_SERVICE_ACCOUNT_FILE at it.",
      });
    }
    const keyFile = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
    if (keyFile) {
      const resolved = resolveFromEnv(keyFile);
      const state = gitState(resolved);
      if (state === "tracked" || state === "not-ignored") {
        add({
          id: "google-key-git",
          status: "problem",
          title: `git ${state === "tracked" ? "has committed" : "doesn't ignore"} the Google key file ${show(resolved)}.`,
          fix:
            state === "tracked"
              ? `Run \`git rm --cached ${show(resolved)}\`, add it to .gitignore, and create a new key in Google Cloud.`
              : `Add ${path.basename(resolved)} to .gitignore, or name the file *.key.json inside the workspace.`,
        });
      }
    }
  }

  // Optional add-ons: set up ones missing a key are to do; the rest is one line saying what's on.
  if (workspace) {
    if (addons.analytics && !googleSet) {
      add({ id: "analytics", status: "todo", title: `answerkit.yaml asks for Google Analytics (property ${addons.analytics}), but there's no Google service account to read it with.`, fix: "Set GOOGLE_SERVICE_ACCOUNT_FILE in .env and add the service account to the property as a Viewer, or remove `analytics`." });
    }
    if (addons.bing && !process.env.BING_WEBMASTER_API_KEY) {
      add({ id: "bing", status: "todo", title: `answerkit.yaml asks for Bing data (${addons.bing}), but there's no BING_WEBMASTER_API_KEY in .env.`, fix: "Make a key in Bing Webmaster Tools > Settings > API access and type it into .env yourself, or remove `bing`." });
    }
    const on = [
      addons.analytics && googleSet ? "AI visits (Google Analytics)" : null,
      addons.bing && process.env.BING_WEBMASTER_API_KEY ? "Bing" : null,
      process.env.CRUX_API_KEY ? "speed for real visitors (Chrome UX Report)" : null,
      // A paid extra for those who already have an account: named when it's on, never asked for.
      process.env.DATAFORSEO_LOGIN && process.env.DATAFORSEO_PASSWORD ? "search volumes (DataForSEO)" : null,
    ].filter((item): item is string => item !== null);
    const off = ["AI visits (Google Analytics)", "Bing", "speed for real visitors (Chrome UX Report)"].filter((item) => !on.includes(item));
    const browser = findBrowser();
    add({
      id: "addons",
      status: on.length ? "ok" : "optional",
      title: `Add-ons${on.length ? ` on: ${on.join(", ")}` : ": none set up"}${off.length ? `${on.length ? "; off" : ""} (${off.join(", ")} need setting up)` : ""}. Topic finding, the crawler report and the assistant connector need no setup. ${browser ? `The audit reads pages drawn by JavaScript in ${browser.name}.` : "No Chrome or Edge found: the audit reads pages as crawlers do, without a browser."}`,
      ...(off.length ? { fix: "Optional; the kit works the same without them. See skills/answerkit-addons in the kit." } : {}),
    });
  }

  const counts: Record<Status, number> = { ok: 0, todo: 0, optional: 0, warn: 0, problem: 0 };
  for (const finding of findings) counts[finding.status]++;

  return {
    node: process.versions.node,
    platform: `${process.platform} ${process.arch}`,
    workspace,
    envFile: fileValues ? envFile : null,
    online,
    findings,
    counts,
    ok: counts.problem === 0,
  };
}
