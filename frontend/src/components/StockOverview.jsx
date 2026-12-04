import { ChevronRight, Play, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { formatMoney, formatQuantity, formatUnitCost } from '../utils/format.js';
import { BoxesIllustration, EmptyState, ErrorState, Panel, SkeletonRows } from './ui.jsx';

export default function StockOverview({ products, loading, error, onRetry, onOpenProduct, onSimulate }) {
  const [query, setQuery] = useState('');
  const list = products || [];
  const totalValue = list.reduce((n, p) => n + Number(p.total_inventory_cost || 0), 0) || 1;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = q
      ? list.filter((p) => p.product_id.toLowerCase().includes(q) || (p.product_name || '').toLowerCase().includes(q))
      : list;
    return [...rows].sort((a, b) => Number(b.total_inventory_cost) - Number(a.total_inventory_cost));
  }, [list, query]);

  return (
    <Panel
      id="products" info="Per product: Batches = purchase lots that still have stock; On hand = units left; Avg cost = inventory value ÷ units; Value = remaining qty × each batch’s purchase price. The bar shows the product’s share of total inventory value. Click a row to see its batch queue."
      title="Products"
      subtitle="Valued from unconsumed FIFO batches. Select a product to inspect its batch queue."
      actions={
        list.length > 0 && (
          <label className="search">
            <Search size={14} aria-hidden="true" />
            <span className="sr-only">Search products</span>
            <input
              type="search"
              placeholder="Search SKU or name"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        )
      }
      bodyClassName="flush"
    >
      {error && !list.length ? (
        <ErrorState message={error} onRetry={onRetry} />
      ) : loading && !list.length ? (
        <SkeletonRows rows={4} cols={5} />
      ) : !list.length ? (
        <EmptyState
          illustration={<BoxesIllustration />}
          title="No inventory yet"
          action={
            <button type="button" className="btn btn-primary" onClick={onSimulate}>
              <Play size={14} aria-hidden="true" /> Run simulation
            </button>
          }
        >
          Generate a realistic burst of purchases and sales, or record a purchase from the event console.
        </EmptyState>
      ) : (
        <div className="table-scroll">
          <table className="table table-products">
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col" className="r">Batches</th>
                <th scope="col" className="r">On hand</th>
                <th scope="col" className="r">Avg cost</th>
                <th scope="col" className="r">Value</th>
                <th scope="col" className="share-col">
                  <span className="sr-only">Share of inventory value</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((p) => {
                const share = (Number(p.total_inventory_cost) / totalValue) * 100;
                return (
                  <tr key={p.product_id} className="row-link-host">
                    <td data-label="Product">
                      <button
                        type="button"
                        className="row-link"
                        onClick={() => onOpenProduct(p.product_id)}
                        aria-label={`Open FIFO batches for ${p.product_id} ${p.product_name || ''}`}
                      >
                        <span className="sku">{p.product_id}</span>
                        <span className="row-name">{p.product_name || 'Unnamed product'}</span>
                      </button>
                    </td>
                    <td data-label="Batches" className="r num">{formatQuantity(p.active_batch_count)}</td>
                    <td data-label="On hand" className="r num">
                      {Number(p.current_quantity) === 0 ? (
                        <span className="tag tag-warn">Out</span>
                      ) : (
                        formatQuantity(p.current_quantity)
                      )}
                    </td>
                    <td data-label="Avg cost" className="r num muted-num">
                      {Number(p.current_quantity) ? formatUnitCost(p.average_cost_per_unit) : '—'}
                    </td>
                    <td data-label="Value" className="r num strong">{formatMoney(p.total_inventory_cost)}</td>
                    <td className="share-col" aria-hidden="true">
                      <span className="share">
                        <span className="share-bar">
                          <span style={{ width: `${share}%` }} />
                        </span>
                        <ChevronRight size={14} className="row-chevron" />
                      </span>
                    </td>
                  </tr>
                );
              })}
              {!filtered.length && (
                <tr>
                  <td colSpan={6} className="muted center">No products match “{query}”.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
