# Getting started

Answerkit runs on Windows, macOS and Linux. You need **Node.js 22 or
newer** and a coding agent, such as Claude Code, Codex, Cursor or Gemini.
You can also type the commands yourself.

## With one prompt

Open your coding agent in your website's repository, or in an empty folder
if you don't have one, and paste:

```text
Set up Answerkit for my business, https://example.com: read
https://raw.githubusercontent.com/naser01/answerkit/main/setup.md and follow it.
```

Put your own website in place of example.com. The agent:

1. checks Node.js and asks before installing anything;
2. creates the `answerkit/` workspace and copies in the kit's skills;
3. reads your site and drafts your profile, facts, buyer questions and
   competitors, then asks you only what it couldn't find;
4. audits your site for search engines and AI crawlers (free) and shows
   you the readiness score and the top fixes;
5. once you've added API keys, quotes the AI visibility check, runs it
   when you say yes, and walks you through the report.

You add the keys yourself. Copy `answerkit/.env.example` to
`answerkit/.env` and type them in. Never paste a key into the chat.

## By hand

The same steps, typed in a terminal. Until Answerkit is published on npm,
`npx answerkit` stands for the longer command in
[setup.md](../setup.md#2-the-command).

```sh
npx answerkit init --site https://example.com   # the workspace, in ./answerkit
npx answerkit kit                               # the skills, for your agent
npx answerkit learn                             # read the site's key pages
npx answerkit brief --read                      # with no agent: the brand files written from them, quoted first
# fill in answerkit/profile.yaml, facts.md, questions.yaml, competitors.yaml
npx answerkit doctor                            # what's missing or wrong
npx answerkit audit                             # the free site audit
npx answerkit check                             # the quote for an AI visibility check
npx answerkit check --yes                       # run it, within your caps
npx answerkit open                              # all of it in your browser, on this computer
```

The report is in `answerkit/reports/`, as Markdown and as a web page.

## Windows

- Install Node.js with `winget install OpenJS.NodeJS.LTS`, or with the
  installer from [nodejs.org](https://nodejs.org). Then open a new terminal.
- In PowerShell, if `npx` fails with "running scripts is disabled on this
  system", type `npx.cmd` instead, or use Command Prompt.
- The daily run (`npx answerkit schedule --install local`) uses Task
  Scheduler. It runs while you're signed in, and catches up when the
  computer was off.

## macOS

- Install Node.js with `brew install node`, or with the installer from
  [nodejs.org](https://nodejs.org). Then open a new terminal.
- If `npx` reports `EACCES` permission errors, Node was installed for
  another user. Installing it with Homebrew fixes that.
- The daily run uses launchd. It skips days when the Mac is asleep at the
  set time; pick a time it's usually on.

## What's next

- [What things cost](costs.md)
- [Every command](commands.md)
- [When something goes wrong](troubleshooting.md)
- A finished workspace to look at: [examples/plausible](../examples/plausible/README.md)
