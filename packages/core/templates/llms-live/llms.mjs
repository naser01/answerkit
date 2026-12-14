// Answerkit: this site's llms.txt, llms-full.txt and a Markdown copy of
// each post, made when the site is built from the site's own posts and
// from answerkit/llms.json (the part only Answerkit knows: the summary,
// the facts, the key pages and the doors for agents).
//
// Written by Answerkit (https://github.com/naser01/answerkit), which
// updates this file and answerkit/llms.json. Lines of your own belong in
// llms/notes.md in the Answerkit workspace.
//
// answerkit-llms version 1

import fs from "node:fs";
import path from "node:path";

export const VERSION = 1;

const KIT_FILE = "answerkit/llms.json";
const FULL_FILE = "answerkit/llms-full.md";
const NOTE_LENGTH = 200;
const MAX_FULL = 400_000;
// The files are read when the site is built, never when it runs: the "turbopackIgnore" comments keep
// Next.js from packing the whole project into the server for these reads.

function readKit(root) {
  try {
    const kit = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ path.join(root, KIT_FILE), "utf8"));
    if (kit && typeof kit === "object") return kit;
  } catch {
    // No file yet, or not readable: a file from the posts alone.
  }
  return { name: "This site", site: "", summary: "", details: [], sections: [], collections: [] };
}

const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const linkName = (text) => oneLine(text).replace(/\[/g, "(").replace(/\]/g, ")");

function clip(text, max) {
  const clean = oneLine(text);
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const sentence = cut.match(/^(.*[.!?])\s/);
  if (sentence && sentence[1].length >= max * 0.5) return sentence[1];
  return `${cut.replace(/\s+\S*$/, "").replace(/[,;:\s]+$/, "")}…`;
}

/* ---------- The posts' headers: top-level "key: value" lines ---------- */

function scalar(raw) {
  const value = raw.trim();
  if (!value || /^[|>]/.test(value)) return "";
  if (value.startsWith('"')) {
    const quoted = value.match(/^"((?:[^"\\]|\\.)*)"/);
    if (!quoted) return value;
    try {
      return JSON.parse(`"${quoted[1]}"`);
    } catch {
      return quoted[1];
    }
  }
  if (value.startsWith("'")) {
    const quoted = value.match(/^'((?:[^']|'')*)'/);
    return quoted ? quoted[1].replace(/''/g, "'") : value;
  }
  const plain = value.replace(/\s+#.*$/, "");
  if (/^(true|yes|on)$/i.test(plain)) return true;
  if (/^(false|no|off)$/i.test(plain)) return false;
  return plain;
}

function frontmatter(text) {
  const match = text.match(/^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) return { data: {}, body: text };
  const data = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = line.match(/^([A-Za-z_][\w-]*)\s*:(?:\s+(.*))?$/);
    if (pair) data[pair[1]] = scalar(pair[2] ?? "");
  }
  return { data, body: text.slice(match[0].length) };
}

const text = (value) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");

