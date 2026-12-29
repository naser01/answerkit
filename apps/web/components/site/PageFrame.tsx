import Link from "next/link";
import type { ReactNode } from "react";

/* The frame of the site's inner pages (pricing, the kit, the legal pages):
   room under the floating nav, the page's heading, and the porcelain sheet
   the footer slides out from under (as on the home page). */

export function PageFrame({ children }: { children: ReactNode }) {
  return <main className="relative z-[1] bg-porcelain pb-24 pt-32 sm:pb-32 sm:pt-40">{children}</main>;
}

export function PageHeader({ label, title, intro, children }: { label: string; title: string; intro?: ReactNode; children?: ReactNode }) {
  return (
    <header className="mx-auto max-w-[1320px] px-5 sm:px-8">
      <p className="font-mono text-[12px] uppercase tracking-[0.14em] text-ink-muted">{label}</p>
      <h1 className="mt-4 max-w-[16ch] text-[44px] font-semibold leading-[1.02] tracking-[-0.045em] text-obsidian sm:text-[64px] lg:text-[76px]">{title}</h1>
      {intro && <p className="mt-6 max-w-[62ch] text-[18px] leading-relaxed text-ink-soft sm:text-[20px]">{intro}</p>}
      {children}
    </header>
  );
}

export function SectionHeader({ id, label, title, intro }: { id: string; label: string; title: string; intro?: ReactNode }) {
  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between lg:gap-12">
      <div>
        <p className="font-mono text-[12px] uppercase tracking-[0.14em] text-ink-muted">{label}</p>
        <h2 id={id} className="mt-3 text-[32px] font-semibold leading-[1.05] tracking-[-0.035em] text-obsidian sm:text-[44px]">
          {title}
        </h2>
      </div>
      {intro && <p className="max-w-[52ch] text-[17px] leading-relaxed text-ink-soft">{intro}</p>}
    </div>
  );
}

export function CheckIcon({ className = "size-3" }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
      <path d="M5 10.5l3.2 3.2L15 6.8" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** A list with lime check marks. */
export function Ticks({ items, tone = "light" }: { items: readonly ReactNode[]; tone?: "light" | "dark" }) {
  return (
    <ul className="grid gap-3">
      {items.map((item, index) => (
        <li key={index} className={`flex gap-3 text-[16px] leading-snug ${tone === "dark" ? "text-porcelain/85" : "text-ink-soft"}`}>
          <span className="mt-[3px] grid size-[18px] shrink-0 place-items-center rounded-full bg-signal text-obsidian">
            <CheckIcon />
          </span>
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

/** An arrow pointing up and right: a link that opens another site. */
export function ArrowOutIcon({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
      <path d="M6 14L14 6M7.5 6H14v6.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * The lime button, for dark panels. A "/#..." link is a plain anchor (the
 * home page scrolls to it); a link to another site opens in a new tab.
 */
export function SignalButton({ href, children }: { href: string; children: ReactNode }) {
  const className = "group inline-flex h-14 shrink-0 items-center gap-3 rounded-full bg-signal px-6 text-[16px] font-medium text-obsidian transition-colors hover:bg-signal-hover";
  if (/^https?:\/\//.test(href)) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
        {children}
        <ArrowOutIcon className="size-4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
        <span className="sr-only">(opens in a new tab)</span>
      </a>
    );
  }
  return href.includes("#") ? (
    <a href={href} className={className}>
      {children}
    </a>
  ) : (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}
