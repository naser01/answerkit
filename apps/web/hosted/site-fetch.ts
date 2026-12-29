import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { isPrivateAddress } from "@answerkit/core";
import { instance } from "../instance.config.ts";

/* ---------------------------------------------------------------
   Requests to a website a client named (their WordPress site), sent
   with their sign-in.

   - Only https on the standard port, and the address is checked when
     the connection is made: a name that resolves to a private,
     loopback or cloud-metadata address is refused, so a site address
     can't be used to reach this server's own network.
   - Redirects are never followed: a sign-in is only sent to the address
     the client gave. A site that moved says where it went. (Asked with
     redirect: "manual", the redirect itself is answered, for
     sitePageFetch below, which reads public pages with no sign-in.)
   - Answers are read up to 5 MB, within 30 seconds. What we send (a
     post, or an image for the media library or Webflow's storage) is at
     most 5 MB too: text, bytes, or a form (Webflow's asset uploads).
   - Webflow's upload address goes through here exactly as Webflow
     returned it, under the same rules as any client site.

   For local tests only (never in production), CONNECTIONS_ALLOW_LOCAL=1
   lets plain http and local addresses through, for a WordPress running
   on this machine.
   --------------------------------------------------------------- */

const MAX_BYTES = 5_000_000;
const TIMEOUT_MS = 30_000;

export class SiteAddressRefused extends Error {}

export const localSitesAllowed = () => process.env.NODE_ENV !== "production" && process.env.CONNECTIONS_ALLOW_LOCAL === "1";

function guardedLookup(hostname: string, options: dns.LookupOptions, callback: (error: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void) {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 4);
    const list = addresses as dns.LookupAddress[];
    if (!list.length || list.some((entry) => isPrivateAddress(entry.address))) {
      return callback(Object.assign(new Error(`${hostname} is a private address`), { code: "EBLOCKED" }), "", 4);
    }
    if (options.all) return callback(null, list);
    return callback(null, list[0].address, list[0].family);
  });
}

/** Checks a site address a client typed; returns it without a trailing slash. */
export function siteAddress(input: string): string {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
  } catch {
    throw new SiteAddressRefused("Enter the site's address, such as https://example.com");
  }
  const local = localSitesAllowed();
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new SiteAddressRefused("The site's address must start with https:// (a sign-in is never sent unencrypted).");
  if (url.username || url.password) throw new SiteAddressRefused("Leave the user name and password out of the address.");
  if (url.port && url.port !== "443" && !local) throw new SiteAddressRefused("Use the site's usual address, without a port number.");
  if (!local && (!url.hostname.includes(".") || net.isIP(url.hostname.replace(/^\[|\]$/g, "")))) throw new SiteAddressRefused("Enter the site's domain name, such as https://example.com");
  if (url.search || url.hash) throw new SiteAddressRefused("Enter just the site's address, without ? or #.");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function headerList(init: RequestInit): Record<string, string> {
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((value, name) => {
    headers[name] = value;
  });
  return headers;
}

/**
 * A request body as bytes, with the content type a form or file brings
 * (a form's boundary), so it can be sent with its length. Streams aren't taken.
 */
async function bodyBytes(body: RequestInit["body"]): Promise<{ bytes: Buffer; type: string | null } | null> {
  if (body === undefined || body === null) return null;
  if (typeof body === "string") return { bytes: Buffer.from(body, "utf8"), type: null };
  if (body instanceof ArrayBuffer) return { bytes: Buffer.from(body), type: null };
  if (ArrayBuffer.isView(body)) return { bytes: Buffer.from(body.buffer, body.byteOffset, body.byteLength), type: null };
  if (body instanceof FormData || body instanceof Blob || body instanceof URLSearchParams) {
    // The platform's own encoding (multipart with a boundary for a form), read back as bytes.
    const encoded = new Request("https://encode.invalid/", { method: "POST", body });
    return { bytes: Buffer.from(await encoded.arrayBuffer()), type: encoded.headers.get("content-type") };
  }
  throw new Error("siteFetch sends text, bytes or a form, not a stream");
}

/** A fetch for a client's site: guarded, no redirects followed (see above). */
export const siteFetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  siteAddress(url.origin); // the same rules for every request, not only the saved address
  const encoded = await bodyBytes(init.body);
  if (encoded && encoded.bytes.length > MAX_BYTES) throw new Error("That's too large to send to the site.");
  const body = encoded?.bytes ?? null;
  const sent = headerList(init);
  if (encoded?.type && !Object.keys(sent).some((name) => name.toLowerCase() === "content-type")) sent["content-type"] = encoded.type;
  const local = localSitesAllowed();
  return new Promise<Response>((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).request(
      url,
      {
        method: init.method ?? "GET",
        headers: { "user-agent": instance.userAgent, ...sent, ...(body ? { "content-length": String(body.length) } : {}) },
        lookup: local ? undefined : (guardedLookup as unknown as net.LookupFunction),
        timeout: TIMEOUT_MS,
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) {
            request.destroy(new Error("The site's answer was too large."));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          const headers = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
          }
          if (status >= 300 && status < 400) {
            if (init.redirect === "manual" && status !== 304) {
              resolve(new Response(null, { status, statusText: response.statusMessage, headers }));
              return;
            }
            reject(new SiteAddressRefused(`The site sent us on to ${headers.get("location") ?? "another address"}. Connect with the address it uses now.`));
            return;
          }
          const nullBody = status === 204 || status === 205 || status === 304;
          resolve(new Response(nullBody ? null : Buffer.concat(chunks), { status, statusText: response.statusMessage, headers }));
        });
        response.on("error", reject);
      },
    );
    request.on("timeout", () => request.destroy(new Error("The site didn't answer in time.")));
    request.on("error", (error: NodeJS.ErrnoException) => {
      reject(error.code === "EBLOCKED" ? new SiteAddressRefused("That address points inside a private network, so we can't connect to it.") : new Error(`Couldn't reach the site (${error.code ?? error.message}).`));
    });
    if (body) request.write(body);
    request.end();
  });
}) as typeof fetch;

const MAX_PAGE_REDIRECTS = 3;
const siteHost = (url: URL) => url.hostname.toLowerCase().replace(/^www\./, "");

/**
 * Reads a page of the brand's own site (a page found live, or one a fix
 * reads): as siteFetch, with no sign-in, following up to three redirects
 * that stay on the same site (with or without www, or a subdomain of
 * it), each one checked as the first. One off the site is refused.
 */
export async function sitePageFetch(input: string): Promise<{ url: string; html: string }> {
  let url = new URL(input);
  const home = siteHost(url);
  for (let hop = 0; hop <= MAX_PAGE_REDIRECTS; hop++) {
    const response = await siteFetch(url, { redirect: "manual", headers: { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" } });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new Error(`The site answered ${response.status}`);
      const next = new URL(location, url);
      const host = siteHost(next);
      if (host !== home && !host.endsWith(`.${home}`)) throw new SiteAddressRefused(`The site sent us on to ${next.origin}, off the site.`);
      url = next;
      continue;
    }
    if (response.status >= 400) throw new Error(`The site answered ${response.status}`);
    const type = response.headers.get("content-type");
    if (type && !/html|xml|text/i.test(type)) throw new Error(`Not a web page (${type})`);
    return { url: url.toString(), html: await response.text() };
  }
  throw new Error("The site sent us on too many times.");
}
