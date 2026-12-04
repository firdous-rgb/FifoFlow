import { useCallback, useEffect, useState } from 'react';

const KEY = 'fifoflow_theme';

function readStored() {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

function systemTheme() {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/** Light/dark theme: defaults to the OS preference, explicit choice persisted in localStorage. */
export function useTheme() {
  const [explicit, setExplicit] = useState(readStored);
  const [system, setSystem] = useState(systemTheme);
  const theme = explicit || system;

  useEffect(() => {
    let mq;
    try {
      mq = window.matchMedia('(prefers-color-scheme: dark)');
    } catch {
      return undefined;
    }
    const onChange = (e) => setSystem(e.matches ? 'dark' : 'light');
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
  }, [theme]);

  const toggle = useCallback(() => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setExplicit(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // storage unavailable (private mode) — theme still applies for this session
    }
  }, [theme]);

  return { theme, toggle };
}

/** Chart colours must be concrete values (SVG presentation attributes), so mirror the CSS tokens here. */
export const CHART_PALETTE = {
  light: {
    accent: '#4f46e5',
    accentSoft: 'rgba(79,70,229,0.16)',
    purchase: '#059669',
    sale: '#d97706',
    revenue: '#7c3aed',
    grid: '#e4e4e7',
    axis: '#71717a',
    cursor: '#a1a1aa',
    bar: '#6366f1',
    barMuted: '#c7d2fe',
  },
  dark: {
    accent: '#818cf8',
    accentSoft: 'rgba(129,140,248,0.22)',
    purchase: '#34d399',
    sale: '#fbbf24',
    revenue: '#a78bfa',
    grid: '#27272a',
    axis: '#a1a1aa',
    cursor: '#52525b',
    bar: '#818cf8',
    barMuted: '#3730a3',
  },
};
