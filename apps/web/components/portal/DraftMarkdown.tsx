import type { ReactNode } from "react";
import styles from "./DraftMarkdown.module.css";

/* A draft's Markdown, as the reader will see it: headings, paragraphs,
   lists (bullets, numbers, tasks), tables, quotes, code, links, bold and
   italics. It builds React elements, never raw HTML, so nothing in a
   draft (or a workspace brought in from elsewhere) can inject markup or
   scripts. Images aren't loaded (they'd call out to another site); their
   description shows instead. "[to confirm]" and "[unknown]" are marked
   so the owner sees what they must settle. */

const INLINE =
  /(`[^`\n]+`)|(\[(?:to confirm|unknown)\])|(!\[[^\]]*\]\([^)\s]*(?:\s+"[^"]*")?\))|(\[[^\]\n]+\]\([^)\s]+(?:\s+"[^"]*")?\))|(<https?:\/\/[^>\s]+>)|(https?:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?'"])|(\*\*[^*\n]+\*\*|__[^_\n]+__)|(\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)/gi;

const safeUrl = (url: string) => (/^https?:\/\//i.test(url) ? url : null);

function link(url: string, children: ReactNode, key: string) {
  const href = safeUrl(url);
  if (!href) return <span key={key}>{children}</span>;
  return (
    <a key={key} href={href} target="_blank" rel="noreferrer noopener nofollow">
      {children}
    </a>
  );
}

export function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const token = match[0];
    const id = `${key}-${n++}`;
    if (match[1]) out.push(<code key={id}>{token.slice(1, -1)}</code>);
    else if (match[2]) out.push(<mark key={id} className={styles.confirm}>{token}</mark>);
    else if (match[3]) {
      const alt = token.match(/^!\[([^\]]*)\]/)?.[1] ?? "";
      out.push(<span key={id} className={styles.imageNote}>[Image{alt ? `: ${alt}` : ""}]</span>);
    } else if (match[4]) {
      const parts = token.match(/^\[([^\]]+)\]\(([^)\s]+)/)!;
      out.push(link(parts[2], inline(parts[1], id), id));
    } else if (match[5]) out.push(link(token.slice(1, -1), token.slice(1, -1).replace(/^https?:\/\/(www\.)?/i, ""), id));
    else if (match[6]) out.push(link(token, token.replace(/^https?:\/\/(www\.)?/i, ""), id));
    else if (match[7]) out.push(<strong key={id}>{inline(token.slice(2, -2), id)}</strong>);
    else if (match[8]) out.push(<em key={id}>{inline(token.slice(1, -1), id)}</em>);
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, "|"));
const isRule = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

export default function DraftMarkdown({ source }: { source: string }) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  const key = () => `b${blocks.length}`;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    // Fenced code
    const fence = line.match(/^\s*(```|~~~)/);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      blocks.push(
        <pre key={key()}>
          <code>{body.join("\n")}</code>
        </pre>,
      );
      continue;
    }
    // Headings: the draft's # is the page's title, shown a level down inside the portal page.
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      const level = Math.min(6, heading[1].length + 1);
      const id = key();
      const content = inline(heading[2], id);
      blocks.push(
        level === 2 ? <h2 key={id}>{content}</h2> : level === 3 ? <h3 key={id}>{content}</h3> : level === 4 ? <h4 key={id}>{content}</h4> : <h5 key={id}>{content}</h5>,
      );
      i++;
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push(<hr key={key()} />);
      i++;
      continue;
    }
    // Tables: a header row, then a rule.
    if (line.includes("|") && i + 1 < lines.length && isRule(lines[i + 1])) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]));
      const id = key();
      blocks.push(
        <div key={id} className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                {head.map((cell, index) => (
                  <th key={index}>{inline(cell, `${id}-h${index}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>
                  {head.map((_, c) => (
                    <td key={c}>{inline(row[c] ?? "", `${id}-${r}-${c}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    // Quotes
    if (/^\s{0,3}>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) body.push(lines[i++].replace(/^\s{0,3}>\s?/, ""));
      const id = key();
      blocks.push(<blockquote key={id}>{inline(body.join(" "), id)}</blockquote>);
      continue;
    }
    // Lists
    const bullet = /^\s{0,3}[-*+]\s+/;
    const numbered = /^\s{0,3}\d{1,3}[.)]\s+/;
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line);
      const pattern = ordered ? numbered : bullet;
      const items: string[] = [];
      while (i < lines.length && lines[i].trim()) {
        if (pattern.test(lines[i])) items.push(lines[i].replace(pattern, ""));
        else if (/^\s+\S/.test(lines[i]) && items.length) items[items.length - 1] += ` ${lines[i].trim()}`;
        else break;
        i++;
      }
      const id = key();
      const rendered = items.map((item, index) => {
        const task = item.match(/^\[( |x|X)\]\s+(.*)$/);
        return (
          <li key={index}>
            {task ? (
              <>
                <span aria-hidden="true">{task[1] === " " ? "☐ " : "☑ "}</span>
                {inline(task[2], `${id}-${index}`)}
              </>
            ) : (
              inline(item, `${id}-${index}`)
            )}
          </li>
        );
      });
      blocks.push(ordered ? <ol key={id}>{rendered}</ol> : <ul key={id}>{rendered}</ul>);
      continue;
    }
    // A paragraph: until a blank line or the start of another block.
    const body: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s{0,3}(#{1,6}\s|```|~~~|>|[-*+]\s|\d{1,3}[.)]\s)/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isRule(lines[i + 1]))
    ) {
      body.push(lines[i++]);
    }
    if (!body.length) {
      // A line no rule above took (shouldn't happen): show it as text.
      body.push(lines[i++]);
    }
    const id = key();
    blocks.push(<p key={id}>{inline(body.join(" "), id)}</p>);
  }
  return <div className={styles.draft}>{blocks}</div>;
}
