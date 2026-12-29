"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { screenOrg } from "@/hosted/drafts.ts";
import { VIEW_AS_COOKIE } from "@/hosted/view-as.ts";
import { asViewer, requireViewer } from "./auth";

/* ---------------------------------------------------------------
   "See it as the client does": a staff member on a brand
   draws its screens with a client admin's rights, read-only, until they
   go back to the staff view. The choice is a cookie of their own (the
   brand's address only, httpOnly, eight hours); it only ever takes
   rights away, and only staff can turn it on, for a brand they can read
   (asked of the database as them, as the view is without it). Going
   back needs no check: it only gives their own view back.
   --------------------------------------------------------------- */

const SLUG = /^[a-z0-9-]{1,80}$/;
const PATH = /^[A-Za-z0-9/_.-]+$/;

/** Back to the page the form was on, if it's one of this brand's; else the brand's Home. */
function back(formData: FormData, slug: string, notice?: string): never {
  const base = `/portal/${slug}`;
  let target = base;
  try {
    const url = new URL(String(formData.get("return") ?? "").slice(0, 800) || base, "http://portal.invalid");
    if (url.origin === "http://portal.invalid" && PATH.test(url.pathname) && !url.pathname.includes("..") && (url.pathname === base || url.pathname.startsWith(`${base}/`))) target = url.pathname;
  } catch {
    // Anything else goes to the brand's Home.
  }
  redirect(notice ? `${target}?notice=${encodeURIComponent(notice)}` : target);
}

/** On: see the brand as its client admins do. Off: back to the staff view. Gate (on): staff, for a brand they can read. */
export async function viewAsAction(formData: FormData) {
  const slug = String(formData.get("slug") ?? "").trim().slice(0, 80);
  if (!SLUG.test(slug)) redirect("/portal");
  const viewer = await requireViewer(`/portal/${slug}`);
  const jar = await cookies();
  if (formData.get("view") !== "client") {
    jar.delete({ name: VIEW_AS_COOKIE, path: "/portal" });
    back(formData, slug);
  }
  const found = await asViewer({ ...viewer, asClient: null }, (sql) => screenOrg(sql, slug), { read: true, label: "gate" });
  if (!found || !found.rights.staff) back(formData, slug, "You don't have permission to do that.");
  jar.set(VIEW_AS_COOKIE, slug, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/portal", maxAge: 8 * 60 * 60 });
  back(formData, slug);
}
