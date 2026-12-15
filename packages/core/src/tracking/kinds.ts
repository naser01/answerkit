import { nameKey } from "./mentions.ts";

/**
 * What kind of site and page each cited source is, by rules: the brand
 * files, a list of well-known sites shipped with the kit, and the page's
 * address and title. No AI, so it applies to every stored check at once.
 * The owner's corrections (tracking.yaml, `kinds:`) win over the rules.
 */

export const SITE_KINDS = ["yours", "competitor", "reviews", "forums", "news", "reference", "social", "edu", "company", "other"] as const;
export type SiteKind = (typeof SITE_KINDS)[number];

export const SITE_KIND_LABELS: Record<SiteKind, string> = {
  yours: "Your site",
  competitor: "A competitor's",
  reviews: "Reviews and directories",
  forums: "Forums and communities",
  news: "News and magazines",
  reference: "Reference",
  social: "Video and social",
  edu: "Government and education",
  company: "Another company's",
  other: "Other",
};

export const PAGE_KINDS = ["home", "product", "pricing", "comparison", "best-of", "alternatives", "review", "discussion", "how-to", "article", "documentation"] as const;
export type SourcePageKind = (typeof PAGE_KINDS)[number];

export const PAGE_KIND_LABELS: Record<SourcePageKind, string> = {
  home: "home page",
  product: "product",
  pricing: "pricing",
  comparison: "comparison",
  "best-of": "a “best of” list",
  alternatives: "alternatives",
  review: "review",
  discussion: "discussion",
  "how-to": "how-to",
  article: "article",
  documentation: "documentation",
};

/**
 * Well-known sites, by registrable domain (a subdomain matches its parent).
 * Kept short on purpose: what isn't here is read from the brand files, the
 * address and the title, and the owner corrects the rest.
 */
const KNOWN: Record<Exclude<SiteKind, "yours" | "competitor" | "company" | "other">, string[]> = {
  reviews: [
    "g2.com", "capterra.com", "capterra.co.uk", "getapp.com", "softwareadvice.com", "trustradius.com", "trustpilot.com", "producthunt.com",
    "clutch.co", "goodfirms.co", "sortlist.com", "designrush.com", "themanifest.com", "upcity.com", "agencyspotter.com", "yelp.com",
    "tripadvisor.com", "gartner.com", "saasworthy.com", "alternativeto.net", "crozdesk.com", "softwaresuggest.com", "sourceforge.net",
    "slashdot.org", "saashub.com", "featuredcustomers.com", "peerspot.com", "apps.apple.com", "play.google.com", "chromewebstore.google.com",
    "apps.shopify.com", "marketplace.atlassian.com", "zapier.com/apps", "bbb.org", "glassdoor.com", "angi.com", "houzz.com", "thumbtack.com",
    "bark.com", "checkatrade.com", "yell.com", "expertise.com", "consumerreports.org", "wirecutter.com",
  ],
  forums: [
    "reddit.com", "quora.com", "stackoverflow.com", "stackexchange.com", "superuser.com", "serverfault.com", "askubuntu.com",
    "news.ycombinator.com", "indiehackers.com", "dev.to", "hashnode.com", "discord.com", "community.hubspot.com", "tripadvisor.co.uk",
    "warriorforum.com", "blackhatworld.com", "growthhackers.com", "lobste.rs", "slashdot.org/story", "mumsnet.com", "lemmy.world",
  ],
  news: [
    "forbes.com", "techcrunch.com", "theverge.com", "wired.com", "nytimes.com", "bbc.com", "bbc.co.uk", "cnn.com", "reuters.com",
    "bloomberg.com", "businessinsider.com", "inc.com", "entrepreneur.com", "fastcompany.com", "zdnet.com", "techradar.com", "pcmag.com",
    "cnet.com", "tomsguide.com", "theguardian.com", "wsj.com", "ft.com", "kiplinger.com", "venturebeat.com", "searchengineland.com",
    "searchenginejournal.com", "searchengineroundtable.com", "marketingweek.com", "adweek.com", "thedrum.com", "digiday.com", "axios.com",
    "cnbc.com", "theatlantic.com", "economist.com", "fortune.com", "time.com", "usatoday.com", "washingtonpost.com", "independent.co.uk",
    "telegraph.co.uk", "huffpost.com", "mashable.com", "engadget.com", "arstechnica.com", "theregister.com", "computerworld.com",
    "techrepublic.com", "makeuseof.com", "lifehacker.com", "howtogeek.com", "digitaltrends.com", "nerdwallet.com", "investopedia.com/articles",
    "smashingmagazine.com", "uxdesign.cc", "creativebloq.com", "itsnicethat.com", "dezeen.com", "archdaily.com", "hbr.org", "sifted.eu",
  ],
  reference: [
    "wikipedia.org", "wikimedia.org", "wikihow.com", "britannica.com", "investopedia.com", "merriam-webster.com", "dictionary.com",
    "cambridge.org", "oxfordlearnersdictionaries.com", "w3.org", "developer.mozilla.org", "schema.org", "ietf.org", "rfc-editor.org",
    "iso.org", "llmstxt.org", "statista.com", "ourworldindata.org", "arxiv.org", "scholar.google.com", "pubmed.ncbi.nlm.nih.gov",
  ],
  social: [
    "youtube.com", "youtu.be", "vimeo.com", "tiktok.com", "instagram.com", "facebook.com", "x.com", "twitter.com", "linkedin.com",
    "pinterest.com", "threads.net", "bsky.app", "medium.com", "substack.com", "twitch.tv", "snapchat.com", "tumblr.com", "behance.net",
    "dribbble.com", "spotify.com", "podcasts.apple.com", "mastodon.social",
  ],
  edu: ["europa.eu", "who.int", "un.org", "oecd.org", "worldbank.org", "nih.gov", "nist.gov", "ftc.gov", "gov.uk", "nhs.uk"],
};

