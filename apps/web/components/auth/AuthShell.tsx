import Link from "next/link";
import type { ReactNode } from "react";
import Logo from "@/components/site/Logo";
import styles from "./Auth.module.css";
import { instance } from "@/instance.config";

export default function AuthShell({
  kicker,
  title,
  lede,
  children,
  foot,
  aside,
}: {
  kicker: string;
  title: string;
  lede?: ReactNode;
  children: ReactNode;
  foot?: ReactNode;
  /** Beside the card on a wide screen, below it on a narrow one (the sign-up's "what happens next"). */
  aside?: ReactNode;
}) {
  return (
    <main className={styles.page}>
      <header className={styles.top}>
        <Link href="/" aria-label={`${instance.name} home`}>
          <Logo className="h-7 w-auto" eager />
        </Link>
        {instance.links.home && (
          <Link href={instance.links.home} className={styles.back}>
            Back to site
          </Link>
        )}
      </header>
      <div className={`${styles.center} ${aside ? styles.withAside : ""}`}>
        <section className={styles.card}>
          <p className={styles.kicker}>{kicker}</p>
          <h1 className={styles.title}>{title}</h1>
          {lede && <p className={styles.lede}>{lede}</p>}
          {children}
          {foot && <p className={styles.foot}>{foot}</p>}
        </section>
        {aside && <aside className={styles.aside}>{aside}</aside>}
      </div>
      <p className={styles.legal}>
        Private client area. Your data is only visible to your team and ours.
        {instance.support && (
          <>
            {" "}
            Need help? <a href={`mailto:${instance.support}`}>{instance.support}</a>
          </>
        )}
      </p>
    </main>
  );
}
