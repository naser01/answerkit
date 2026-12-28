import { accessToken, loadServiceAccount, SCOPES } from "./google/auth.ts";
import { openRouterBalance } from "./providers/openrouter.ts";
import type { AccessResult } from "./providers/types.ts";

/**
 * Free calls that tell whether a key works, without spending anything:
 * listing models (OpenAI), reading the key's own record (OpenRouter) and
 * signing in (Google).
 */
export type { AccessResult } from "./providers/types.ts";

const TIMEOUT_MS = 20_000;

const reason = (error: unknown) => {
  const cause = (error as { cause?: { code?: string; message?: string } })?.cause;
  if (cause?.code) return cause.code;
  return error instanceof Error ? error.message : String(error);
};

async function getStatus(url: string, key: string) {
  return fetch(url, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
}

export async function checkOpenAIKey(key: string): Promise<AccessResult> {
  let response: Response;
  try {
    response = await getStatus("https://api.openai.com/v1/models", key);
  } catch (error) {
    return { status: "unreachable", detail: `couldn't reach api.openai.com (${reason(error)})` };
  }
  if (response.ok) {
    const json = (await response.json().catch(() => ({}))) as { data?: { id?: string }[] };
    const models = (json.data ?? []).map((model) => model.id).filter((id): id is string => Boolean(id));
    return { status: "ok", detail: "the key works", models };
  }
  if (response.status === 401) return { status: "rejected", detail: "OpenAI says the key isn't valid (401)" };
  if (response.status === 403) return { status: "rejected", detail: "OpenAI says the key isn't allowed to do this (403)" };
  if (response.status === 429) return { status: "limited", detail: "OpenAI says the key is over its rate limit or quota (429)" };
  return { status: "error", detail: `OpenAI answered with an error (${response.status})` };
}

export async function checkOpenRouterKey(key: string): Promise<AccessResult> {
  let response: Response;
  try {
    response = await getStatus("https://openrouter.ai/api/v1/key", key);
  } catch (error) {
    return { status: "unreachable", detail: `couldn't reach openrouter.ai (${reason(error)})` };
  }
  if (response.status === 401) return { status: "rejected", detail: "OpenRouter says the key isn't valid (401)" };
  if (!response.ok) return { status: "error", detail: `OpenRouter answered with an error (${response.status})` };
  const balance = await openRouterBalance().catch(() => null);
  return { status: "ok", detail: "the key works", balance };
}

/** DataForSEO's own record of the account: free to read. */
export async function checkDataForSeo(login: string, password: string): Promise<AccessResult> {
  let response: Response;
  try {
    response = await fetch("https://api.dataforseo.com/v3/appendix/user_data", { headers: { Authorization: `Basic ${Buffer.from(`${login}:${password}`).toString("base64")}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    return { status: "unreachable", detail: `couldn't reach api.dataforseo.com (${reason(error)})` };
  }
  const body = (await response.json().catch(() => ({}))) as { status_code?: number; status_message?: string; tasks?: { result?: { money?: { balance?: number } }[] }[] };
  if (response.status === 401 || body.status_code === 40100) return { status: "rejected", detail: "DataForSEO refused the login" };
  // 40104: the login is right, and nothing can be asked until the account's owner has verified it.
  if (body.status_code === 40104) return { status: "error", detail: "the account has to be verified at app.dataforseo.com before it can be used" };
  if (!response.ok) return { status: "error", detail: `DataForSEO answered with an error (${body.status_code ?? response.status})` };
  return { status: "ok", detail: "the login works", balance: body.tasks?.[0]?.result?.[0]?.money?.balance ?? null };
}

/** Reads the configured service account key and signs in with it. */
export async function checkGoogle(options: { online: boolean }): Promise<AccessResult> {
  let account;
  try {
    account = loadServiceAccount();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const detail =
      code === "ENOENT"
        ? `can't find the key file at ${(error as NodeJS.ErrnoException).path ?? "the path given"}`
        : error instanceof SyntaxError
          ? "the key isn't valid JSON"
          : (error as Error).message;
    return { status: "error", detail };
  }
  if (!account) return { status: "error", detail: "no service account is configured" };
  if (!options.online) return { status: "ok", detail: "the key file reads correctly", account: account.client_email };
  try {
    await accessToken([SCOPES.searchConsole, SCOPES.analytics]);
    return { status: "ok", detail: "signs in", account: account.client_email };
  } catch (error) {
    if (error instanceof TypeError) {
      return { status: "unreachable", detail: `couldn't reach Google (${reason(error)})`, account: account.client_email };
    }
    return { status: "rejected", detail: (error as Error).message, account: account.client_email };
  }
}
