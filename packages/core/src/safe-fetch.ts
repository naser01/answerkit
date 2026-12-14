import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

/* ---------------------------------------------------------------
   Fetches a page from a URL that came from outside: a website, a
   sitemap, a link in someone's notes, or a stranger's form (when the
   same code runs hosted).

   Guards against server-side request forgery: only http(s) on the
   standard ports, and every connection (including after redirects)
   is checked at connect time, so a hostname can't resolve to a
   private, loopback or cloud-metadata address.

   What comes back is data to read, never instructions to follow.
   --------------------------------------------------------------- */

const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 4;

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateAddress(mapped[1]);
  // The same, as a web address writes it: [::ffff:7f00:1] is 127.0.0.1.
  const hex = v6.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const [high, low] = [parseInt(hex[1], 16), parseInt(hex[2], 16)];
    return isPrivateAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  // Only global addresses (2000::/3) are public: not ::, ::1, ::a.b.c.d, 64:ff9b::, fc00::/7, fe80::/10 or ff00::/8.
  return !/^[23][0-9a-f]{0,3}:/.test(v6);
}

// Resolves like dns.lookup but refuses private addresses. Used as the
// socket's lookup function, so the check happens on the real connect.
export function guardedLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: (error: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void,
) {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 4);
    const list = addresses as dns.LookupAddress[];
    if (!list.length || list.some((entry) => isPrivateAddress(entry.address))) {
      const blocked = Object.assign(new Error(`Blocked address for ${hostname}`), { code: "EBLOCKED" });
      return callback(blocked, "", 4);
    }
    if (options.all) return callback(null, list);
    return callback(null, list[0].address, list[0].family);
  });
}

export function normaliseWebsite(input: string): URL {
  const trimmed = input.trim();
  const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https addresses");
  if (url.username || url.password) throw new Error("Addresses with credentials are not allowed");
  if (url.port && url.port !== "80" && url.port !== "443") throw new Error("Only standard ports");
  if (!url.hostname.includes(".") || net.isIP(url.hostname)) throw new Error("Enter a website domain");
  url.hash = "";
  return url;
}

function requestOnce(url: URL): Promise<{ status: number; location?: string; contentType: string; body: string }> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const request = client.request(
      url,
      {
        method: "GET",
        lookup: guardedLookup as unknown as net.LookupFunction,
        timeout: TIMEOUT_MS,
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; Answerkit/1.0; +https://github.com/naser01/answerkit)",
          accept: "text/html,application/xhtml+xml",
          "accept-language": "en",
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        const contentType = String(response.headers["content-type"] ?? "");
        if (status >= 300 && status < 400 && location) {
          response.resume();
          return resolve({ status, location, contentType, body: "" });
        }
        let size = 0;
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) {
            request.destroy();
            resolve({ status, contentType, body: Buffer.concat(chunks).toString("utf8") });
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => resolve({ status, contentType, body: Buffer.concat(chunks).toString("utf8") }));
        response.on("error", reject);
      },
    );
    request.on("timeout", () => request.destroy(new Error("Timed out")));
    request.on("error", reject);
    request.end();
  });
}

const TRANSIENT = /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|EPIPE|socket hang up|Timed out/i;

/** One request, retried twice if the connection drops (never for blocked addresses). */
async function requestWithRetry(url: URL) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await requestOnce(url);
    } catch (error) {
      const code = `${(error as { code?: string }).code ?? ""} ${error instanceof Error ? error.message : ""}`;
      if (attempt >= 3 || !TRANSIENT.test(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
}

/** Fetches an HTML page, following up to four redirects, each one re-checked. */
export async function fetchPage(input: string): Promise<{ url: string; html: string }> {
  let url = normaliseWebsite(input);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await requestWithRetry(url);
    if (response.location) {
      url = normaliseWebsite(new URL(response.location, url).toString());
      continue;
    }
    if (response.status >= 400) throw new Error(`The site answered ${response.status}`);
    if (response.contentType && !/html|xml|text/i.test(response.contentType)) {
      throw new Error(`Not a web page (${response.contentType})`);
    }
    return { url: url.toString(), html: response.body };
  }
  throw new Error("Too many redirects");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decode(text: string) {
  return text
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (match, name) => ENTITIES[name.toLowerCase()] ?? match);
}

function clean(text: string) {
  return decode(text.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Pulls the readable parts of a page: title, description, headings and body text. */
export function readablePage(html: string, maxChars = 7000) {
  const title = clean(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const description = clean(
    html.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i)?.[1] ??
      html.match(/<meta[^>]+property=["']og:description["'][^>]*content=["']([^"']*)["']/i)?.[1] ??
      "",
  );
  const body = html
    .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const headings = [...body.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)]
    .map((match) => clean(match[1]))
    .filter(Boolean)
    .slice(0, 25);
  const text = clean(body).slice(0, maxChars);
  return { title, description, headings, text };
}
