import { dataforseo } from "./dataforseo.ts";
import { openai } from "./openai.ts";
import { openrouter } from "./openrouter.ts";
import type { Provider, Surface } from "./types.ts";

/* ---------------------------------------------------------------
   Every place answers come from. To add one, write one file that
   exports a Provider (types.ts says what each part is for) and calls
   registerProvider with it, or list it here to ship it with the kit.
   --------------------------------------------------------------- */

const providers = new Map<string, Provider>();

/** Every assistant the kit knows by name, by key, in report order. */
export const SURFACES: Record<string, Surface> = {};

/** Adds a provider and its assistants: the settings, quotes, checks, reports and doctor then know them. */
export function registerProvider(provider: Provider) {
  const known = providers.get(provider.id);
  if (known && known !== provider) throw new Error(`There's a provider called ${provider.id} already.`);
  for (const surface of provider.surfaces) {
    if (surface.provider !== provider.id) throw new Error(`${surface.key} should name ${provider.id} as its provider.`);
    // Keys are part of an answer's address in the stored files.
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(surface.key)) throw new Error(`"${surface.key}" can't be an assistant's key: use lower-case letters, digits, dots and hyphens.`);
    if (SURFACES[surface.key] && SURFACES[surface.key] !== surface) throw new Error(`There's an assistant called ${surface.key} already.`);
  }
  providers.set(provider.id, provider);
  for (const surface of provider.surfaces) SURFACES[surface.key] = surface;
}

for (const provider of [openai, openrouter, dataforseo]) registerProvider(provider);

export const allProviders = () => [...providers.values()];

export function providerOf(surface: Surface): Provider {
  const provider = providers.get(surface.provider);
  if (!provider) throw new Error(`Unknown provider ${surface.provider}`);
  return provider;
}

/** The assistant with this key: one the kit knows by name, or a model named in the settings. */
export function surfaceOf(key: string): Surface | undefined {
  if (Object.hasOwn(SURFACES, key)) return SURFACES[key];
  for (const provider of providers.values()) {
    const surface = provider.surfaceFor?.(key);
    if (surface) return surface;
  }
  return undefined;
}
