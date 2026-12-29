"use server";

import { redirect } from "next/navigation";
import { DraftRefused } from "@/hosted/drafts.ts";
import { isLocal } from "@/hosted/local/mode.ts";
import { removeKeys, saveKeys, testKeys } from "@/hosted/local/providers.ts";
import { requireViewer } from "./auth";
import { draftOrg } from "./draft-gate";

/* ---------------------------------------------------------------
   Settings → Providers, in local mode: a key typed in goes into the
   workspace's .env, and nowhere else. Never into the address a form
   goes back to, a message, the log or the database.

   On a server these refuse at once: its workspaces hold no keys.
   Gate: plan (the demo's visitor doesn't have it).
   --------------------------------------------------------------- */

const SLUG = /^[a-z0-9-]{1,80}$/;
const PROVIDER = /^[a-z0-9-]{1,40}$/;
const KEY_NAME = /^[A-Z][A-Z0-9_]{1,60}$/;

const field = (formData: FormData, name: string, max = 300) => String(formData.get(name) ?? "").trim().slice(0, max);

async function gate(formData: FormData) {
  const slug = field(formData, "slug", 80);
  const provider = field(formData, "provider", 40);
  if (!isLocal() || !SLUG.test(slug) || !PROVIDER.test(provider)) throw new Error("Not allowed");
  const viewer = await requireViewer(`/portal/${slug}/settings/providers`);
  return { slug, provider, viewer };
}

function friendly(error: unknown) {
  if (error instanceof DraftRefused) return error.message;
  if (error instanceof Error && error.message === "Not allowed") return "You don't have permission to do that.";
  // The error's kind alone: never its words, which could quote what was typed.
  console.error("providers:", error instanceof Error ? error.name : "unknown error");
  return "Something went wrong. Try again in a minute.";
}

const back = (slug: string, notice: string): never => redirect(`/portal/${slug}/settings/providers?notice=${encodeURIComponent(notice.slice(0, 280))}`);

export async function saveProviderAction(formData: FormData) {
  const { slug, provider, viewer } = await gate(formData);
  let notice: string;
  try {
    await draftOrg(viewer, slug, "plan");
    const typed: Record<string, string> = {};
    for (const [name, value] of formData.entries()) if (KEY_NAME.test(name) && typeof value === "string") typed[name] = value;
    const saved = saveKeys(provider, typed);
    notice = saved.shadowed.length
      ? `Saved in this workspace's .env, but ${saved.shadowed.join(" and ")} is also set on this computer, and that one is used.`
      : `Saved in this workspace's .env. Test it to see that ${saved.label} takes it.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice);
}

export async function removeProviderAction(formData: FormData) {
  const { slug, provider, viewer } = await gate(formData);
  let notice: string;
  try {
    await draftOrg(viewer, slug, "plan");
    notice = `${removeKeys(provider).names.join(" and ")} taken out of this workspace's .env.`;
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice);
}

export async function testProviderAction(formData: FormData) {
  const { slug, provider, viewer } = await gate(formData);
  let notice: string;
  try {
    await draftOrg(viewer, slug, "plan");
    const finding = await testKeys(provider);
    notice = finding.fix && finding.status !== "ok" ? `${finding.title} ${finding.fix}` : finding.title;
  } catch (error) {
    notice = friendly(error);
  }
  back(slug, notice);
}
