import { useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { CHART_PALETTE } from '../hooks/useTheme.js';
import { formatMoney, formatMoneyCompact, formatQuantity, formatTimestamp, formatTime } from '../utils/format.js';


function TooltipCard({ active, payload, rows }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="chart-tip">
      <div className="chart-tip-head">
        <span className={`dot dot-${p.event_type}`} />
        {p.event_type === 'sale' ? 'Sale' : 'Purchase'} · <span className="mono">{p.product_id}</span>
      </div>
      <div className="chart-tip-time">{formatTimestamp(p.event_timestamp)}</div>
      {rows(p).map(([label, val, color]) => (
        <div className="chart-tip-row" key={label}>
          <span>
            {color && <i style={{ background: color }} />}
            {label}
          </span>
          <b className="num">{val}</b>
        </div>
      ))}
    </div>
  );
}

const axisProps = (pal) => ({
  stroke: pal.axis,
  tick: { fill: pal.axis, fontSize: 11 },
  tickLine: false,
  axisLine: false,
});


/** Draw charts in once on first mount; live refreshes then update without replaying. */
function useIntroAnimation(ms = 1600) {
  const [on, setOn] = useState(
    () => !(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  );
  useEffect(() => {
    const t = setTimeout(() => setOn(false), ms);
    return () => clearTimeout(t);
  }, [ms]);
  return on;
}

function useSeriesData(series) {
  return useMemo(
    () =>
      series.map((p, i) => ({
        ...p,
        i,
        t: formatTime(p.event_timestamp),
        inventory_value: Number(p.inventory_value),
        cumulative_cogs: Number(p.cumulative_cogs),
        cumulative_revenue: p.cumulative_revenue === null || p.cumulative_revenue === undefined ? null : Number(p.cumulative_revenue),
      })),
    [series]
  );
}

export function InventoryValueChart({ series, theme }) {
  const intro = useIntroAnimation();
  const pal = CHART_PALETTE[theme];
  const data = useSeriesData(series);
  return (
    <div className="chart-box" role="img" aria-label="Area chart of inventory value after each ledger event">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="invStroke" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#06b6d4" />
              <stop offset="50%" stopColor={pal.accent} />
              <stop offset="100%" stopColor="#8b5cf6" />
            </linearGradient>
            <linearGradient id="invFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#7c3aed" stopOpacity={0.3} />
              <stop offset="55%" stopColor={pal.accent} stopOpacity={0.1} />
              <stop offset="100%" stopColor={pal.accent} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={pal.grid} vertical={false} />
          <XAxis dataKey="t" {...axisProps(pal)} minTickGap={48} interval="preserveStartEnd" />
          <YAxis {...axisProps(pal)} width={56} tickFormatter={formatMoneyCompact} />
          <Tooltip
            cursor={{ stroke: pal.cursor, strokeDasharray: '3 3' }}
            content={
              <TooltipCard
                rows={(p) => [
                  ['Inventory value', formatMoney(p.inventory_value), pal.accent],
                  ['Units on hand', formatQuantity(p.units_on_hand)],
                ]}
              />
            }
          />
          <Area
            type="monotone"
            dataKey="inventory_value"
            stroke="url(#invStroke)"
            strokeWidth={2.25}
            fill="url(#invFill)"
            isAnimationActive={intro}
            animationDuration={1100} animationEasing="ease-out"
            activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--surface)' }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function CogsRevenueChart({ series, theme }) {
  const intro = useIntroAnimation();
  const pal = CHART_PALETTE[theme];
  const data = useSeriesData(series);
  const hasRevenue = data.some((d) => d.cumulative_revenue !== null);
  return (
    <div className="chart-box" role="img" aria-label="Line chart of cumulative cost of goods sold versus revenue">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={pal.grid} vertical={false} />
          <XAxis dataKey="t" {...axisProps(pal)} minTickGap={48} interval="preserveStartEnd" />
          <YAxis {...axisProps(pal)} width={56} tickFormatter={formatMoneyCompact} />
          <Tooltip
            cursor={{ stroke: pal.cursor, strokeDasharray: '3 3' }}
            content={
              <TooltipCard
                rows={(p) => {
                  const r = [];
                  if (p.cumulative_revenue !== null) r.push(['Revenue', formatMoney(p.cumulative_revenue), pal.revenue]);
                  r.push(['COGS', formatMoney(p.cumulative_cogs), pal.sale]);
                  if (p.cumulative_revenue !== null)
                    r.push(['Gross profit', formatMoney(p.cumulative_revenue - p.cumulative_cogs)]);
                  return r;
                }}
              />
            }
          />
          {hasRevenue && (
            <Line
              type="monotone"
              dataKey="cumulative_revenue"
              stroke={pal.revenue}
              strokeWidth={2}
              dot={false}
              connectNulls
              isAnimationActive={intro}
              animationDuration={1100} animationEasing="ease-out"
            />
          )}
          <Line
            type="monotone"
            dataKey="cumulative_cogs"
            stroke={pal.sale}
            strokeWidth={2}
            dot={false}
            isAnimationActive={intro}
            animationDuration={1100} animationEasing="ease-out"
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

export function TopProductsChart({ products, theme, onSelect }) {
  const intro = useIntroAnimation();
  const pal = CHART_PALETTE[theme];
  const data = useMemo(
    () =>
      [...(products || [])]
        .filter((p) => Number(p.total_inventory_cost) > 0)
        .sort((a, b) => Number(b.total_inventory_cost) - Number(a.total_inventory_cost))
        .slice(0, 6)
        .map((p) => ({ ...p, value: Number(p.total_inventory_cost) })),
    [products]
  );
  const height = Math.max(120, data.length * 34 + 8);
  return (
    <div className="chart-box chart-box-auto" style={{ height }} role="img" aria-label="Bar chart of top products by inventory value">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 0, right: 64, bottom: 0, left: 0 }} barCategoryGap={8}>
          <XAxis type="number" hide domain={[0, 'dataMax']} />
          <YAxis
            type="category"
            dataKey="product_id"
            {...axisProps(pal)}
            width={64}
            tick={{ fill: pal.axis, fontSize: 11, fontFamily: 'var(--font-mono)' }}
          />
          <Tooltip
            cursor={{ fill: pal.accentSoft }}
            content={({ active, payload }) =>
              active && payload?.length ? (
                <div className="chart-tip">
                  <div className="chart-tip-head">
                    <span className="mono">{payload[0].payload.product_id}</span>
                  </div>
                  <div className="chart-tip-time">{payload[0].payload.product_name}</div>
                  <div className="chart-tip-row">
                    <span>Value</span>
                    <b className="num">{formatMoney(payload[0].payload.value)}</b>
                  </div>
                  <div className="chart-tip-row">
                    <span>Units</span>
                    <b className="num">{formatQuantity(payload[0].payload.current_quantity)}</b>
                  </div>
                </div>
              ) : null
            }
          />
          <Bar
            dataKey="value"
            radius={[3, 3, 3, 3]}
            isAnimationActive={intro}
            animationDuration={1100} animationEasing="ease-out"
            onClick={(d) => onSelect?.(d?.product_id ?? d?.payload?.product_id)}
            style={{ cursor: onSelect ? 'pointer' : undefined }}
          >
            {data.map((d, i) => (
              <Cell key={d.product_id} fill={i === 0 ? pal.bar : pal.barMuted} />
            ))}
            <LabelList
              dataKey="value"
              position="right"
              formatter={formatMoneyCompact}
              style={{ fill: pal.axis, fontSize: 11, fontVariantNumeric: 'tabular-nums' }}
            />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
