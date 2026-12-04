import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchHealth,
  fetchLedgerEvents,
  fetchMetricsSummary,
  fetchMetricsTimeseries,
  fetchRejectedEvents,
  fetchStockOverview,
  isNotAvailable,
} from '../api/client.js';
import { deriveSummary, deriveTimeseries } from '../lib/derive.js';

const REPROBE_MS = 60000;

/**
 * Loads everything the overview needs. New contract endpoints are used when present;
 * when one 404s we derive the same numbers from /api/stock + /api/ledger and re-probe later.
 */
export function useDashboardData(token, { onUnauthorized }) {
  const [state, setState] = useState({
    status: 'loading', // loading | ready | error
    error: null,
    stock: null,
    summary: null,
    series: [],
    rejected: null, // null = endpoint unavailable
    health: null,
    updatedAt: null,
  });
  const caps = useRef({ summary: 0, series: 0, rejected: 0 }); // timestamp until which endpoint is assumed missing
  const seq = useRef(0);
  const controllerRef = useRef(null);

  const tryEndpoint = useCallback(async (key, fn) => {
    if (caps.current[key] > Date.now()) return { missing: true };
    try {
      return { data: await fn() };
    } catch (err) {
      if (isNotAvailable(err)) {
        caps.current[key] = Date.now() + REPROBE_MS;
        return { missing: true };
      }
      throw err;
    }
  }, []);

  const refresh = useCallback(async () => {
    if (!token) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const id = ++seq.current;
    const signal = controller.signal;

    try {
      const [stock, summaryRes, seriesRes, rejectedRes, health] = await Promise.all([
        fetchStockOverview(token, { signal }),
        tryEndpoint('summary', () => fetchMetricsSummary(token, { signal })),
        tryEndpoint('series', () => fetchMetricsTimeseries(token, { limit: 200, signal })),
        tryEndpoint('rejected', () => fetchRejectedEvents(token, { limit: 50, signal })),
        fetchHealth({ signal }).catch(() => null),
      ]);

      let summary = summaryRes.data || null;
      let series = seriesRes.data?.points || null;
      if (!summary || !series) {
        const ledger = await fetchLedgerEvents(token, { limit: 500, signal });
        const rows = ledger.events || [];
        if (!summary) summary = deriveSummary(stock, rows);
        if (!series) series = deriveTimeseries(rows.slice(0, 200), stock.summary);
      }
      if (summary && rejectedRes.data && summary.rejected_events_count == null) {
        summary = { ...summary, rejected_events_count: rejectedRes.data.count ?? rejectedRes.data.events?.length ?? 0 };
      }

      if (id !== seq.current) return;
      setState({
        status: 'ready',
        error: null,
        stock,
        summary,
        series,
        rejected: rejectedRes.data ? rejectedRes.data.events || [] : null,
        health,
        updatedAt: new Date(),
      });
    } catch (err) {
      if (err?.name === 'AbortError' || id !== seq.current) return;
      if (err?.status === 401) {
        onUnauthorized?.();
        return;
      }
      setState((s) => ({
        ...s,
        status: s.stock ? 'ready' : 'error',
        error: err?.message || 'Failed to load dashboard data.',
      }));
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }, [token, tryEndpoint, onUnauthorized]);

  useEffect(() => {
    refresh();
    return () => controllerRef.current?.abort();
  }, [refresh]);

  return { ...state, refresh };
}
