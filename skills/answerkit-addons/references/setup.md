# Setting up the add-ons

## Keyword data (DataForSEO)

Only for owners who have a DataForSEO account or want one: nothing else in
the kit needs it. New topics for the plan and Google's AI answers (Gemini
answering from Google Search) work without it.

1. Make an account at dataforseo.com and add funds (new accounts get a
   small free credit).
2. In app.dataforseo.com > API Access, copy the API login and API password.
   The password there isn't the account password.
3. The owner types them into `.env`:

   ```text
   DATAFORSEO_LOGIN=...
   DATAFORSEO_PASSWORD=...
   ```

4. Optionally, set where searches are counted in `answerkit.yaml`. The
   location uses DataForSEO's location names; the language defaults to
   the profile's first language.

   ```yaml
   keywords:
     location: United Kingdom
     language: en
   ```

What it costs, at DataForSEO's list prices: search volume is $0.075 a
call (up to 100 terms), difficulty $0.01 a call plus $0.0001 a term, and
top results (`--serp`) $0.002 a term. The command quotes before it
spends, and logs what DataForSEO reports each call cost.

## AI visits (Google Analytics 4)

1. Set up the Google service account as for Search Console
   (`GOOGLE_SERVICE_ACCOUNT_FILE` in `.env`). In its Google Cloud
   project, enable the "Google Analytics Data API".
2. In Google Analytics, go to Admin > Property access management and add
   the service account's email as a Viewer.
3. Put the property's number (Admin > Property details) in `answerkit.yaml`:

   ```yaml
   analytics: "123456789"
   ```

A visit counts as AI when its source is a known assistant (chatgpt.com,
perplexity.ai, gemini.google.com, copilot.microsoft.com, claude.ai and
others), or when Google files it under its own "AI Assistant" channel.
The report covers the 28 days to the day before each check.

## Bing Webmaster Tools

1. Add and verify the site in Bing Webmaster Tools (bing.com/webmasters).
   It can import the site from Google Search Console.
2. In Settings > API access, generate an API key. The owner types it into
   `.env`:

   ```text
   BING_WEBMASTER_API_KEY=...
   ```

3. Put the site in `answerkit.yaml` exactly as Bing lists it:

   ```yaml
   bing: https://example.com/
   ```

Bing's search data also feeds Copilot and ChatGPT search. The report
covers the 28 days before each check, from Bing's weekly rows.

## Speed for real visitors (Chrome UX Report)

1. In Google Cloud (console.cloud.google.com), pick or create a project
   and enable the Chrome UX Report API.
2. Under APIs & Services > Credentials, create an API key; restricting it
   to the Chrome UX Report API is wise. The owner types it into `.env`:

   ```text
   CRUX_API_KEY=...
   ```

The next `npx answerkit audit` adds a "Speed for real visitors" section:
what Chrome users saw over the last 28 days for the whole site and up to
ten pages (the ones Google shows most, then the key pages), rated as
Google's Core Web Vitals rate them. Pages with too few visits have no
data, and the report says so.

## AI crawler report

Get the access logs from wherever the site is served:

- **nginx or Apache:** `/var/log/nginx/access.log*` or
  `/var/log/apache2/access.log*` in the default "combined" format (`.gz`
  rotations work too).
- **Cloudflare:** Logpush to a file or bucket with the fields ClientIP,
  ClientRequestUserAgent, ClientRequestURI, EdgeResponseStatus and
  EdgeStartTimestamp (JSON lines).
- **CloudFront and IIS:** standard logs; the `#Fields` line is read.
- **Vercel:** a log drain in JSON.

Run `npx answerkit crawlers <files...>`. The first run fetches the
published address lists from OpenAI, Perplexity, Google, Bing and Apple,
and keeps them for a week in `cache/`. Add `--offline` to skip that.
Anthropic and the other crawlers in the report publish no address lists,
so their requests are "by name only".

Logs can hold visitors' addresses. Keep them out of git; the report
itself holds only crawler requests.

## Assistant connector (MCP)

Claude Desktop: in Settings > Developer > Edit Config, add this to
`claude_desktop_config.json`, then restart:

```json
{
  "mcpServers": {
    "answerkit": {
      "command": "npx",
      "args": ["-y", "answerkit", "mcp", "--dir", "C:\\path\\to\\answerkit"]
    }
  }
}
```

Claude Code: `claude mcp add answerkit -- npx -y answerkit mcp --dir /path/to/answerkit`.

Any other MCP client: run `npx answerkit mcp --dir <workspace>` over stdio.

It offers three tools: `answerkit_list` and `answerkit_read` read the
workspace (never `.env` or key files), and `answerkit` runs one command
on it. `run`, `publish`, `published`, and `check` or `keywords` with
`--yes` need `confirm: true`, which the assistant sets only after the
owner says yes. Installing or removing schedules isn't available.
