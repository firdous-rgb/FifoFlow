import clsx from 'clsx';
import { Ban, Boxes, Coins, Layers, Receipt, TrendingUp } from 'lucide-react';
import { useMemo } from 'react';
import {
  formatMoney,
  formatPercent,
  formatQuantity,
  formatUnitCost,
} from '../utils/format.js';
import Sparkline from './Sparkline.jsx';
import AnimatedNumber from './AnimatedNumber.jsx';
import InfoTip from './InfoTip.jsx';
import { Skeleton } from './ui.jsx';

function Kpi({ label, icon: Icon, value, sub, spark, tone = 'accent', emphasis, onClick, ariaLabel, info }) {
  return (
    <article
      className={clsx('kpi', `kpi-tone-${tone}`, emphasis && 'kpi-emphasis')}
      aria-label={ariaLabel}
      onMouseMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        e.currentTarget.style.setProperty('--mx', `${e.clientX - r.left}px`);
        e.currentTarget.style.setProperty('--my', `${e.clientY - r.top}px`);
      }}
    >
      <div className="kpi-top">
        <span className="kpi-label">
          <span className="kpi-icon">
            <Icon size={13} aria-hidden="true" />
          </span>
          {label}
        </span>
        {info && <InfoTip text={info} label={`About ${label}`} align="end" />}
      </div>
      <div className="kpi-value num">{value}</div>
      <div className="kpi-sub">
        {onClick ? (
          <button type="button" className="kpi-link" onClick={onClick}>
            {sub}
          </button>
        ) : (
          sub
        )}
      </div>
      <div className={clsx('kpi-spark', `tone-${tone}`)}>{spark}</div>
    </article>
  );
}

export default function KpiGrid({ summary, series, loading, onShowRejected }) {
  const s = useMemo(() => {
    const pick = (k) => series.map((p) => (p[k] === null || p[k] === undefined ? NaN : Number(p[k])));
    return {
      value: pick('inventory_value'),
      units: pick('units_on_hand'),
      cogs: pick('cumulative_cogs'),
      revenue: pick('cumulative_revenue'),
      avg: series.map((p) => (Number(p.units_on_hand) > 0 ? Number(p.inventory_value) / Number(p.units_on_hand) : NaN)),
    };
  }, [series]);

  if (loading || !summary) {
    return (
      <div className="kpi-grid" aria-busy="true">
        {Array.from({ length: 6 }, (_, i) => (
          <div className="kpi" key={i}>
            <Skeleton width="45%" height={10} />
            <Skeleton width="70%" height={24} style={{ marginTop: 12 }} />
            <Skeleton width="55%" height={10} style={{ marginTop: 10 }} />
            <Skeleton width="100%" height={28} style={{ marginTop: 12 }} />
          </div>
        ))}
      </div>
    );
  }

  const units = Number(summary.units_on_hand) || 0;
  const value = Number(summary.inventory_value) || 0;
  const avg = units > 0 ? value / units : null;
  const hasRevenue = summary.revenue !== null && summary.revenue !== undefined;
  const rejected = summary.rejected_events_count;
  const margin = summary.gross_margin_pct;

  return (
    <div className="kpi-grid">
      <Kpi
        emphasis
        label="Inventory value"
        info="Total cost of all stock still on hand, valued at what each remaining FIFO batch was bought for (remaining qty × batch unit price, summed). The line shows how it changed after each event."
        icon={Layers}
        value={<AnimatedNumber value={value} format={formatMoney} />}
        sub={`${formatQuantity(summary.products)} products at FIFO cost`}
        spark={<Sparkline values={s.value} />}
      />
      <Kpi
        label="Units on hand"
        info="Units currently in stock across all products = units purchased − units sold. Green is total units bought in, amber is total units sold out."
        icon={Boxes}
        value={<AnimatedNumber value={units} format={(v) => formatQuantity(Math.round(v))} />}
        sub={
          <>
            <span className="txt-purchase">+{formatQuantity(summary.units_purchased)}</span> in ·{' '}
            <span className="txt-sale">−{formatQuantity(summary.units_sold)}</span> out
          </>
        }
        spark={<Sparkline values={s.units} color="var(--purchase)" />}
        tone="purchase"
      />
      <Kpi
        label="Cost of goods sold"
        info="COGS: the total purchase cost of everything sold so far. Each sale is costed by consuming the oldest batches first (FIFO), so the cost is exact per batch."
        icon={Receipt}
        value={<AnimatedNumber value={summary.cogs} format={formatMoney} />}
        sub={`${formatQuantity(summary.sales_count)} FIFO sales`}
        spark={<Sparkline values={s.cogs} color="var(--sale)" />}
        tone="sale"
      />
      <Kpi
        label="Revenue"
        tone="revenue"
        info="Total selling value of sales that came with a selling price. Gross profit = revenue − FIFO COGS; margin = profit ÷ revenue."
        icon={TrendingUp}
        value={hasRevenue ? <AnimatedNumber value={summary.revenue} format={formatMoney} /> : '—'}
        sub={
          hasRevenue ? (
            <>
              <span className={clsx(Number(summary.gross_profit) >= 0 ? 'txt-purchase' : 'txt-danger')}>
                {formatPercent(margin)}
              </span>{' '}
              margin · {formatMoney(summary.gross_profit)} profit
            </>
          ) : (
            'Awaiting priced sales'
          )
        }
        spark={<Sparkline values={s.revenue} color="var(--revenue)" />}
      />
      <Kpi
        label="Avg cost / unit"
        info="Weighted average cost of the stock left = inventory value ÷ units on hand. It changes as old, cheaper or pricier batches are used up."
        icon={Coins}
        value={avg === null ? '—' : <AnimatedNumber value={avg} format={formatUnitCost} />}
        sub="Weighted over remaining batches"
        spark={<Sparkline values={s.avg} color="var(--info)" />}
        tone="info"
      />
      <Kpi
        label="Rejected events"
        info="Events the system refused (bad data, unknown fields, or a sale larger than available stock). They are kept for audit instead of being silently dropped. Click the line below to view them when there are any."
        icon={Ban}
        value={rejected === null || rejected === undefined ? '—' : formatQuantity(rejected)}
        sub={
          rejected === null || rejected === undefined
            ? 'Not reported by this API version'
            : rejected > 0
              ? 'Validation & stock failures · view'
              : 'All events accepted'
        }
        spark={
          <div className="kpi-bar" aria-hidden="true">
            <span
              style={{
                width: `${Math.min(100, ((Number(rejected) || 0) / Math.max(1, (summary.purchases_count || 0) + (summary.sales_count || 0) + (Number(rejected) || 0))) * 100)}%`,
              }}
            />
          </div>
        }
        tone={rejected > 0 ? 'danger' : 'muted'}
        onClick={rejected > 0 ? onShowRejected : undefined}
        ariaLabel={rejected > 0 ? `${rejected} rejected events, view list` : undefined}
      />
    </div>
  );
}
