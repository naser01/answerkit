import Link from "next/link";
import Logo from "@/components/site/Logo";
import type { TopFrame } from "@/hosted/shell.ts";
import { signOut } from "@/lib/server/auth-actions";
import BrandSwitcher from "./BrandSwitcher";
import styles from "./Shell.module.css";

/* The top bar: the logo (to the brand list), the brand switcher, a way
   to the agency's screens for staff, and the account menu. It needs the
   person's data; until that arrives, TopBarSkeleton stands in. */

export function TopBarView({ data, base = "/portal", preview = false }: { data: TopFrame | null; base?: string; preview?: boolean }) {
  return (
    <header className={styles.top}>
      <Link href={base} className={styles.logo} aria-label="Your brands">
        <Logo className="h-6 w-auto" eager />
      </Link>
      {data && <BrandSwitcher brands={data.brands} base={base} allBrands={Boolean(data.agencyRole) || preview} />}
      <div className={styles.topEnd}>
        {(data?.agencyRole || preview) && (
          <Link href={`${base}/admin`} className={styles.agency}>
            <span className={styles.agencyDot} aria-hidden="true" />
            <span className={styles.agencyLabel}>{preview ? "Agency · preview" : `Agency · ${data?.agencyRole}`}</span>
          </Link>
        )}
        {data && !preview && data.email && <AccountMenu email={data.email} />}
      </div>
    </header>
  );
}

function AccountMenu({ email }: { email: string | null }) {
  const initial = (email ?? "?").trim().charAt(0) || "?";
  return (
    <details className={styles.menu}>
      <summary className={styles.avatar} aria-label="Your account">
        {initial}
      </summary>
      <div className={`${styles.menuPanel} ${styles.menuPanelEnd}`} role="menu">
        {email && <p className={styles.menuEmail}>{email}</p>}
        <Link href={`/portal/account`} className={styles.menuItem} role="menuitem">
          Your account
        </Link>
        <div className={styles.menuRule} />
        <form action={signOut}>
          <button type="submit" className={styles.menuItem} role="menuitem">
            Sign out
          </button>
        </form>
      </div>
    </details>
  );
}

export function TopBarSkeleton() {
  return (
    <header className={styles.top} aria-busy="true">
      <Link href="/portal" className={styles.logo} aria-label="Your brands">
        <Logo className="h-6 w-auto" eager />
      </Link>
      <span className={styles.switch} style={{ width: "11rem", opacity: 0.55 }} aria-hidden="true" />
      <div className={styles.topEnd}>
        <span className={styles.avatar} style={{ opacity: 0.55 }} aria-hidden="true" />
      </div>
    </header>
  );
}
