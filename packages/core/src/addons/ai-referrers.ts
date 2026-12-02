/**
 * Recognises visits that came from an AI assistant, by the site that sent
 * them (Google Analytics' "session source").
 *
 * Since mid-2026 Google Analytics also files many of these under its own
 * "AI Assistant" channel, but that channel isn't applied to older data and
 * its exact rules aren't published, so we count a visit as AI if either
 * signal says so. Both miss assistants that hide where a visit came from
 * (common in mobile apps): those arrive as "direct", so AI visits are
 * always undercounted, and the report says so.
 */
const ASSISTANTS: [domain: string, assistant: string][] = [
  ["chatgpt.com", "ChatGPT"],
  ["chat.openai.com", "ChatGPT"],
  ["openai.com", "ChatGPT"],
  ["perplexity.ai", "Perplexity"],
  ["gemini.google.com", "Gemini"],
  ["bard.google.com", "Gemini"],
  ["copilot.microsoft.com", "Copilot"],
  ["copilot.cloud.microsoft", "Copilot"],
  ["claude.ai", "Claude"],
  ["grok.com", "Grok"],
  ["deepseek.com", "DeepSeek"],
  ["meta.ai", "Meta AI"],
  ["chat.mistral.ai", "Mistral"],
  ["you.com", "You.com"],
  ["phind.com", "Phind"],
  ["poe.com", "Poe"],
];

export const AI_ASSISTANT_CHANNEL = "AI Assistant";

/** The assistant behind a session source, or null if it isn't a known one. */
export function assistantForSource(source: string): string | null {
  const host = source.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
  if (!host || host === "(direct)" || host === "(not set)") return null;
  for (const [domain, assistant] of ASSISTANTS) {
    if (host === domain || host.endsWith(`.${domain}`)) return assistant;
  }
  return null;
}

/** Which assistant a session came from, or null if it wasn't AI. */
export function classifySession(source: string, channelGroup: string): string | null {
  const known = assistantForSource(source);
  if (known) return known;
  if (channelGroup.trim().toLowerCase() === AI_ASSISTANT_CHANNEL.toLowerCase()) {
    const label = source.trim().toLowerCase().replace(/^www\./, "");
    return label && label !== "(not set)" ? label : "Other AI assistant";
  }
  return null;
}
