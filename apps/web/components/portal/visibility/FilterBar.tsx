"use client";

import { useRouter } from "next/navigation";
import { useRef, useTransition } from "react";
import { buttonClass } from "@/components/portal/ui/parts";
import styles from "./visibility.module.css";

/**
 * Visibility's filters, in one row above everything they scope: as of
 * (a check), the period, the assistant, the topic, the country and the
 * language (the last two when there's more than one). Each change goes
 * straight to the address, so the choice carries across the tabs and can
 * be sent to a colleague. Without JavaScript it's a plain form with a
 * button.
 */
export default function FilterBar({
  action,
  keep,
  checks,
  check,
  latest,
  periods,
  days,
  defaultDays,
  assistants,
  assistant,
  topics,
  topic,
  countries,
  country,
  languages,
  language,
}: {
  action: string;
  /** Other parts of the address to keep (a sort, a search, the way of asking). */
  keep: Record<string, string>;
  checks: { id: string; label: string }[];
  check: string | null;
  latest: string | null;
  periods: { days: number; label: string }[];
  days: number | null;
  defaultDays: number | null;
  /** In groups when they're asked in more than one way. */
  assistants: { label: string; items: { key: string; name: string }[] }[];
  assistant: string | null;
  topics: string[];
  topic: string | null;
  countries: { key: string; name: string }[];
  country: string | null;
  languages: { key: string; name: string }[];
  language: string | null;
}) {
  const assistantOptions = (items: { key: string; name: string }[]) =>
    items.map((item) => (
      <option key={item.key} value={item.key}>
        {item.name}
      </option>
    ));
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [pending, start] = useTransition();

  const go = () => {
    const element = form.current;
    if (!element) return;
    const data = new FormData(element);
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(keep)) params.set(name, value);
    const chosen = (name: string) => String(data.get(name) ?? "");
    if (chosen("check") && chosen("check") !== latest) params.set("check", chosen("check"));
    if (chosen("days") && Number(chosen("days")) !== defaultDays) params.set("days", chosen("days"));
    if (chosen("assistant")) params.set("assistant", chosen("assistant"));
    for (const name of ["topic", "country", "language"]) if (chosen(name)) params.set(name, chosen(name));
    const query = params.toString();
    start(() => router.push(`${action}${query ? `?${query}` : ""}`, { scroll: false }));
  };

  return (
    <form
      ref={form}
      action={action}
      method="get"
      className={styles.filters}
      data-pending={pending || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        go();
      }}
    >
      {Object.entries(keep).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {checks.length > 1 && (
        <label className={styles.filter}>
          <span>As of</span>
          <select name="check" defaultValue={check ?? ""} onChange={go}>
            {checks.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {periods.length > 1 && (
        <label className={styles.filter}>
          <span>Period</span>
          <select name="days" defaultValue={String(days ?? "")} onChange={go}>
            {periods.map((item) => (
              <option key={item.days} value={item.days}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {assistants.reduce((sum, group) => sum + group.items.length, 0) > 1 && (
        <label className={styles.filter}>
          <span>Assistant</span>
          <select name="assistant" defaultValue={assistant ?? ""} onChange={go}>
            <option value="">All assistants</option>
            {assistants.length > 1
              ? assistants.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {assistantOptions(group.items)}
                  </optgroup>
                ))
              : assistantOptions(assistants[0].items)}
          </select>
        </label>
      )}
      {topics.length > 0 && (
        <label className={styles.filter}>
          <span>Topic</span>
          <select name="topic" defaultValue={topic ?? ""} onChange={go}>
            <option value="">All topics</option>
            {topics.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
      )}
      {countries.length > 0 && (
        <label className={styles.filter}>
          <span>Asked from</span>
          <select name="country" defaultValue={country ?? ""} onChange={go}>
            <option value="">Every country</option>
            {countries.map((item) => (
              <option key={item.key} value={item.key}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {languages.length > 0 && (
        <label className={styles.filter}>
          <span>Language</span>
          <select name="language" defaultValue={language ?? ""} onChange={go}>
            <option value="">Every language</option>
            {languages.map((item) => (
              <option key={item.key} value={item.key}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <noscript>
        <button type="submit" className={buttonClass("secondary", "sm")}>
          Show
        </button>
      </noscript>
    </form>
  );
}
