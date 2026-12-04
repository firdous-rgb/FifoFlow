import { useEffect, useRef, useState } from 'react';
import { consumeEventStream } from '../api/client.js';

const POLL_MS = 5000;
const STREAM_RETRY_MS = 30000;

/**
 * Live data feed. Prefers the authenticated SSE stream (/api/stream); if it is unavailable
 * (404, proxy buffering, network) it falls back to 5s polling and periodically retries the stream.
 * Returns { mode: 'connecting' | 'stream' | 'polling' | 'paused', lastSignalAt }.
 */
export function useLiveUpdates(token, onChange, { enabled = true } = {}) {
  const [mode, setMode] = useState('connecting');
  const [lastSignalAt, setLastSignalAt] = useState(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!token || !enabled) {
      setMode('paused');
      return undefined;
    }
    let disposed = false;
    const controller = new AbortController();
    let pollTimer = null;
    let retryTimer = null;
    let debounce = null;

    const fire = (detail) => {
      clearTimeout(debounce);
      debounce = setTimeout(() => onChangeRef.current?.(detail), 200);
    };

    const startPolling = () => {
      if (pollTimer || disposed) return;
      setMode('polling');
      pollTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        onChangeRef.current?.({ type: 'poll' });
      }, POLL_MS);
    };
    const stopPolling = () => {
      clearInterval(pollTimer);
      pollTimer = null;
    };

    const connect = async () => {
      if (disposed) return;
      try {
        await consumeEventStream(token, {
          signal: controller.signal,
          onOpen: () => {
            stopPolling();
            setMode('stream');
          },
          onEvent: ({ event, data }) => {
            if (event === 'inventory') {
              setLastSignalAt(data?.at ? new Date(data.at) : new Date());
              fire(data);
            }
          },
        });
        // Server closed the stream cleanly: reconnect soon, poll meanwhile.
        if (!disposed) {
          startPolling();
          retryTimer = setTimeout(connect, 3000);
        }
      } catch (err) {
        if (disposed || err?.name === 'AbortError') return;
        startPolling();
        retryTimer = setTimeout(connect, STREAM_RETRY_MS);
      }
    };

    connect();

    return () => {
      disposed = true;
      controller.abort();
      stopPolling();
      clearTimeout(retryTimer);
      clearTimeout(debounce);
    };
  }, [token, enabled]);

  return { mode, lastSignalAt };
}
