/**
 * Line diffs, and patches in the unified format `git apply` reads. Lines
 * keep their own endings (a "\r" stays on the line), and a file without a
 * final newline is marked the way git marks it, so a patch made here
 * applies to the original file byte for byte.
 */

type Op = { kind: "same" | "del" | "add"; line: string; a: number; b: number };

function splitLines(text: string) {
  if (!text) return { lines: [] as string[], finalNewline: true };
  const finalNewline = text.endsWith("\n");
  const lines = (finalNewline ? text.slice(0, -1) : text).split("\n");
  return { lines, finalNewline };
}

/** The edit script between two lists of lines (longest common subsequence). */
export function diffLines(a: string[], b: string[]): Op[] {
  // Trim the common start and end, then compare the middle.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const ops: Op[] = [];
  for (let index = 0; index < start; index++) ops.push({ kind: "same", line: a[index], a: index, b: index });

  const n = midA.length;
  const m = midB.length;
  if (n * m > 25_000_000) {
    // Too large to compare line by line: replace the middle as a block.
    midA.forEach((line, index) => ops.push({ kind: "del", line, a: start + index, b: start }));
    midB.forEach((line, index) => ops.push({ kind: "add", line, a: start + n, b: start + index }));
  } else {
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i * width + j] = midA[i] === midB[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        ops.push({ kind: "same", line: midA[i], a: start + i, b: start + j });
        i++;
        j++;
      } else if (i < n && (j === m || table[(i + 1) * width + j] >= table[i * width + j + 1])) {
        // Removals before additions, as git shows them.
        ops.push({ kind: "del", line: midA[i], a: start + i, b: start + j });
        i++;
      } else {
        ops.push({ kind: "add", line: midB[j], a: start + i, b: start + j });
        j++;
      }
    }
  }
  for (let index = 0; index < a.length - endA; index++) ops.push({ kind: "same", line: a[endA + index], a: endA + index, b: endB + index });
  return ops;
}

export type DiffStats = { added: number; removed: number };

/**
 * A unified diff of two texts. With `path`, it carries git's headers
 * (diff --git a/path b/path), so `git apply` can use it from the
 * repository's root. Empty when the texts are the same.
 */
export function unifiedDiff(before: string, after: string, options: { path?: string; from?: string; to?: string; context?: number } = {}): { patch: string; stats: DiffStats } {
  const context = options.context ?? 3;
  const old = splitLines(before);
  const now = splitLines(after);
  // The last line differs when only its final newline changed.
  const a = old.lines.map((line, index) => (index === old.lines.length - 1 && !old.finalNewline ? `${line}\u0000` : line));
  const b = now.lines.map((line, index) => (index === now.lines.length - 1 && !now.finalNewline ? `${line}\u0000` : line));
  const ops = diffLines(a, b);
  const stats = { added: ops.filter((op) => op.kind === "add").length, removed: ops.filter((op) => op.kind === "del").length };
  if (!stats.added && !stats.removed) return { patch: "", stats };

  const out: string[] = [];
  if (options.path) out.push(`diff --git a/${options.path} b/${options.path}`, `--- a/${options.path}`, `+++ b/${options.path}`);
  else out.push(`--- ${options.from ?? "before"}`, `+++ ${options.to ?? "after"}`);

  const changes = ops.map((op, index) => (op.kind === "same" ? -1 : index)).filter((index) => index >= 0);
  let cursor = 0;
  while (cursor < changes.length) {
    const first = Math.max(0, changes[cursor] - context);
    let last = Math.min(ops.length - 1, changes[cursor] + context);
    while (cursor + 1 < changes.length && changes[cursor + 1] - context <= last + 1) {
      cursor++;
      last = Math.min(ops.length - 1, changes[cursor] + context);
    }
    cursor++;
    const hunk = ops.slice(first, last + 1);
    const oldLines = hunk.filter((op) => op.kind !== "add");
    const newLines = hunk.filter((op) => op.kind !== "del");
    const oldStart = oldLines.length ? oldLines[0].a + 1 : (hunk[0]?.a ?? 0);
    const newStart = newLines.length ? newLines[0].b + 1 : (hunk[0]?.b ?? 0);
    out.push(`@@ -${oldStart},${oldLines.length} +${newStart},${newLines.length} @@`);
    for (const op of hunk) {
      const marker = op.kind === "same" ? " " : op.kind === "del" ? "-" : "+";
      const noNewline = op.line.endsWith("\u0000");
      out.push(`${marker}${noNewline ? op.line.slice(0, -1) : op.line}`);
      if (noNewline) out.push("\\ No newline at end of file");
    }
  }
  return { patch: `${out.join("\n")}\n`, stats };
}
