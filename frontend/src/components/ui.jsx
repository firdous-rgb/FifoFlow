import InfoTip from './InfoTip.jsx';
import clsx from 'clsx';
import { CircleAlert, LoaderCircle, RefreshCw } from 'lucide-react';

export function Panel({ title, subtitle, actions, children, className, bodyClassName, id, icon: Icon, info }) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section className={clsx('panel', className)} aria-labelledby={headingId} id={id}>
      {(title || actions) && (
        <header className="panel-head">
          <div className="panel-titles">
            <h2 id={headingId} className="panel-title">
              {Icon && <Icon size={15} strokeWidth={2} aria-hidden="true" className="panel-title-icon" />}
              {title}
              {info && <InfoTip text={info} label={`About ${title}`} />}
            </h2>
            {subtitle && <p className="panel-sub">{subtitle}</p>}
          </div>
          {actions && <div className="panel-actions">{actions}</div>}
        </header>
      )}
      <div className={clsx('panel-body', bodyClassName)}>{children}</div>
    </section>
  );
}

export function Skeleton({ width = '100%', height = 12, className, style }) {
  return <span className={clsx('skeleton', className)} style={{ width, height, ...style }} aria-hidden="true" />;
}

export function SkeletonRows({ rows = 5, cols = 5 }) {
  return (
    <div className="skeleton-rows" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, r) => (
        <div className="skeleton-row" key={r}>
          {Array.from({ length: cols }, (_, c) => (
            <Skeleton key={c} width={c === 0 ? '28%' : `${12 + ((r + c) % 3) * 4}%`} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function Spinner({ size = 14 }) {
  return <LoaderCircle size={size} className="spin" aria-hidden="true" />;
}

export function EmptyState({ illustration, title, children, action }) {
  return (
    <div className="empty">
      {illustration}
      <p className="empty-title">{title}</p>
      {children && <p className="empty-text">{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }) {
  return (
    <div className="error-state" role="alert">
      <CircleAlert size={18} aria-hidden="true" />
      <div>
        <p className="error-title">Couldn’t load this section</p>
        <p className="error-text">{message}</p>
      </div>
      {onRetry && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
          <RefreshCw size={13} aria-hidden="true" /> Retry
        </button>
      )}
    </div>
  );
}

export function Segmented({ label, options, value, onChange, size = 'sm' }) {
  return (
    <div className={clsx('segmented', `segmented-${size}`)} role="group" aria-label={label}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          className="seg"
          aria-pressed={value === opt.value}
          disabled={opt.disabled}
          title={opt.title}
          onClick={() => onChange(opt.value)}
        >
          {opt.icon}
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function TypeBadge({ type }) {
  const sale = type === 'sale';
  return <span className={clsx('type-badge', sale ? 'is-sale' : 'is-purchase')}>{sale ? 'Sale' : 'Purchase'}</span>;
}

/** Stacked boxes illustration used by empty states (pure SVG, theme-aware via currentColor tokens). */
export function BoxesIllustration() {
  return (
    <svg className="empty-illus" width="120" height="84" viewBox="0 0 120 84" fill="none" aria-hidden="true">
      <rect x="8" y="70" width="104" height="2" rx="1" className="il-ground" />
      <g className="il-box il-b1">
        <rect x="18" y="40" width="30" height="30" rx="4" />
        <path d="M18 50h30" />
      </g>
      <g className="il-box il-b2">
        <rect x="52" y="40" width="30" height="30" rx="4" />
        <path d="M52 50h30" />
      </g>
      <g className="il-box il-b3 il-accent">
        <rect x="35" y="8" width="30" height="30" rx="4" />
        <path d="M35 18h30" />
      </g>
      <g className="il-box il-b4 il-ghost">
        <rect x="86" y="40" width="22" height="30" rx="4" />
      </g>
    </svg>
  );
}
