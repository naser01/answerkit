"use client";

import { useEffect } from "react";
import { instance } from "@/instance.config";
import styles from "./status.module.css";

/* What a page shows when loading it failed: the database or Supabase
   didn't answer, or something broke. The frame around it stays, and
   Try again asks for the page once more. */

export default function ErrorPanel({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <section className={styles.panel} role="alert">
      <h1 className={styles.title}>This page didn&apos;t load</h1>
      <div className={styles.body}>
        <p>Something on our side didn&apos;t answer in time. Nothing you did was lost. Try again; if it keeps happening, write to {instance.support ?? "us"}.</p>
      </div>
      <div className={styles.actions}>
        <button type="button" className={styles.button} onClick={() => retry()}>
          Try again
        </button>
      </div>
    </section>
  );
}
