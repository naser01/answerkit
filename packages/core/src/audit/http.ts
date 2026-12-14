import http from "node:http";
import https from "node:https";
import net from "node:net";
import { guardedLookup, isPrivateAddress } from "../safe-fetch.ts";

/**
 * Fetching for the audit: any page, file or sitemap of the site, as any
 * user agent, keeping the status, headers and every redirect, so the
 * audit can see what a crawler sees. Never throws for an HTTP status;
 * a network failure comes back as status 0 with the reason.
 *
 * Addresses are checked at connect time as in safe-fetch: private and
 * loopback addresses are refused, unless the audit was asked to check a
 * site running on this computer (`allowLocal`). An address written as
 * numbers (http://10.0.0.5/), which is never looked up, is checked
 * before the request. With `usualPort`, an
 * address on any other port than its scheme's own (80, 443) is refused
 * too, at every redirect.
 *
 * What comes back is data to read, never instructions to follow.
 */

export type HttpResult = {
  /** The address asked for. */
  url: string;
  /** Where the redirects ended. */
  finalUrl: string;
  /** 0 when there was no answer at all (see `error`). */
  status: number;
  headers: Record<string, string>;
  body: string;
  redirects: { url: string; status: number }[];
  error?: string;
};

/** `headers`: more request headers, such as If-None-Match for a page fetched before. */
export type HttpOptions = { userAgent?: string; accept?: string; headers?: Record<string, string> };
export type AuditFetcher = (url: string, options?: HttpOptions) => Promise<HttpResult>;

/** What the audit sends when it isn't pretending to be a crawler: an ordinary browser. */
export const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const MAX_BYTES = 3_000_000;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;

function once(url: URL, options: HttpOptions, allowLocal: boolean): Promise<Omit<HttpResult, "url" | "finalUrl" | "redirects">> {
  return new Promise((resolve) => {
    const client = url.protocol === "https:" ? https : http;
    const request = client.request(
      url,
      {
        method: "GET",
        ...(allowLocal ? {} : { lookup: guardedLookup as unknown as net.LookupFunction }),
        timeout: TIMEOUT_MS,
        headers: {
          "user-agent": options.userAgent ?? BROWSER_UA,
          accept: options.accept ?? "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "accept-language": "en",
          ...(options.headers ?? {}),
        },
      },
      (response) => {
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(response.headers)) {
          if (value !== undefined) headers[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
        }
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400 && headers.location) {
          response.resume();
          return resolve({ status, headers, body: "" });
        }
        let size = 0;
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) {
            request.destroy();
            return resolve({ status, headers, body: Buffer.concat(chunks).toString("utf8") });
          }
          chunks.push(chunk);
        });
        response.on("end", () => resolve({ status, headers, body: Buffer.concat(chunks).toString("utf8") }));
        response.on("error", (error) => resolve({ status: 0, headers, body: "", error: error.message }));
      },
    );
    request.on("timeout", () => request.destroy(new Error("Timed out")));
    request.on("error", (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      resolve({ status: 0, headers: {}, body: "", error: code === "EBLOCKED" ? "a private or local address" : (code ?? error.message) });
    });
    request.end();
  });
}

/** A fetcher for real sites. `allowLocal` lets it reach a site running on this computer (localhost); `usualPort` keeps it to ports 80 and 443. */
export function httpFetcher(options: { allowLocal?: boolean; usualPort?: boolean } = {}): AuditFetcher {
  const allowLocal = Boolean(options.allowLocal);
  return async (input, requestOptions = {}) => {
    const redirects: HttpResult["redirects"] = [];
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      return { url: input, finalUrl: input, status: 0, headers: {}, body: "", redirects, error: "not a web address" };
    }
    for (let hop = 0; ; hop++) {
      if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
        return { url: input, finalUrl: url.toString(), status: 0, headers: {}, body: "", redirects, error: "not an http(s) address" };
      }
      if (!allowLocal && net.isIP(url.hostname.replace(/^\[|\]$/g, "")) && isPrivateAddress(url.hostname.replace(/^\[|\]$/g, ""))) {
        return { url: input, finalUrl: url.toString(), status: 0, headers: {}, body: "", redirects, error: "a private or local address" };
      }
      if (options.usualPort && url.port) {
        return { url: input, finalUrl: url.toString(), status: 0, headers: {}, body: "", redirects, error: "not on the usual port" };
      }
      let result = await once(url, requestOptions, allowLocal);
      // One retry for a dropped connection.
      if (result.status === 0 && /ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|Timed out/i.test(result.error ?? "")) {
        result = await once(url, requestOptions, allowLocal);
      }
      const location = result.headers.location;
      if (result.status >= 300 && result.status < 400 && location) {
        redirects.push({ url: url.toString(), status: result.status });
        if (hop >= MAX_REDIRECTS) return { url: input, finalUrl: url.toString(), ...result, redirects, error: "too many redirects" };
        try {
          url = new URL(location, url);
        } catch {
          return { url: input, finalUrl: url.toString(), ...result, redirects, error: "a redirect to an invalid address" };
        }
        continue;
      }
      return { url: input, finalUrl: url.toString(), ...result, redirects };
    }
  };
}

/** True for addresses of this computer, which the audit only reaches when asked to. */
export function isLocalSite(url: URL) {
  return /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(url.hostname) || url.hostname.endsWith(".localhost");
}
