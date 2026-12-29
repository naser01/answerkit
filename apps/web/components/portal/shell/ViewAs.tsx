"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { viewAsAction } from "@/lib/server/view-actions";
import Submit from "@/components/portal/ui/Submit";
import styles from "./Shell.module.css";

/* ---------------------------------------------------------------
   "See it as the client does". For staff on a brand: a
   button in the sidebar's foot that draws the brand's screens with a
   client admin's rights; then a bar over the page that says so and
   goes back. While it's on, every form that would change something is
   switched off on the page (a filter, which only reads, still works),
   and the server refuses changes too, so it's read-only with or
   without JavaScript.
   --------------------------------------------------------------- */

function ViewAsForm({ slug, view, label, variant }: { slug: string; view: "client" | "staff"; label: string; variant: "secondary" | "primary" | "quiet" }) {
  const pathname = usePathname() ?? `/portal/${slug}`;
  return (
    <form action={viewAsAction} className={styles.viewAsForm}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="view" value={view} />
      <input type="hidden" name="return" value={pathname} />
      <Submit variant={variant} size="sm" pending={view === "client" ? "Opening…" : "Going back…"}>
        {label}
      </Submit>
    </form>
  );
}

/** In the sidebar's foot, for staff. */
export function SeeAsClient({ slug }: { slug: string }) {
  return <ViewAsForm slug={slug} view="client" label="See it as the client does" variant="quiet" />;
}

const CHANGING = "form:not([method='get' i]) :is(button, input, select, textarea)";

/** The page while seeing it as the client does: a bar that says so, and every changing form switched off. */
export function ClientView({ slug, name, children }: { slug: string; name: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = box.current;
    if (!root) return;
    const off = () => {
      for (const control of root.querySelectorAll<HTMLButtonElement | HTMLInputElement>(CHANGING)) {
        if (!control.disabled) control.disabled = true;
      }
    };
    off();
    // Pages change under the frame as the person moves about: each new one is switched off too.
    const watch = new MutationObserver(off);
    watch.observe(root, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);
  return (
    <>
      <div className={styles.clientView} role="status">
        <p>
          <b>You&apos;re seeing {name} as its client admins do.</b> Read-only: nothing can be changed here.
        </p>
        <ViewAsForm slug={slug} view="staff" label="Back to the staff view" variant="primary" />
      </div>
      <div ref={box} data-client-view="">
        {children}
      </div>
    </>
  );
}
