import { Fragment, useState } from 'react';
import { formatCurrency, formatQuantity, formatTimestamp } from '../utils/format.js';

export default function TransactionLedger({
  events = [],
  productOptions = [],
  productFilter = '',
  eventTypeFilter = 'all',
  limit = 50,
  onProductFilterChange,
  onEventTypeFilterChange,
  onLimitChange,
  onRefresh,
  loading = false,
}) {
  const [expandedIds, setExpandedIds] = useState(() => new Set());

  function toggleExpand(id) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  return (
    <section className="panel" aria-label="Transaction Ledger">
      <div className="panel-header panel-header-wrap">
        <div>
          <h2>Transaction Ledger</h2>
          <p className="panel-subtitle">
            Chronological purchases &amp; FIFO sales with batch-level cost allocations.
          </p>
        </div>

        <div className="filter-bar">
          <div className="segmented" role="group" aria-label="Filter by event type">
            {[
              { id: 'all', label: 'All' },
              { id: 'purchase', label: 'Purchases' },
              { id: 'sale', label: 'Sales' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`seg-btn ${eventTypeFilter === tab.id ? 'active' : ''}`}
                onClick={() => onEventTypeFilterChange(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter by Product ID"
            className="select-input"
            value={productFilter}
            onChange={(e) => onProductFilterChange(e.target.value)}
          >
            <option value="">All Products</option>
            {productOptions.map((pid) => (
              <option key={pid} value={pid}>
                {pid}
              </option>
            ))}
          </select>

          <select
            aria-label="Ledger row limit"
            className="select-input"
            value={limit}
            onChange={(e) => onLimitChange(Number(e.target.value))}
          >
            <option value={25}>Last 25</option>
            <option value={50}>Last 50</option>
            <option value={100}>Last 100</option>
          </select>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onRefresh}
            disabled={loading}
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {loading && events.length === 0 ? (
        <div className="empty-state">Loading transaction ledger…</div>
      ) : events.length === 0 ? (
        <div className="empty-state">
          No ledger transactions match the current filters.
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Type</th>
                <th>Product</th>
                <th className="num">Quantity</th>
                <th className="num">Unit / Avg FIFO Cost</th>
                <th className="num">Total Cost</th>
                <th>Batch / FIFO Breakdown</th>
              </tr>
            </thead>
            <tbody>
              {events.map((entry) => {
                const isSale = entry.event_type === 'sale';
                const allocations = entry.allocations || [];
                const hasAllocations = isSale && allocations.length > 0;
                const isExpanded = expandedIds.has(entry.id);

                return (
                  <Fragment key={entry.id}>
                    <tr>
                      <td className="timestamp-cell">{formatTimestamp(entry.event_timestamp)}</td>
                      <td>
                        <span
                          className={`type-badge ${
                            isSale ? 'type-sale' : 'type-purchase'
                          }`}
                        >
                          {isSale ? 'SALE (FIFO)' : 'PURCHASE'}
                        </span>
                      </td>
                      <td>
                        <div className="product-cell">
                          <code className="sku-code">{entry.product_id}</code>
                          {entry.product_name && (
                            <span className="product-name-sub">{entry.product_name}</span>
                          )}
                        </div>
                      </td>
                      <td className="num tabular">{formatQuantity(entry.quantity)}</td>
                      <td className="num tabular">{formatCurrency(entry.unit_cost)}</td>
                      <td className="num tabular strong">{formatCurrency(entry.total_cost)}</td>
                      <td>
                        {!isSale ? (
                          <span className="batch-tag">Batch #{entry.batch_id}</span>
                        ) : hasAllocations ? (
                          <button
                            type="button"
                            className="btn-link"
                            onClick={() => toggleExpand(entry.id)}
                          >
                            {isExpanded ? 'Hide' : 'View'} {allocations.length}{' '}
                            {allocations.length === 1 ? 'batch' : 'batches'}
                          </button>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>

                    {hasAllocations && isExpanded && (
                      <tr className="allocation-row">
                        <td colSpan={7}>
                          <div className="allocation-box">
                            <span className="allocation-title">
                              FIFO Batch Consumption for Sale #{entry.sale_id}:
                            </span>
                            <div className="allocation-chips">
                              {allocations.map((alloc) => (
                                <span key={alloc.id} className="allocation-chip tabular">
                                  Batch #{alloc.batch_id}: {formatQuantity(alloc.quantity_used)}{' '}
                                  units &times; {formatCurrency(alloc.unit_price)} ={' '}
                                  <strong>{formatCurrency(alloc.line_cost)}</strong>
                                </span>
                              ))}
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

