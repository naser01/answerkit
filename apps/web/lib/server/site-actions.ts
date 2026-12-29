"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isKind, isRepositoryKind, KIND_NAMES, recheckConnection, removeConnection, REQUEST_NAMES, saveConnection, saveRepositoryChoice, sendTestDraft, type ConnectionInput } from "@/hosted/connections.ts";
import { makeApiKey, newSigningSecret, removeContentApi, saveContentApi, testHook, withdrawApiKey } from "@/hosted/content-api.ts";
import { DraftRefused } from "@/hosted/drafts.ts";
import { setHostedLlms } from "@/hosted/hosted-llms.ts";
import { cancelConnect, connectCookie, isProvider, PROVIDER_NAMES, startConnect } from "@/hosted/repository-apps.ts";
import { connectAnalytics, connectSearchConsole, disconnectSearchData } from "@/hosted/search-data.ts";
import { SecretsUnavailable } from "@/hosted/secrets.ts";
import { requireViewer } from "./auth";
import { db } from "./db";
import { draftOrg } from "./draft-gate";
import { instance } from "@/instance.config";

/* ---------------------------------------------------------------
   The brand's website, from the browser: connect WordPress, Webflow or
   a repository (GitHub, GitLab or Bitbucket: with the host's own screen,
   or a pasted GitHub token), check a connection again, send it a test
   draft, or remove it; connect Google Search Console and Analytics (Search
   data); set up the content API (its keys, where the articles live, the
   build hook); and turn llms.txt from this server on or off (on Site
   health → llms.txt).

   Each action first asks the database, as the signed-in user, whether
   they may (can_plan_content: the brand's client admins and managers).
   The sign-in is checked with the site, then sealed and stored by the
   server; it is never sent back to the browser. A new API key and a new
   hook's signing secret are the exception: each is returned once, to
   the page that asked (never in an address or the page's HTML), and
   only a hash of the key, and the secret sealed, are kept.
   --------------------------------------------------------------- */

const SLUG = /^[a-z0-9-]{1,80}$/;

const field = (formData: FormData, name: string, max = 300) => String(formData.get(name) ?? "").trim().slice(0, max);

function slugFrom(formData: FormData) {
  const slug = field(formData, "slug", 80);
  if (!SLUG.test(slug)) throw new Error("Not allowed");
  return slug;
}
function kindFrom(formData: FormData) {
  const kind = field(formData, "kind", 20);
  if (!isKind(kind)) throw new Error("Not allowed");
  return kind;
}

/**
 * Back to Settings → Website with a notice. A connection that didn't work
 * goes back to its guided steps (?connect=<kind>), so they can try again
 * where they were.
 */
function back(slug: string, notice: string, anchor = "", connect: string | null = null): never {
  redirect(`/portal/${slug}/settings/website?${connect ? `connect=${encodeURIComponent(connect)}&` : ""}notice=${encodeURIComponent(notice)}${anchor ? `#${anchor}` : ""}`);
}

function friendly(error: unknown) {
  if (error instanceof DraftRefused) return error.message;
  if (error instanceof Error && error.message === "Not allowed") return "You don't have permission to do that.";
  if (error instanceof SecretsUnavailable) console.error(error.message);
  else console.error(error);
  return "Something went wrong. Try again in a minute.";
}

export async function saveSiteAction(formData: FormData) {
  const slug = slugFrom(formData);
  const kind = kindFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const repository = { base: field(formData, "base", 100), folder: field(formData, "folder", 150), format: field(formData, "format", 10) };
    const input: ConnectionInput =
      kind === "wordpress"
        ? { kind, url: field(formData, "url", 200), user: field(formData, "user", 60), password: field(formData, "password", 100) }
        : kind === "webflow"
          ? { kind, token: field(formData, "token", 200), collectionId: field(formData, "collection", 40), imageField: field(formData, "imageField", 100) }
          : kind === "github"
            ? { kind, repository: field(formData, "repository", 140), token: field(formData, "token", 300), ...repository }
            : { kind, ...repository };
    const checked = await saveConnection(db(), org.id, input, org.actor);
    notice = `${KIND_NAMES[kind]} connected. ${checked.detail}`;
  } catch (error) {
    back(slug, friendly(error), "", field(formData, "flow", 20) === "change" ? `change-${kind}` : kind);
  }
  back(slug, notice, "connected");
}

