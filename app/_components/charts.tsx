import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "./ui";

/**
 * The overview's charts, drawn on the server in plain HTML and CSS: no chart library, nothing to download, and
 * every chart readable without JavaScript. Marks follow docs/research/dashboard-overview.md and the dataviz rules:
 * thin bars (24 px at most) with 4 px rounded tops on one baseline, a 2 px gap between stacked parts, hairline
 * gridlines, one accent for what matters and grey for context, text in text colours only, a legend whenever there
 * are two series, a tooltip on hover or keyboard focus, and the same numbers in a table under every chart.
 */

/** accent = the series that matters; alt = a second category; muted = context (grey); warn = a status (a missed check). */
export type Tone = "accent" | "alt" | "muted" | "warn";

/** A round axis top a little above the largest value: 0–5 → 5, then 1/2/5 × 10ⁿ steps. */
export function niceMax(value: number): number {
  if (value <= 5) return 5;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * power >= value) return step * power;
  }
  return 10 * power;
}

export function Legend({ items }: { items: Array<{ label: string; tone: Tone }> }) {
  return (
    <ul className="legend" aria-label="Legend">
      {items.map((i) => (
        <li key={i.label}>
          <span className={`swatch ${i.tone}`} aria-hidden="true" />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

export interface Column {
  label: string;
  /** One value per series, bottom to top. */
  parts: number[];
  /** Overrides the series tone for the whole column (after-hours bars). */
  tone?: Tone;
}

/**
 * Columns on one baseline, optionally stacked. `tickEvery` thins the x labels so they never collide; every
 * column still carries its own tooltip and table row.
 */
export function ColumnChart(props: {
  label: string;
  columns: Column[];
  series: Array<{ name: string; tone: Tone }>;
  tickEvery?: number;
  /** Also label the last column when it falls between ticks (days: yes; hours of the day: no). */
  labelLast?: boolean;
  height?: number;
  /** Shown in the tooltip and table after each value: "calls". */
  unit: string;
}) {
  const { columns, series, unit } = props;
  const totals = columns.map((c) => c.parts.reduce((a, b) => a + b, 0));
  const max = niceMax(Math.max(0, ...totals));
  const tickEvery = props.tickEvery ?? 1;
  // The last column gets a label too when it sits far enough past the last tick not to collide with it.
  const last = columns.length - 1;
  const labelLast = props.labelLast !== false && last % tickEvery >= Math.ceil(tickEvery * 0.6);
  const height = props.height ?? 140;
  const describe = (c: Column, total: number) =>
    series.length > 1 ? `${c.label}: ${total} ${unit} (${series.map((s, i) => `${c.parts[i] ?? 0} ${s.name.toLowerCase()}`).join(", ")})` : `${c.label}: ${total} ${unit}`;
  return (
    <figure className="chart" aria-label={props.label}>
      <div className="plot" style={{ height }}>
        <div className="grid" aria-hidden="true">
          {[max, max / 2, 0].map((v) => (
            <span key={v}>
              <i className="num">{Number.isInteger(v) ? v.toLocaleString("en-US") : ""}</i>
            </span>
          ))}
        </div>
        <ol className="cols" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}>
          {columns.map((c, n) => {
            const total = totals[n]!;
            return (
              <li key={`${c.label}-${n}`} className="col" tabIndex={0} aria-label={describe(c, total)}>
                <span className="stack" style={{ height: `${(total / max) * 100}%` }}>
                  {c.parts.map((v, i) =>
                    v > 0 ? <span key={i} className={`part ${c.tone ?? series[i]?.tone ?? "accent"}`} style={{ flexGrow: v }} /> : null,
                  )}
                </span>
                <span className="tip" aria-hidden="true">
                  <b className="num">{total.toLocaleString("en-US")}</b> {unit}
                  {series.length > 1 &&
                    series.map((s, i) => (
                      <span key={s.name} className="tip-row">
                        <span className={`key ${s.tone}`} />
                        {c.parts[i] ?? 0} {s.name.toLowerCase()}
                      </span>
                    ))}
                  <small>{c.label}</small>
                </span>
              </li>
            );
          })}
        </ol>
      </div>
      <ol className="xlabels" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }} aria-hidden="true">
        {columns.map((c, n) => (
          <li key={`${c.label}-${n}`}>{n % tickEvery === 0 || (labelLast && n === last) ? c.label : ""}</li>
        ))}
      </ol>
      <ChartTable
        head={["", ...(series.length > 1 ? [...series.map((s) => s.name), "Total"] : [series[0]?.name ?? "Total"])]}
        rows={columns.map((c, n) => [c.label, ...(series.length > 1 ? [...c.parts, totals[n]!] : [totals[n]!])])}
      />
    </figure>
  );
}

/** The same numbers as the chart above it, for screen readers, phones (no hover) and anyone who wants the figures. */
export function ChartTable({ head, rows }: { head: string[]; rows: Array<Array<string | number>> }) {
  return (
    <details className="chart-table">
      <summary>Show the numbers</summary>
      <div className="table-scroll">
        <table className="table">
          <thead>
            <tr>
              {head.map((h, i) => (
                <th key={i} className={i ? "r" : undefined}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, n) => (
              <tr key={n}>
                {r.map((v, i) => (
                  <td key={i} className={i ? "r num" : undefined}>
                    {typeof v === "number" ? v.toLocaleString("en-US") : v}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export interface MeterRow {
  label: string;
  value: number;
  /** The bar's full length: the first row's value, or 100 for a rate. */
  of: number;
  /** The figure printed at the end of the row: "12", "1 of 2", "92%". */
  figure: string;
  detail?: string;
  tone?: Tone;
  href?: string;
}

/** One bar per named row, all on one baseline: a funnel, job types, check pass rates. */
export function MeterList({ rows, label }: { rows: MeterRow[]; label: string }) {
  return (
    <ul className="meters" aria-label={label}>
      {rows.map((r) => {
        const body = (
          <>
            <span className="m-label">
              {r.label}
              {r.detail && <small>{r.detail}</small>}
            </span>
            <span className="m-track" aria-hidden="true">
              {r.value > 0 && r.of > 0 && <span className={`m-fill ${r.tone ?? "accent"}`} style={{ width: `${Math.min(100, (r.value / r.of) * 100)}%` }} />}
            </span>
            <b className="m-figure num">{r.figure}</b>
          </>
        );
        return (
          <li key={r.label}>
            {r.href ? (
              <Link href={r.href} className="m-row">
                {body}
              </Link>
            ) : (
              <span className="m-row">{body}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** One whole split into a few parts: a thin bar, the names and figures beside it carry the numbers. */
export function SplitBar({ parts, label }: { parts: Array<{ label: string; value: number; tone: Tone }>; label: string }) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  return (
    <div className="split-bar">
      <span className="bar" role="img" aria-label={`${label}: ${parts.map((p) => `${p.value} ${p.label.toLowerCase()}`).join(", ")}`}>
        {total > 0 && parts.map((p) => (p.value > 0 ? <span key={p.label} className={`part ${p.tone}`} style={{ flexGrow: p.value }} /> : null))}
      </span>
      <ul className="legend">
        {parts.map((p) => (
          <li key={p.label}>
            <span className={`swatch ${p.tone}`} aria-hidden="true" />
            {p.label} <b className="num">{p.value}</b>
            {total >= 10 && <small> ({Math.round((p.value / total) * 100)}%)</small>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A word-sized trend line for a tile: the shape only, the tile's number carries the value. */
export function Sparkline({ values, label }: { values: number[]; label: string }) {
  if (values.length < 2) return null;
  const max = Math.max(1, ...values);
  const points = values.map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(2)},${(22 - (v / max) * 20).toFixed(2)}`).join(" ");
  return (
    <svg className="spark" viewBox="0 0 100 24" preserveAspectRatio="none" role="img" aria-label={label}>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/**
 * A tile's change against the period before, in words and with an arrow, coloured by whether the change is good
 * (more leads: good; a longer wait: bad). Never colour alone.
 */
export function Delta({ delta, goodWhenUp, text }: { delta: number; goodWhenUp: boolean; text: string }) {
  if (delta === 0) {
    return <span className="delta same">{text}</span>;
  }
  const good = delta > 0 === goodWhenUp;
  return (
    <span className={`delta ${good ? "good" : "bad"}`}>
      <Icon name={delta > 0 ? "up" : "down"} size={13} />
      <span className="sr-only">{good ? "Better: " : "Worse: "}</span>
      {text}
    </span>
  );
}

/** A scorecard tile: label, value, change, a one-line footer, and a trend; the whole tile opens the list behind it. */
export function ScoreTile(props: { label: string; value: ReactNode; delta?: ReactNode; foot?: ReactNode; spark?: ReactNode; href?: string; tone?: "hot" }) {
  const body = (
    <>
      <span className="s-label">{props.label}</span>
      <span className="s-value">
        <b>{props.value}</b>
        {props.spark}
      </span>
      {props.delta}
      {props.foot && <span className="s-foot">{props.foot}</span>}
    </>
  );
  return props.href ? (
    <Link href={props.href} className={`score${props.tone ? ` ${props.tone}` : ""}`}>
      {body}
    </Link>
  ) : (
    <div className={`score${props.tone ? ` ${props.tone}` : ""}`}>{body}</div>
  );
}
