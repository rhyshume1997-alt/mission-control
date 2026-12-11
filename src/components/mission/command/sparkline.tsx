import type { SeriesView } from "@/lib/mission/tablet/feed";
import { formatValue } from "@/lib/mission/tablet/format";

/**
 * A history sparkline. Gaps stay gaps: a missing bucket breaks the line, so the picture never draws through time the
 * machine was silent. The text alternative gives the range and how much of the window had data.
 */
export function Sparkline({ series, className = "" }: { series: SeriesView; className?: string }) {
  const W = 160;
  const H = 36;
  const values = series.avg.filter((v): v is number => v !== null);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const step = W / Math.max(1, series.avg.length - 1);
  const y = (v: number) => (hi === lo ? H / 2 : H - 3 - ((v - lo) / span) * (H - 6));
  const runs: string[] = [];
  let run: string[] = [];
  series.avg.forEach((v, i) => {
    if (v === null) { if (run.length) runs.push(run.join(" ")); run = []; } else run.push(`${(i * step).toFixed(1)},${y(v).toFixed(1)}`);
  });
  if (run.length) runs.push(run.join(" "));
  const f = (v: number) => { const s = formatValue(v, series.unit); return `${s.text}${s.unit ? ` ${s.unit}` : ""}`; };
  const label = `${series.label}, last 3 hours: lowest ${f(series.min ?? 0)}, highest ${f(series.max ?? 0)}, data in ${Math.round(series.coverage * 100)} percent of the window`;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className={`h-9 w-full text-accent ${className}`} preserveAspectRatio="none">
      <line x1="0" y1={H - 0.5} x2={W} y2={H - 0.5} stroke="var(--mc-border)" strokeWidth="1" />
      {runs.map((points, i) => (points.includes(" ") ? <polyline key={i} points={points} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" /> : <circle key={i} cx={points.split(",")[0]} cy={points.split(",")[1]} r="2" fill="currentColor" />))}
    </svg>
  );
}
