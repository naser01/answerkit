import { unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { AppFrame } from "@/components/portal/shell/Frame";
import { TopBarSkeleton, TopBarView } from "@/components/portal/shell/TopBar";
import { loadTopFrame } from "@/hosted/shell.ts";
import { asViewer, getViewer } from "@/lib/server/auth";

/* ---------------------------------------------------------------
   The portal's frame: the top bar, drawn once and kept
   while the pages under it change. It draws at once; the person's own
   part (their brands, their role, their email) arrives after, inside
   Suspense, so no page waits for it.

   This is not where access is decided: every page checks the session
   and asks the database as the person, as before.
   --------------------------------------------------------------- */

export default function PortalLayout({ children }: LayoutProps<"/portal">) {
  return (
    <AppFrame
      top={
        <Suspense fallback={<TopBarSkeleton />}>
          <TopBar />
        </Suspense>
      }
    >
      {children}
    </AppFrame>
  );
}

async function TopBar() {
  return <TopBarView data={await topFrame()} />;
}

/** The person's part of the bar, or nothing when signed out or when it can't be read (the page under it says what went wrong). */
async function topFrame() {
  try {
    const viewer = await getViewer();
    if (!viewer) return null;
    return await asViewer(viewer, (sql) => loadTopFrame(sql, viewer.userId, viewer.email), { read: true, label: "frame:top" });
  } catch (error) {
    // Next.js's own signals (a page that reads the session is drawn for each request) pass through.
    unstable_rethrow(error);
    console.error("portal top bar:", error instanceof Error ? error.message : error);
    return null;
  }
}
