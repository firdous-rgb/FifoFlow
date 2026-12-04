import { useId } from 'react';

/** Tiny dependency-free sparkline (area + line), scales to its container width. */
export default function Sparkline({ values, color = 'var(--accent)', height = 32 }) {
  const gid = useId().replace(/:/g, '');
  const pts = (values || []).filter((v) => Number.isFinite(v));
  if (pts.length < 2) {
    return <div className="spark spark-empty" style={{ height }} aria-hidden="true" />;
  }
  const w = 100;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const pad = 2;
  const coords = pts.map((v, i) => [
    (i / (pts.length - 1)) * w,
    pad + (1 - (v - min) / span) * (height - pad * 2),
  ]);
  const line = coords.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`).join('');
  const area = `${line}L${w},${height}L0,${height}Z`;
  const [lx, ly] = coords[coords.length - 1];
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" style={{ height, color }} aria-hidden="true">
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gid})`} />
      <path d={line} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      <circle cx={lx} cy={ly} r="1.6" fill="currentColor" className="spark-dot" />
    </svg>
  );
}
