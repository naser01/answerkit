import type { VisibilityScreen } from "@/hosted/visibility.ts";

/* ---------------------------------------------------------------
   Visibility's addresses. The filters live in the
   address and carry across the tabs: ?check= (as of), ?days= (the
   period), ?assistant=, ?topic=, and ?mode= (the way of
   asking), ?country= and ?language=, each left out when it is the
   usual one. Side panels are ?panel=share|method, and a brand ?brand=.
   --------------------------------------------------------------- */

export type Place = "" | "/questions" | "/competitors" | "/sources" | "/accuracy" | `/questions/${string}`;

export type Filters = {
  check: string | null;
  latest: string | null;
  days: number | null;
  defaultDays: number | null;
  assistant: string | null;
  topic: string | null;
  mode: string | null;
  country: string | null;
  language: string | null;
};

export function filtersOf(data: Pick<VisibilityScreen, "selected" | "latest" | "choice" | "menu">): Filters {
  return {
    check: data.selected,
    latest: data.latest,
    days: data.choice?.days ?? null,
    defaultDays: data.menu?.days ?? null,
    assistant: data.choice?.assistant ?? null,
    topic: data.choice?.topic ?? null,
    mode: data.choice?.mode ?? null,
    country: data.choice?.country ?? null,
    language: data.choice?.language ?? null,
  };
}

export function filterParams(filters: Filters) {
  const params = new URLSearchParams();
  if (filters.check && filters.check !== filters.latest) params.set("check", filters.check);
  if (filters.days && filters.days !== filters.defaultDays) params.set("days", String(filters.days));
  if (filters.assistant) params.set("assistant", filters.assistant);
  if (filters.topic) params.set("topic", filters.topic);
  if (filters.mode) params.set("mode", filters.mode);
  if (filters.country) params.set("country", filters.country);
  if (filters.language) params.set("language", filters.language);
  return params;
}

/** A Visibility address with the filters as they are, and anything else asked for (a panel, a sort). */
export function visibilityHref(base: string, place: Place, filters: Filters, extra: Record<string, string | null | undefined> = {}) {
  const params = filterParams(filters);
  for (const [name, value] of Object.entries(extra)) if (value) params.set(name, value);
  const query = params.toString();
  return `${base}/visibility${place}${query ? `?${query}` : ""}`;
}
