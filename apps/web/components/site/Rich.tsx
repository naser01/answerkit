import Link from "next/link";
import { Fragment, type ReactNode } from "react";

/* Copy with a little markup, for pages written in content/: [text](href)
   is a link, **text** is bold, and {name} is replaced from `values`. Plain
   text otherwise; nothing in it is ever read as HTML. */

const TOKEN = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|\{(\w+)\}/g;

const linkClass = "font-medium text-obsidian underline decoration-obsidian/25 underline-offset-[3px] transition-colors hover:decoration-obsidian";

export function RichLink({ href, children }: { href: string; children: ReactNode }) {
  return href.startsWith("/") && !href.startsWith("//") ? (
    <Link href={href} className={linkClass}>
      {children}
    </Link>
  ) : (
    <a href={href} className={linkClass}>
      {children}
    </a>
  );
}

export default function Rich({ text, values = {} }: { text: string; values?: Record<string, ReactNode> }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const [whole, label, href, bold, name] = match;
    if (label) parts.push(<RichLink href={href}>{label}</RichLink>);
    else if (bold) parts.push(<strong className="font-semibold text-obsidian">{bold}</strong>);
    else parts.push(name in values ? values[name] : whole);
    last = match.index + whole.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>{part}</Fragment>
      ))}
    </>
  );
}