/** A site's host, lowercased, without "www.". */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** True when `host` is `domain` or one of its subdomains. */
const under = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** Known sites can name a path too ("zapier.com/apps"): the longest match wins. */
function knownKind(url: string): SiteKind | null {
  const host = hostOf(url);
  if (!host) return null;
  let path = "";
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    // keep ""
  }
  let best: { kind: SiteKind; length: number } | null = null;
  for (const [kind, entries] of Object.entries(KNOWN) as [SiteKind, string[]][]) {
    for (const entry of entries) {
      const slash = entry.indexOf("/");
      const domain = slash < 0 ? entry : entry.slice(0, slash);
      const prefix = slash < 0 ? "" : entry.slice(slash);
      if (!under(host, domain) || (prefix && !path.startsWith(prefix))) continue;
      if (!best || entry.length > best.length) best = { kind, length: entry.length };
    }
  }
  return best?.kind ?? null;
}

/** Government and education, by the address alone. */
function officialSite(host: string) {
  return /\.(gov|edu|mil|int)(\.[a-z]{2})?$/.test(host) || /\.(ac|gov|govt|gouv|gob|go|edu)\.[a-z]{2}$/.test(host) || /^(gov|gouv|gob)\./.test(host);
}

/** Community software and the addresses forums live at. */
function forumAddress(host: string, path: string) {
  return /^(community|forum|forums|discuss|discussions|answers|boards)\./.test(host) || /\/(community|forum|forums|discuss|discussions|threads?|t)\/[^/]+/.test(path);
}

const squash = (text: string) => text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * The words a brand's own site would carry in its address: "Siege Media" →
 * "siegemedia", "Omniscient Digital" → "omniscient". Short names (under
 * three letters) are left out, to avoid false matches.
 */
export function brandWords(names: string[]): string[] {
  return [...new Set(names.flatMap((name) => [squash(name), squash(nameKey(name))]).filter((word) => word.length >= 3))];
}

/** True when a host's labels look like one of the brands' names (beomniscient.com → Omniscient Digital). */
export function looksLikeBrandSite(host: string, words: string[]) {
  const labels = host.toLowerCase().split(".").slice(0, -1).map((label) => label.replace(/-/g, ""));
  return labels.some((label) => words.some((word) => label === word || (word.length >= 6 && label.includes(word)) || (label.length >= 5 && word.startsWith(label))));
}

export type KindContext = {
  /** Your domains (profile.yaml). */
  own: string[];
  /** Tracked competitors' domains and names. */
  competitors: { name: string; aliases: string[]; domains: string[] }[];
  /** Companies and products the answers name (agencies and software), whose own sites are "another company's". */
  companies: string[];
  /** The owner's corrections: a domain or a page address, and its kind. */
  corrections?: Corrections;
};

