import type { PageKind } from "../site.ts";
import type { AuditFinding } from "./checks.ts";
import type { PageFacts } from "./page.ts";

/**
 * Structured data (JSON-LD): present, valid, complete for the types
 * search engines use, and saying the same as the page. Data that claims
 * a price or an answer the page doesn't show is worse than none: search
 * engines can ignore or penalise it, and assistants may repeat it.
 * Microdata and RDFa are noted but not checked.
 */

type Item = Record<string, unknown>;
type Problem = { url: string; detail: string };

const typesOf = (item: Item): string[] => {
  const raw = item["@type"];
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  return list.map((type) => String(type).replace(/^(https?:\/\/schema\.org\/|schema:)/i, ""));
};
const isObject = (value: unknown): value is Item => typeof value === "object" && value !== null && !Array.isArray(value);
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const has = (item: Item, key: string) => {
  const value = item[key];
  return value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && !value.length);
};

/** Top-level items of a JSON-LD block, including the members of an @graph. */
export function jsonLdItems(value: unknown): Item[] {
  const out: Item[] = [];
  for (const entry of asList(value)) {
    if (!isObject(entry)) continue;
    if (Array.isArray(entry["@graph"])) out.push(...jsonLdItems(entry["@graph"]));
    if (entry["@type"] !== undefined) out.push(entry);
  }
  return out;
}

const normalise = (value: string) =>
  value
    .toLowerCase()
    .replace(/<[^>]+>/g, " ")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();

/** Whether the page visibly says this text (its first 80 characters, ignoring case and spacing). */
export function visiblySays(visibleText: string, value: string) {
  const needle = normalise(value).slice(0, 80);
  return !needle || normalise(visibleText).includes(needle);
}

/** Whether the page visibly shows this price, in any usual format (49, 49.00, 1,299, 1.299,00, 1 299). */
export function showsPrice(visibleText: string, price: unknown) {
  const number = typeof price === "number" ? price : Number(String(price).replace(/[^\d.]/g, ""));
  if (!Number.isFinite(number)) return true;
  if (number === 0) return /\bfree\b|\b0([.,]00)?\b/i.test(visibleText);
  const whole = Math.trunc(number);
  const cents = Math.round((number - whole) * 100);
  const groups = (separator: string) => String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, separator);
  const wholes = [...new Set([String(whole), groups(","), groups("."), groups(" "), groups(" "), groups(" ")])];
  const decimals = String(cents).padStart(2, "0");
  const forms = cents ? wholes.flatMap((form) => [`${form}.${decimals}`, `${form},${decimals}`]) : [...wholes, ...wholes.flatMap((form) => [`${form}.00`, `${form},00`])];
  return forms.some((form) => new RegExp(`(^|[^\\d.,])${form.replace(/[.\s  ]/g, (char) => (char === "." ? "\\." : "\\s"))}(?![\\d]|[.,]\\d)`).test(visibleText));
}

const ORGANIZATIONS = new Set(["Organization", "Corporation", "LocalBusiness", "ProfessionalService", "OnlineBusiness", "OnlineStore", "Store", "NGO", "EducationalOrganization", "MedicalBusiness", "Restaurant"]);
const ARTICLES = new Set(["Article", "BlogPosting", "NewsArticle", "TechArticle", "Report"]);

