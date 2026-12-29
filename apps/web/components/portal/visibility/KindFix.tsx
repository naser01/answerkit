"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import Submit from "@/components/portal/ui/Submit";
import { correctKindAction } from "@/lib/server/visibility-actions";
import styles from "./visibility.module.css";

/* ---------------------------------------------------------------
   Correct the kind of a site or a page: a small form folded away.
   Fifty of them stand on one page, so the lists of kinds are sent
   once, for all of them, and each form is drawn when it is opened.
   --------------------------------------------------------------- */

type Kinds = { slug: string; here: string; site: [kind: string, label: string][]; page: [kind: string, label: string][] };

const KindsContext = createContext<Kinds | null>(null);

export function KindFixes({ kinds, children }: { kinds: Kinds; children: ReactNode }) {
  return <KindsContext value={kinds}>{children}</KindsContext>;
}

export function KindFix({ of, address, current }: { of: "site" | "page"; address: string; current: string | null }) {
  const kinds = useContext(KindsContext)!;
  const [open, setOpen] = useState(false);
  return (
    <details className={styles.kindFix} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{current ? kinds[of].find(([kind]) => kind === current)?.[1] ?? current : "Not known"}</summary>
      {open && (
        <form action={correctKindAction} className={styles.kindForm}>
          <input type="hidden" name="slug" value={kinds.slug} />
          <input type="hidden" name="return" value={kinds.here} />
          <input type="hidden" name="address" value={address} />
          <select name="kind" defaultValue={current ?? undefined} aria-label="The right kind">
            {kinds[of].map(([kind, label]) => (
              <option key={kind} value={kind}>
                {label}
              </option>
            ))}
          </select>
          <Submit size="sm" variant="secondary" pending="Saving…">
            Correct
          </Submit>
        </form>
      )}
    </details>
  );
}
