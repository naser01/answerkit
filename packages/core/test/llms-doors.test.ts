// The doors for agents (A17): an MCP server, an OpenAPI file and an agent
// card on a test site are found and listed in llms.txt; a site with none
// gets no such section; one that nothing points to becomes a finding.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { auditMarkdown, auditSite, saveAudit } from "../src/audit/audit.ts";
import type { AuditFetcher, HttpResult } from "../src/audit/http.ts";
import { saveCrawl } from "../src/audit/store.ts";
import { buildLlms } from "../src/llms/build.ts";
import { agentCardOf, openApiOf, serverCardOf } from "../src/llms/doors.ts";
import { parseLlms } from "../src/llms/format.ts";
import { parseProfile } from "../src/workspace/formats.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { profileYaml } from "../src/workspace/write.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-doors-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const NOW = new Date("2026-12-14T09:00:00Z");

type Route = string | { type: string; body: string; status?: number };
const html = (title: string, description: string, links: string[] = ["/"]) =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="${description}"></head><body><nav>${links.map((href) => `<a href="${href}">link</a>`).join(" ")}</nav><main><h1>${title.split(" | ")[0]}</h1><p>${description} Written for teams that send invoices every month and want them paid on time.</p></main></body></html>`;
const json = (value: unknown): Route => ({ type: "application/json", body: JSON.stringify(value) });

function fetcher(routes: Record<string, Route>, fallback?: Route): AuditFetcher {
  return async (url: string): Promise<HttpResult> => {
    const route = routes[url] ?? fallback;
    if (route === undefined) return { url, finalUrl: url, status: 404, headers: { "content-type": "text/html" }, body: "<title>Not found</title>", redirects: [] };
    if (typeof route === "string") return { url, finalUrl: url, status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: route, redirects: [] };
    return { url, finalUrl: url, status: route.status ?? 200, headers: { "content-type": route.type }, body: route.body, redirects: [] };
  };
}

const D = "https://doors.test";
/** A site with an MCP server (listed in its AI catalog), an agent card, a developer page, and an OpenAPI file nothing links to. */
const DOORS: Record<string, Route> = {
  [`${D}/robots.txt`]: { type: "text/plain", body: "User-agent: *\nAllow: /\n" },
  [`${D}/`]: html("Doors | Invoices for teams", "Doors sends invoices for teams.", ["/pricing", "/developers"]),
  [`${D}/pricing`]: html("Pricing | Doors", "Plans for every team."),
  [`${D}/developers`]: html("Developers | Doors", "Build on Doors with its REST API: invoices, clients and payments."),
  [`${D}/.well-known/ai-catalog.json`]: json({ specVersion: "0.9", entries: [{ identifier: "urn:air:doors.test:mcp:invoices", displayName: "Doors MCP server", type: "application/mcp-server-card+json", url: `${D}/mcp/server-card` }] }),
  [`${D}/mcp/server-card`]: json({ $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json", name: "test.doors/invoices", title: "Doors MCP server", version: "1.2.0", description: "Create and send invoices from an AI client.", remotes: [{ type: "streamable-http", url: `${D}/mcp` }] }),
  [`${D}/.well-known/agent-card.json`]: json({ name: "Doors billing agent", description: "Answers questions about a team's invoices.", version: "1.0.0", supportedInterfaces: [{ url: `${D}/a2a`, protocolBinding: "JSONRPC", protocolVersion: "1.0" }], capabilities: {}, defaultInputModes: ["text/plain"], defaultOutputModes: ["text/plain"], skills: [{ id: "invoices", name: "Invoices" }] }),
  [`${D}/openapi.json`]: json({ openapi: "3.1.0", info: { title: "Doors API", version: "2", description: "Invoices, clients and payments over REST." }, paths: {} }),
};

const N = "https://none.test";
const NONE: Record<string, Route> = {
  [`${N}/robots.txt`]: { type: "text/plain", body: "User-agent: *\nAllow: /\n" },
  [`${N}/`]: html("None | Bakery", "A bakery in town.", ["/menu"]),
  [`${N}/menu`]: html("Menu | None", "Bread and cakes."),
};

async function audited(name: string, site: string, routes: Record<string, Route>, options: { fallback?: Route; declared?: { name: string; url: string; about: string }[]; repo?: { files: string[]; read(file: string): string | null } } = {}) {
  const dir = path.join(temp, name);
  initWorkspace(dir, { site });
  const { result, crawl } = await auditSite(site, { fetch: fetcher(routes, options.fallback), now: NOW, agentFiles: true, declaredDoors: options.declared, repo: options.repo });
  saveCrawl(dir, crawl, NOW);
  saveAudit(dir, result, NOW);
  return { dir, result };
}

describe("the doors for agents", () => {
  test("an MCP server, an OpenAPI file and an agent card are found and listed; the one nothing points to is a finding", async () => {
    const { dir, result } = await audited("doors", D, DOORS);
    const doors = result.agents!.doors;
    const byKind = (kind: string) => doors.filter((door) => door.kind === kind);
    assert.deepEqual(byKind("mcp").map((door) => [door.url, door.name, door.found, door.linked]), [[`${D}/mcp`, "Doors MCP server", ["catalog"], true]]);
    assert.equal(byKind("mcp")[0].note, "Create and send invoices from an AI client. Connect over streamable HTTP.");
    assert.deepEqual(byKind("openapi").map((door) => [door.url, door.name, door.linked]), [[`${D}/openapi.json`, "OpenAPI: Doors API", false]]);
    assert.deepEqual(byKind("agent-card").map((door) => [door.url, door.name]), [[`${D}/.well-known/agent-card.json`, "Doors billing agent (A2A agent card)"]]);
    assert.deepEqual(byKind("api-docs").map((door) => door.url), [`${D}/developers`]);
    assert.ok(doors.every((door) => door.answers));

    const finding = result.findings.find((item) => item.id === "agent-door-unlinked");
    assert.deepEqual(finding?.pages, [{ url: `${D}/openapi.json`, detail: "OpenAPI file, found well-known" }]);
    assert.ok(result.order!.items.some((item) => item.finding === "agent-door-unlinked"), "it joins the fix list");
    assert.match(auditMarkdown(result), /## Files for AI and agents\n\n- \*\*llms\.txt:\*\* none/);
    assert.match(auditMarkdown(result), /\*\*MCP server:\*\* Doors MCP server, https:\/\/doors\.test\/mcp \(found catalog\)/);

    const build = await buildLlms(dir, { cited: new Map() });
    const parsed = parseLlms(build.text);
    assert.deepEqual(parsed.issues, []);
    const section = parsed.sections.find((item) => item.title === "For agents and developers")!;
    assert.deepEqual(section.links.map((link) => link.url), [`${D}/mcp`, `${D}/developers`, `${D}/openapi.json`, `${D}/.well-known/agent-card.json`, `${D}/.well-known/ai-catalog.json`]);
    assert.equal(section.links[0].note, "Create and send invoices from an AI client. Connect over streamable HTTP.");
    assert.ok(!parsed.sections.some((item) => item.title !== "For agents and developers" && item.links.some((link) => link.url === `${D}/developers`)), "the developer page is listed once, with the doors");
    assert.ok(build.sources.some((item) => item.source.kind === "door" && item.source.url === `${D}/mcp`));
  });

  test("a site with none gets no section and no finding, even one that answers every address with a page", async () => {
    for (const [name, fallback] of [["none", undefined], ["answers-everything", NONE[`${N}/`]]] as const) {
      const { dir, result } = await audited(name, N, NONE, { fallback });
      assert.deepEqual(result.agents!.doors, [], name);
      assert.ok(!result.findings.some((finding) => finding.id.startsWith("agent-door")), name);
      assert.equal(result.agents!.llms.text, null, `${name}: a page at /llms.txt isn't an llms.txt`);
      const build = await buildLlms(dir, { cited: new Map() });
      assert.ok(!build.text.includes("## For agents and developers"), name);
      assert.match(auditMarkdown(result), /No API, MCP server, agent card or skills index found/);
    }
  });

  test("the repository's MCP server and OpenAPI file, with no address on the site, are a finding", async () => {
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ name: "site", dependencies: { next: "16.0.0" } }),
      "packages/mcp/package.json": JSON.stringify({ name: "mcp", dependencies: { "@modelcontextprotocol/sdk": "1.20.0" } }),
      "docs/openapi.yaml": "openapi: 3.1.0\ninfo:\n  title: API\n",
      "node_modules/x/openapi.json": "{}",
    };
    const { result } = await audited("repository", N, NONE, { repo: { files: Object.keys(files), read: (file) => files[file] ?? null } });
    assert.deepEqual(result.agents!.inRepository, [
      { kind: "mcp", file: "packages/mcp/package.json", detail: "uses @modelcontextprotocol/sdk" },
      { kind: "openapi", file: "docs/openapi.yaml", detail: "an OpenAPI description" },
    ]);
    const finding = result.findings.find((item) => item.id === "agent-door-unlisted")!;
    assert.equal(finding.scope, "site");
    assert.equal(finding.pages.length, 2);
  });

  test("what the owner lists is checked: an MCP endpoint that refuses a plain request still answers", async () => {
    const routes = { ...NONE, [`${N}/mcp`]: { type: "application/json", status: 405, body: '{"error":"use POST"}' } };
    const { result } = await audited("declared", N, routes, { declared: [{ name: "Bakery MCP server", url: `${N}/mcp`, about: "Order bread from an AI client." }, { name: "API reference", url: `${N}/gone`, about: "" }] });
    const [mcp, api] = result.agents!.doors;
    assert.deepEqual([mcp.kind, mcp.url, mcp.status, mcp.answers, mcp.found, mcp.note], ["mcp", `${N}/mcp`, 405, true, ["owner"], "Order bread from an AI client."]);
    assert.deepEqual([api.kind, api.answers, api.problem], ["api-docs", false, "it answers 404"]);
    assert.match(auditMarkdown(result), /\*\*Doesn't answer:\*\* API reference, https:\/\/none\.test\/gone \(it answers 404\)/);
    assert.ok(result.findings.find((item) => item.id === "agent-door-unlinked")!.pages.some((page) => page.url === `${N}/mcp`), "nothing on the site points to it");
  });
});

