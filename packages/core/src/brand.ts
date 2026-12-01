import { fileURLToPath } from "node:url";

/**
 * The Growth Avenue look, the same as on the Growth Avenue site, for every
 * surface the kit draws: the HTML report, docs images and terminal output.
 * Light-first: porcelain is the canvas and obsidian the ink; signal lime is
 * a fill (the highlighter mark, the one thing that glows, and "you");
 * electric blue and cobalt are links and charts.
 *
 * Drafts and briefs the kit writes use the user's own brand and voice,
 * never these.
 *
 * The code is MIT-licensed; the Growth Avenue name and wordmark are not.
 */
export const BRAND = {
  product: "Answerkit",
  maker: "Growth Avenue",
  credit: "Answerkit by Growth Avenue",
} as const;

export const COLORS = {
  obsidian: "#0a0a0b",
  graphite: "#252527",
  porcelain: "#f4f3ef",
  paper: "#fbfaf7",
  stone: "#e6e4dd",
  mist: "#a5a5a8",
  signal: "#c8ff3d",
  signalHover: "#d5ff68",
  electric: "#5b7cff",
  /** Text colours on porcelain, all at or above WCAG AA. */
  inkSoft: "#4f4f54",
  inkMuted: "#6b6b70",
  cobalt: "#3653d4",
} as const;

/** Geist when it's available, system fonts otherwise (reports must work offline). */
export const FONTS = {
  sans: `"Geist", "Helvetica Neue", Arial, sans-serif`,
  mono: `"Geist Mono", ui-monospace, "SFMono-Regular", Consolas, monospace`,
} as const;

export const EASING = {
  outExpo: "cubic-bezier(0.16, 1, 0.3, 1)",
  standard: "cubic-bezier(0.22, 1, 0.36, 1)",
} as const;

const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/**
 * The tokens as CSS custom properties, with the same names as on the site
 * (`--color-signal`, `--font-sans`, ...), for inlining into a
 * self-contained HTML page.
 */
export function tokensCss(): string {
  const lines = [
    ...Object.entries(COLORS).map(([name, value]) => `  --color-${kebab(name)}: ${value};`),
    `  --font-sans: ${FONTS.sans};`,
    `  --font-mono: ${FONTS.mono};`,
    `  --ease-out-expo: ${EASING.outExpo};`,
    `  --ease-standard: ${EASING.standard};`,
  ];
  return `:root {\n${lines.join("\n")}\n}\n`;
}

/** The Growth Avenue wordmark, shipped with this package (520 × 114 PNG). */
export const WORDMARK = {
  /** Obsidian ink, for light backgrounds. */
  onLight: fileURLToPath(new URL("../assets/wordmark-dark.png", import.meta.url)),
  /** Porcelain ink, for dark backgrounds. */
  onDark: fileURLToPath(new URL("../assets/wordmark-light.png", import.meta.url)),
} as const;
