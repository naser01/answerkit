import { createHash } from "node:crypto";
import { wordPressCaller } from "../publishing/cms.ts";
import type { LlmsBuild } from "./build.ts";
import type { LlmsFull } from "./full.ts";
import { liveKitFull, wordPressKitFile } from "./serve.ts";

/* ---------------------------------------------------------------
   llms.txt on WordPress. The Answerkit plugin (wordpress/answerkit-llms
   in the kit's repository) serves llms.txt, llms-full.txt and a Markdown
   copy of every post and page from the site's live content; the kit
   sends it only its own part (the summary, the facts, the key pages),
   through the REST API and the application password the site's
   connection already has. Sent only when it changed.
   --------------------------------------------------------------- */

export const WORDPRESS_PLUGIN = { slug: "answerkit-llms", name: "Answerkit llms.txt", source: "https://github.com/naser01/answerkit/tree/main/wordpress/answerkit-llms" } as const;
const ROUTE = "/answerkit/v1/llms";
const POST_PAGES = 5;

export type WordPressLlms = {
  /** sent: the kit's part saved; unchanged: the site has it already; no plugin; refused: the sign-in or the user's rights; failed: anything else. */
  outcome: "sent" | "unchanged" | "no plugin" | "refused" | "failed";
  /** The plugin's version, when it answered. */
  plugin: string | null;
  /** Another plugin that makes /llms.txt there (Yoast SEO, Rank Math), which the Answerkit plugin leaves it to. */
  other: string | null;
  /** The site's published posts the kit's part leaves to the plugin. */
  posts: number;
  note: string;
};

async function body(response: Response): Promise<Record<string, unknown>> {
  try {
    const data = await response.json();
    return data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Sends the kit's part of llms.txt (and of llms-full.txt) to the Answerkit plugin, when the site has it and it changed. */
export async function sendLlmsToWordPress(params: {
  siteUrl: string;
  user: string;
  password: string;
  build: Pick<LlmsBuild, "site" | "name" | "summary" | "facts" | "ownNotes" | "sections">;
  full: Pick<LlmsFull, "text"> | null;
  fetcher?: typeof fetch;
}): Promise<WordPressLlms> {
  const call = wordPressCaller(params.siteUrl, params.user, params.password, params.fetcher ?? fetch);
  const result = (fields: Partial<WordPressLlms> & Pick<WordPressLlms, "outcome" | "note">): WordPressLlms => ({ plugin: null, other: null, posts: 0, ...fields });
  let state: Response;
  try {
    state = await call(ROUTE);
  } catch (error) {
    return result({ outcome: "failed", note: `WordPress didn't answer (${(error as Error).message}).` });
  }
  const found = await body(state);
  if (state.status === 404) return result({ outcome: "no plugin", note: `The site doesn't have the ${WORDPRESS_PLUGIN.name} plugin (${WORDPRESS_PLUGIN.source}).` });
  if (state.status === 401 || state.status === 403) {
    return result({ outcome: "refused", note: `WordPress refused ${params.user} (${state.status}: ${String(found.message ?? "")}): sending the kit's part needs the application password of an editor or an administrator.` });
  }
  if (!state.ok) return result({ outcome: "failed", note: `The plugin answered ${state.status}: ${String(found.message ?? "")}` });
  const plugin = typeof found.plugin === "string" ? found.plugin : null;
  const other = typeof found.other === "string" ? found.other : null;

  // The site's published posts, by their addresses: the plugin lists them, so the kit's part leaves them out.
  const posts: string[] = [];
  for (let page = 1; page <= POST_PAGES; page++) {
    const listed = await call("/wp/v2/posts", {}, `per_page=100&page=${page}&_fields=link`);
    if (!listed.ok) break;
    const items = (await listed.json().catch(() => [])) as { link?: unknown }[];
    if (!Array.isArray(items)) break;
    posts.push(...items.map((item) => item.link).filter((link): link is string => typeof link === "string"));
    const pages = Number(listed.headers.get("x-wp-totalpages") ?? "1");
    if (items.length < 100 || page >= pages) break;
  }
  const kitText = wordPressKitFile(params.build, posts);
  const known = new Set(posts.map((url) => url.replace(/\/+$/, "")));
  const fullText = liveKitFull(params.full, (url) => known.has(url.replace(/\/+$/, "")));
  const hash = createHash("sha256").update(`${kitText}\n${fullText ?? ""}`).digest("hex");
  if (found.kitHash === hash) return result({ outcome: "unchanged", plugin, other, posts: posts.length, note: "The site's plugin already has the kit's part as written." });
  const saved = await call(ROUTE, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kit: JSON.parse(kitText), full: fullText, hash }) });
  const answer = await body(saved);
  if (saved.status === 401 || saved.status === 403) return result({ outcome: "refused", plugin, other, posts: posts.length, note: `WordPress refused ${params.user} (${saved.status}: ${String(answer.message ?? "")}).` });
  if (!saved.ok) return result({ outcome: "failed", plugin, other, posts: posts.length, note: `The plugin answered ${saved.status}: ${String(answer.message ?? "")}` });
  return result({ outcome: "sent", plugin, other, posts: posts.length, note: `Sent to the site's ${WORDPRESS_PLUGIN.name} plugin${plugin ? ` (${plugin})` : ""}.` });
}
