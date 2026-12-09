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

export function LineChart({
  points,
  label,
  locale,
}: {
  points: ChartPoint[];
  label: string;
  locale: string;
}) {
  if (points.length < 2) return null;
  const max = niceMax(Math.max(...points.map((p) => p.value)));
  const x = (i: number) => PAD.left + (i * (W - PAD.left - PAD.right)) / (points.length - 1);
  const y = (v: number) => PAD.top + (1 - v / max) * (H - PAD.top - PAD.bottom);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`);
  const area = `${line.join('')}L${x(points.length - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z`;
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
  return (
    <figure className="line-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary}>
        {ticks.map((v) => (
          <g key={v}>
            <line className="chart-grid" x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} />
            <text className="chart-axis" x={PAD.left - 8} y={y(v) + 4} textAnchor="end">
              {compactRupiah(v, locale)}
            </text>
          </g>
        ))}
        <path className="chart-area" d={area} />
        <path className="chart-line" d={line.join('')} />
        {points.map((p, i) => (
          <g key={p.date}>
            <circle className="chart-dot" cx={x(i)} cy={y(p.value)} r={3.5}>
              <title>{`${day(p.date)}: ${money(p.value)}`}</title>
            </circle>
            {i % every === 0 || i === points.length - 1 ? (
              <text className="chart-axis" x={x(i)} y={H - 8} textAnchor="middle">
                {day(p.date)}
              </text>
            ) : null}
          </g>
        ))}
      </svg>
      <figcaption>{summary}</figcaption>
    </figure>
  );
}
