'use client';

import { useState, type CSSProperties, type PointerEvent } from 'react';

// UI-CHART-01: a small dependency-free line chart for money over days. The numbers stay readable
// without the picture: the chart is labelled as one image with a short summary, and every point
// carries its date and value as a tooltip. Pages that need exact figures keep their table.
export interface ChartPoint {
  /** YYYY-MM-DD */
  date: string;
  /** Rupiah, whole or with decimals, as the API sends it. */
  value: number;
}

const W = 640;
const H = 220;
const PAD = { top: 16, right: 16, bottom: 30, left: 56 };

/** Rp 1.250.000 → "1,3 jt"; keeps axis labels short in both languages. */
export function compactRupiah(value: number, locale: string) {
  const en = locale === 'en-US';
  const abs = Math.abs(value);
  const fmt = (n: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: n < 10 ? 1 : 0 }).format(n);
  if (abs >= 1e9) return fmt(value / 1e9) + (en ? 'B' : ' M');
  if (abs >= 1e6) return fmt(value / 1e6) + (en ? 'M' : ' jt');
  if (abs >= 1e3) return fmt(value / 1e3) + (en ? 'K' : ' rb');
  return fmt(value);
}

/** Every day from..to inclusive, with zero for days that had no activity. */
export function fillDays(from: string, to: string, values: Map<string, number>): ChartPoint[] {
  const out: ChartPoint[] = [];
  const end = Date.parse(to + 'T00:00:00Z');
  for (let at = Date.parse(from + 'T00:00:00Z'); at <= end; at += 86_400_000) {
    const date = new Date(at).toISOString().slice(0, 10);
    out.push({ date, value: values.get(date) ?? 0 });
  }
  return out;
}

function niceMax(max: number) {
  if (max <= 0) return 1;
  const step = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * step >= max) return m * step;
  return 10 * step;
}

type Direction = 'up' | 'down' | 'flat';
const directionOf = (from: number, to: number): Direction =>
  to > from ? 'up' : to < from ? 'down' : 'flat';

/** The last 7 days against the 7 days before; null when there is nothing to compare. */
export function weekChange(points: ChartPoint[]): { direction: Direction; percent: number } | null {
  if (points.length < 14) return null;
  const sum = (rows: ChartPoint[]) => rows.reduce((total, p) => total + p.value, 0);
  const now = sum(points.slice(-7));
  const before = sum(points.slice(-14, -7));
  if (before <= 0) return null;
  return {
    direction: directionOf(before, now),
    percent: Math.round((Math.abs(now - before) / before) * 100),
  };
}

const words = {
  'id-ID': {
    up: 'Naik',
    down: 'Turun',
    flat: 'Tetap',
    week: 'dari 7 hari sebelumnya',
  },
  'en-US': {
    up: 'Up',
    down: 'Down',
    flat: 'Same',
    week: 'from the 7 days before',
  },
} as const;

/**
 * UI-COLOR-01: each piece of the line is green when that day sold more than the day before, red
 * when it sold less, and grey when nothing changed. The slope and the words say the same, so the
 * chart also reads without colour.
 */
