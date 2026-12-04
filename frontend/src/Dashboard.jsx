import { AreaChart as AreaIcon, BarChart3, LineChart as LineIcon, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { triggerSimulation } from './api/client.js';
import { CogsRevenueChart, InventoryValueChart, TopProductsChart } from './components/Charts.jsx';
import EventControls from './components/EventControls.jsx';
import KpiGrid from './components/KpiGrid.jsx';
import ProductDrawer from './components/ProductDrawer.jsx';
import RejectedEvents from './components/RejectedEvents.jsx';
import StockOverview from './components/StockOverview.jsx';
import TopBar from './components/TopBar.jsx';
import TransactionLedger from './components/TransactionLedger.jsx';
import { Panel, Skeleton } from './components/ui.jsx';
import { useDashboardData } from './hooks/useDashboardData.js';
import { useLedger } from './hooks/useLedger.js';
import { useLiveUpdates } from './hooks/useLiveUpdates.js';
import { formatMoney, formatQuantity, formatTime } from './utils/format.js';

function ChartPlaceholder({ loading, text = 'Charts fill in as events are ingested.' }) {
  return loading ? (
    <Skeleton height={200} />
  ) : (
    <div className="chart-empty">
      <span>{text}</span>
    </div>
  );
}

export default function Dashboard({ auth, theme, onToggleTheme, onSignOut, onUnauthorized }) {
  const token = auth.token;
  const data = useDashboardData(token, { onUnauthorized });
  const [productFilter, setProductFilter] = useState('');
  const [eventTypeFilter, setEventTypeFilter] = useState('all');
  const ledger = useLedger(token, { productId: productFilter, eventType: eventTypeFilter, onUnauthorized });
  const [drawerProduct, setDrawerProduct] = useState(null);
  const [drawerKey, setDrawerKey] = useState(0);
  const [simulating, setSimulating] = useState(false);
  const followUps = useRef([]);

  const { refresh: refreshData } = data;
  const { refresh: refreshLedger } = ledger;
  const refreshAll = useCallback(() => {
    refreshData();
    refreshLedger();
    setDrawerKey((k) => k + 1);
  }, [refreshData, refreshLedger]);

  const live = useLiveUpdates(token, refreshAll);

  useEffect(() => () => followUps.current.forEach(clearTimeout), []);

  const runSimulation = useCallback(
    async ({ count = 8, direct = true } = {}) => {
      setSimulating(true);
      try {
        const res = await triggerSimulation(token, { count, direct });
        const events = res.events || [];
        const purchases = events.filter((e) => e.event_type === 'purchase').length;
        const sales = events.length - purchases;
        const mix = `${purchases} purchase${purchases === 1 ? '' : 's'} · ${sales} sale${sales === 1 ? '' : 's'}`;
        if (res.mode === 'kafka') {
          toast.success(`${res.count} events published to Kafka`, {
            description: `${mix} on “${res.topic}”. The ledger updates as the consumer commits them.`,
          });
        } else if (res.mode === 'direct_fallback') {
          toast.warning(`${res.count} events ingested directly`, { description: res.warning || 'Kafka was unavailable.' });
        } else {
          toast.success(`${res.count} events ingested`, { description: `${mix} applied straight to the FIFO engine.` });
        }
        refreshAll();
        if (res.mode === 'kafka' && live.mode !== 'stream') {
          followUps.current.forEach(clearTimeout);
          followUps.current = [setTimeout(refreshAll, 1000), setTimeout(refreshAll, 2500)];
        }
      } catch (err) {
        if (err.status === 401) return onUnauthorized();
        toast.error('Simulation failed', { description: err.message });
      } finally {
        setSimulating(false);
      }
    },
    [token, refreshAll, live.mode, onUnauthorized]
  );

  const products = data.stock?.products || [];
  const productOptions = useMemo(
    () => products.map((p) => ({ id: p.product_id, name: p.product_name })).sort((a, b) => a.id.localeCompare(b.id)),
    [products]
  );
  const drawerProductData = products.find((p) => p.product_id === drawerProduct);
  const lastEventAt = data.summary?.last_event_at || live.lastSignalAt || ledger.rows[0]?.event_timestamp || null;
  const loading = data.status === 'loading';
  const series = data.series || [];
  const lastPoint = series[series.length - 1];
  const firstPoint = series[0];

  const scrollTo = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  return (
    <div className="app">
      <a href="#main" className="skip-link">Skip to content</a>
      <TopBar
        username={auth.username}
        health={data.health}
        liveMode={live.mode}
        lastEventAt={lastEventAt}
        theme={theme}
        onToggleTheme={onToggleTheme}
        onSignOut={onSignOut}
      />

      <main id="main" className="page">
        <div className="page-head">
          <div>
            <h1>Inventory overview</h1>
            <p className="muted">
              FIFO valuation across {formatQuantity(products.length)} products
              {data.updatedAt && <> · synced {formatTime(data.updatedAt)}</>}
            </p>
          </div>
        </div>

        {data.error && (
          <div className="banner" role="alert">
            <span>Couldn’t refresh: {data.error} Showing the last known state.</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={refreshAll}>
              <RefreshCw size={13} aria-hidden="true" /> Retry
            </button>
          </div>
        )}

        <KpiGrid summary={data.summary} series={series} loading={loading} onShowRejected={() => scrollTo('rejected')} />

        <div className="layout">
          <div className="col col-main">
            <Panel
              id="value-chart" info="Value of stock on hand (at FIFO batch cost) recalculated after every purchase and sale. Purchases push it up; sales remove the oldest batches first and pull it down. Hover the line for exact values."
              className="o-chart"
              title="Inventory value"
              icon={AreaIcon}
              subtitle="Remaining batch cost after each ledger event"
              actions={
                lastPoint && (
                  <div className="chart-stat">
                    <span className="num strong">{formatMoney(lastPoint.inventory_value)}</span>
                    {firstPoint && series.length > 1 && (
                      <span className="muted small num">
                        {Number(lastPoint.inventory_value) >= Number(firstPoint.inventory_value) ? '▲' : '▼'}{' '}
                        {formatMoney(Math.abs(Number(lastPoint.inventory_value) - Number(firstPoint.inventory_value)))} over {series.length} events
                      </span>
                    )}
                  </div>
                )
              }
            >
              {series.length > 1 ? <InventoryValueChart series={series} theme={theme} /> : <ChartPlaceholder loading={loading} />}
            </Panel>

            <div className="o-products">
              <StockOverview
                products={data.stock?.products}
                loading={loading}
                error={data.status === 'error' ? data.error : null}
                onRetry={refreshAll}
                onOpenProduct={setDrawerProduct}
                onSimulate={() => runSimulation({ count: 8, direct: !data.health?.kafka?.enabled })}
              />
            </div>

            <div className="o-ledger">
              <TransactionLedger
                token={token}
                ledger={ledger}
                productOptions={productOptions}
                productFilter={productFilter}
                eventTypeFilter={eventTypeFilter}
                onProductFilterChange={setProductFilter}
                onEventTypeFilterChange={setEventTypeFilter}
                onSimulate={() => runSimulation({ count: 8, direct: !data.health?.kafka?.enabled })}
              />
            </div>
          </div>

          <aside className="col col-side" aria-label="Controls and analytics">
            <div className="o-console">
              <EventControls
                token={token}
                products={products}
                health={data.health}
                onSimulate={runSimulation}
                simulating={simulating}
                onEventsApplied={refreshAll}
                onUnauthorized={onUnauthorized}
              />
            </div>

            <Panel id="cogs-chart" info="Running totals over time. Amber = cumulative FIFO cost of goods sold; violet = cumulative revenue from priced sales. The gap between them is gross profit." className="o-cogs" title="COGS vs revenue" icon={LineIcon} subtitle="Cumulative, per ledger event">
              <div className="legend" aria-hidden="true">
                <span><i className="lg-revenue" /> Revenue</span>
                <span><i className="lg-cogs" /> FIFO COGS</span>
              </div>
              {series.length > 1 ? <CogsRevenueChart series={series} theme={theme} /> : <ChartPlaceholder loading={loading} />}
            </Panel>

            <Panel id="top-products" info="Products ranked by the cost value of the stock they still have on hand. Click a bar to open that product’s FIFO batch queue." className="o-top" title="Top products by value" icon={BarChart3}>
              {products.some((p) => Number(p.total_inventory_cost) > 0) ? (
                <TopProductsChart products={products} theme={theme} onSelect={setDrawerProduct} />
              ) : (
                <ChartPlaceholder loading={loading} text="No stock on hand yet." />
              )}
            </Panel>

            <div className="o-rejected">
              <RejectedEvents events={data.rejected} loading={loading} />
            </div>
          </aside>
        </div>
      </main>

      {drawerProduct && (
        <ProductDrawer
          token={token}
          productId={drawerProduct}
          product={drawerProductData}
          refreshKey={drawerKey}
          onClose={() => setDrawerProduct(null)}
          onUnauthorized={onUnauthorized}
        />
      )}
    </div>
  );
}