export function checkStructuredData(pages: { url: string; kind: PageKind; facts: PageFacts }[]) {
  const invalid: Problem[] = [];
  const incomplete: Problem[] = [];
  const mismatch: Problem[] = [];
  const affected = new Set<string>();
  let home: { url: string; facts: PageFacts } | null = null;

  for (const page of pages) {
    if (page.kind === "home") home = page;
    const visible = page.facts.visibleText;
    const missing = (type: string, keys: string[]) => incomplete.push({ url: page.url, detail: `${type} is missing ${keys.join(" and ")}` });

    const checkOffer = (offer: Item, owner: string) => {
      const types = typesOf(offer);
      const aggregate = types.includes("AggregateOffer");
      const price = aggregate ? (offer.lowPrice ?? offer.price) : offer.price;
      const specification = asList(offer.priceSpecification).find(isObject);
      const priceValue = price ?? specification?.price;
      if (priceValue === undefined) missing(`${owner}'s offer`, [aggregate ? "lowPrice" : "price"]);
      if (!has(offer, "priceCurrency") && !(specification && has(specification, "priceCurrency"))) missing(`${owner}'s offer`, ["priceCurrency"]);
      if (priceValue !== undefined && !showsPrice(visible, priceValue)) {
        mismatch.push({ url: page.url, detail: `${owner} says the price is ${text(priceValue)}${text(offer.priceCurrency) ? ` ${text(offer.priceCurrency)}` : ""}, but the page doesn't show that price` });
      }
    };
    const checkRating = (rating: Item, owner: string) => {
      if (!has(rating, "ratingValue") || (!has(rating, "ratingCount") && !has(rating, "reviewCount"))) {
        missing(`${owner}'s aggregateRating`, [!has(rating, "ratingValue") ? "ratingValue" : "ratingCount or reviewCount"]);
      }
    };

    for (const block of page.facts.jsonLd) {
      if (block.error) {
        invalid.push({ url: page.url, detail: `a JSON-LD block isn't valid JSON (${block.error.slice(0, 80)})` });
        continue;
      }
      const items = jsonLdItems(block.value);
      if (!items.length) {
        invalid.push({ url: page.url, detail: "a JSON-LD block has no @type, so it describes nothing" });
        continue;
      }
      for (const item of items) {
        const types = typesOf(item);
        const name = text(item.name);
        if (types.some((type) => ORGANIZATIONS.has(type)) && !name) missing(types[0], ["name"]);
        if (types.includes("LocalBusiness") && !has(item, "address")) missing("LocalBusiness", ["address"]);
        if (types.includes("Product")) {
          if (!name) missing("Product", ["name"]);
          else if (!visiblySays(visible, name)) mismatch.push({ url: page.url, detail: `Product "${name}" isn't named on the page` });
          if (!has(item, "offers") && !has(item, "review") && !has(item, "aggregateRating")) missing("Product", ["offers, review or aggregateRating"]);
          for (const offer of asList(item.offers).filter(isObject)) checkOffer(offer, `Product "${name || "?"}"`);
          for (const rating of asList(item.aggregateRating).filter(isObject)) checkRating(rating, `Product "${name || "?"}"`);
        }
        if (types.includes("Offer") || types.includes("AggregateOffer")) checkOffer(item, types[0]);
        if (types.includes("AggregateRating")) checkRating(item, "Page");
        if (types.includes("FAQPage")) {
          const questions = asList(item.mainEntity).filter(isObject);
          if (!questions.length) missing("FAQPage", ["mainEntity (the questions)"]);
          for (const question of questions) {
            const asked = text(question.name);
            const answer = asList(question.acceptedAnswer).find(isObject);
            if (!asked || !answer || !text(answer.text)) {
              missing("FAQPage question", [!asked ? "name" : "acceptedAnswer.text"]);
              continue;
            }
            if (!visiblySays(visible, asked)) mismatch.push({ url: page.url, detail: `FAQ question "${asked.slice(0, 80)}" isn't on the page` });
          }
        }
        if (types.some((type) => ARTICLES.has(type))) {
          const headline = text(item.headline);
          if (!headline) missing(types[0], ["headline"]);
          else if (!visiblySays(visible, headline)) mismatch.push({ url: page.url, detail: `${types[0]} headline "${headline.slice(0, 80)}" isn't on the page` });
        }
        if (types.includes("BreadcrumbList") && !asList(item.itemListElement).length) missing("BreadcrumbList", ["itemListElement"]);
        if (types.includes("Event")) {
          const lacking = ["name", "startDate", "location"].filter((key) => !has(item, key));
          if (lacking.length) missing("Event", lacking);
        }
      }
    }
  }

  const findings: AuditFinding[] = [];
  const group = (problems: Problem[]) => problems.map((problem) => ({ url: problem.url, detail: problem.detail }));
  for (const problem of [...invalid, ...incomplete, ...mismatch]) affected.add(problem.url);
  if (invalid.length) {
    findings.push({
      id: "structured-data-invalid",
      severity: "high",
      scope: "pages",
      title: "Structured data that can't be read.",
      why: "Broken JSON-LD is ignored completely, so whatever it was meant to say is lost.",
      fix: "Fix the JSON (a stray comma or quote is the usual cause) and check it with Google's Rich Results Test.",
      pages: group(invalid),
    });
  }
  if (mismatch.length) {
    findings.push({
      id: "structured-data-mismatch",
      severity: "high",
      scope: "pages",
      title: "Structured data says something the page doesn't.",
      why: "Search engines expect structured data to match the visible page; when it doesn't, they ignore it or treat it as spam, and assistants may repeat the wrong detail.",
      fix: "Make the structured data say exactly what the page shows (update the price, question or name), generated from the same source as the page if you can.",
      pages: group(mismatch),
    });
  }
  if (incomplete.length) {
    findings.push({
      id: "structured-data-incomplete",
      severity: "medium",
      scope: "pages",
      title: "Structured data is missing properties search engines need.",
      why: "Without them the markup isn't eligible for rich results and says less than it could.",
      fix: "Add the missing properties listed for each page.",
      pages: group(incomplete),
    });
  }
  if (home && !home.facts.jsonLd.length && !home.facts.otherMarkup) {
    findings.push({
      id: "structured-data-none",
      severity: "low",
      scope: "pages",
      title: "The home page has no structured data.",
      why: "Organization markup (your name, logo, site and profiles) helps search engines and assistants identify the business behind the site.",
      fix: 'Add a JSON-LD block with "@type": "Organization" and your name, url, logo and sameAs links to your official profiles.',
      pages: [{ url: home.url }],
    });
  }
  return { findings, pages: affected };
}
