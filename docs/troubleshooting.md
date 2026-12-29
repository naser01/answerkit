# When something goes wrong

Start with `npx answerkit doctor`. It checks Node.js, every workspace
file, the keys and git, and says what to fix in plain words. It never
prints a key and never spends anything.

## Installing and running

| What you see | What to do |
|---|---|
| `Answerkit needs Node.js 22 or newer` | Install the current LTS from [nodejs.org](https://nodejs.org) (Windows: `winget install OpenJS.NodeJS.LTS`; macOS: `brew install node`) and open a new terminal. |
| PowerShell: `npx.ps1 cannot be loaded because running scripts is disabled` | Type `npx.cmd` instead of `npx`, or use Command Prompt. |
| `npm error 404 Not Found - GET https://registry.npmjs.org/answerkit` | Answerkit isn't on npm yet: use the command in [setup.md](../setup.md#2-the-command). |
| `EACCES` errors from npm on macOS | Node.js was installed for another user; reinstall it with Homebrew. |
| `npm error code ECONNRESET` or `ETIMEDOUT` behind a company network | Set the proxy: `npm config set proxy http://proxy:port` and `npm config set https-proxy http://proxy:port`. |
| `There's no workspace at ...` | Run the command in the folder that holds `answerkit/`, or pass `--dir path/to/answerkit`. |
| `answerkit open` can't fetch the portal | It comes from github.com the first time a version is used. Behind a proxy or offline, download `answerkit-app-<version>.tgz` from [the release](https://github.com/naser01/answerkit/releases) and set `ANSWERKIT_APP_FILE` to it (or `ANSWERKIT_RELEASES` to a mirror of the releases). Everything else works without it. |
| `answerkit open` says another one has the workspace | One portal opens a workspace at a time: the second shows the first. If the message names a process that isn't there, delete the file it names. |
| Remove what `answerkit open` keeps | Close it, then delete `~/.answerkit`: the program and, per workspace, its notes on your work there (comments on drafts, who approved what and when). The workspace itself isn't in it. |
| The audit takes a while on pages drawn by JavaScript | It reads up to five of them in the browser on the computer (Chrome, Edge or Chromium), up to 45 seconds each. Set `ANSWERKIT_BROWSER=none` to skip that, or `ANSWERKIT_BROWSER` to the path of another Chromium-based browser. |

## Keys and spending

| What you see | What to do |
|---|---|
| `No assistant can be asked yet` | Add `OPENAI_API_KEY` or `OPENROUTER_API_KEY` to `answerkit/.env` yourself. Copy `.env.example` to `.env` first. |
| OpenRouter says payment is required (402) | Add credit at openrouter.ai; doctor shows the balance. |
| `the per-check cap is reached` or `the monthly cap is reached` | The caps did their job. Raise them in `answerkit.yaml` if you mean to, then run the same command again; nothing is asked twice. |
| A check was stopped halfway (Ctrl-C, a crash) | Run `npx answerkit check --yes` again: it finishes the same check without asking anything twice. |
| `DataForSEO refused the login` | Use the API password from app.dataforseo.com > API Access, not your account password. |
| Google: `403` or `User does not have sufficient permission` | Add the service account's email to the Search Console property (as a user) or the Analytics property (as a Viewer). |
| `Bing refused the API key` | Make one in Bing Webmaster Tools > Settings > API access, and write `bing:` exactly as the site is listed there. |

## Publishing

| What you see | What to do |
|---|---|
| `publish` refuses a piece | It lists why: not approved, the editor fails, something is still `[to confirm]` or a comment is open, or it's over the weekly limit. Fix what it names. |
| GitHub: 404 or `not all refs are readable` | The token needs this repository, with Contents: read and Pull requests: read and write. |
| WordPress: the API returns a web page | Answerkit falls back to `?rest_route=` by itself; if it still fails, check that the REST API isn't blocked by a security plugin. |
| Webflow: `missing sites:read` | Use a site API token (Site settings > Apps & integrations) with CMS read and write and Sites read, not a workspace token. |

## The daily run

| What you see | What to do |
|---|---|
| Doctor: `That was N days ago` | The schedule hasn't run. Check it with `npx answerkit schedule`; on Windows the task runs only while you're signed in. |
| A run says `waits for the agent` | No key to write with, or `writer_model: none`: write the piece with your agent, or add a key. |
| A step `failed` | `npx answerkit status` shows the message; the next run tries that job again. On Windows the full output is in `answerkit/cache/run.log`. |

## Still stuck

Open an issue at
[github.com/naser01/answerkit/issues](https://github.com/naser01/answerkit/issues)
with what you ran and what it printed. Leave keys out.
