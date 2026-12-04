import { useId } from 'react';

/**
 * FifoFlow logomark: an "F" built from stacked inventory batches. The stem and two bars form the
 * letter; a detached lower bar slides out to the right — the oldest batch leaving first.
 * Geometry is on a 32px grid with ≥3.5px strokes so it stays legible at 16px.
 */
export default function Logo({ size = 28, title }) {
  const gid = useId().replace(/:/g, '');
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      className="logo"
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : 'true'}
      aria-label={title}
    >
      <defs>
        <linearGradient id={`lg-${gid}`} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#6366f1" />
          <stop offset="1" stopColor="#3730a3" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#lg-${gid})`} />
      <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" fill="none" stroke="#fff" strokeOpacity="0.14" />
      <path d="M11.5 7h12a2 2 0 0 1 0 4H13.5v3.5h7a2 2 0 0 1 0 4h-7V23a2 2 0 0 1-4 0V9a2 2 0 0 1 2-2Z" fill="#fff" />
      <rect className="logo-out" x="17" y="21" width="8.5" height="4" rx="2" fill="#a5b4fc" />
    </svg>
  );
}
