# The owner interview

A handful of questions only the owner can answer. Their answers are what
keep later pages from sounding like everyone else's, so they matter more
than anything drafted from the website.

## How to ask

- One message, numbered questions, short. Say they can answer in a few
  words each and skip any they don't want to answer.
- Put the questions you couldn't answer from the site first, if any (for
  example, which markets they serve, or what a buyer should do next).
- Don't ask what the site or repository already told you.

## The questions

1. Why do customers choose you over the alternatives? In their words, if
   you've heard them say it.
2. Tell me about one recent result for a customer you're proud of: the
   situation before, what you did, what changed. Numbers if you have them;
   no names needed.
3. Who is a bad fit: who do you turn away or send elsewhere?
4. What do buyers usually ask you before they buy?
5. Who do buyers compare you with, or what do they do instead of hiring
   anyone?
6. What would you never claim about yourself?
7. Is anything on the website out of date: prices, services, people?
8. Can an AI agent or a developer use anything of yours: an API, an MCP
   server, an integration? Where does it answer?
9. May AI assistants read your pages to answer people's questions? May AI
   companies train their models on them?

## Recording the answers

- Today's date as YYYY-MM-DD in every source below.
- Answers to 1 and 2 go in `facts.md` under "From the owner", one fact per
  line, close to the owner's words, each ending `[source: owner interview,
  <date>]`. A number the owner isn't sure of ends `[to confirm]` instead.
- 1 also goes in `why_us` in `profile.yaml`, a line a reason.
- 3 goes in `not_for` in `profile.yaml`, and can sharpen `audience` and
  `customers`.
- 4 becomes new entries in `questions.yaml`, reworded the way a buyer
  would ask an AI assistant, with `source: owner interview, <date>`.
- 5 adds to `competitors.yaml` with `source: named by the owner`.
- 6 goes under "Never claim" in `facts.md`, one line each, no source.
- 7: fix or remove the outdated facts, and note the change in their source
  (`[source: owner interview, <date>]`).
- 8 goes under `for_agents` in `profile.yaml`: a `name`, the `url` where it
  answers and a one-line `about`. The audit checks each answers, and
  llms.txt lists it. Nothing there if the answer is no.
- 9 goes in `answerkit.yaml` under `llms:` as `ai_answers` and
  `ai_training`, each yes or no. Never guess these: without them,
  robots.txt names no AI crawler. Say that saying no to answers keeps the
  pages out of assistants' answers.
