import type { AuditFinding } from "../audit/checks.ts";
import type { CrawlResult } from "../audit/crawl.ts";
import type { AuditFetcher, HttpResult } from "../audit/http.ts";
import { parseDocument } from "yaml";
import { clip, oneLine, parseLlms } from "./format.ts";

/* ---------------------------------------------------------------
   The doors for agents: what an AI agent or a developer can use, found
   and checked. Looked for in four places: the crawl (API, developer,
   docs and MCP pages; links to an OpenAPI file, an MCP endpoint or a
   docs site), the well-known addresses (the A2A agent card, the AI
   catalog, the API catalog of RFC 9727, an agent-skills index, OpenAPI
   at its usual addresses), the site's repository when the kit has it
   (an MCP library, an OpenAPI file, a skills folder), and what the owner
   lists in profile.yaml. A door is listed only when it answers and is
   what it says. Conventions read again on 13 December 2026: A2A 1.0
   (/.well-known/agent-card.json), MCP server cards (SEP-2127, final;
   its schema still a draft, served at <endpoint>/server-card, listed
   in an AI catalog), the AI catalog 0.9 (/.well-known/ai-catalog.json),
   RFC 9727 (/.well-known/api-catalog), and the agent-skills index as
   sites serve it (/.well-known/agent-skills/index.json).
   --------------------------------------------------------------- */

export type DoorKind = "mcp" | "openapi" | "agent-card" | "api-catalog" | "ai-catalog" | "skills" | "docs-llms" | "api-docs";
export type DoorFound = "crawl" | "well-known" | "catalog" | "repository" | "owner";

export type Door = {
  kind: DoorKind;
  /** Where it answers: the endpoint for an MCP server, else the file or page. */
  url: string;
  name: string;
  /** What it is, in its own words (its description), or the owner's. */
  note: string;
  found: DoorFound[];
  status: number;
  answers: boolean;
  /** A page on the site, a catalog or the live llms.txt points to it (well-known files are found by their address). */
  linked: boolean;
  /** For an MCP server: its card's address. */
  card?: string;
  /** Why it doesn't count, when it doesn't answer or isn't what it says. */
  problem?: string;
};

/** A sign in the site's repository with no address on the site. */
export type RepositoryDoor = { kind: DoorKind; file: string; detail: string };

export type DeclaredDoor = { name: string; url: string; about: string };

export type AgentFiles = {
  /** The live /llms.txt and /llms-full.txt. */
  llms: { url: string; status: number; text: string | null };
  llmsFull: { url: string; status: number };
  doors: Door[];
  inRepository: RepositoryDoor[];
  requests: number;
};

export const DOOR_WORDS: Record<DoorKind, string> = {
  mcp: "MCP server",
  openapi: "OpenAPI file",
  "agent-card": "A2A agent card",
  "api-catalog": "API catalog",
  "ai-catalog": "AI catalog",
  skills: "agent skills index",
  "docs-llms": "docs index for LLMs",
  "api-docs": "API or developer documentation",
};

const WELL_KNOWN = {
  agentCard: "/.well-known/agent-card.json",
  agentCardOld: "/.well-known/agent.json",
  aiCatalog: "/.well-known/ai-catalog.json",
  apiCatalog: "/.well-known/api-catalog",
  skills: "/.well-known/agent-skills/index.json",
};
const OPENAPI_PATHS = ["/openapi.json", "/openapi.yaml", "/swagger.json", "/api/openapi.json", "/v3/api-docs"];
const OPENAPI_FILE = /(^|\/)(openapi|swagger)[^/]*\.(json|ya?ml)$/i;
const DOCS_HOST = /^(docs|developers?|dev|api|help)\./i;
const API_SEGMENT = /^(api|apis|developers?|docs?|documentation|reference|mcp|sdks?)$/i;
const MCP_WORDS = /\bMCP\b|model context protocol/i;
const API_WORDS = /\bAPI\b|\bSDKs?\b|\b[Dd]evelopers?\b|\bREST\b|\bGraphQL\b|\b[Ww]ebhooks?\b/;
const MCP_PACKAGES = ["@modelcontextprotocol/sdk", "mcp-handler", "@vercel/mcp-adapter", "fastmcp", "@mastra/mcp", "mcp-framework"];
const MAX_CRAWL_DOORS = 3;
const MAX_CATALOG_ENTRIES = 10;

