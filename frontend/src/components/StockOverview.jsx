import { formatCurrency, formatQuantity } from '../utils/format.js';

export default function StockOverview({
  products = [],
  summary = { total_products: 0, total_units: 0, total_inventory_cost: 0 },
  selectedProductId = '',
  onSelectProduct,
  loading = false,
}) {
  const portfolioAvgCost =
    summary.total_units > 0 ? summary.total_inventory_cost / summary.total_units : 0;

  return (
    <section className="section-stack" aria-label="Product Stock Overview">
      <div className="kpi-grid">
        <article className="kpi-card">
          <span className="kpi-label">Tracked Products</span>
          <strong className="kpi-value tabular">{formatQuantity(summary.total_products)}</strong>
          <span className="kpi-sub">Active SKUs in catalog</span>
        </article>

        <article className="kpi-card">
          <span className="kpi-label">Total Units in Stock</span>
          <strong className="kpi-value tabular">{formatQuantity(summary.total_units)}</strong>
          <span className="kpi-sub">Across remaining FIFO batches</span>
        </article>

        <article className="kpi-card kpi-card-accent">
          <span className="kpi-label">Total Inventory Cost</span>
          <strong className="kpi-value tabular">
            {formatCurrency(summary.total_inventory_cost)}
          </strong>
          <span className="kpi-sub">Remaining batch valuation</span>
        </article>

        <article className="kpi-card">
          <span className="kpi-label">Portfolio Avg Cost / Unit</span>
          <strong className="kpi-value tabular">{formatCurrency(portfolioAvgCost)}</strong>
          <span className="kpi-sub">Weighted across on-hand stock</span>
        </article>
      </div>

      <div className="panel">
        <div className="panel-header">
          <div>
            <h2>Product Stock Overview</h2>
            <p className="panel-subtitle">
              Real-time valuation derived from unconsumed FIFO batches. Click a row to filter the
              ledger.
            </p>
          </div>
          {selectedProductId && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => onSelectProduct('')}
            >
              Clear Filter ({selectedProductId})
            </button>
          )}
        </div>

        {loading && products.length === 0 ? (
          <div className="empty-state">Loading product inventory…</div>
        ) : products.length === 0 ? (
          <div className="empty-state">
            No products in inventory yet. Click <strong>Simulate Kafka Events</strong> above or
            record a purchase event to populate stock.
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Product ID</th>
                  <th>Product Name</th>
                  <th className="num">Active Batches</th>
                  <th className="num">Current Quantity</th>
                  <th className="num">Total Inventory Cost</th>
                  <th className="num">Average Cost / Unit</th>
                </tr>
              </thead>
              <tbody>
                {products.map((item) => {
                  const isSelected = selectedProductId === item.product_id;
                  return (
                    <tr
                      key={item.product_id}
                      className={`clickable-row ${isSelected ? 'row-selected' : ''}`}
                      onClick={() =>
                        onSelectProduct(isSelected ? '' : item.product_id)
                      }
                      title="Click to filter transaction ledger by this product"
                    >
                      <td>
                        <code className="sku-code">{item.product_id}</code>
                      </td>
                      <td>{item.product_name || 'Unnamed Product'}</td>
                      <td className="num tabular">{formatQuantity(item.active_batch_count)}</td>
                      <td className="num tabular">
                        <span
                          className={`qty-pill ${
                            item.current_quantity === 0 ? 'qty-zero' : 'qty-ok'
                          }`}
                        >
                          {formatQuantity(item.current_quantity)}
                        </span>
                      </td>
                      <td className="num tabular strong">
                        {formatCurrency(item.total_inventory_cost)}
                      </td>
                      <td className="num tabular">
                        {formatCurrency(item.average_cost_per_unit)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

