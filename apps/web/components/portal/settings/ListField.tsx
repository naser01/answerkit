"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { buttonClass } from "@/components/portal/ui/parts";
import styles from "./settings.module.css";

/* ---------------------------------------------------------------
   Lists typed in the welcome steps: questions as rows
   (change, remove, add) and competitors as chips (add, remove). Each
   entry is its own field of the same name, so the form sends them as
   they are. Without JavaScript the rows come with a few blank ones and
   the chips with a box for one more.
   --------------------------------------------------------------- */

type Row = { id: number; text: string };

export function RowsField({ name, initial, blank = 3, max = 200, length = 200, placeholder, label }: { name: string; initial: string[]; blank?: number; max?: number; length?: number; placeholder?: string; label: string }) {
  const next = useRef(initial.length + blank);
  const [rows, setRows] = useState<Row[]>(() => [...initial, ...Array.from({ length: blank }, () => "")].map((text, id) => ({ id, text })));
  const list = useRef<HTMLDivElement>(null);

  const add = () => {
    const id = next.current++;
    setRows((current) => [...current, { id, text: "" }]);
    requestAnimationFrame(() => list.current?.querySelector<HTMLInputElement>(`[data-row="${id}"]`)?.focus());
  };

  return (
    <div className={styles.rows}>
      <div className={styles.rows} ref={list}>
        {rows.map((row, index) => (
          <div key={row.id} className={styles.rowLine}>
            <span className={styles.rowNumber} aria-hidden="true">
              {index + 1}
            </span>
            <input
              name={name}
              defaultValue={row.text}
              maxLength={length}
              placeholder={index === 0 ? placeholder : undefined}
              aria-label={`${label} ${index + 1}`}
              className={styles.input}
              data-row={row.id}
            />
            <button type="button" className={styles.rowRemove} aria-label={`Remove ${label.toLowerCase()} ${index + 1}`} onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}>
              ×
            </button>
          </div>
        ))}
      </div>
      {rows.length < max && (
        <div>
          <button type="button" className={buttonClass("quiet", "sm")} onClick={add}>
            + Add {label.toLowerCase()}
          </button>
        </div>
      )}
    </div>
  );
}

export function ChipsField({ name, initial, max = 10, length = 80, placeholder, label }: { name: string; initial: string[]; max?: number; length?: number; placeholder?: string; label: string }) {
  const [items, setItems] = useState(initial);
  const [typed, setTyped] = useState("");

  const add = () => {
    const name = typed.replace(/\s+/g, " ").trim().slice(0, length);
    if (name && !items.some((item) => item.toLowerCase() === name.toLowerCase()) && items.length < max) setItems([...items, name]);
    setTyped("");
  };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      add();
    }
  };

  return (
    <div className={styles.rows}>
      {items.length > 0 && (
        <ul className={styles.chips} aria-label={`${label}s`}>
          {items.map((item) => (
            <li key={item} className={styles.chip}>
              {item}
              <input type="hidden" name={name} value={item} />
              <button type="button" className={styles.chipRemove} aria-label={`Remove ${item}`} onClick={() => setItems(items.filter((other) => other !== item))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {items.length < max && (
        <div className={styles.inline}>
          {/* Named too: one typed and not yet added is still sent. */}
          <input
            name={name}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={onKey}
            maxLength={length}
            placeholder={placeholder}
            aria-label={`Add a ${label.toLowerCase()}`}
            className={styles.input}
          />
          <button type="button" className={buttonClass("secondary")} onClick={add}>
            Add
          </button>
        </div>
      )}
    </div>
  );
}
