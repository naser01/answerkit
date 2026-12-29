/**
 * A browser with JavaScript off, for tests against the running site
 * (npm run dev on port 3100, or BROWSER_SITE): it reads each page's HTML,
 * fills in its forms and posts them, keeping the cookies the site sets.
 */

export const SITE = process.env.BROWSER_SITE ?? "http://[::1]:3100";

export const decode = (text: string) =>
  text.replace(/&(quot|amp|lt|gt|#39|#x27|apos);/g, (_, entity: string) => ({ quot: '"', amp: "&", lt: "<", gt: ">", "#39": "'", "#x27": "'", apos: "'" })[entity] ?? "");
const attribute = (tag: string, name: string) => {
  const match = tag.match(new RegExp(`\\s${name.replace(/[$]/g, "\\$")}="([^"]*)"`));
  return match ? decode(match[1]) : null;
};

export class Browser {
  cookies = new Map<string, string>();

  private remember(response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...rest] = line.split(";");
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      const expired = rest.some((part) => /max-age=0\b/i.test(part.trim()) || /expires=Thu, 01 Jan 1970/i.test(part.trim()));
      if (expired || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  private headers(extra: Record<string, string> = {}) {
    return { cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "), ...extra };
  }

  async get(url: string) {
    const response = await fetch(`${SITE}${url}`, { headers: this.headers(), redirect: "manual", signal: AbortSignal.timeout(120_000) });
    this.remember(response);
    return { status: response.status, location: response.headers.get("location"), html: await response.text() };
  }

  /** Posts the form on `url` that `pick` chooses, with its fields as they are and `fill`, as the browser would. */
  async submit(url: string, html: string, pick: (form: string) => boolean, fill: Record<string, string> = {}) {
    const form = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map((match) => match[0]).find(pick);
    if (!form) throw new Error(`No such form on ${url}`);
    const data = new FormData();
    for (const [tag] of form.matchAll(/<input\b[^>]*>/g)) {
      const name = attribute(tag, "name");
      if (name && !(name in fill)) data.append(name, attribute(tag, "value") ?? "");
    }
    for (const [, tag, body] of form.matchAll(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/g)) {
      const name = attribute(tag, "name");
      // A browser drops the one line break that follows <textarea>.
      if (name && !(name in fill)) data.append(name, decode(body).replace(/^\r?\n/, ""));
    }
    for (const [name, value] of Object.entries(fill)) data.append(name, value);
    const action = attribute(form.slice(0, form.indexOf(">") + 1), "action") || url;
    const response = await fetch(`${SITE}${action.startsWith("/") ? action : url}`, {
      method: "POST",
      body: data,
      headers: this.headers({ origin: SITE }),
      redirect: "manual",
      signal: AbortSignal.timeout(120_000),
    });
    this.remember(response);
    return { status: response.status, location: response.headers.get("location"), html: await response.text() };
  }

  async signIn(email: string, password: string) {
    const page = await this.get("/login");
    const result = await this.submit("/login", page.html, (form) => form.includes('name="password"'), { email, password });
    return result;
  }
}

export const notice = (location: string | null) => {
  const value = location ? new URL(location, SITE).searchParams.get("notice") : null;
  return value ?? "";
};
export const text = (html: string) => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
