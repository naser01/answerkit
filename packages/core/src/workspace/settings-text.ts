import { parseSettings } from "./formats.ts";

/* ---------------------------------------------------------------
   One setting in answerkit.yaml changed on its own: only its line (and a
   list written under it) changes; the rest of the owner's file, comments
   and spacing included, stays as it is. Used by `answerkit schedule
   --track` and `answerkit plan --pace`, and by anything else that changes
   a setting for the owner, such as a hosted service's screens.
   --------------------------------------------------------------- */

export class SettingsTextError extends Error {}

const written = (value: string | number | string[]) => (Array.isArray(value) ? `[${value.join(", ")}]` : String(value));

/**
 * `section: key: value` in the settings text. The section is a block
 * (`schedule:` with indented lines under it); one that's missing is added
 * at the end. Throws SettingsTextError when the change can't be made on
 * its own, or would bring a problem the file didn't have.
 */
export function setSettingText(text: string, section: string, key: string, value: string | number | string[]) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const line = written(value);
  const sectionAt = new RegExp(`^${section}:\\s*(#.*)?$`);
  const keyAt = new RegExp(`^\\s+${key}:`);
  const start = lines.findIndex((item) => sectionAt.test(item));
  let out: string[];
  if (start < 0) {
    if (new RegExp(`^${section}:`, "m").test(text)) throw new SettingsTextError(`${section}: in answerkit.yaml isn't written as a block; set ${key}: there by hand.`);
    out = [...lines];
    while (out.length && out[out.length - 1] === "") out.pop();
    out.push("", `${section}:`, `  ${key}: ${line}`, "");
  } else {
    let end = start + 1;
    while (end < lines.length && (lines[end].trim() === "" || /^\s/.test(lines[end]))) end++;
    const at = lines.slice(start + 1, end).findIndex((item) => keyAt.test(item));
    if (at < 0) {
      const indent = lines.slice(start + 1, end).find((item) => /^\s+[^\s#]/.test(item))?.match(/^\s+/)?.[0] ?? "  ";
      out = [...lines.slice(0, start + 1), `${indent}${key}: ${line}`, ...lines.slice(start + 1)];
    } else {
      const i = start + 1 + at;
      const [, indent, rest] = lines[i].match(new RegExp(`^(\\s+)${key}:\\s*(.*)$`))!;
      const hash = rest.search(/(^|\s)#/);
      const old = (hash < 0 ? rest : rest.slice(0, hash)).trim();
      const comment = hash < 0 ? "" : rest.slice(hash).trim();
      let next = `${indent}${key}: ${line}`;
      if (comment) {
        const column = lines[i].length - comment.length;
        next = next.length < column ? next.padEnd(column) + comment : `${next} ${comment}`;
      }
      // A list written under an empty value goes with it.
      let drop = 0;
      if (!old) {
        while (i + 1 + drop < end) {
          const item = lines[i + 1 + drop].match(/^(\s*)-(\s|$)/);
          if (!item || item[1].length < indent.length) break;
          drop++;
        }
      }
      out = [...lines.slice(0, i), next, ...lines.slice(i + 1 + drop)];
    }
  }
  const result = out.join(eol);
  // Only a problem the change itself brings: one already in the file is the owner's to fix.
  const already = new Set(parseSettings(text).issues.filter((issue) => issue.level === "problem").map((issue) => issue.message));
  const problem = parseSettings(result).issues.find((issue) => issue.level === "problem" && !already.has(issue.message));
  if (problem) throw new SettingsTextError(`answerkit.yaml would have a problem: ${problem.message}`);
  return result;
}
