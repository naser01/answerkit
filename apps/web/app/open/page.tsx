import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import OpenView from "@/components/local/OpenView";
import { isLocal, localMode } from "@/hosted/local/mode.ts";
import { isLocalCookie, localCookieName } from "@/hosted/local/session.ts";
import { localWorkspace } from "@/hosted/local/workspace.ts";

/* Local mode's first page. `answerkit open` opens /open?key=…, which
   proxy.ts turns into this start's cookie before anything is drawn. Here:
   no cookie, how to open it; no workspace, how to make one; else on to
   the portal. On a server there is no such page. */

export const metadata: Metadata = { title: "Open", robots: { index: false, follow: false } };

export default async function OpenPage() {
  // Read before anything else, so Next.js never draws this page at build time.
  const jar = await cookies();
  if (!isLocal()) notFound();
  if (!isLocalCookie(jar.get(localCookieName())?.value)) return <OpenView state="closed" />;
  if (localWorkspace()) redirect("/portal");
  return <OpenView state="empty" folder={localMode()!.folder} />;
}