/** The body as Markdown: an MDX file's import and export lines left out, and a first heading that repeats the title. */
function cleanBody(body, title) {
  let fence = false;
  const lines = [];
  for (const line of body.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (!fence && /^(import|export)\s/.test(line)) continue;
    lines.push(line);
  }
  let out = lines.join("\n").trim();
  const first = out.match(/^#\s+(.*)\n*/);
  if (first && oneLine(first[1]).toLowerCase() === oneLine(title).toLowerCase()) out = out.slice(first[0].length).trim();
  return out;
}

function slugOf(name, collection) {
  let slug = collection.jekyll ? name.replace(/^\d{4}-\d{1,2}-\d{1,2}-/, "") : name;
  if (collection.slugify) slug = slug.toLowerCase().replace(/\s+/g, "-").replace(/[^\p{L}\p{N}_/-]/gu, "");
  return slug;
}

/** The site's posts, newest first: one entry per Markdown file in each collection's folder, drafts left out. */
function posts(root, kit) {
  const site = String(kit.site ?? "").replace(/\/+$/, "");
  const out = [];
  (kit.collections ?? []).forEach((collection, index) => {
    const dir = path.join(root, collection.dir);
    let entries = [];
    try {
      entries = fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true });
    } catch {
      return;
    }
    const keys = collection.keys ?? {};
    for (const entry of entries) {
      let file = null;
      let name = null;
      if (entry.isFile() && /\.mdx?$/i.test(entry.name)) {
        file = path.join(dir, entry.name);
        name = entry.name.replace(/\.mdx?$/i, "");
      } else if (entry.isDirectory()) {
        const inner = ["index.md", "index.mdx"].find((candidate) => fs.existsSync(/* turbopackIgnore: true */ path.join(dir, entry.name, candidate)));
        if (inner) {
          file = path.join(dir, entry.name, inner);
          name = entry.name;
        }
      }
      if (!file || name.startsWith("_") || name === "index") continue;
      const { data, body } = frontmatter(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8"));
      if (data[keys.draft || "draft"] === true || data.published === false) continue;
      const title = text(data[keys.title || "title"]) || body.match(/^#\s+(.+)$/m)?.[1]?.trim() || name;
      const given = keys.slug ? text(data[keys.slug]) : "";
      const pathname = given.startsWith("/") ? given : collection.url.replace("{slug}", slugOf(given || name, collection));
      const dateValue = keys.date ? data[keys.date] : data.date;
      const date = dateValue ? new Date(String(dateValue)).getTime() : NaN;
      out.push({
        collection: index,
        title: oneLine(title),
        description: clip(text(data[keys.description || "description"]), NOTE_LENGTH),
        date: Number.isNaN(date) ? 0 : date,
        path: pathname,
        url: `${site}${pathname}`,
        body: cleanBody(body, title),
      });
    }
  });
  return out.sort((a, b) => b.date - a.date || a.title.localeCompare(b.title));
}

const trimPath = (value) => String(value ?? "").replace(/^[a-z]+:\/\/[^/]+/i, "").replace(/^\/+|\/+$/g, "").replace(/\.md$/i, "");

/** Whether an address is one of the collections' posts (theirs come from the files, not from the kit's list). */
function postMatcher(kit) {
  const patterns = (kit.collections ?? []).map((collection) => {
    const [before, after = ""] = collection.url.split("{slug}");
    const escape = (part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${escape(before.replace(/\/+$/, ""))}/[^/]+${escape(after.replace(/\/+$/, ""))}/?$`);
  });
  return (url) => {
    let pathname = url;
    try {
      pathname = new URL(url, "https://site.invalid").pathname;
    } catch {
      return false;
    }
    return patterns.some((pattern) => pattern.test(pathname));
  };
}

const linkLine = (link) => `- [${linkName(link.name)}](${link.url})${link.note ? `: ${oneLine(link.note)}` : ""}`;

/** llms.txt: the kit's title, summary, facts and sections, with each collection's posts in its section, newest first. */
export function llmsText(root = process.cwd()) {
  const kit = readKit(root);
  const items = posts(root, kit);
  const isPost = postMatcher(kit);
  const sections = (kit.sections ?? []).map((section) => ({ title: section.title, links: (section.links ?? []).filter((link) => !isPost(link.url)) }));
  const sectionFor = (title) => {
    let found = sections.find((section) => section.title === title);
    if (!found) {
      found = { title, links: [] };
      const optional = sections.findIndex((section) => section.title === "Optional");
      sections.splice(optional === -1 ? sections.length : optional, 0, found);
    }
    return found;
  };
  const overflow = [];
  (kit.collections ?? []).forEach((collection, index) => {
    const mine = items.filter((item) => item.collection === index).map((item) => ({ name: item.title, url: item.url, note: item.description }));
    if (!mine.length) return;
    const limit = collection.limit ?? 15;
    sectionFor(collection.section || "Articles").links.push(...mine.slice(0, limit));
    overflow.push(...mine.slice(limit));
  });
  if (overflow.length) sectionFor("Optional").links.push(...overflow);
  const optional = sections.find((section) => section.title === "Optional");
  if (optional) optional.links = optional.links.slice(0, kit.optionalLimit ?? 100);

  const lines = [`# ${oneLine(kit.name) || "This site"}`];
  if (kit.summary) lines.push("", `> ${oneLine(kit.summary)}`);
  if (kit.details?.length) lines.push("", ...kit.details);
  for (const section of sections) {
    if (!section.links.length) continue;
    lines.push("", `## ${section.title}`, "", ...section.links.map(linkLine));
  }
  return `${lines.join("\n")}\n`;
}

/** Headings moved under the post's own, at level 3 or below. */
function underPost(markdown) {
  const lines = markdown.split("\n");
  const levels = lines.filter((line) => /^#{1,6}\s/.test(line)).map((line) => line.match(/^#+/)[0].length);
  const shift = levels.length ? 3 - Math.min(...levels) : 0;
  return lines
    .map((line) => {
      const heading = line.match(/^(#{1,6})\s+(.*)$/);
      return heading ? `${"#".repeat(Math.min(6, Math.max(3, heading[1].length + shift)))} ${heading[2]}` : line;
    })
    .join("\n");
}

/** llms-full.txt: the key pages' text the kit keeps (answerkit/llms-full.md), then every post in full, newest first. */
export function llmsFull(root = process.cwd()) {
  const kit = readKit(root);
  const out = [`# ${oneLine(kit.name) || "This site"}`, ""];
  if (kit.summary) out.push(`> ${oneLine(kit.summary)}`, "");
  let pages = "";
  try {
    pages = fs.readFileSync(/* turbopackIgnore: true */ path.join(root, FULL_FILE), "utf8").trim();
  } catch {
    pages = "";
  }
  if (pages) out.push(pages, "");
  let chars = out.join("\n").length;
  for (const post of posts(root, kit)) {
    const block = [`## ${post.title}`, "", `Source: ${post.url}`, "", underPost(post.body), ""].join("\n");
    if (chars + block.length > MAX_FULL) break;
    out.push(block);
    chars += block.length + 1;
  }
  return `${out.join("\n").trim()}\n`;
}

/** Every post's address without its slashes ("blog/my-post"): where its Markdown copy is, with ".md" added. */
export function markdownPaths(root = process.cwd()) {
  return posts(root, readKit(root)).map((post) => trimPath(post.path)).filter(Boolean);
}

/** The Markdown copy of the post at this address ("blog/my-post", with or without ".md"), or null when there's none. */
export function markdownCopy(address, root = process.cwd()) {
  const wanted = trimPath(address);
  const post = posts(root, readKit(root)).find((item) => trimPath(item.path) === wanted);
  if (!post) return null;
  return `# ${post.title}\n\n${post.description ? `> ${post.description}\n\n` : ""}${post.body}\n`;
}
