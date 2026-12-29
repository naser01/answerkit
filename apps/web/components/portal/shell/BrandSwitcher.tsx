"use client";

import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { Chevron } from "./icons";
import styles from "./Shell.module.css";

export type SwitcherBrand = { slug: string; name: string; kind: "agency" | "client" | "prospect" };

const KIND: Record<SwitcherBrand["kind"], string> = { client: "Client", agency: "Agency", prospect: "Free check" };

/**
 * The brand being looked at, and the others the person can read. The
 * frame stays put while the pages change, so the menu closes itself
 * whenever the address changes.
 */
export default function BrandSwitcher({ brands, base, allBrands }: { brands: SwitcherBrand[]; base: string; allBrands: boolean }) {
  const params = useParams<{ slug?: string | string[] }>();
  const pathname = usePathname();
  const slug = typeof params?.slug === "string" ? params.slug : Array.isArray(params?.slug) ? params.slug[0] : undefined;
  const current = brands.find((brand) => brand.slug === slug);
  const menu = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (menu.current) menu.current.open = false;
  }, [pathname]);

  useEffect(() => {
    const close = (event: MouseEvent | KeyboardEvent) => {
      const element = menu.current;
      if (!element?.open) return;
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !element.contains(event.target as Node)) element.open = false;
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", close);
    };
  }, []);

  if (brands.length <= 1 && !allBrands) return current ? <span className={styles.switchStatic}>{current.name}</span> : null;

  return (
    <details className={styles.menu} ref={menu}>
      <summary className={styles.switch} aria-label="Switch brand">
        <span className={styles.switchName}>{current?.name ?? "All brands"}</span>
        <Chevron className={styles.chevron} />
      </summary>
      <div className={styles.menuPanel} role="menu">
        {allBrands && (
          <Link href={base} className={styles.menuItem} role="menuitem" aria-current={!current ? "page" : undefined}>
            All brands
          </Link>
        )}
        {brands.map((brand) => (
          <Link key={brand.slug} href={`${base}/${brand.slug}`} className={styles.menuItem} role="menuitem" aria-current={brand.slug === slug ? "page" : undefined}>
            <span className={styles.switchName}>{brand.name}</span>
            <span className={styles.menuKind}>{KIND[brand.kind]}</span>
          </Link>
        ))}
      </div>
    </details>
  );
}
