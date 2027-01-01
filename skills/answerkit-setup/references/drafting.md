# Drafting the brand files

Draft from what you read in `sources/site/`, the repository and the
evidence, in this order. Write the way the business would describe itself
to a new employee: plain, specific, no marketing adjectives. When in doubt,
leave it out and ask in the interview.

## profile.yaml

| Field | How to fill it |
|---|---|
| `name` | The brand as the site writes it in its logo, title and copy. |
| `aliases` | Other spellings in use: the legal name ("Acme Ltd"), the domain style ("Acme.io"), a common short form. Not invented variants. |
| `site` | Already set by `init`; correct it if `learn` was redirected elsewhere. |
| `domains` | The site's domain plus other domains or subdomains it clearly owns (shop, blog, app). |
| `summary` | One or two sentences: what it sells, to whom, where. Concrete nouns, no "leading", "innovative" or "best". |
| `audience` | The buyer: who they are, their size or situation. "Owners of online shops with 1 to 20 staff", not "businesses". |
| `offers` | Each product, plan or service, by the site's own name, with what it is in a line (`name`, `about`). Prices go in `facts.md`, in one place. |
| `customers` | Two to four groups of people who buy: a short `name`, `who` they are (role, size, situation), what each `wants` to get done, and two to four questions it `asks` before buying. Only groups the site or the owner speaks of; ask if unsure. |
| `why_us` | Three to five reasons customers choose it, close to the site's or the owner's words. Figures are proof, and go in `facts.md`. |
| `not_for` | Who it isn't for, when the site or the owner says so. |
| `markets` | Only what the site states: addresses, "serving ...", service areas, currencies. Empty if it sells anywhere. Ask if unclear. |
| `languages` | The languages the site is written in. `learn` prints the declared ones; check them against the pages. |
| `action` | The main call to action, from the site's buttons: "book a demo", "get a quote", "start a free trial". |
| `for_agents` | Only what the site or repository shows an agent or a developer can use: an API reference page, an OpenAPI file, an MCP server's address, an A2A agent card. Each with `name`, `url` (where it answers) and `about` (one line, the site's own words). Leave it empty and ask in the interview if unsure. |

## facts.md

- One fact per line, under the section it belongs to, ending with its
  source: `[source: https://example.com/pricing]` for a page, `[source: repo:
  content/about.md]` for a file, `[source: evidence:
  sources/evidence/2026-12-01-call.md]` for evidence.
- Keep the page's wording and numbers exactly: currency, period, "from" or
  "starting at", tax notes. Never round or convert.
- **What we sell:** each product or service, in a line each.
- **Prices:** every price the site shows. If the site shows none, write
  `- Prices aren't published. [unknown]`.
- **Proof:** named customers, numbers of customers or projects, awards,
  certifications, reviews and ratings with their platform, years in
  business. Only what a page shows.
- Claims the business makes about itself ("fastest", "award-winning") go
  under Proof only with their source, and only if a page says them.
- Aim for 15 to 40 facts. Twenty true lines beat sixty padded ones.
- Leave "From the owner" and "Never claim" for the interview.

## competitors.yaml

- Include a competitor only with a reason, and write it in `source`:
  named on the site (a comparison or "alternatives" page), named in the
  repository or evidence, named by the owner, or a well-known business
  selling the same thing to the same buyers in the same market.
- Three to eight is plenty. If you aren't confident, list none and ask.
- Add `aliases` and `domains` you're sure of, so tracking can spot them.

## questions.yaml

Write 10 to 25 questions a potential buyer would type into ChatGPT or
Perplexity while choosing a provider like this one.

- **Never include the business's own name.** The point is to see whether AI
  recommends it unprompted.
- Write them the way a buyer would: plain, specific, sometimes with context
  ("I run a 10-person accounting firm in Dubai ...").
- Mix intents, mostly `recommendation` ("which ... should I use / hire"),
  plus `comparison`, `alternatives` (naming a competitor is fine),
  `pricing`, and `problem` (a problem the business solves, where a provider
  would be recommended).
- If the business is local, name the city or country in most questions.
- Each question must make sense on its own.
- If the site is in more than one language, write some questions in each,
  with `language:` set.
- Set `source`: the page or evidence the question came from, or "drafted
  from the website" when it's your judgement.
- Give each question a `topic`: three to six topics in all, named the way
  the owner talks about what they sell ("pricing", "small teams",
  "switching from spreadsheets"). The report shows the rate per topic.
  Use `tags` only for a cut the owner asks for (a market, a product line).

## voice.md

1. Pick three to five pages of real prose: the about page, a service page,
   one or two blog posts. Not the pricing table or the home page alone.
2. Run `npx answerkit voice <page> <page> ...` (web addresses, or files in
   `sources/site/`).
3. Fill in the template:
   - **Tone:** three to five words, each with a short phrase quoted from
     the pages that shows it.
   - **Reading level:** the measurements in plain words ("short sentences,
     about 14 words; plain English; speaks to the reader as 'you'").
   - **Words we use:** the product and service terms, and the words and
     phrases the measurement shows they lean on.
   - **Words we avoid:** only what the owner says, or a pattern you can
     show (for example, no exclamation marks anywhere). Otherwise ask.
   - **Pages that sound like us:** the pages you measured, as links.
