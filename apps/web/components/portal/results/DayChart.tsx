import styles from "./results.module.css";

/* ---------------------------------------------------------------
   One count a day (a page's views), one series, so no legend: the
   card's title names it. A day not measured leaves a gap rather than
   dropping to zero; pointing at a day gives its number; the last day
   is labelled. The same numbers are in the table under it.
   --------------------------------------------------------------- */

const dayLabel = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

const W = 640;
const H = 200;
const PAD = { top: 16, right: 40, bottom: 28, left: 36 };

/** A round number just above the largest value, so the axis reads 0, half and the top. */
function niceMax(value: number) {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * magnitude >= value) return step * magnitude;
  return 10 * magnitude;
}

export default function DayChart({ days, unit }: { days: { day: string; value: number | null }[]; unit: string }) {
  const max = niceMax(Math.max(0, ...days.map((day) => day.value ?? 0)));
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const step = days.length > 1 ? innerW / (days.length - 1) : 0;
  const x = (index: number) => PAD.left + (days.length > 1 ? index * step : innerW / 2);
  const y = (value: number) => PAD.top + (1 - value / max) * innerH;
  const label = (day: string) => dayLabel.format(new Date(`${day}T00:00:00Z`));

  // The line breaks wherever a day wasn't measured.
  const segments: string[] = [];
  let current = "";
  days.forEach((day, index) => {
    if (day.value === null) {
      if (current) segments.push(current);
      current = "";
      return;
    }
    current += `${current ? "L" : "M"}${x(index).toFixed(1)},${y(day.value).toFixed(1)} `;
  });
  if (current) segments.push(current);
  const measured = days.map((day, index) => ({ ...day, index })).filter((day) => day.value !== null);
  const last = measured.at(-1);
  const area = measured.length > 1 && segments.length === 1 ? `${segments[0]}L${x(last!.index)},${y(0)} L${x(measured[0].index)},${y(0)} Z` : "";
  const ticks = [0, max / 2, max];
  const every = Math.max(1, Math.ceil(days.length / 5));

  return (
    <figure className={styles.chart}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Daily ${unit}`}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(tick)} y2={y(tick)} className={styles.chartGrid} />
            <text x={PAD.left - 8} y={y(tick)} className={styles.chartAxis} textAnchor="end" dominantBaseline="middle">
              {Number.isInteger(tick) ? tick : tick.toFixed(1)}
            </text>
          </g>
        ))}
        {area && <path d={area} className={styles.chartArea} />}
        {segments.map((segment) => (
          <path key={segment} d={segment} className={styles.chartLine} />
        ))}
        {days.map((day, index) => {
          const lastIndex = days.length - 1;
          // Evenly spaced dates and the last one, skipping any that would crowd it.
          if (!(index === lastIndex || (index % every === 0 && lastIndex - index >= every * 0.75))) return null;
          const anchor = days.length === 1 ? "middle" : index === 0 ? "start" : index === lastIndex ? "end" : "middle";
          return (
            <text key={day.day} x={x(index)} y={H - 8} className={styles.chartAxis} textAnchor={anchor}>
              {label(day.day)}
            </text>
          );
        })}
        {days.map((day, index) => (
          <rect key={`hit-${day.day}`} x={x(index) - Math.max(step, 8) / 2} y={PAD.top} width={Math.max(step, 8)} height={innerH} className={styles.chartHit}>
            <title>{`${label(day.day)}: ${day.value === null ? "not measured" : `${day.value} ${unit}`}`}</title>
          </rect>
        ))}
        {last && (
          <>
            <circle cx={x(last.index)} cy={y(last.value!)} r={4.5} className={styles.chartDot} />
            <text x={x(last.index) + 10} y={y(last.value!)} className={styles.chartEnd}>
              {last.value}
            </text>
          </>
        )}
      </svg>
    </figure>
  );
}
