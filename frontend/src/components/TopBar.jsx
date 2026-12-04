import clsx from 'clsx';
import { LogOut, Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatRelative, formatTimestamp } from '../utils/format.js';
import Logo from './Logo.jsx';

function useNow(ms = 5000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export default function TopBar({ username, health, liveMode, lastEventAt, theme, onToggleTheme, onSignOut }) {
  const now = useNow();
  const dbOk = health?.database === 'connected';
  const kafka = health?.kafka;
  const state = !health ? 'idle' : !dbOk ? 'down' : liveMode === 'stream' ? 'live' : 'ok';
  const liveLabel = liveMode === 'stream' ? 'Live' : liveMode === 'polling' ? 'Polling 5s' : 'Connecting';
  const title = [
    `Database: ${health?.database ?? 'unknown'}`,
    `Updates: ${liveMode === 'stream' ? 'server-sent events stream' : liveMode === 'polling' ? 'polling every 5s (stream unavailable)' : 'connecting'}`,
    kafka ? `Kafka: ${kafka.enabled ? (kafka.connected ? `connected (${kafka.topic})` : 'reconnecting') : 'disabled — direct ingestion'}` : null,
    lastEventAt ? `Last event: ${formatTimestamp(lastEventAt)}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand">
          <Logo size={30} />
          <span className="brand-text">
            <span className="brand-name">FifoFlow</span>
            <span className="brand-tag">First in. First out. Always in flow.</span>
          </span>
        </div>

        <div className="topbar-right">
          <div className={clsx('status', `status-${state}`)} title={title} role="status" aria-live="polite">
            <span className="status-dot" aria-hidden="true" />
            <span className="status-main">{dbOk ? liveLabel : health ? 'Database offline' : 'Connecting'}</span>
            <span className="status-sep" aria-hidden="true" />
            <span className="status-meta">
              {kafka?.enabled ? (kafka.connected ? 'Kafka' : 'Kafka ⟳') : 'Direct'}
            </span>
            {lastEventAt && (
              <>
                <span className="status-sep hide-sm" aria-hidden="true" />
                <span className="status-meta hide-sm">Last event {formatRelative(lastEventAt, now)}</span>
              </>
            )}
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>

          <div className="user">
            <span className="avatar" aria-hidden="true">{(username || '?').slice(0, 1).toUpperCase()}</span>
            <span className="user-name hide-sm">{username}</span>
            <button type="button" className="icon-btn" onClick={onSignOut} aria-label="Sign out" title="Sign out">
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
