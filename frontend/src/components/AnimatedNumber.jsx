import { useEffect, useRef, useState } from 'react';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const easeOutExpo = (t) => (t === 1 ? 1 : 1 - 2 ** (-10 * t));

/**
 * Counts from the previously shown value to `value`, then briefly flashes up/down
 * so live changes are noticeable. Falls back to plain text for non-numbers.
 */
export default function AnimatedNumber({ value, format, duration = 900 }) {
  const target = Number(value);
  const valid = value !== null && value !== undefined && Number.isFinite(target);
  const [shown, setShown] = useState(valid ? 0 : target);
  const [flash, setFlash] = useState(null);
  const fromRef = useRef(0);
  const firstRef = useRef(true);

  useEffect(() => {
    if (!valid) return undefined;
    const from = fromRef.current;
    const isFirst = firstRef.current;
    firstRef.current = false;
    if (from === target) return undefined;

    if (!isFirst) setFlash(target > from ? 'up' : 'down');
    const flashTimer = !isFirst ? setTimeout(() => setFlash(null), 1200) : null;

    if (prefersReducedMotion()) {
      setShown(target);
      fromRef.current = target;
      return () => clearTimeout(flashTimer);
    }

    let raf;
    const start = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const v = from + (target - from) * easeOutExpo(t);
      setShown(v);
      fromRef.current = v;
      if (t < 1) raf = requestAnimationFrame(tick);
      else fromRef.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(flashTimer);
    };
  }, [target, valid, duration]);

  if (!valid) return <>{format ? format(value) : '—'}</>;
  return (
    <span className={flash ? `num-flash num-flash-${flash}` : undefined}>
      {format ? format(shown) : Math.round(shown)}
    </span>
  );
}
