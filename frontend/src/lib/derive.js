/**
 * Client-side fallbacks used when the backend does not yet expose the
 * metrics / batches endpoints. Everything here is derived from /api/stock and /api/ledger,
 * so numbers stay consistent with the server's FIFO engine.
 */

const r4 = (n) => Math.round(n * 1e4) / 1e4;

/** Ledger rows newest-first (as returned by default) -> running-total points oldest-first. */
export function deriveTimeseries(ledgerDesc, stockSummary) {
  const rows = [...ledgerDesc].reverse();
  // Anchor running inventory to the current server valuation, walking backwards.
  let endValue = Number(stockSummary?.total_inventory_cost) || 0;
  let endUnits = Number(stockSummary?.total_units) || 0;
  let netValue = 0;
  let netUnits = 0;
  for (const e of rows) {
    const sign = e.event_type === 'purchase' ? 1 : -1;
    netValue += sign * Number(e.total_cost || 0);
    netUnits += sign * Number(e.quantity || 0);
  }
  let value = endValue - netValue;
  let units = endUnits - netUnits;
  let cogs = 0;
  let revenue = 0;
  let hasRevenue = false;
  return rows.map((e) => {
    const sign = e.event_type === 'purchase' ? 1 : -1;
    value += sign * Number(e.total_cost || 0);
    units += sign * Number(e.quantity || 0);
    if (e.event_type === 'sale') {
      cogs += Number(e.total_cost || 0);
      if (e.revenue !== null && e.revenue !== undefined) {
        revenue += Number(e.revenue);
        hasRevenue = true;
      }
    }
    return {
      ledger_id: e.id,
      event_timestamp: e.event_timestamp,
      event_type: e.event_type,
      product_id: e.product_id,
      inventory_value: r4(value),
      units_on_hand: units,
      cumulative_cogs: r4(cogs),
      cumulative_revenue: hasRevenue ? r4(revenue) : null,
    };
  });
}

export function deriveSummary(stock, ledgerDesc) {
  let purchases = 0;
  let sales = 0;
  let unitsPurchased = 0;
  let unitsSold = 0;
  let purchaseValue = 0;
  let cogs = 0;
  let revenue = 0;
  let revenueCogs = 0;
  let hasRevenue = false;
  for (const e of ledgerDesc) {
    if (e.event_type === 'purchase') {
      purchases += 1;
      unitsPurchased += Number(e.quantity || 0);
      purchaseValue += Number(e.total_cost || 0);
    } else {
      sales += 1;
      unitsSold += Number(e.quantity || 0);
      cogs += Number(e.total_cost || 0);
      if (e.revenue !== null && e.revenue !== undefined) {
        revenue += Number(e.revenue);
        revenueCogs += Number(e.total_cost || 0);
        hasRevenue = true;
      }
    }
  }
  const gp = hasRevenue ? revenue - revenueCogs : null;
  return {
    derived: true,
    products: stock?.summary?.total_products ?? 0,
    purchases_count: purchases,
    sales_count: sales,
    units_purchased: unitsPurchased,
    units_sold: unitsSold,
    units_on_hand: stock?.summary?.total_units ?? 0,
    purchase_value: r4(purchaseValue),
    cogs: r4(cogs),
    revenue: hasRevenue ? r4(revenue) : null,
    gross_profit: gp === null ? null : r4(gp),
    gross_margin_pct: hasRevenue && revenue > 0 ? r4((gp / revenue) * 100) : null,
    inventory_value: stock?.summary?.total_inventory_cost ?? 0,
    rejected_events_count: null,
    last_event_at: ledgerDesc[0]?.event_timestamp ?? null,
  };
}

/** Reconstructs FIFO batches (oldest first) for one product from its ledger history. */
export function deriveBatches(productLedgerDesc) {
  const used = new Map();
  for (const e of productLedgerDesc) {
    if (e.event_type !== 'sale') continue;
    for (const a of e.allocations || []) {
      used.set(a.batch_id, (used.get(a.batch_id) || 0) + Number(a.quantity_used || 0));
    }
  }
  return productLedgerDesc
    .filter((e) => e.event_type === 'purchase' && e.batch_id !== null && e.batch_id !== undefined)
    .map((e) => {
      const initial = Number(e.quantity || 0);
      const remaining = Math.max(0, initial - (used.get(e.batch_id) || 0));
      return {
        id: e.batch_id,
        event_id: e.event_id,
        initial_quantity: initial,
        remaining_quantity: remaining,
        unit_price: Number(e.unit_cost || 0),
        event_timestamp: e.event_timestamp,
        status: remaining > 0 ? 'active' : 'depleted',
      };
    })
    .sort((a, b) => {
      const t = new Date(a.event_timestamp) - new Date(b.event_timestamp);
      return t !== 0 ? t : a.id - b.id;
    });
}
