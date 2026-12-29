"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import styles from "./open.module.css";

/** Looks again every few seconds: the portal opens by itself once the workspace is there. */
export default function Waiting() {
  const router = useRouter();
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [router]);
  return <p className={styles.small}>This page moves on by itself once the workspace is there.</p>;
}
