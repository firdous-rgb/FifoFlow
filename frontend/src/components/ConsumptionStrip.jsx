import clsx from 'clsx';
import { ArrowRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchSaleDetail, isNotAvailable } from '../api/client.js';
import { formatMoney, formatPercent, formatQuantity, formatTime, formatUnitCost } from '../utils/format.js';

const has = (v) => v !== null && v !== undefined;

/**
 * Shows how a sale was costed: which batches (oldest first) it drained, how many units from each,
 * and what that means for COGS, revenue and gross profit.
 */
export function ConsumptionStrip({ allocations, quantity, totalCost, revenue, grossProfit, salePrice, compact = false }) {
  const totalQty = allocations.reduce((n, a) => n + Number(a.quantity_used || 0), 0) || 1;
  const margin = has(revenue) && Number(revenue) > 0 && has(grossProfit) ? (Number(grossProfit) / Number(revenue)) * 100 : null;
  return (
    <div className={clsx('strip', compact && 'strip-compact')}>
      <div className="strip-bar" aria-hidden="true">
        {allocations.map((a, i) => (
          <span
            key={a.id ?? `${a.batch_id}-${i}`}
            className={`strip-seg seg-${i % 4}`}
            style={{ flexGrow: Number(a.quantity_used || 0) / totalQty, animationDelay: `${i * 70}ms` }}
          />
        ))}
      </div>
      <ol className="strip-chain" aria-label="FIFO batch consumption, oldest batch first">
        {allocations.map((a, i) => (
          <li key={a.id ?? `${a.batch_id}-${i}`} className="strip-step">
            {i > 0 && <ArrowRight size={13} className="strip-arrow" aria-hidden="true" />}
            <span className="strip-chip">
              <span className={`strip-swatch seg-${i % 4}`} aria-hidden="true" />
              <span className="strip-batch">Batch #{a.batch_id}</span>
              <span className="num">
                {formatQuantity(a.quantity_used)} @ {formatUnitCost(a.unit_price)}
              </span>
              {a.batch_event_timestamp && !compact && (
                <span className="strip-age">rcvd {formatTime(a.batch_event_timestamp)}</span>
              )}
            </span>
          </li>
        ))}
        <li className="strip-step strip-total">
          <span className="strip-eq" aria-hidden="true">=</span>
          <span className="num strong">{formatMoney(totalCost)}</span>
          <span className="muted">COGS</span>
        </li>
      </ol>
      {!compact && (
        <dl className="strip-pnl">
          <div>
            <dt>Units</dt>
            <dd className="num">{formatQuantity(quantity)}</dd>
          </div>
          <div>
            <dt>Sell price</dt>
            <dd className="num">{has(salePrice) ? formatUnitCost(salePrice) : '—'}</dd>
          </div>
          <div>
            <dt>Revenue</dt>
            <dd className="num">{has(revenue) ? formatMoney(revenue) : '—'}</dd>
          </div>
          <div>
            <dt>FIFO cost</dt>
            <dd className="num txt-sale">{formatMoney(totalCost)}</dd>
          </div>
          <div>
            <dt>Gross profit</dt>
            <dd className={clsx('num', has(grossProfit) && (Number(grossProfit) >= 0 ? 'txt-purchase' : 'txt-danger'))}>
              {has(grossProfit) ? formatMoney(grossProfit) : '—'}
              {margin !== null && <small> · {formatPercent(margin)}</small>}
            </dd>
          </div>
        </dl>
      )}
    </div>
  );
}

/** Ledger sale row detail: renders immediately from the row, then enriches from /api/sales/:id if available. */
export function SaleDetail({ token, entry }) {
  const [detail, setDetail] = useState(null);
  useEffect(() => {
    if (!entry.sale_id) return undefined;
    const controller = new AbortController();
    fetchSaleDetail(token, entry.sale_id, { signal: controller.signal })
      .then(setDetail)
      .catch((err) => {
        if (err?.name === 'AbortError' || isNotAvailable(err)) return;
      });
    return () => controller.abort();
  }, [token, entry.sale_id]);

  const sale = detail?.sale;
  return (
    <ConsumptionStrip
      allocations={detail?.allocations?.length ? detail.allocations : entry.allocations || []}
      quantity={entry.quantity}
      totalCost={sale?.total_fifo_cost ?? entry.total_cost}
      revenue={sale?.revenue ?? entry.revenue}
      grossProfit={sale?.gross_profit ?? entry.gross_profit}
      salePrice={sale?.sale_unit_price ?? entry.sale_unit_price}
    />
  );
}
