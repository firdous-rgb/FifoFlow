import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clearStoredAuth,
  fetchHealth,
  fetchLedgerEvents,
  fetchStockOverview,
  getStoredAuth,
  saveStoredAuth,
} from './api/client.js';
import EventControls from './components/EventControls.jsx';
import LoginScreen from './components/LoginScreen.jsx';
import StockOverview from './components/StockOverview.jsx';
import TransactionLedger from './components/TransactionLedger.jsx';

export default function App() {
  const [auth, setAuth] = useState(() => getStoredAuth());
  const [authError, setAuthError] = useState('');

  const [stockData, setStockData] = useState({
    products: [],
    summary: { total_products: 0, total_units: 0, total_inventory_cost: 0 },
  });
  const [ledgerEvents, setLedgerEvents] = useState([]);
  const [health, setHealth] = useState(null);

  const [productFilter, setProductFilter] = useState('');
  const [eventTypeFilter, setEventTypeFilter] = useState('all');
  const [ledgerLimit, setLedgerLimit] = useState(50);

  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [lastUpdated, setLastUpdated] = useState(null);

  const inFlightRef = useRef(false);
  const abortControllerRef = useRef(null);
  const requestSeqRef = useRef(0);
  const followUpTimersRef = useRef([]);

  const clearFollowUpTimers = useCallback(() => {
    for (const timerId of followUpTimersRef.current) {
      clearTimeout(timerId);
    }
    followUpTimersRef.current = [];
  }, []);

  const abortPendingFetch = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    inFlightRef.current = false;
  }, []);

  const handleUnauthorized = useCallback(() => {
    clearFollowUpTimers();
    abortPendingFetch();
    clearStoredAuth();
    setAuth(null);
    setAuthError('Your credentials were rejected or expired. Please sign in again.');
  }, [clearFollowUpTimers, abortPendingFetch]);

  const loadDashboardData = useCallback(
    async ({ silent = false, force = false } = {}) => {
      if (!auth?.token) return;

      // Skip overlapping background polls while a fetch is already in flight
      if (silent && !force && inFlightRef.current) {
        return;
      }

      if (!silent || force) {
        abortPendingFetch();
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      inFlightRef.current = true;

      requestSeqRef.current += 1;
      const requestId = requestSeqRef.current;

      if (!silent) setLoading(true);

      try {
        const [stockRes, ledgerRes, healthRes] = await Promise.all([
          fetchStockOverview(auth.token, { signal: controller.signal }),
          fetchLedgerEvents(auth.token, {
            productId: productFilter,
            eventType: eventTypeFilter,
            limit: ledgerLimit,
            signal: controller.signal,
          }),
          fetchHealth({ signal: controller.signal }).catch(() => null),
        ]);

        if (requestId !== requestSeqRef.current) return;

        setStockData(stockRes);
        setLedgerEvents(ledgerRes.events || []);
        if (healthRes) setHealth(healthRes);
        setFetchError('');
        setLastUpdated(new Date());
      } catch (err) {
        if (err?.name === 'AbortError' || requestId !== requestSeqRef.current) {
          return;
        }
        if (err.status === 401) {
          handleUnauthorized();
          return;
        }
        setFetchError(
          err.message || 'Failed to sync dashboard data. Showing last known inventory state.'
        );
      } finally {
        if (requestId === requestSeqRef.current) {
          inFlightRef.current = false;
          abortControllerRef.current = null;
          if (!silent) setLoading(false);
        }
      }
    },
    [
      auth?.token,
      productFilter,
      eventTypeFilter,
      ledgerLimit,
      abortPendingFetch,
      handleUnauthorized,
    ]
  );

  useEffect(() => {
    if (auth?.token) {
      loadDashboardData();
    }
    return () => {
      abortPendingFetch();
    };
  }, [auth?.token, loadDashboardData, abortPendingFetch]);

  useEffect(() => {
    if (!auth?.token || !autoRefresh) return undefined;
    const timer = setInterval(() => {
      loadDashboardData({ silent: true });
    }, 5000);
    return () => clearInterval(timer);
  }, [auth?.token, autoRefresh, loadDashboardData]);

  useEffect(() => {
    return () => {
      clearFollowUpTimers();
      abortPendingFetch();
    };
  }, [clearFollowUpTimers, abortPendingFetch]);

  function handleLoginSuccess({ username, token, initialStock }) {
    saveStoredAuth(username, token);
    setAuthError('');
    if (initialStock) {
      setStockData(initialStock);
      setLastUpdated(new Date());
    }
    setAuth({ username, token });
  }

  function handleSignOut() {
    clearFollowUpTimers();
    abortPendingFetch();
    clearStoredAuth();
    setAuth(null);
    setAuthError('');
    setFetchError('');
    setStockData({
      products: [],
      summary: { total_products: 0, total_units: 0, total_inventory_cost: 0 },
    });
    setLedgerEvents([]);
    setLastUpdated(null);
  }

  async function handleEventsApplied({ waitForKafka = false } = {}) {
    clearFollowUpTimers();
    await loadDashboardData({ silent: true, force: true });
    if (waitForKafka) {
      followUpTimersRef.current = [
        setTimeout(() => loadDashboardData({ silent: true, force: true }), 900),
        setTimeout(() => loadDashboardData({ silent: true, force: true }), 2200),
      ];
    }
  }

  const productOptions = useMemo(() => {
    const ids = new Set();
    for (const p of stockData.products || []) {
      ids.add(p.product_id);
    }
    for (const e of ledgerEvents) {
      ids.add(e.product_id);
    }
    return Array.from(ids).sort();
  }, [stockData.products, ledgerEvents]);

  if (!auth) {
    return (
      <LoginScreen onLoginSuccess={handleLoginSuccess} initialError={authError} />
    );
  }

  return (
    <div className="dashboard-layout">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="topbar-brand">
            <div className="brand-mark">FF</div>
            <div>
              <h1>FifoFlow</h1>
              <span className="topbar-sub">FIFO Inventory &amp; Real-Time Ledger</span>
            </div>
          </div>

          <div className="topbar-right">
            {health && (
              <span
                className={`pill-status ${
                  health.status === 'ok' ? 'pill-ok' : 'pill-warn'
                }`}
                title={
                  health.kafka?.enabled
                    ? `Kafka ${health.kafka.connected ? 'connected' : 'connecting'} (${health.kafka.topic})`
                    : 'Kafka consumer disabled (using direct / simulator mode)'
                }
              >
                <span className="status-dot" />
                DB {health.database}
                {health.kafka?.enabled
                  ? ` · Kafka ${health.kafka.connected ? 'live' : 'reconnecting'}`
                  : ' · Direct mode'}
              </span>
            )}

            <label className="auto-refresh-toggle">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
              />
              <span>Auto-refresh (5s)</span>
            </label>

            {lastUpdated && (
              <span className="last-updated">
                Updated {lastUpdated.toLocaleTimeString()}
              </span>
            )}

            <div className="user-chip">
              <span>{auth.username}</span>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={handleSignOut}
              >
                Sign Out
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="main-container">
        {fetchError && (
          <div className="alert alert-error alert-header-row" role="alert">
            <span>{fetchError}</span>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => loadDashboardData({ force: true })}
            >
              Retry
            </button>
          </div>
        )}

        <EventControls
          token={auth.token}
          onEventsApplied={handleEventsApplied}
          onUnauthorized={handleUnauthorized}
        />

        <StockOverview
          products={stockData.products}
          summary={stockData.summary}
          selectedProductId={productFilter}
          onSelectProduct={setProductFilter}
          loading={loading}
        />

        <TransactionLedger
          events={ledgerEvents}
          productOptions={productOptions}
          productFilter={productFilter}
          eventTypeFilter={eventTypeFilter}
          limit={ledgerLimit}
          onProductFilterChange={setProductFilter}
          onEventTypeFilterChange={setEventTypeFilter}
          onLimitChange={setLedgerLimit}
          onRefresh={() => loadDashboardData({ force: true })}
          loading={loading}
        />
      </main>
    </div>
  );
}
