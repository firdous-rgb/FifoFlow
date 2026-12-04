import clsx from 'clsx';
import { ChevronRight, Play, RefreshCw } from 'lucide-react';
import { Fragment, useState } from 'react';
import { formatMoney, formatQuantity, formatTimestamp, formatUnitCost } from '../utils/format.js';
import { SaleDetail } from './ConsumptionStrip.jsx';
import { BoxesIllustration, EmptyState, ErrorState, Panel, Segmented, SkeletonRows, Spinner, TypeBadge } from './ui.jsx';

const TYPE_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'purchase', label: 'Purchases' },
  { value: 'sale', label: 'Sales' },
];

export default function TransactionLedger({
  token,
  ledger,
  productOptions,
  productFilter,
  eventTypeFilter,
  onProductFilterChange,
  onEventTypeFilterChange,
  onSimulate,
}) {
  const { rows, status, error, hasMore, loadingMore, loadMore, freshIds, refresh } = ledger;
  const [expanded, setExpanded] = useState(() => new Set());
  const filtered = productFilter || eventTypeFilter !== 'all';

  const toggle = (id) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Panel
      id="ledger" info="Time-ordered list of every purchase and sale. For a sale, Total cost is the FIFO cost: units are taken from the oldest batches first. Expand a sale to see each batch used, units taken and the price per unit."
      title="Ledger"
      subtitle="Every purchase and FIFO sale, newest first. Expand a sale to see which batches it consumed."
      bodyClassName="flush"
      actions={
        <div className="filters">
          <Segmented label="Filter by event type" options={TYPE_OPTIONS} value={eventTypeFilter} onChange={onEventTypeFilterChange} />
          <label className="select-wrap">
            <span className="sr-only">Filter by product</span>
            <select value={productFilter} onChange={(e) => onProductFilterChange(e.target.value)}>
              <option value="">All products</option>
              {productOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id}
                  {p.name ? ` — ${p.name}` : ''}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="icon-btn" onClick={() => refresh()} aria-label="Refresh ledger" title="Refresh ledger">
            <RefreshCw size={14} />
          </button>
        </div>
      }
    >
      {status === 'error' ? (
        <ErrorState message={error} onRetry={() => refresh({ reset: true })} />
      ) : status === 'loading' ? (
        <SkeletonRows rows={6} cols={6} />
      ) : rows.length === 0 ? (
        filtered ? (
          <EmptyState title="No matching transactions">
            Nothing matches these filters yet.{' '}
            <button type="button" className="link" onClick={() => { onProductFilterChange(''); onEventTypeFilterChange('all'); }}>
              Clear filters
            </button>
          </EmptyState>
        ) : (
          <EmptyState
            illustration={<BoxesIllustration />}
            title="The ledger is empty"
            action={
              <button type="button" className="btn btn-primary" onClick={onSimulate}>
                <Play size={14} aria-hidden="true" /> Run simulation
              </button>
            }
          >
            Events appear here the moment they are committed.
          </EmptyState>
        )
      ) : (
        <>
          <div className="table-scroll">
            <table className="table table-ledger">
              <thead>
                <tr>
                  <th scope="col" className="exp-col"><span className="sr-only">Details</span></th>
                  <th scope="col">Time</th>
                  <th scope="col">Type</th>
                  <th scope="col">Product</th>
                  <th scope="col" className="r">Qty</th>
                  <th scope="col" className="r">Unit cost</th>
                  <th scope="col" className="r">Total cost</th>
                  <th scope="col" className="r">Revenue</th>
                  <th scope="col" className="r">Profit</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => {
                  const isSale = e.event_type === 'sale';
                  const canExpand = isSale && (e.allocations?.length || 0) > 0;
                  const open = expanded.has(e.id);
                  const detailId = `sale-detail-${e.id}`;
                  return (
                    <Fragment key={e.id}>
                      <tr
                        className={clsx('ledger-row', freshIds.has(e.id) && 'is-fresh', open && 'is-open', canExpand && 'is-expandable')}
                        onClick={canExpand ? () => toggle(e.id) : undefined}
                      >
                        <td className="exp-col">
                          {canExpand ? (
                            <button
                              type="button"
                              className="expander"
                              aria-expanded={open}
                              aria-controls={detailId}
                              aria-label={`${open ? 'Hide' : 'Show'} FIFO breakdown for sale of ${e.quantity} ${e.product_id}`}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                toggle(e.id);
                              }}
                            >
                              <ChevronRight size={14} />
                            </button>
                          ) : (
                            <span className="batch-dot" aria-hidden="true" />
                          )}
                        </td>
                        <td className="time" data-label="Time">{formatTimestamp(e.event_timestamp)}</td>
                        <td data-label="Type"><TypeBadge type={e.event_type} /></td>
                        <td className="prod" data-label="Product">
                          <span className="sku">{e.product_id}</span>
                          <span className="row-name">{e.product_name}</span>
                        </td>
                        <td className={clsx('r num qty', isSale ? 'txt-sale' : 'txt-purchase')} data-label="Qty">
                          {isSale ? '−' : '+'}
                          {formatQuantity(e.quantity)}
                        </td>
                        <td className="r num muted-num" data-label={isSale ? 'Avg FIFO cost' : 'Unit cost'}>
                          {formatUnitCost(e.unit_cost)}
                        </td>
                        <td className="r num strong" data-label="Total cost">{formatMoney(e.total_cost)}</td>
                        <td className="r num" data-label="Revenue">
                          {isSale ? formatMoney(e.revenue) : <span className="muted">Batch #{e.batch_id}</span>}
                        </td>
                        <td
                          className={clsx('r num', isSale && e.gross_profit != null && (e.gross_profit >= 0 ? 'txt-purchase' : 'txt-danger'))}
                          data-label="Profit"
                        >
                          {isSale ? formatMoney(e.gross_profit) : ''}
                        </td>
                      </tr>
                      {canExpand && open && (
                        <tr className="detail-row" id={detailId}>
                          <td colSpan={9}>
                            <SaleDetail token={token} entry={e} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <footer className="ledger-foot">
            <span className="muted">
              Showing <span className="num">{formatQuantity(rows.length)}</span> {rows.length === 1 ? 'event' : 'events'}
            </span>
            {hasMore && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={loadMore} disabled={loadingMore}>
                {loadingMore && <Spinner size={13} />} Load more
              </button>
            )}
          </footer>
        </>
      )}
    </Panel>
  );
}
