import { appendLog } from "../workspace/files.ts";
import { packWorkspace } from "./bundle.ts";
import { hostedUrl } from "./offers.ts";

/**
 * `answerkit connect`: one step up. Packs the workspace (history,
 * questions, facts, plan, drafts; never keys) and sends it to the hosted
 * account the connect code belongs to, which picks up where the kit left
 * off. This is the only command that sends the workspace anywhere, and
 * only when the owner runs it.
 */

export class ConnectError extends Error {}

export async function connectWorkspace(workspace: string, options: { code: string; kit: string; withSources?: boolean; fetcher?: typeof fetch; now?: Date }) {
  const base = hostedUrl();
  if (!base) throw new ConnectError("Growth Avenue's hosted plans aren't open yet, so there's nowhere to connect to. The workspace stays here; nothing was sent.");
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(options.code)) throw new ConnectError("That doesn't look like a connect code. Copy it from your Growth Avenue account: the first step of getting started, or Settings → Workspace (Bring my Answerkit workspace).");
  const packed = packWorkspace(workspace, { kit: options.kit, withSources: options.withSources, now: options.now });
  // At the site's root, whatever path the hosted address has (https://<domain>/hosted → https://<domain>/api/kit/connect).
  const response = await (options.fetcher ?? fetch)(new URL("/api/kit/connect", `${base}/`).href, {
    method: "POST",
    headers: { Authorization: `Bearer ${options.code}`, "Content-Type": "application/gzip", "X-Answerkit-Version": options.kit },
    body: new Uint8Array(packed.buffer),
    signal: AbortSignal.timeout(300_000),
  });
  let body: { account?: string; message?: string } = {};
  try {
    body = (await response.json()) as typeof body;
  } catch {}
  if (response.status === 401 || response.status === 403) throw new ConnectError("The connect code isn't valid, or it has expired. Get a new one from your Growth Avenue account.");
  if (response.status === 413) throw new ConnectError("The workspace is too big to send in one go. Leave out the sources (the default), or ask Growth Avenue for help.");
  if (!response.ok) throw new ConnectError(`Growth Avenue didn't take it: ${body.message ?? `HTTP ${response.status}`}. Nothing changed here.`);
  appendLog(workspace, { command: "connect", files: packed.files.length, bytes: packed.bytes, ...(body.account ? { account: body.account } : {}) }, options.now);
  return { account: body.account ?? null, files: packed.files.length, bytes: packed.bytes };
}