export function LineChart({
  points,
  label,
  locale,
}: {
  points: ChartPoint[];
  label: string;
  locale: string;
}) {
  const [at, setAt] = useState<number | null>(null);
  if (points.length < 2) return null;
  const w = locale === 'en-US' ? words['en-US'] : words['id-ID'];
  const max = niceMax(Math.max(...points.map((p) => p.value)));
  const x = (i: number) => PAD.left + (i * (W - PAD.left - PAD.right)) / (points.length - 1);
  const y = (v: number) => PAD.top + (1 - v / max) * (H - PAD.top - PAD.bottom);
  const spot = (i: number) => `${x(i).toFixed(1)},${y(points[i]!.value).toFixed(1)}`;
  const pieces = points.slice(1).map((p, i) => ({
    key: p.date,
    change: directionOf(points[i]!.value, p.value),
    line: `M${spot(i)}L${spot(i + 1)}`,
    area: `M${spot(i)}L${spot(i + 1)}L${x(i + 1).toFixed(1)},${y(0)}L${x(i).toFixed(1)},${y(0)}Z`,
  }));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const every = Math.ceil(points.length / 7);
  const day = (date: string) =>
    new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
      new Date(date + 'T00:00:00Z'),
    );
  const money = (v: number) =>
    'Rp' + new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(v);
  const total = points.reduce((sum, p) => sum + p.value, 0);
  const best = points.reduce((a, b) => (b.value > a.value ? b : a));
  const summary =
    locale === 'en-US'
      ? `${label}: ${points.length} days, total ${money(total)}, highest ${money(best.value)} on ${day(best.date)}.`
      : `${label}: ${points.length} hari, total ${money(total)}, tertinggi ${money(best.value)} pada ${day(best.date)}.`;
  const week = weekChange(points);
  const hovered = at === null ? undefined : points[at];
  const before = at ? points[at - 1] : undefined;
  const step = hovered && before ? directionOf(before.value, hovered.value) : undefined;
  const point = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    // The drawing keeps its shape inside the box, so measure it by its own scale.
    const scale = Math.min(box.width / W, box.height / H);
    const inside = (event.clientX - box.left - (box.width - W * scale) / 2) / scale;
    const gap = (W - PAD.left - PAD.right) / (points.length - 1);
    setAt(Math.max(0, Math.min(points.length - 1, Math.round((inside - PAD.left) / gap))));
  };
  return (
    <figure className="line-chart">
      {week ? (
        <p className="chart-week">
          <span className="change" data-change={week.direction}>
            {w[week.direction]} {week.direction === 'flat' ? '' : `${week.percent}%`}
          </span>{' '}
          {w.week}
        </p>
      ) : null}
      <div className="chart-stage">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={summary}
          onPointerMove={point}
          onPointerDown={point}
          onPointerLeave={() => setAt(null)}
        >
          {ticks.map((v) => (
            <g key={v}>
              <line className="chart-grid" x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} />
              <text className="chart-axis" x={PAD.left - 8} y={y(v) + 4} textAnchor="end">
                {compactRupiah(v, locale)}
              </text>
            </g>
          ))}
          <g className="chart-draw">
            {pieces.map((piece) => (
              <path
                key={piece.key}
                className="chart-area"
                data-change={piece.change}
                d={piece.area}
              />
            ))}
            {pieces.map((piece) => (
              <path
                key={piece.key}
                className="chart-line"
                data-change={piece.change}
                d={piece.line}
              />
            ))}
            {points.map((p, i) => (
              <circle
                key={p.date}
                className="chart-dot"
                data-change={i ? pieces[i - 1]!.change : 'flat'}
                cx={x(i)}
                cy={y(p.value)}
                r={i === at ? 5.5 : 3.5}
              >
                <title>{`${day(p.date)}: ${money(p.value)}`}</title>
              </circle>
            ))}
          </g>
          {points.map((p, i) =>
            i % every === 0 || i === points.length - 1 ? (
              <text key={p.date} className="chart-axis" x={x(i)} y={H - 8} textAnchor="middle">
                {day(p.date)}
              </text>
            ) : null,
          )}
          {at !== null ? (
            <line className="chart-guide" x1={x(at)} x2={x(at)} y1={PAD.top} y2={y(0)} />
          ) : null}
        </svg>
        {hovered && at !== null ? (
          <div
            className="chart-tip"
            aria-hidden="true"
            data-side={at > points.length / 2 ? 'left' : 'right'}
            style={{ '--at': x(at) / W } as CSSProperties}
          >
            <span>{day(hovered.date)}</span>
            <strong>{money(hovered.value)}</strong>
            {step && before ? (
              <span className="change" data-change={step}>
                {w[step]} {step === 'flat' ? '' : money(Math.abs(hovered.value - before.value))}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
      <p className="chart-key" aria-hidden="true">
        {(['up', 'down', 'flat'] as const).map((key) => (
          <span key={key} className="change" data-change={key}>
            {w[key]}
          </span>
        ))}
      </p>
      <figcaption>{summary}</figcaption>
    </figure>
  );
}
