import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchLedgerEvents } from '../api/client.js';

const PAGE = 25;
const HIGHLIGHT_MS = 2400;

/**
 * Paginated ledger with filters. Uses `next_cursor`/before_id when the backend returns one,
 * otherwise offset paging. `refresh()` re-reads the loaded window and flags rows that are new.
 */
export function useLedger(token, { productId, eventType, onUnauthorized }) {
  const [rows, setRows] = useState([]);
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [error, setError] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [freshIds, setFreshIds] = useState(() => new Set());
  const cursor = useRef(null);
  const seenIds = useRef(null);
  const loadedCount = useRef(PAGE);
  const seq = useRef(0);
  const freshTimer = useRef(null);

  const markFresh = useCallback((events) => {
    const prev = seenIds.current;
    const next = new Set(events.map((e) => e.id));
    if (prev) {
      const fresh = new Set(events.filter((e) => !prev.has(e.id)).map((e) => e.id));
      if (fresh.size) {
        setFreshIds(fresh);
        clearTimeout(freshTimer.current);
        freshTimer.current = setTimeout(() => setFreshIds(new Set()), HIGHLIGHT_MS);
      }
    }
    seenIds.current = next;
  }, []);

  const load = useCallback(
    async ({ reset = false } = {}) => {
      if (!token) return;
      const id = ++seq.current;
      if (reset) {
        loadedCount.current = PAGE;
        seenIds.current = null;
        setStatus('loading');
      }
      const limit = Math.min(Math.max(loadedCount.current, PAGE), 500);
      try {
        const res = await fetchLedgerEvents(token, { productId, eventType, limit });
        if (id !== seq.current) return;
        const events = res.events || [];
        cursor.current = res.next_cursor ?? null;
        setHasMore(res.next_cursor != null || res.has_more === true || events.length >= limit);
        markFresh(events);
        setRows(events);
        setStatus('ready');
        setError(null);
      } catch (err) {
        if (id !== seq.current) return;
        if (err?.status === 401) return onUnauthorized?.();
        setError(err?.message || 'Failed to load ledger.');
        setStatus((s) => (s === 'loading' ? 'error' : s));
      }
    },
    [token, productId, eventType, markFresh, onUnauthorized]
  );

  useEffect(() => {
    load({ reset: true });
  }, [load]);

  useEffect(() => () => clearTimeout(freshTimer.current), []);

  const loadMore = useCallback(async () => {
    if (!token || loadingMore) return;
    setLoadingMore(true);
    const id = seq.current;
    try {
      const res = await fetchLedgerEvents(token, {
        productId,
        eventType,
        limit: PAGE,
        ...(cursor.current != null ? { beforeId: cursor.current } : { offset: rows.length }),
      });
      if (id !== seq.current) return;
      const events = res.events || [];
      cursor.current = res.next_cursor ?? null;
      setRows((prev) => {
        const ids = new Set(prev.map((e) => e.id));
        const merged = [...prev, ...events.filter((e) => !ids.has(e.id))];
        loadedCount.current = merged.length;
        seenIds.current = new Set(merged.map((e) => e.id));
        return merged;
      });
      setHasMore(res.next_cursor != null || res.has_more === true || events.length >= PAGE);
    } catch (err) {
      if (err?.status === 401) onUnauthorized?.();
      else setError(err?.message || 'Failed to load more rows.');
    } finally {
      setLoadingMore(false);
    }
  }, [token, productId, eventType, rows.length, loadingMore, onUnauthorized]);

  return { rows, status, error, hasMore, loadingMore, loadMore, freshIds, refresh: load };
}
