import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * PNG copies of the SVG images the kit draws, made at the moment a piece
 * is sent (a WordPress media item, a Webflow asset, a file in the site's
 * repository, a picture in a Word document) and never kept in the
 * workspace: the workspace holds only the SVGs, so bundles and backups
 * stay small.
 *
 * Drawn by resvg compiled to WebAssembly (@resvg/resvg-wasm, MPL-2.0),
 * with the Geist font shipped in this package (assets/fonts, SIL Open Font
 * License 1.1). No system font is ever loaded and there's no native
 * binary, so one SVG gives the same PNG, byte for byte, on every computer.
 * Text in a script Geist doesn't draw (Greek, Arabic, Hebrew, Chinese,
 * Japanese, Korean, Devanagari and others) isn't drawn as gaps: the image
 * is refused with the characters it lacks, and the piece goes without it.
 */

export class ImageRenderError extends Error {}

export type PngCopy = { png: Buffer; width: number; height: number; md5: string; sha256: string };

const FONT_FILES = ["Geist-Regular.ttf", "Geist-Bold.ttf"];
/** The same from src/images/ and dist/images/: the fonts are two folders up, in assets/fonts. */
export const fontPath = (name: string) => fileURLToPath(new URL(`../../assets/fonts/${name}`, import.meta.url));

/** The characters a TrueType or OpenType font draws, from its cmap table (formats 4 and 12). */
export function fontCharacters(font: Uint8Array): Set<number> {
  const data = Buffer.from(font.buffer, font.byteOffset, font.byteLength);
  const found = new Set<number>();
  const tables = data.readUInt16BE(4);
  let cmap = -1;
  for (let index = 0; index < tables; index++) {
    const at = 12 + index * 16;
    if (data.toString("latin1", at, at + 4) === "cmap") cmap = data.readUInt32BE(at + 8);
  }
  if (cmap < 0) return found;
  const subtables = data.readUInt16BE(cmap + 2);
  for (let index = 0; index < subtables; index++) {
    const at = cmap + data.readUInt32BE(cmap + 8 + index * 8);
    const format = data.readUInt16BE(at);
    if (format === 4) {
      const segments = data.readUInt16BE(at + 6) / 2;
      for (let segment = 0; segment < segments; segment++) {
        const end = data.readUInt16BE(at + 14 + segment * 2);
        const start = data.readUInt16BE(at + 16 + segments * 2 + segment * 2);
        for (let code = start; code <= end && code !== 0xffff; code++) found.add(code);
      }
    } else if (format === 12) {
      const groups = data.readUInt32BE(at + 12);
      for (let group = 0; group < groups; group++) {
        const start = data.readUInt32BE(at + 16 + group * 12);
        const end = data.readUInt32BE(at + 20 + group * 12);
        for (let code = start; code <= end && code - start < 0x10000; code++) found.add(code);
      }
    }
  }
  return found;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** The characters in an SVG's text that none of the fonts draws. */
export function missingCharacters(svg: string, covered: Set<number>) {
  const missing = new Set<string>();
  for (const match of svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)) {
    const text = match[1].replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (entity, name: string) =>
      name.startsWith("#x") ? String.fromCodePoint(Number.parseInt(name.slice(2), 16)) : name.startsWith("#") ? String.fromCodePoint(Number(name.slice(1))) : (ENTITIES[name] ?? entity),
    );
    for (const char of text) if (!/\s/.test(char) && !covered.has(char.codePointAt(0)!)) missing.add(char);
  }
  return [...missing];
}

type Renderer = { Resvg: (typeof import("@resvg/resvg-wasm"))["Resvg"]; fonts: Uint8Array[]; covered: Set<number> };
let loading: Promise<Renderer> | null = null;

/** Loads the WebAssembly renderer and the fonts once, on first use: commands that send no image never load them. */
function renderer() {
  loading ??= (async () => {
    const resvg = await import("@resvg/resvg-wasm");
    const wasm = createRequire(import.meta.url).resolve("@resvg/resvg-wasm/index_bg.wasm");
    await resvg.initWasm(fs.readFileSync(wasm));
    const fonts = FONT_FILES.map((name) => new Uint8Array(fs.readFileSync(fontPath(name))));
    const covered = new Set<number>();
    for (const font of fonts) for (const code of fontCharacters(font)) covered.add(code);
    return { Resvg: resvg.Resvg, fonts, covered };
  })().catch((error: unknown) => {
    loading = null;
    throw new ImageRenderError(`the image renderer couldn't load (${(error as Error).message})`);
  });
  return loading;
}

/** A PNG of an SVG, at the SVG's own size, drawn with the bundled font only. */
export async function svgToPng(svg: string): Promise<PngCopy> {
  const { Resvg, fonts, covered } = await renderer();
  const missing = missingCharacters(svg, covered);
  if (missing.length) {
    throw new ImageRenderError(`its text has characters the bundled font (Geist) doesn't draw: ${missing.slice(0, 8).join(" ")}${missing.length > 8 ? " …" : ""}`);
  }
  const resvg = new Resvg(svg, { font: { fontBuffers: fonts, defaultFontFamily: "Geist", sansSerifFamily: "Geist" }, fitTo: { mode: "original" } });
  try {
    const image = resvg.render();
    try {
      const png = Buffer.from(image.asPng());
      return { png, width: image.width, height: image.height, md5: createHash("md5").update(png).digest("hex"), sha256: createHash("sha256").update(png).digest("hex") };
    } finally {
      image.free();
    }
  } catch (error) {
    throw new ImageRenderError(`the image couldn't be drawn (${(error as Error).message})`);
  } finally {
    resvg.free();
  }
}

/** For doctor: whether PNG copies can be made here (a tiny image with text, drawn and checked). */
export async function rendererWorks(): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const copy = await svgToPng('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" fill="#1a56db"/><text x="8" y="27" font-size="20" font-weight="700" fill="#fff">Answerkit</text></svg>');
    return copy.width === 120 && copy.height === 40 && copy.png.subarray(1, 4).toString() === "PNG" ? { ok: true } : { ok: false, reason: "it drew an image of the wrong size" };
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }
}
