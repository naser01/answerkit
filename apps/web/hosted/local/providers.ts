import path from "node:path";
import { allProviders, EnvValueError, FILES, getSurface, gitState, loadWorkspace, setEnvValues, surfaceOf, testProvider, type Finding } from "@answerkit/core";
import type { Sql } from "../lib/db.ts";
import { DraftRefused, screenOrg, type DraftRights, type ScreenOrg } from "../drafts.ts";
import { localWorkspace, keySource, readWorkspaceKeys } from "./workspace.ts";

/* ---------------------------------------------------------------
   Settings → Providers (local mode only): the keys of the companies the
   questions are put to, in the workspace's own .env.

   A key goes one way: from the form to the file. It is never read back
   into a page, a message or a log, and never put in the database: the
   screen is told only whether there is one and where it came from.
   --------------------------------------------------------------- */

export type ProviderRow = {
  id: string;
  label: string;
  access: "key" | "login";
  /** Where a person makes one. */
  createAt: string;
  keys: { name: string; from: "file" | "computer" | null }[];
  /** Every one of its keys is there. */
  ready: boolean;
  /** The assistants it asks, and those of them this workspace has chosen. */
  assistants: string[];
  chosen: string[];
};

export type ProvidersScreen = {
  org: ScreenOrg;
  rights: DraftRights;
  providers: ProviderRow[];
  /** Why keys can't be saved from here now (git would keep the file), or null. */
  unsafe: string | null;
};

const envFile = (dir: string) => path.join(/* turbopackIgnore: true */ dir, FILES.env);

/** Doctor's own warning: a .env that git keeps would put the keys in its history. */
function unsafeFile(dir: string) {
  const state = gitState(envFile(dir));
  if (state === "tracked") return "This workspace's .env is committed to git, so keys in it would be in its history. Take it out first (git rm --cached .env, then commit), and replace every key it held with a new one.";
  if (state === "not-ignored") return 'git doesn\'t ignore this workspace\'s .env, so keys in it could be committed. Add the line ".env" to the .gitignore beside it first (npx answerkit init puts that file back if it\'s gone).';
  return null;
}

const nameOf = (key: string) => surfaceOf(key)?.assistant ?? key;

export async function loadProviders(sql: Sql, slug: string): Promise<ProvidersScreen | null> {
  const found = await screenOrg(sql, slug);
  const dir = localWorkspace();
  if (!found || !found.rights.plan || found.org.plan !== "local" || !dir) return null;
  const chosen = loadWorkspace(dir).settings.assistants;
  return {
    org: found.org,
    rights: found.rights,
    unsafe: unsafeFile(dir),
    providers: allProviders().map((provider) => {
      const keys = provider.keys.map((name) => ({ name, from: keySource(name) }));
      const mine = chosen.filter((key) => surfaceOf(key)?.provider === provider.id);
      return {
        id: provider.id,
        label: provider.label,
        access: provider.access,
        createAt: provider.createAt,
        keys,
        ready: keys.every((key) => key.from),
        assistants: [...new Set(provider.surfaces.map((surface) => surface.assistant))],
        chosen: [...new Set(mine.map(nameOf))],
      };
    }),
  };
}

function providerOf(id: string) {
  const provider = allProviders().find((item) => item.id === id);
  if (!provider) throw new DraftRefused("There's no such provider.");
  return provider;
}

function own() {
  const dir = localWorkspace();
  if (!dir) throw new DraftRefused("There's no workspace here yet.");
  return dir;
}

/** Writes what was typed into the workspace's .env; a field left blank keeps what is there. Returns the names written. */
export function saveKeys(providerId: string, typed: Record<string, string>) {
  const provider = providerOf(providerId);
  const dir = own();
  const values = Object.fromEntries(provider.keys.flatMap((name) => (typed[name]?.trim() ? [[name, typed[name].trim()]] : [])));
  const names = Object.keys(values);
  if (!names.length) throw new DraftRefused("Type the key first.");
  const unsafe = unsafeFile(dir);
  if (unsafe) throw new DraftRefused(unsafe);
  write(dir, values);
  return { label: provider.label, names, shadowed: names.filter((name) => keySource(name) === "computer") };
}

/** Takes a provider's keys out of the .env. */
export function removeKeys(providerId: string) {
  const provider = providerOf(providerId);
  const dir = own();
  const names = provider.keys.filter((name) => keySource(name) === "file");
  if (!names.length) throw new DraftRefused("There's no key of its own in this workspace's .env.");
  write(dir, Object.fromEntries(names.map((name) => [name, null])));
  return { label: provider.label, names };
}

function write(dir: string, values: Record<string, string | null>) {
  try {
    setEnvValues(envFile(dir), values, { template: path.join(/* turbopackIgnore: true */ dir, FILES.envExample) });
  } catch (error) {
    if (error instanceof EnvValueError) throw new DraftRefused(error.message);
    throw new DraftRefused(`The .env file couldn't be written (${(error as NodeJS.ErrnoException).code ?? "unknown reason"}). Type the key into it yourself.`);
  }
  readWorkspaceKeys();
}

/** Doctor's check of this provider's key or login. It spends nothing. */
export async function testKeys(providerId: string): Promise<Finding> {
  const provider = providerOf(providerId);
  const dir = own();
  readWorkspaceKeys();
  if (!provider.keys.every((name) => process.env[name])) throw new DraftRefused(`Add ${provider.label}'s ${provider.access} first.`);
  return testProvider(provider, loadWorkspace(dir).settings.assistants.filter((key) => surfaceOf(key) !== undefined && Boolean(getSurface(key))));
}