export async function checkSiteAction(formData: FormData) {
  const slug = slugFrom(formData);
  const kind = kindFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const result = await recheckConnection(db(), org.id, kind);
    notice = result.ok ? `${KIND_NAMES[kind]} works. ${result.detail}` : `${KIND_NAMES[kind]} doesn't work now: ${result.detail}`;
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice, "connected");
}

/** llms.txt from this server, on or off (off by default; the address stays the same). */
export async function hostedLlmsAction(formData: FormData) {
  const slug = slugFrom(formData);
  const enabled = field(formData, "enabled", 3) === "on";
  const viewer = await requireViewer(`/portal/${slug}/health/llms`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    await setHostedLlms(db(), org.id, enabled, viewer.userId);
    notice = enabled
      ? `llms.txt from ${instance.name} is on. Add the rule below to your site so /llms.txt forwards to it.`
      : `llms.txt from ${instance.name} is off. If your site still forwards /llms.txt to it, take that rule out: the address now answers not found.`;
  } catch (error) {
    notice = friendly(error);
  }
  redirect(`/portal/${slug}/health/llms?notice=${encodeURIComponent(notice)}#hosted`);
}

export async function removeSiteAction(formData: FormData) {
  const slug = slugFrom(formData);
  const kind = kindFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const removed = await removeConnection(db(), org.id, kind, org.actor);
    notice = isRepositoryKind(kind)
      ? `${KIND_NAMES[kind]} removed. Nothing is kept for it here; ${REQUEST_NAMES[kind]}s already opened stay.${removed.note ? ` ${removed.note}` : ""}`
      : `${KIND_NAMES[kind]} removed. Its sign-in is deleted; drafts already there stay.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice);
}

/**
 * "Send a test draft": a marked post goes to WordPress or Webflow as a
 * draft, and is taken back out, so the connection is shown to work end to
 * end. Gate: plan.
 */
export async function sendTestDraftAction(formData: FormData) {
  const slug = slugFrom(formData);
  const kind = kindFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  let notice: string;
  try {
    if (kind !== "wordpress" && kind !== "webflow") throw new DraftRefused("A repository is checked with Check it now: a test pull request would only be noise.");
    const org = await draftOrg(viewer, slug, "plan");
    const sent = await sendTestDraft(db(), org.id, kind, org.actor);
    notice = sent.removed
      ? `A test draft reached ${KIND_NAMES[kind]} and was taken back out. Drafts will arrive there.`
      : `A test draft reached ${KIND_NAMES[kind]}, but couldn't be taken back out${sent.note ? ` (${sent.note})` : ""}: delete "${instance.name} test draft" there.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice, "connected");
}

/* ---------- Search data: Google Search Console and Analytics ---------- */

/** Connect a property: checked with Google, and against the brand's own site, before it's kept. Gate: plan. */
export async function connectSearchDataAction(formData: FormData) {
  const slug = slugFrom(formData);
  const source = field(formData, "source", 20);
  if (source !== "searchConsole" && source !== "analytics") throw new Error("Not allowed");
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const typed = field(formData, "property", 200);
    if (source === "searchConsole") {
      const done = await connectSearchConsole(db(), org.id, typed, org.actor);
      notice = `Search Console connected (${done.property}). Its figures appear after the next daily run.`;
    } else {
      const done = await connectAnalytics(db(), org.id, typed, org.actor);
      notice = `Analytics connected (property ${done.property}). Its figures appear after the next daily run.`;
    }
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice, "search-data");
}

