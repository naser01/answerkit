import { COLORS } from "@answerkit/core";

/**
 * Terminal output in the Growth Avenue style: restrained, with signal lime
 * only as a highlighter mark on the one line that matters. Everything else
 * is plain, bold or dim, so it reads the same on light and dark terminals.
 */
export type Style = {
  /** The lime highlighter mark, with obsidian ink so it reads on any background. */
  highlight(text: string): string;
  bold(text: string): string;
  dim(text: string): string;
};

export type ColourSupport = "none" | "256" | "truecolor";

export function colourSupport(stream: { isTTY?: boolean }, env: NodeJS.ProcessEnv): ColourSupport {
  if (env.NO_COLOR || env.TERM === "dumb" || !stream.isTTY) return "none";
  const truecolor = /^(truecolor|24bit)$/i.test(env.COLORTERM ?? "") || Boolean(env.WT_SESSION);
  return truecolor ? "truecolor" : "256";
}

const rgb = (hex: string) => [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16)).join(";");

export function makeStyle(support: ColourSupport): Style {
  if (support === "none") return { highlight: (text) => text, bold: (text) => text, dim: (text) => text };
  // 256-colour fallback: 191 is the nearest lime (#d7ff5f), 232 the nearest obsidian.
  const mark =
    support === "truecolor" ? `\u001b[48;2;${rgb(COLORS.signal)}m\u001b[38;2;${rgb(COLORS.obsidian)}m` : "\u001b[48;5;191m\u001b[38;5;232m";
  return {
    highlight: (text) => `${mark} ${text} \u001b[0m`,
    bold: (text) => `\u001b[1m${text}\u001b[22m`,
    dim: (text) => `\u001b[2m${text}\u001b[22m`,
  };
}
