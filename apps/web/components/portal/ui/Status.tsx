import Link from "next/link";
import type { ReactNode } from "react";
import styles from "./status.module.css";

/* A page-sized message: not found, or something went wrong. Says
   nothing about whether a brand exists for someone who can't read it. */

export function StatusPanel({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className={styles.panel}>
      <h1 className={styles.title}>{title}</h1>
      <div className={styles.body}>{children}</div>
      {action && <div className={styles.actions}>{action}</div>}
    </section>
  );
}

export function NotFoundPanel({ back = "/portal", label = "Your brands" }: { back?: string; label?: string }) {
  return (
    <StatusPanel
      title="Nothing here"
      action={
        <Link href={back} className={styles.button}>
          {label}
        </Link>
      }
    >
      <p>This page doesn&apos;t exist, or your account can&apos;t open it. If someone sent you the link, ask them to add you to the brand.</p>
    </StatusPanel>
  );
}