describe("what each convention requires", () => {
  test("cards and descriptions are checked for the fields that make them real", () => {
    assert.equal(agentCardOf({ name: "A", description: "B", skills: [] }), null, "no interface to reach it");
    assert.equal(agentCardOf({ name: "A", description: "B", url: "https://a.test/a2a", skills: [] })?.url, "https://a.test/a2a", "an older draft's url");
    assert.equal(serverCardOf({ name: "a/b", description: "C" }), null, "no version");
    assert.deepEqual(serverCardOf({ name: "a/b", version: "1", description: "C", remotes: [{ type: "sse", url: "https://a.test/sse" }, { type: "x", url: "not-a-url" }] })?.remotes, [{ type: "sse", url: "https://a.test/sse" }]);
    const ok = (body: string) => openApiOf({ url: "u", finalUrl: "u", status: 200, headers: {}, body, redirects: [] });
    assert.equal(ok("openapi: 3.0.0\ninfo:\n  title: Bakery API\n")?.title, "Bakery API");
    assert.equal(ok('{"swagger":"2.0","info":{"title":"Old"}}')?.version, "2.0");
    assert.equal(ok("<!doctype html><title>openapi: 3</title>"), null);
    assert.equal(ok('{"info":{"title":"No version"}}'), null);
  });

  test("profile.yaml lists them under for_agents, and writes them back", () => {
    const parsed = parseProfile('name: "Acme"\nsite: "https://acme.test"\nfor_agents:\n  - name: MCP server\n    url: https://acme.test/mcp\n    about: Send invoices from Claude.\n  - name: Broken\n    url: acme.test/api\n');
    assert.deepEqual(parsed.value.forAgents, [{ name: "MCP server", url: "https://acme.test/mcp", about: "Send invoices from Claude." }]);
    assert.ok(parsed.issues.some((issue) => issue.level === "problem" && /for_agents 2: `url` is "acme\.test\/api"/.test(issue.message)));
    const written = profileYaml({ ...parsed.value, summary: "S", audience: "A", action: "B", languages: ["en"] });
    assert.deepEqual(parseProfile(written).value.forAgents, parsed.value.forAgents);
    assert.equal(parseProfile(profileYaml({ ...parsed.value, forAgents: undefined, summary: "S", audience: "A", action: "B", languages: ["en"] })).value.forAgents, undefined);
  });
});