type Bag = Record<string, unknown>;
const isBag = (value: unknown): value is Bag => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? oneLine(value) : "");

/** The JSON a well-known file holds, or null when it isn't one (a missing file, or a page that answers every address). */
function jsonOf(result: HttpResult | null): unknown {
  if (!result || result.status !== 200) return null;
  const body = result.body.trim();
  if (!/^[[{]/.test(body)) return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** An OpenAPI (or Swagger) description in JSON or YAML: its title and description, or null. */
export function openApiOf(result: HttpResult | null): { title: string; description: string; version: string } | null {
  if (!result || result.status !== 200) return null;
  const body = result.body.trim();
  let value: unknown = null;
  if (/^[{]/.test(body)) {
    try {
      value = JSON.parse(body);
    } catch {
      return null;
    }
  } else if (/^(openapi|swagger)\s*:/m.test(body.slice(0, 2000)) && !/^\s*</.test(body)) {
    const doc = parseDocument(body);
    if (doc.errors.length) return null;
    value = doc.toJS();
  }
  if (!isBag(value) || !(typeof value.openapi === "string" || typeof value.swagger === "string") || !isBag(value.info)) return null;
  return { title: text(value.info.title), description: text(value.info.description), version: text(value.openapi) || text(value.swagger) };
}

/** An A2A agent card (1.0: name, description, version, skills and an interface to reach it; earlier drafts: a url). */
export function agentCardOf(value: unknown): { name: string; description: string; url: string } | null {
  if (!isBag(value) || !text(value.name) || !text(value.description) || !Array.isArray(value.skills)) return null;
  const interfaces = Array.isArray(value.supportedInterfaces) ? value.supportedInterfaces.filter(isBag) : [];
  const url = text(interfaces.find((entry) => text(entry.url))?.url) || text(value.url);
  if (!url) return null;
  return { name: text(value.name), description: text(value.description), url };
}

/** An MCP server card (SEP-2127): a name, version, description and, for a remote server, its endpoints. */
export function serverCardOf(value: unknown): { name: string; title: string; description: string; remotes: { type: string; url: string }[] } | null {
  if (!isBag(value) || !text(value.name) || !text(value.description) || !text(value.version)) return null;
  const remotes = (Array.isArray(value.remotes) ? value.remotes : []).filter(isBag).map((remote) => ({ type: text(remote.type), url: text(remote.url) })).filter((remote) => /^https?:\/\//.test(remote.url));
  return { name: text(value.name), title: text(value.title), description: text(value.description), remotes };
}

const transportWords = (type: string) => (type === "streamable-http" ? "streamable HTTP" : type === "sse" ? "server-sent events" : type);

export type FindOptions = {
  fetch: AuditFetcher;
  /** What the owner lists in profile.yaml (for_agents). */
  declared?: DeclaredDoor[];
  /** The site's repository, read at its base branch. */
  repo?: { files: string[]; read(file: string): string | null } | null;
};

/** Finds and checks the files and doors for AI and agents. */
export async function findAgentFiles(crawl: CrawlResult, options: FindOptions): Promise<AgentFiles> {
  const home = crawl.pages.find((page) => page.depth === 0)?.finalUrl ?? crawl.site;
  const origin = new URL(home).origin;
  const host = new URL(home).host.toLowerCase().replace(/^www\./, "");
  let requests = 0;
  const cache = new Map<string, Promise<HttpResult | null>>();
  const get = (url: string) => {
    if (!cache.has(url)) {
      requests++;
      cache.set(url, options.fetch(url, { accept: "application/json, application/yaml, text/plain, text/markdown, */*" }).catch(() => null));
    }
    return cache.get(url)!;
  };
  const doors: Door[] = [];
  const add = (door: Door) => {
    const same = doors.find((item) => item.url.replace(/\/+$/, "") === door.url.replace(/\/+$/, "") && item.kind === door.kind);
    if (same) {
      same.found = [...new Set([...same.found, ...door.found])];
      same.linked ||= door.linked;
      if (!same.answers && door.answers) Object.assign(same, { ...door, found: same.found, linked: same.linked });
      return same;
    }
    doors.push(door);
    return door;
  };

  // Links on the site, for what points to a door.
  const linkedUrls = new Set<string>();
  for (const page of crawl.pages) for (const link of page.facts?.links ?? []) linkedUrls.add(link.replace(/#.*$/, "").replace(/\/+$/, ""));
  for (const target of Object.keys(crawl.linkedFrom ?? {})) linkedUrls.add(target.replace(/\/+$/, ""));
  const isLinked = (url: string) => linkedUrls.has(url.replace(/\/+$/, ""));

  const llmsUrl = `${origin}/llms.txt`;
  const [llmsResult, fullResult] = await Promise.all([get(llmsUrl), get(`${origin}/llms-full.txt`)]);
  const llmsText = llmsResult && llmsResult.status === 200 && !/^\s*</.test(llmsResult.body) && parseLlms(llmsResult.body).title ? llmsResult.body : null;
  // What the live llms.txt points to counts as linked.
  if (llmsText) for (const section of parseLlms(llmsText).sections) for (const link of section.links) linkedUrls.add(link.url.replace(/\/+$/, ""));

  // An MCP server at an endpoint: its card at <endpoint>/server-card.
  const mcpAt = async (endpoint: string, found: DoorFound[], linked: boolean, fallback?: { name: string; note: string }) => {
    const cardUrl = `${endpoint.replace(/\/+$/, "")}/server-card`;
    const card = serverCardOf(jsonOf(await get(cardUrl)));
    if (card) {
      const remote = card.remotes.find((item) => item.url.replace(/\/+$/, "") === endpoint.replace(/\/+$/, "")) ?? card.remotes[0];
      return add({ kind: "mcp", url: remote?.url ?? endpoint, name: card.title || `${card.name} (MCP server)`, note: `${clip(card.description, 160)}${remote ? ` Connect over ${transportWords(remote.type)}.` : ""}`, found, status: 200, answers: true, linked, card: cardUrl });
    }
    if (!fallback) return null;
    // No card: the endpoint answers when it says anything but "not found" (an MCP endpoint refuses a plain GET).
    const answer = await get(endpoint);
    const status = answer?.status ?? 0;
    const answers = status > 0 && status !== 404 && status !== 410 && status < 500;
    return add({ kind: "mcp", url: endpoint, name: fallback.name, note: fallback.note, found, status, answers, linked, ...(answers ? {} : { problem: status ? `it answers ${status}` : "no answer" }) });
  };

  // The well-known addresses.
  // A2A 1.0's address first; the older drafts' /.well-known/agent.json when that has none.
  let cardUrl = `${origin}${WELL_KNOWN.agentCard}`;
  let card = agentCardOf(jsonOf(await get(cardUrl)));
  if (!card) {
    cardUrl = `${origin}${WELL_KNOWN.agentCardOld}`;
    card = agentCardOf(jsonOf(await get(cardUrl)));
  }
  if (card) {
    add({ kind: "agent-card", url: cardUrl, name: `${card.name} (A2A agent card)`, note: clip(card.description, 200), found: ["well-known"], status: 200, answers: true, linked: true });
  }

  const catalog = jsonOf(await get(`${origin}${WELL_KNOWN.aiCatalog}`));
  if (isBag(catalog) && text(catalog.specVersion) && Array.isArray(catalog.entries)) {
    const entries = catalog.entries.filter(isBag);
    add({ kind: "ai-catalog", url: `${origin}${WELL_KNOWN.aiCatalog}`, name: "AI catalog", note: entries.length ? `Lists ${entries.slice(0, 5).map((entry) => text(entry.displayName) || text(entry.identifier)).filter(Boolean).join(", ")}${entries.length > 5 ? ` and ${entries.length - 5} more` : ""}.` : "", found: ["well-known"], status: 200, answers: true, linked: true });
    for (const entry of entries.slice(0, MAX_CATALOG_ENTRIES)) {
      const type = text(entry.type);
      const data = entry.data ?? (text(entry.url) ? jsonOf(await get(new URL(text(entry.url), origin).toString())) : null);
      if (/mcp-server-card/.test(type)) {
        const server = serverCardOf(data);
        const remote = server?.remotes[0];
        if (server && remote) add({ kind: "mcp", url: remote.url, name: server.title || text(entry.displayName) || `${server.name} (MCP server)`, note: `${clip(server.description, 160)} Connect over ${transportWords(remote.type)}.`, found: ["catalog"], status: 200, answers: true, linked: true, card: text(entry.url) || undefined });
        else if (server === null) add({ kind: "mcp", url: text(entry.url) || `${origin}${WELL_KNOWN.aiCatalog}`, name: text(entry.displayName) || "MCP server", note: "", found: ["catalog"], status: 0, answers: false, linked: true, problem: "the AI catalog lists it, but its server card doesn't answer or isn't one" });
      } else if (/a2a-agent-card/.test(type)) {
        const agent = agentCardOf(data);
        if (agent) add({ kind: "agent-card", url: text(entry.url) || agent.url, name: `${agent.name} (A2A agent card)`, note: clip(agent.description, 200), found: ["catalog"], status: 200, answers: true, linked: true });
      }
    }
  }

  const apiCatalog = jsonOf(await get(`${origin}${WELL_KNOWN.apiCatalog}`));
  if (isBag(apiCatalog) && Array.isArray(apiCatalog.linkset)) {
    add({ kind: "api-catalog", url: `${origin}${WELL_KNOWN.apiCatalog}`, name: "API catalog (RFC 9727)", note: "", found: ["well-known"], status: 200, answers: true, linked: true });
    for (const set of apiCatalog.linkset.filter(isBag).slice(0, MAX_CATALOG_ENTRIES)) {
      for (const link of (Array.isArray(set["service-desc"]) ? set["service-desc"] : []).filter(isBag).slice(0, 2)) {
        const href = text(link.href);
        if (!href) continue;
        const url = new URL(href, origin).toString();
        const spec = openApiOf(await get(url));
        add(spec ? { kind: "openapi", url, name: `OpenAPI: ${spec.title || "the API"}`, note: clip(spec.description, 200), found: ["catalog"], status: 200, answers: true, linked: true } : { kind: "openapi", url, name: "OpenAPI", note: "", found: ["catalog"], status: (await get(url))?.status ?? 0, answers: false, linked: true, problem: "the API catalog lists it, but it isn't an OpenAPI description" });
      }
      for (const link of (Array.isArray(set["service-doc"]) ? set["service-doc"] : []).filter(isBag).slice(0, 2)) {
        const href = text(link.href);
        if (!href) continue;
        const url = new URL(href, origin).toString();
        const answer = await get(url);
        add({ kind: "api-docs", url, name: "API documentation", note: "", found: ["catalog"], status: answer?.status ?? 0, answers: answer?.status === 200, linked: true });
      }
    }
  }

  const skills = jsonOf(await get(`${origin}${WELL_KNOWN.skills}`));
  if (isBag(skills) && Array.isArray(skills.skills)) {
    const listed = skills.skills.filter(isBag).filter((skill) => text(skill.name) && text(skill.url));
    if (listed.length) add({ kind: "skills", url: `${origin}${WELL_KNOWN.skills}`, name: "Agent skills index", note: `Skills: ${listed.slice(0, 6).map((skill) => text(skill.name)).join(", ")}${listed.length > 6 ? ` and ${listed.length - 6} more` : ""}.`, found: ["well-known"], status: 200, answers: true, linked: true });
  }

  // OpenAPI at its usual addresses, and wherever the site links to one.
  const linkedSpecs = [...linkedUrls].filter((url) => OPENAPI_FILE.test(new URL(url, origin).pathname)).slice(0, 3);
  for (const url of [...new Set([...OPENAPI_PATHS.map((p) => `${origin}${p}`), ...linkedSpecs])]) {
    const spec = openApiOf(await get(url));
    if (spec) add({ kind: "openapi", url, name: `OpenAPI: ${spec.title || "the API"}`, note: clip(spec.description, 200), found: [linkedSpecs.includes(url) ? "crawl" : "well-known"], status: 200, answers: true, linked: isLinked(url) });
  }

  // The crawl: API, developer and MCP pages (the top ones), and links to an MCP endpoint or a docs site.
  const pages = crawl.pages
    .filter((page) => page.status === 200 && page.facts)
    .map((page) => {
      const segments = new URL(page.finalUrl).pathname.split("/").filter(Boolean);
      const words = `${page.facts!.titles[0] ?? ""} ${page.facts!.h1[0] ?? ""}`;
      const mcp = MCP_WORDS.test(words) || segments.slice(0, 2).some((segment) => /^mcp(-server)?$/i.test(segment));
      // A page for developers says so: in a developer folder with API words in its title, or "API" or "SDK" in its title anywhere.
      const api = !mcp && (segments.slice(0, 2).some((segment) => API_SEGMENT.test(segment)) ? API_WORDS.test(words) : /\b(API|SDK)\b/.test(words));
      return { page, segments, mcp, api };
    })
    .filter((item) => item.mcp || item.api)
    .sort((a, b) => a.page.depth - b.page.depth || a.segments.length - b.segments.length);
  for (const item of [...pages.filter((entry) => entry.mcp).slice(0, MAX_CRAWL_DOORS), ...pages.filter((entry) => entry.api).slice(0, MAX_CRAWL_DOORS)]) {
    const facts = item.page.facts!;
    const title = (facts.titles[0] ?? facts.h1[0] ?? "").split(/\s+[|–—·]\s+|\s+-\s+/)[0] || item.page.finalUrl;
    add({ kind: item.mcp ? "mcp" : "api-docs", url: item.page.finalUrl, name: oneLine(title), note: clip(facts.descriptions[0] ?? facts.opening ?? "", 200), found: ["crawl"], status: 200, answers: true, linked: isLinked(item.page.finalUrl) || item.page.depth === 0 });
  }
  const endpoints = [...linkedUrls].filter((url) => {
    try {
      const parsed = new URL(url);
      return /\/(mcp|sse)$/i.test(parsed.pathname) || /^mcp\./i.test(parsed.host);
    } catch {
      return false;
    }
  });
  for (const endpoint of endpoints.slice(0, 3)) await mcpAt(endpoint, ["crawl"], true);
  const docsHosts = [...new Set([...linkedUrls].flatMap((url) => {
    try {
      const parsed = new URL(url);
      const bare = parsed.host.toLowerCase().replace(/^www\./, "");
      return DOCS_HOST.test(bare) && bare.endsWith(host.split(".").slice(-2).join(".")) && bare !== host ? [parsed.origin] : [];
    } catch {
      return [];
    }
  }))];
  if (crawl.pages.some((page) => page.status === 200 && /^\/docs(\/|$)/i.test(new URL(page.finalUrl).pathname))) docsHosts.push(`${origin}/docs`);
  for (const base of docsHosts.slice(0, 3)) {
    const url = `${base}/llms.txt`;
    const answer = await get(url);
    const parsed = answer && answer.status === 200 && !/^\s*</.test(answer.body) ? parseLlms(answer.body) : null;
    if (parsed?.title) add({ kind: "docs-llms", url, name: "Docs index for LLMs", note: clip(parsed.summary ?? parsed.title, 200), found: ["crawl"], status: 200, answers: true, linked: true });
  }

  // What the owner lists.
  for (const declared of options.declared ?? []) {
    let url: string;
    try {
      url = new URL(declared.url).toString();
    } catch {
      continue;
    }
    const answer = await get(url);
    const value = jsonOf(answer);
    const spec = openApiOf(answer);
    const agent = agentCardOf(value);
    const server = serverCardOf(value);
    const linked = isLinked(url);
    if (spec) add({ kind: "openapi", url, name: declared.name || `OpenAPI: ${spec.title}`, note: declared.about || clip(spec.description, 200), found: ["owner"], status: 200, answers: true, linked });
    else if (agent) add({ kind: "agent-card", url, name: declared.name || `${agent.name} (A2A agent card)`, note: declared.about || clip(agent.description, 200), found: ["owner"], status: 200, answers: true, linked });
    else if (server) {
      const remote = server.remotes[0];
      add({ kind: "mcp", url: remote?.url ?? url, name: declared.name || server.title || `${server.name} (MCP server)`, note: declared.about || `${clip(server.description, 160)}${remote ? ` Connect over ${transportWords(remote.type)}.` : ""}`, found: ["owner"], status: 200, answers: true, linked, card: url });
    } else if (MCP_WORDS.test(`${declared.name} ${declared.about}`) || /\/(mcp|sse)\/?$/i.test(new URL(url).pathname)) {
      if (answer && answer.status === 200 && /html/i.test(answer.headers["content-type"] ?? "")) add({ kind: "mcp", url, name: declared.name, note: declared.about, found: ["owner"], status: 200, answers: true, linked });
      else await mcpAt(url, ["owner"], linked, { name: declared.name || "MCP server", note: declared.about });
    } else {
      const status = answer?.status ?? 0;
      add({ kind: "api-docs", url, name: declared.name || url, note: declared.about, found: ["owner"], status, answers: status === 200, linked, ...(status === 200 ? {} : { problem: status ? `it answers ${status}` : "no answer" }) });
    }
  }

  // The repository: signs of a door, kept when the site shows no door of that kind.
  const inRepository: RepositoryDoor[] = [];
  if (options.repo) {
    const files = options.repo.files.filter((file) => !/(^|\/)(node_modules|vendor|dist|build|\.next)\//.test(file));
    for (const file of files.filter((name) => /(^|\/)package\.json$/.test(name) && name.split("/").length <= 4)) {
      let json: unknown = null;
      try {
        json = JSON.parse(options.repo.read(file) ?? "");
      } catch {
        json = null;
      }
      if (!isBag(json)) continue;
      const dependencies = { ...(isBag(json.dependencies) ? json.dependencies : {}), ...(isBag(json.devDependencies) ? json.devDependencies : {}) };
      const used = MCP_PACKAGES.find((name) => name in dependencies);
      if (used) inRepository.push({ kind: "mcp", file, detail: `uses ${used}` });
    }
    for (const file of files.filter((name) => /(^|\/)(pyproject\.toml|requirements[^/]*\.txt)$/.test(name))) {
      if (/^\s*["']?(fastmcp|mcp)(\[[^\]]*\])?\s*([<>=~!].*)?["']?,?\s*$/m.test(options.repo.read(file) ?? "")) inRepository.push({ kind: "mcp", file, detail: "depends on an MCP library" });
    }
    for (const file of files.filter((name) => OPENAPI_FILE.test(name)).slice(0, 3)) inRepository.push({ kind: "openapi", file, detail: "an OpenAPI description" });
    const skillFiles = files.filter((name) => /(^|\/)skills\/[^/]+\/SKILL\.md$/i.test(name) && !/^(\.claude|answerkit)\//.test(name));
    if (skillFiles.length) inRepository.push({ kind: "skills", file: skillFiles[0].replace(/\/[^/]+\/SKILL\.md$/i, ""), detail: `${skillFiles.length} skill${skillFiles.length === 1 ? "" : "s"}` });
  }
  const shown = new Set(doors.filter((door) => door.answers).map((door) => door.kind));
  return {
    llms: { url: llmsUrl, status: llmsResult?.status ?? 0, text: llmsText },
    llmsFull: { url: `${origin}/llms-full.txt`, status: fullResult?.status ?? 0 },
    doors,
    inRepository: inRepository.filter((sign) => !shown.has(sign.kind)),
    requests,
  };
}

/** The audit's findings about doors: one nothing points to, and one the repository has but the site never names. */
export function agentFindings(files: AgentFiles, site: string): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const unlinked = files.doors.filter((door) => door.answers && !door.linked);
  if (unlinked.length) {
    findings.push({
      id: "agent-door-unlinked",
      severity: "low",
      scope: "pages",
      title: "Something agents can use that nothing points to.",
      why: "An agent or a developer finds an API, an OpenAPI file or an MCP server by following links: from the site's pages, its llms.txt, or a catalog at a well-known address. Nothing leads to these, so they're only found by guessing.",
      fix: "Link it from the developer or docs page, list it in llms.txt (npx answerkit llms does), and add it to /.well-known/api-catalog (an OpenAPI file) or /.well-known/ai-catalog.json (an MCP server's card).",
      pages: unlinked.map((door) => ({ url: door.url, detail: `${DOOR_WORDS[door.kind]}, found ${door.found.join(" and ")}` })),
    });
  }
  if (files.inRepository.length) {
    findings.push({
      id: "agent-door-unlisted",
      severity: "low",
      scope: "site",
      title: "The repository has something for agents that the site never names.",
      why: "The site's repository holds an MCP server, an OpenAPI file or agent skills, but no page, catalog or llms.txt on the site says where to find it, so agents and developers can't use it.",
      fix: "Say where it answers: add its address under `for_agents` in profile.yaml, so llms.txt lists it, and link it from the site.",
      pages: files.inRepository.map((sign) => ({ url: site, detail: `${sign.file}: ${sign.detail} (${DOOR_WORDS[sign.kind]})` })),
    });
  }
  return findings;
}

/** The report's section on files for AI and agents. */
export function agentFilesMarkdown(files: AgentFiles): string {
  const lines = ["## Files for AI and agents", ""];
  lines.push(`- **llms.txt:** ${files.llms.text ? `found at ${files.llms.url}` : files.llms.status === 200 ? `${files.llms.url} answers, but isn't an llms.txt (no title line)` : `none (${files.llms.url} answers ${files.llms.status || "nothing"})`}; llms-full.txt ${files.llmsFull.status === 200 ? "found" : "none"}. \`npx answerkit llms\` writes one from what the kit knows.`);
  const answering = files.doors.filter((door) => door.answers);
  if (answering.length) for (const door of answering) lines.push(`- **${DOOR_WORDS[door.kind]}:** ${door.name}, ${door.url} (found ${door.found.join(" and ")}${door.linked ? "" : "; nothing points to it"})`);
  else lines.push("- No API, MCP server, agent card or skills index found, so llms.txt has no section for agents.");
  for (const door of files.doors.filter((item) => !item.answers)) lines.push(`- **Doesn't answer:** ${door.name}, ${door.url} (${door.problem ?? door.status})`);
  for (const sign of files.inRepository) lines.push(`- **In the repository only:** ${sign.file} (${sign.detail}); the site doesn't say where it answers.`);
  lines.push("");
  return lines.join("\n");
}
