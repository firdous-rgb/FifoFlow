/**
 * Single source of truth for number / money / time formatting.
 * All money in the API is a JSON number rounded to 4dp server-side.
 */
const LOCALE = 'en-US';
const CURRENCY = 'USD';

const money2 = new Intl.NumberFormat(LOCALE, {
  style: 'currency',
  currency: CURRENCY,
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const money4 = new Intl.NumberFormat(LOCALE, {
  style: 'currency',
  currency: CURRENCY,
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

const moneyCompact = new Intl.NumberFormat(LOCALE, {
  style: 'currency',
  currency: CURRENCY,
  notation: 'compact',
  maximumFractionDigits: 1,
});

const integer = new Intl.NumberFormat(LOCALE);
const compactInt = new Intl.NumberFormat(LOCALE, { notation: 'compact', maximumFractionDigits: 1 });
const pct = new Intl.NumberFormat(LOCALE, { style: 'percent', maximumFractionDigits: 1, minimumFractionDigits: 1 });

function toNum(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/** Totals: always 2dp ($1,160.00). Returns an em dash for null/invalid. */
export function formatMoney(value, { fallback = '—' } = {}) {
  const num = toNum(value);
  return num === null ? fallback : money2.format(num);
}

/** Unit costs: 2–4dp so FIFO-averaged costs ($6.6731) are not silently rounded. */
export function formatUnitCost(value, { fallback = '—' } = {}) {
  const num = toNum(value);
  return num === null ? fallback : money4.format(num);
}

/** Axis ticks / tight spaces: $12.4K */
export function formatMoneyCompact(value, { fallback = '—' } = {}) {
  const num = toNum(value);
  if (num === null) return fallback;
  return Math.abs(num) < 1000 ? money2.format(num).replace(/\.00$/, '') : moneyCompact.format(num);
}

export function formatQuantity(value, { fallback = '0' } = {}) {
  const num = toNum(value);
  return num === null ? fallback : integer.format(num);
}

export function formatCompactNumber(value) {
  const num = toNum(value);
  return num === null ? '—' : compactInt.format(num);
}

/** Accepts a percentage number (e.g. 23.4 meaning 23.4%). */
export function formatPercent(value, { fallback = '—' } = {}) {
  const num = toNum(value);
  return num === null ? fallback : pct.format(num / 100);
}

export function formatTimestamp(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return String(isoString);
  return date.toLocaleString(LOCALE, {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatTime(isoOrDate) {
  if (!isoOrDate) return '—';
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export function formatShortDateTime(isoOrDate) {
  if (!isoOrDate) return '';
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(LOCALE, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** "just now", "12s ago", "4m ago", "3h ago", then a date. */
export function formatRelative(isoOrDate, now = Date.now()) {
  if (!isoOrDate) return '—';
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  const ms = now - date.getTime();
  if (!Number.isFinite(ms)) return '—';
  const s = Math.round(ms / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return date.toLocaleDateString(LOCALE, { month: 'short', day: 'numeric' });
}
