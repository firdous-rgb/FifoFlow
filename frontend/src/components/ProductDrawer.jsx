import InfoTip from './InfoTip.jsx';
import clsx from 'clsx';
import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchLedgerEvents, fetchProductBatches, isNotAvailable } from '../api/client.js';
import { deriveBatches } from '../lib/derive.js';
import { formatMoney, formatQuantity, formatShortDateTime, formatTimestamp, formatUnitCost } from '../utils/format.js';
import { ConsumptionStrip } from './ConsumptionStrip.jsx';
import { ErrorState, Skeleton } from './ui.jsx';

function FifoQueue({ batches }) {
  const total = batches.reduce((n, b) => n + Number(b.initial_quantity || 0), 0) || 1;
  const nextId = batches.find((b) => b.remaining_quantity > 0)?.id;
  return (
    <div className="queue">
      <div className="queue-scale" aria-hidden="true">
        <span>Oldest · sold first</span>
        <span>Newest</span>
      </div>
      <div
        className="queue-bar"
        role="img"
        aria-label={`FIFO queue of ${batches.length} batches. ${batches
          .map((b) => `Batch ${b.id}: ${b.remaining_quantity} of ${b.initial_quantity} remaining at ${formatUnitCost(b.unit_price)}`)
          .join('; ')}`}
      >
        {batches.map((b, i) => {
          const pctRemaining = b.initial_quantity > 0 ? (b.remaining_quantity / b.initial_quantity) * 100 : 0;
          return (
            <div
              key={b.id}
              className={clsx('queue-seg', b.remaining_quantity === 0 && 'is-depleted', b.id === nextId && 'is-next')}
              style={{ flexGrow: Number(b.initial_quantity) / total, animationDelay: `${Math.min(i, 12) * 40}ms` }}
              title={`Batch #${b.id} · ${b.remaining_quantity}/${b.initial_quantity} left @ ${formatUnitCost(b.unit_price)}`}
            >
              <span className="queue-fill" style={{ width: `${pctRemaining}%` }} />
              {Number(b.initial_quantity) / total > 0.09 && (
                <span className="queue-label">
                  #{b.id}
                  <small className="num">{formatUnitCost(b.unit_price)}</small>
                </span>
              )}
            </div>
          );
        })}
      </div>
      <div className="queue-legend" aria-hidden="true">
        <span><i className="lg-remaining" /> Remaining</span>
        <span><i className="lg-consumed" /> Consumed</span>
        <span><i className="lg-next" /> Next to sell</span>
      </div>
    </div>
  );
}

