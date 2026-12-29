"use client";

import { useMemo, useState } from "react";
import styles from "./visibility.module.css";

/* ---------------------------------------------------------------
   You against your competitors over time: each brand's
   visibility at each check, in the colour the kit gives it (yours
   drawn as the kit draws it: ink on a lime band). The legend switches
   brands on and off; a crosshair follows the pointer and lists every
   brand shown at that check; marks under the plot say when a page went
   live, a fix was made or an assistant's model changed. The numbers are
   in the table below it too.
   --------------------------------------------------------------- */

export type Line = { name: string; color: string; you: boolean; values: (number | null)[] };
export type ChartEvent = { day: string; kind: "page" | "fix" | "model"; label: string };

const W = 760;
const H = 280;
const PAD = { top: 16, right: 16, bottom: 52, left: 40 };
const INK = "#0a0a0b";
const LIME = "#c8ff3d";
const GRID = "#e6e4dd";
const AXIS = "#c9c6bc";

const pct = (value: number) => `${Math.round(value * 100)}%`;
const short = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const dayLabel = (day: string) => short.format(new Date(`${day}T12:00:00Z`));

export default function BrandLines({ days, lines, events }: { days: string[]; lines: Line[]; events: ChartEvent[] }) {
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [at, setAt] = useState<number | null>(null);
  const shown = lines.filter((line) => !hidden.has(line.name));

  const top = useMemo(() => {
    const values = shown.flatMap((line) => line.values.filter((value): value is number => typeof value === "number"));
    const high = Math.max(0.2, ...values);
    return Math.min(1, Math.ceil(high * 10) / 10);
  }, [shown]);

  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const x = (index: number) => PAD.left + (days.length === 1 ? innerW / 2 : (index / (days.length - 1)) * innerW);
  const y = (value: number) => PAD.top + (1 - value / top) * innerH;
  const ticks = [0, top / 2, top];
  const step = Math.max(1, Math.ceil(days.length / 7));

  const path = (values: (number | null)[]) => {
    let d = "";
    let pen = false;
    values.forEach((value, index) => {
      if (value === null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${x(index).toFixed(1)} ${y(value).toFixed(1)} `;
      pen = true;
    });
    return d.trim();
  };

  // The nearest check to a point in the plot.
  const nearest = (clientX: number, box: DOMRect) => {
    const svgX = ((clientX - box.left) / box.width) * W;
    let best = 0;
    for (let index = 1; index < days.length; index++) if (Math.abs(x(index) - svgX) < Math.abs(x(best) - svgX)) best = index;
    return best;
  };

  const ordered = [...shown.filter((line) => !line.you), ...shown.filter((line) => line.you)];
  const eventAt = (day: string) => {
    const index = days.findIndex((item) => item >= day);
    return index < 0 ? days.length - 1 : index;
  };

  return (
    <div className={styles.lines}>
      {/* One line needs no legend (Results draws the brand alone): the section's title names it. */}
      {lines.length > 1 && (
      <ul className={styles.legend} aria-label="Brands shown">
        {lines.map((line) => {
          const off = hidden.has(line.name);
          return (
            <li key={line.name}>
              <button
                type="button"
                aria-pressed={!off}
                className={styles.legendItem}
                onClick={() =>
                  setHidden((before) => {
                    const next = new Set(before);
                    if (next.has(line.name)) next.delete(line.name);
                    else next.add(line.name);
                    return next;
                  })
                }
              >
                <span className={line.you ? styles.swatchYou : styles.swatch} style={line.you ? undefined : { background: line.color }} aria-hidden="true" />
                <span className={off ? styles.legendOff : undefined}>{line.you ? `${line.name} (you)` : line.name}</span>
              </button>
            </li>
          );
        })}
      </ul>
      )}
      <div className={styles.plot}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label="Visibility of each brand at each check"
          onPointerMove={(event) => setAt(nearest(event.clientX, event.currentTarget.getBoundingClientRect()))}
          onPointerLeave={() => setAt(null)}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(tick)} y2={y(tick)} stroke={GRID} strokeWidth="1" />
              <text x={PAD.left - 8} y={y(tick) + 4} textAnchor="end" className={styles.axisText}>
                {pct(tick)}
              </text>
            </g>
          ))}
          {days.map((day, index) =>
            index % step === 0 || index === days.length - 1 ? (
              <text key={day + index} x={x(index)} y={PAD.top + innerH + 18} textAnchor="middle" className={styles.axisText}>
                {dayLabel(day)}
              </text>
            ) : null,
          )}
          {events.map((event, index) => {
            const ex = x(eventAt(event.day));
            const fy = PAD.top + innerH + 38;
            return (
              <g key={`${event.day}-${index}`}>
                <title>{event.label}</title>
                <line x1={ex} x2={ex} y1={PAD.top} y2={PAD.top + innerH} stroke={AXIS} strokeWidth="1" />
                <rect x={ex - 12} y={fy - 12} width="24" height="24" fill="transparent" />
                {event.kind === "page" ? (
                  <path d={`M${ex - 6} ${fy + 5} L${ex} ${fy - 6} L${ex + 6} ${fy + 5} Z`} fill={INK} />
                ) : event.kind === "fix" ? (
                  <circle cx={ex} cy={fy} r="5.5" fill="#fff" stroke={INK} strokeWidth="2" />
                ) : (
                  <path d={`M${ex} ${fy - 6.5} L${ex + 6.5} ${fy} L${ex} ${fy + 6.5} L${ex - 6.5} ${fy} Z`} fill="#6b6b70" />
                )}
              </g>
            );
          })}
          {ordered.map((line) => {
            const d = path(line.values);
            if (!d) return null;
            return line.you ? (
              <g key={line.name}>
                <path d={d} fill="none" stroke={LIME} strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />
                <path d={d} fill="none" stroke={INK} strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
              </g>
            ) : (
              <path key={line.name} d={d} fill="none" stroke={line.color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            );
          })}
          {days.length === 1 &&
            ordered.map((line) =>
              typeof line.values[0] === "number" ? (
                <circle key={line.name} cx={x(0)} cy={y(line.values[0])} r="5" fill={line.you ? INK : line.color} stroke="#fff" strokeWidth="2" />
              ) : null,
            )}
          {at !== null && (
            <g>
              <line x1={x(at)} x2={x(at)} y1={PAD.top} y2={PAD.top + innerH} stroke={INK} strokeWidth="1" strokeOpacity="0.4" />
              {ordered.map((line) =>
                typeof line.values[at] === "number" ? (
                  <circle key={line.name} cx={x(at)} cy={y(line.values[at]!)} r="4.5" fill={line.you ? INK : line.color} stroke="#fff" strokeWidth="2" />
                ) : null,
              )}
            </g>
          )}
        </svg>
        {at !== null && (
          <div className={styles.tooltip} style={{ left: `${(x(at) / W) * 100}%` }} role="status">
            <p className={styles.tooltipDay}>{dayLabel(days[at])}</p>
            <ul>
              {[...shown]
                .filter((line) => typeof line.values[at] === "number")
                .sort((a, b) => (b.values[at] ?? 0) - (a.values[at] ?? 0))
                .map((line) => (
                  <li key={line.name}>
                    <span className={styles.tooltipKey} style={{ background: line.you ? INK : line.color }} aria-hidden="true" />
                    <b>{pct(line.values[at]!)}</b> {line.name}
                  </li>
                ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
