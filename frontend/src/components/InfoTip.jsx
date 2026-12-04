import { Info } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

/**
 * Small ⓘ button that explains what a metric or panel shows.
 * Opens on hover, keyboard focus, or tap; closes on Escape, blur or outside tap.
 */
export default function InfoTip({ text, label = 'What does this show?', align = 'start' }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <span
      ref={ref}
      className="infotip"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        className="infotip-btn"
        aria-label={label}
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
      >
        <Info size={13} strokeWidth={2.2} aria-hidden="true" />
      </button>
      {open && (
        <span role="tooltip" id={id} className={`infotip-pop infotip-${align}`}>
          {text}
        </span>
      )}
    </span>
  );
}