export default function ProductDrawer({ token, product, productId, onClose, refreshKey, onUnauthorized }) {
  const [data, setData] = useState({ status: 'loading', batches: [], sales: [], derived: false, error: null });
  const closeRef = useRef(null);
  const returnFocus = useRef(null);

  const load = useCallback(async () => {
    const controller = new AbortController();
    try {
      let batches;
      let derived = false;
      const ledgerP = fetchLedgerEvents(token, { productId, limit: 500, signal: controller.signal });
      try {
        const res = await fetchProductBatches(token, productId, { signal: controller.signal });
        batches = res.batches || [];
      } catch (err) {
        if (!isNotAvailable(err) || err?.code === 'PRODUCT_NOT_FOUND') throw err;
        derived = true;
      }
      const ledger = (await ledgerP).events || [];
      if (derived) batches = deriveBatches(ledger);
      const sales = ledger.filter((e) => e.event_type === 'sale').slice(0, 5);
      setData({ status: 'ready', batches, sales, derived, error: null });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      if (err?.status === 401) return onUnauthorized?.();
      setData((d) => ({ ...d, status: d.status === 'ready' ? 'ready' : 'error', error: err?.message }));
    }
    return () => controller.abort();
  }, [token, productId, onUnauthorized]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  useEffect(() => {
    returnFocus.current = document.activeElement;
    closeRef.current?.focus();
    const onKey = (e) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      returnFocus.current?.focus?.();
    };
  }, [onClose]);

  const active = data.batches.filter((b) => b.remaining_quantity > 0);
  const onHand = active.reduce((n, b) => n + Number(b.remaining_quantity), 0);
  const value = active.reduce((n, b) => n + Number(b.remaining_quantity) * Number(b.unit_price), 0);
  const nextId = active[0]?.id;

  return (
    <div className="drawer-root">
      <div className="drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title">
        <header className="drawer-head">
          <div>
            <p className="eyebrow eyebrow-info">FIFO batch queue <InfoTip text="Each block is one purchase batch, oldest on the left. Sales always consume from the left (the highlighted next batch) before touching newer ones. Faded blocks are fully used up." label="About the FIFO batch queue" /></p>
            <h2 id="drawer-title">
              <span className="sku">{productId}</span>
              <span className="drawer-name">{product?.product_name || data.batches[0]?.product_name || 'Product'}</span>
            </h2>
          </div>
          <button ref={closeRef} type="button" className="icon-btn" onClick={onClose} aria-label="Close batch view">
            <X size={16} />
          </button>
        </header>

        <div className="drawer-body">
          <dl className="drawer-stats">
            <div>
              <dt>On hand</dt>
              <dd className="num">{data.status === 'loading' ? <Skeleton width={40} height={16} /> : formatQuantity(onHand)}</dd>
            </div>
            <div>
              <dt>Value</dt>
              <dd className="num">{data.status === 'loading' ? <Skeleton width={70} height={16} /> : formatMoney(value)}</dd>
            </div>
            <div>
              <dt>Avg cost</dt>
              <dd className="num">
                {data.status === 'loading' ? <Skeleton width={56} height={16} /> : onHand ? formatUnitCost(value / onHand) : '—'}
              </dd>
            </div>
            <div>
              <dt>Batches</dt>
              <dd className="num">
                {data.status === 'loading' ? <Skeleton width={36} height={16} /> : `${active.length}/${data.batches.length}`}
              </dd>
            </div>
          </dl>

          {data.status === 'error' ? (
            <ErrorState message={data.error} onRetry={load} />
          ) : data.status === 'loading' ? (
            <div className="drawer-loading">
              <Skeleton height={44} />
              <Skeleton height={14} width="60%" style={{ marginTop: 16 }} />
              <Skeleton height={14} width="80%" style={{ marginTop: 10 }} />
              <Skeleton height={14} width="70%" style={{ marginTop: 10 }} />
            </div>
          ) : data.batches.length === 0 ? (
            <p className="muted">No batches recorded for this product yet.</p>
          ) : (
            <>
              <FifoQueue batches={data.batches} />

              <div className="table-scroll drawer-table">
                <table className="table table-compact">
                  <thead>
                    <tr>
                      <th scope="col">Batch</th>
                      <th scope="col">Received</th>
                      <th scope="col" className="r">Unit cost</th>
                      <th scope="col" className="r">Remaining</th>
                      <th scope="col" className="r">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.batches.map((b) => {
                      const pct = b.initial_quantity > 0 ? (b.remaining_quantity / b.initial_quantity) * 100 : 0;
                      return (
                        <tr key={b.id} className={clsx(b.remaining_quantity === 0 && 'row-depleted')}>
                          <td>
                            <span className="mono">#{b.id}</span>
                            {b.id === nextId && <span className="tag tag-accent">Next out</span>}
                            {b.remaining_quantity === 0 && <span className="tag">Depleted</span>}
                          </td>
                          <td className="muted" title={formatTimestamp(b.event_timestamp)}>
                            {formatShortDateTime(b.event_timestamp)}
                          </td>
                          <td className="r num">{formatUnitCost(b.unit_price)}</td>
                          <td className="r num">
                            <span className="remain">
                              <span className="remain-meter" aria-hidden="true">
                                <span style={{ width: `${pct}%` }} />
                              </span>
                              {formatQuantity(b.remaining_quantity)}
                              <span className="muted">/{formatQuantity(b.initial_quantity)}</span>
                            </span>
                          </td>
                          <td className="r num">{formatMoney(b.remaining_quantity * b.unit_price)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {data.sales.length > 0 && (
                <section className="drawer-sales" aria-label="Recent sales">
                  <h3 className="drawer-h3">Recent FIFO sales <InfoTip text="Latest sales of this product and their FIFO cost, built from the oldest batches available at the time of each sale." label="About recent FIFO sales" /></h3>
                  {data.sales.map((s) => (
                    <div className="drawer-sale" key={s.id}>
                      <div className="drawer-sale-head">
                        <span>
                          Sold <b className="num">{formatQuantity(s.quantity)}</b> units
                        </span>
                        <span className="muted">{formatShortDateTime(s.event_timestamp)}</span>
                      </div>
                      <ConsumptionStrip
                        compact
                        allocations={s.allocations || []}
                        quantity={s.quantity}
                        totalCost={s.total_cost}
                      />
                    </div>
                  ))}
                </section>
              )}
              {data.derived && (
                <p className="footnote">Batch state reconstructed from the ledger (batches endpoint not available on this API).</p>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