/** Stop reading Search Console or Analytics. Gate: plan. */
export async function disconnectSearchDataAction(formData: FormData) {
  const slug = slugFrom(formData);
  const source = field(formData, "source", 20);
  if (source !== "searchConsole" && source !== "analytics") throw new Error("Not allowed");
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const removed = await disconnectSearchData(db(), org.id, source, org.actor);
    const name = source === "searchConsole" ? "Search Console" : "Analytics";
    notice = removed ? `${name} disconnected. What was read stays; nothing new is read.` : `${name} wasn't connected.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice, "search-data");
}

/* ---------- A repository, connected with a button ---------- */

/**
 * "Connect GitHub" (or GitLab, or Bitbucket): a one-time value for this
 * person and brand goes in a cookie only /api/connect reads, then the
 * browser goes to the host's own screen. With `installed` (GitHub, the
 * app already installed), straight to GitHub's sign-in for the app.
 */
export async function startConnectAction(formData: FormData) {
  const slug = slugFrom(formData);
  const provider = field(formData, "provider", 20);
  if (!isProvider(provider)) throw new Error("Not allowed");
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  let url = "";
  let notice: string | null = null;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const started = await startConnect(db(), { organizationId: org.id, userId: viewer.userId, provider, installed: field(formData, "installed", 3) === "on" });
    (await cookies()).set(connectCookie(provider), started.state, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/api/connect", maxAge: 20 * 60 });
    url = started.url;
  } catch (error) {
    notice = friendly(error);
  }
  if (notice !== null) back(slug, notice, provider);
  redirect(url);
}

/** The repository chosen from those the host listed for this person (and the branch, folder and format). */
export async function chooseRepositoryAction(formData: FormData) {
  const slug = slugFrom(formData);
  const provider = field(formData, "provider", 20);
  if (!isProvider(provider)) throw new Error("Not allowed");
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const saved = await saveRepositoryChoice(db(), org.id, viewer.userId, { provider, repository: field(formData, "repository", 100), base: field(formData, "base", 100), folder: field(formData, "folder", 150), format: field(formData, "format", 10) }, org.actor);
    notice = `${PROVIDER_NAMES[provider]} connected. ${saved.detail}`;
  } catch (error) {
    back(slug, friendly(error), "", provider);
  }
  back(slug, notice, "connected");
}

/** Stops a connection under way: nothing was connected. */
export async function cancelConnectAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    await cancelConnect(db(), org.id, viewer.userId);
    notice = "Stopped. Nothing was connected.";
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice);
}

/* ---------- The content API ---------- */

export type ShownOnce = { key?: string; signing?: string; notice?: string; error?: string };

const NOT_ALLOWED: ShownOnce = { error: "You don't have permission to do that." };

// Called from the page directly (the answer is shown once): the slug is checked, then the sign-in (whose redirect
// must not be caught), then the database, as the user, says whether they may.

/** A new key, returned once to the page that asked. */
export async function makeApiKeyAction(slug: string): Promise<ShownOnce> {
  if (typeof slug !== "string" || !SLUG.test(slug)) return NOT_ALLOWED;
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const made = await makeApiKey(db(), org.id, org.actor);
    revalidatePath(`/portal/${slug}/settings/website`);
    return { key: made.key };
  } catch (error) {
    return { error: friendly(error) };
  }
}

/** Where the articles live and the build hook; a new hook's signing secret is returned once. */
export async function saveApiAction(slug: string, formData: FormData): Promise<ShownOnce> {
  if (typeof slug !== "string" || !SLUG.test(slug)) return NOT_ALLOWED;
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const saved = await saveContentApi(db(), org.id, { articleAddress: field(formData, "address", 300), hook: field(formData, "hook", 500), removeHook: field(formData, "removeHook", 3) === "on" }, org.actor);
    revalidatePath(`/portal/${slug}/settings/website`);
    return {
      notice: saved.signing ? "Saved. Copy the signing secret below now: it isn't shown again." : saved.hookHint ? "Saved." : "Saved. With no build hook, your site picks up new articles when it's next built.",
      ...(saved.signing ? { signing: saved.signing } : {}),
    };
  } catch (error) {
    return { error: friendly(error) };
  }
}

export async function newSigningAction(slug: string): Promise<ShownOnce> {
  if (typeof slug !== "string" || !SLUG.test(slug)) return NOT_ALLOWED;
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const signing = await newSigningSecret(db(), org.id, org.actor);
    return { signing, notice: "A new signing secret. The old one no longer matches: put this one where your endpoint checks calls." };
  } catch (error) {
    return { error: friendly(error) };
  }
}

export async function withdrawApiKeyAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    await withdrawApiKey(db(), org.id, field(formData, "key", 40), org.actor);
    notice = "Key withdrawn. It stopped working at once.";
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice, "api");
}

/** "Send a test call": the hook is called now (so the site builds), and how the host answered is shown. */
export async function testHookAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    const result = await testHook(db(), org.id);
    notice = result.ok ? `Test call sent. ${result.detail} Your site should be building now.` : `The test call didn't work. ${result.detail}`;
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice, "api");
}

export async function removeApiAction(formData: FormData) {
  const slug = slugFrom(formData);
  const viewer = await requireViewer(`/portal/${slug}/settings/website`);
  let notice: string;
  try {
    const org = await draftOrg(viewer, slug, "plan");
    await removeContentApi(db(), org.id, org.actor);
    notice = "The API is removed: its keys stopped working at once, and the build hook won't be called. Articles your site already has stay there.";
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice, "api");
}
