import { countryName, googleLocationCode, languageName } from "@answerkit/core";

/* ---------------------------------------------------------------
   The countries and languages a question can be asked from and in: the countries Google answers for, by the kit's own
   list, and the languages people most ask in. For the lists on
   Settings → Brand; a question brought from the kit in another language
   is shown and kept as it is.
   --------------------------------------------------------------- */

const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const LANGUAGE_CODES = "ar bg bn ca cs da de el en es et fa fi fr he hi hr hu id it ja ko lt lv ms nl no pl pt ro ru sk sl sr sv sw ta th tl tr uk ur vi zh".split(" ");

const named = (codes: string[], name: (code: string) => string) => codes.map((code) => ({ code, name: name(code) })).sort((a, b) => a.name.localeCompare(b.name, "en"));

export const COUNTRIES = named(LETTERS.flatMap((first) => LETTERS.map((second) => first + second)).filter((code) => googleLocationCode(code) !== null), countryName);
export const LANGUAGES = named(LANGUAGE_CODES, languageName);

/** A question's own country and language in words: "Germany, in German"; null when it's asked as usual. */
export function placeWords(place: { country: string | null; language: string | null }) {
  const country = place.country ? countryName(place.country) : null;
  const language = place.language ? `in ${languageName(place.language)}` : null;
  return [country, language].filter(Boolean).join(", ") || null;
}
