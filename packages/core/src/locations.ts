import type { Market } from "./providers/types.ts";

/* ---------------------------------------------------------------
   Countries, for asking Google's AI answers from one. Each two-letter
   code with its number in Google's geographic targets (2000 and up), from
   Google's own list of 6 October 2026:
   https://developers.google.com/google-ads/api/data/geotargets
   A place Google has no target for (such as Cuba or Iran) isn't here.
   --------------------------------------------------------------- */

const TARGETS =
  "AD20 AE784 AF4 AG28 AI660 AL8 AM51 AO24 AQ10 AR32 AS16 AT40 AU36 AW533 AZ31 BA70 BB52 BD50 BE56 BF854" +
  " BG100 BH48 BI108 BJ204 BL652 BM60 BN96 BO68 BQ535 BR76 BS44 BT64 BV74 BW72 BY112 BZ84 CA124 CC166 CD180 CF140" +
  " CG178 CH756 CI384 CK184 CL152 CM120 CN156 CO170 CR188 CV132 CW531 CX162 CY196 CZ203 DE276 DJ262 DK208 DM212 DO214 DZ12" +
  " EC218 EE233 EG818 EH732 ER232 ES724 ET231 FI246 FJ242 FK238 FM583 FO234 FR250 GA266 GB826 GD308 GE268 GF254 GG831 GH288" +
  " GI292 GL304 GM270 GN324 GP312 GQ226 GR300 GS239 GT320 GU316 GW624 GY328 HK344 HM334 HN340 HR191 HT332 HU348 ID360 IE372" +
  " IL376 IM833 IN356 IO86 IQ368 IS352 IT380 JE832 JM388 JO400 JP392 KE404 KG417 KH116 KI296 KM174 KN659 KR410 KW414 KY136" +
  " KZ398 LA418 LB422 LC662 LI438 LK144 LR430 LS426 LT440 LU442 LV428 LY434 MA504 MC492 MD498 ME499 MF663 MG450 MH584 MK807" +
  " ML466 MM104 MN496 MO446 MP580 MQ474 MR478 MS500 MT470 MU480 MV462 MW454 MX484 MY458 MZ508 NA516 NC540 NE562 NF574 NG566" +
  " NI558 NL528 NO578 NP524 NR520 NU570 NZ554 OM512 PA591 PE604 PF258 PG598 PH608 PK586 PL616 PM666 PN612 PR630 PS275 PT620" +
  " PW585 PY600 QA634 RE638 RO642 RS688 RU643 RW646 SA682 SB90 SC690 SD736 SE752 SG702 SH654 SI705 SJ744 SK703 SL694 SM674" +
  " SN686 SO706 SR740 SS728 ST678 SV222 SX534 SY760 SZ748 TC796 TD148 TF260 TG768 TH764 TJ762 TK772 TL626 TM795 TN788 TO776" +
  " TR792 TT780 TV798 TW158 TZ834 UA804 UG800 UM581 US840 UY858 UZ860 VA336 VC670 VE862 VG92 VI850 VN704 VU548 WF876 WS882" +
  " XK900 YE887 YT175 ZA710 ZM894 ZW716";

const CODES = new Map(TARGETS.split(" ").map((item) => [item.slice(0, 2), 2000 + Number(item.slice(2))]));
const NAMES = new Intl.DisplayNames(["en"], { type: "region" });
const LANGUAGES = new Intl.DisplayNames(["en"], { type: "language" });

/** Google's location code for a country, or null when it has none. */
export const googleLocationCode = (country: string) => CODES.get(country.toUpperCase()) ?? null;

/** A country's name in English, from its two-letter code. */
export function countryName(code: string) {
  try {
    return NAMES.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** A language's name in English, from its code. */
export function languageName(code: string) {
  try {
    return LANGUAGES.of(code) ?? code;
  } catch {
    return code;
  }
}

/** A place in words: "Berlin, Germany". */
export const placeName = (market: Pick<Market, "country" | "region" | "city">) =>
  [market.city, market.region === market.city ? null : market.region, countryName(market.country)].filter(Boolean).join(", ");

const plain = (name: string) => name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/&/g, "and").replace(/^the /, "").trim();
let byName: Map<string, string> | null = null;

/** The country of a location written out, as `keywords:` has it ("London,England,United Kingdom"): its two-letter code, or null. */
export function countryOf(location: string | null | undefined) {
  const last = location?.split(",").at(-1)?.trim();
  if (!last) return null;
  byName ??= new Map([...CODES.keys()].map((code) => [plain(countryName(code)), code]));
  return byName.get(plain(last)) ?? null;
}
