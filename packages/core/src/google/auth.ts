import { createSign } from "node:crypto";
import fs from "node:fs";
import { loadEnv, resolveFromEnv } from "../env.ts";

/**
 * Google API access as a service account (a robot Google account) that
 * you create in your own Google Cloud project. You add its email address
 * as a read-only user on your Google Analytics property and Search
 * Console site; the kit never needs your own Google password.
 *
 * Configure one of, in the workspace's .env:
 *   GOOGLE_SERVICE_ACCOUNT_FILE  path to the downloaded JSON key, relative to the .env file
 *   GOOGLE_SERVICE_ACCOUNT_JSON  the key itself, as JSON or base64 (for CI secrets)
 *
 * Uses Google's signed-JWT flow for service accounts
 * (developers.google.com/identity/protocols/oauth2/service-account).
 */

export type ServiceAccount = {
  client_email: string;
  private_key: string;
  private_key_id?: string;
  token_uri?: string;
  project_id?: string;
};

export const SCOPES = {
  analytics: "https://www.googleapis.com/auth/analytics.readonly",
  searchConsole: "https://www.googleapis.com/auth/webmasters.readonly",
};

const TOKEN_URI = "https://oauth2.googleapis.com/token";

export function loadServiceAccount(): ServiceAccount | null {
  loadEnv();
  let raw: string | null = null;
  const file = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (file) raw = fs.readFileSync(resolveFromEnv(file), "utf8");
  else if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    const value = process.env.GOOGLE_SERVICE_ACCOUNT_JSON.trim();
    raw = value.startsWith("{") ? value : Buffer.from(value, "base64").toString("utf8");
  }
  if (!raw) return null;
  const account = JSON.parse(raw) as ServiceAccount;
  if (!account.client_email || !account.private_key) {
    throw new Error("The Google service account key is missing client_email or private_key.");
  }
  return account;
}

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** A signed assertion asking for an access token. Exported for tests. */
export function signJwt(account: ServiceAccount, scopes: string[], nowMs = Date.now()) {
  const iat = Math.floor(nowMs / 1000);
  const header = { alg: "RS256", typ: "JWT", ...(account.private_key_id ? { kid: account.private_key_id } : {}) };
  const claims = {
    iss: account.client_email,
    scope: scopes.join(" "),
    aud: account.token_uri ?? TOKEN_URI,
    iat,
    exp: iat + 3600,
  };
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(account.private_key);
  return `${unsigned}.${base64url(signature)}`;
}

const cache = new Map<string, { token: string; expiresAt: number }>();

/** A short-lived access token for the given scopes, reused until shortly before it expires. */
export async function accessToken(scopes: string[]): Promise<string> {
  const account = loadServiceAccount();
  if (!account) throw new GoogleNotConfigured();
  const key = scopes.slice().sort().join(" ");
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const response = await fetch(account.token_uri ?? TOKEN_URI, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: signJwt(account, scopes),
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !json.access_token) {
    throw new Error(`Google sign-in for ${account.client_email} failed: ${json.error_description ?? json.error ?? response.status}`);
  }
  cache.set(key, { token: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 });
  return json.access_token;
}

export class GoogleNotConfigured extends Error {
  constructor() {
    super("No Google service account is configured. Set GOOGLE_SERVICE_ACCOUNT_FILE in your workspace's .env file.");
  }
}

/** Reads from a Google API (GET). */
export function googleGet<T>(url: string, scopes: string[]): Promise<T> {
  return googleJson<T>(url, scopes, undefined);
}

/**
 * Calls a Google API with JSON in and out (POST with a body, GET without);
 * turns Google's error body into a readable message.
 */
export async function googleJson<T>(url: string, scopes: string[], body: unknown): Promise<T> {
  const token = await accessToken(scopes);
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    if (response.ok) return JSON.parse(text) as T;
    const error = (() => {
      try {
        return (JSON.parse(text) as { error?: { code?: number; message?: string; status?: string } }).error;
      } catch {
        return undefined;
      }
    })();
    // Rate limits and Google-side hiccups clear on their own.
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
      continue;
    }
    throw Object.assign(new Error(error?.message ?? `Google API ${response.status}: ${text.slice(0, 300)}`), {
      status: response.status,
      reason: error?.status,
    });
  }
}