export type Corrections = { sites: Record<string, SiteKind>; pages: Record<string, SourcePageKind> };

export const NO_CORRECTIONS: Corrections = { sites: {}, pages: {} };

/** A page address as corrections key it: no fragment, no trailing slash, host lowercased, no "www.". */
export function addressKey(url: string) {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.hostname.toLowerCase().replace(/^www\./, "")}${path}${parsed.search}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

/** Builds the reader once per report: the brand words are worked out once. */
export function kindReader(context: KindContext) {
  const corrections = context.corrections ?? NO_CORRECTIONS;
  const correctedSites = Object.entries(corrections.sites).map(([domain, kind]) => [domain.toLowerCase().replace(/^www\./, ""), kind] as const);
  const correctedPages = new Map(Object.entries(corrections.pages).map(([url, kind]) => [addressKey(url.includes("://") ? url : `https://${url}`), kind]));
  const own = context.own.map((domain) => domain.toLowerCase().replace(/^www\./, ""));
  const rivalDomains = context.competitors.flatMap((brand) => brand.domains.map((domain) => domain.toLowerCase().replace(/^www\./, "")));
  const rivalWords = brandWords(context.competitors.flatMap((brand) => [brand.name, ...brand.aliases]));
  const companyWords = brandWords(context.companies);
  const siteCache = new Map<string, SiteKind>();

  function site(url: string): SiteKind {
    const host = hostOf(url.includes("://") ? url : `https://${url}`);
    if (!host) return "other";
    const corrected = correctedSites.filter(([domain]) => under(host, domain)).sort((a, b) => b[0].length - a[0].length)[0];
    if (corrected) return corrected[1];
    const cached = siteCache.get(url);
    if (cached) return cached;
    let path = "";
    try {
      path = new URL(url.includes("://") ? url : `https://${url}`).pathname.toLowerCase();
    } catch {
      // keep ""
    }
    const kind: SiteKind = own.some((domain) => under(host, domain))
      ? "yours"
      : rivalDomains.some((domain) => under(host, domain)) || looksLikeBrandSite(host, rivalWords)
        ? "competitor"
        : (knownKind(url) ??
          (officialSite(host)
            ? "edu"
            : forumAddress(host, path)
              ? "forums"
              : looksLikeBrandSite(host, companyWords)
                ? "company"
                : "other"));
    siteCache.set(url, kind);
    return kind;
  }

  function page(url: string, title: string | null): SourcePageKind {
    const corrected = correctedPages.get(addressKey(url));
    if (corrected) return corrected;
    return pageKindOf(url, title, site(url));
  }

  return { site, page };
}

/** App stores list one app a page: a competitor's app there is its product page, not a list to join. */
const APP_STORES = /(^|\.)(apps\.apple\.com|play\.google\.com|chromewebstore\.google\.com|apps\.shopify\.com|marketplace\.atlassian\.com|appsource\.microsoft\.com)$/;

/** The kind of a page, from its address and title and the kind of its site. Exported for tests. */
export function pageKindOf(url: string, title: string | null, siteKind: SiteKind): SourcePageKind {
  let host = "";
  let path = "/";
  try {
    const parsed = new URL(url);
    host = parsed.hostname.toLowerCase();
    path = decodeURIComponent(parsed.pathname).toLowerCase();
  } catch {
    // keep the defaults
  }
  const words = `${path.replace(/[-_/.]+/g, " ")} ${(title ?? "").toLowerCase()}`;
  const has = (pattern: RegExp) => pattern.test(words);

  if (APP_STORES.test(host) && !has(/\bbest\b|\btop \d+\b/)) return "product";
  if (siteKind === "forums" || /\/comments\/|\/questions\/\d|\/discussions?\/|\/threads?\/|\/t\/[^/]+\/\d+/.test(path)) return "discussion";
  if (/^(docs|help|support|developers?|dev|learn|kb|knowledge|api|manual|guide)\./.test(host) || /\/(docs|documentation|help|support|kb|knowledge-?base|api-?reference|reference|manual|hc)(\/|$)/.test(path)) return "documentation";
  if (has(/\bpricing\b|\bprices?\b|\bplans\b|\bcost(s)?\b/) && !has(/\bbest\b|\btop \d+\b/)) return "pricing";
  if (has(/\balternatives?\b/)) return "alternatives";
  if (has(/\bvs\b|\bversus\b|\bcompar(e|ed|ison|ing)\b/)) return "comparison";
  if (has(/\bbest\b|\btop \d+\b|\b\d+ (best|top)\b|\btop rated\b|\bleading\b.*\b(tools|software|apps|agencies|companies|providers)\b/)) return "best-of";
  if (has(/\breviews?\b|\brating(s)?\b/) || (siteKind === "reviews" && /\/(products?|p|app|apps|review|company|profile)\//.test(path))) return "review";
  if (has(/\bhow to\b|\bguide\b|\btutorial\b|\bstep by step\b|\bchecklist\b|\btemplate\b/)) return "how-to";
  if (path === "/" || path === "" || /^\/(index\.html?|home|[a-z]{2}(-[a-z]{2})?)\/?$/.test(path)) return siteKind === "reviews" ? "best-of" : "home";
  if (siteKind === "reviews") return "best-of";
  if (siteKind === "news" || siteKind === "reference" || siteKind === "edu" || siteKind === "social") return "article";
  if (/\/(blog|news|articles?|insights|resources|stories|posts?|magazine|journal|learn|academy)\//.test(path) || /\/20\d\d\//.test(path)) return "article";
  // Product and landing pages, including those for one audience ("/for/photographers", "/industries/legal").
  if (/\/(features?|products?|solutions?|services?|platform|use-cases?|integrations?|apps?|tools?|software|agency|templates?|for|industries)(\/|$)/.test(path)) return "product";
  // A short address on a company's own site is most often a product or service page; a long slug, an article.
  const segments = path.split("/").filter(Boolean);
  const slugWords = (segments.at(-1) ?? "").split(/[-_]+/).filter(Boolean).length;
  if ((siteKind === "competitor" || siteKind === "company" || siteKind === "yours") && segments.length <= 1 && slugWords <= 3) return "product";
  return "article";
}

/**
 * Where getting your name in is a real move: not your page or a competitor's
 * or another company's own, not documentation, a price list or a home page,
 * not one app's page in an app store. A directory's product page counts (a
 * profile to claim); on a site of unknown kind, only lists, comparisons,
 * reviews and threads do.
 */
export function placeable(siteKind: SiteKind, pageKind: SourcePageKind, url = "") {
  if (siteKind === "yours" || siteKind === "competitor" || siteKind === "company") return false;
  if (pageKind === "documentation" || pageKind === "pricing" || pageKind === "home") return false;
  if (APP_STORES.test(hostOf(url))) return pageKind === "best-of";
  if (pageKind === "product") return siteKind === "reviews";
  if (siteKind === "other" || siteKind === "edu") return ["best-of", "alternatives", "comparison", "review", "discussion"].includes(pageKind);
  return true;
}

/** What to do about a page that names competitors and not you, by its kind. */
export function moveFor(siteKind: SiteKind, pageKind: SourcePageKind): { move: string; short: string } {
  if (siteKind === "competitor" || siteKind === "company") {
    return pageKind === "comparison" || pageKind === "alternatives"
      ? { move: "write the better page: your own comparison, fair to both", short: "Write the better page" }
      : { move: "write the better page on the same question", short: "Write the better page" };
  }
  if (pageKind === "discussion") return { move: "answer in the thread, as the maker, saying so", short: "Answer in the thread" };
  if (siteKind === "reviews") return { move: "get listed: claim the profile and ask customers for reviews", short: "Get listed" };
  if (siteKind === "reference") return { move: "correct the entry, with a source anyone can check", short: "Correct the entry" };
  if (pageKind === "best-of" || pageKind === "alternatives" || pageKind === "comparison" || pageKind === "review") {
    return siteKind === "news" || siteKind === "social"
      ? { move: "pitch the writer, with numbers they can use", short: "Pitch the writer" }
      : { move: "get listed: ask the editor to add you", short: "Get listed" };
  }
  if (siteKind === "news" || siteKind === "social" || pageKind === "article") return { move: "pitch the writer, with numbers they can use", short: "Pitch the writer" };
  return { move: "write the better page on the same question", short: "Write the better page" };
}
