import clsx from 'clsx';
import { ArrowDownToLine, ArrowUpFromLine, Play, Send, Zap } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { submitInventoryEvent } from '../api/client.js';
import { formatMoney, formatQuantity, formatUnitCost } from '../utils/format.js';
import { Panel, Segmented, Spinner } from './ui.jsx';

const COUNT_OPTIONS = [5, 6, 8, 10].map((n) => ({ value: n, label: String(n) }));
const pick = (o, ...keys) => {
  for (const k of keys) if (o && o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
};

function validate(form, type) {
  const errors = {};
  const pid = form.productId.trim();
  if (!pid) errors.productId = 'Product ID is required.';
  else if (pid.length > 64) errors.productId = 'Keep the product ID under 64 characters.';
  const qty = Number(form.quantity);
  if (form.quantity === '' || !Number.isInteger(qty) || qty <= 0) errors.quantity = 'Enter a whole number greater than 0.';
  if (type === 'purchase') {
    const price = Number(form.unitPrice);
    if (form.unitPrice === '' || !Number.isFinite(price) || price <= 0) errors.unitPrice = 'Unit cost must be greater than 0.';
  } else if (form.salePrice !== '') {
    const price = Number(form.salePrice);
    if (!Number.isFinite(price) || price <= 0) errors.salePrice = 'Sell price must be greater than 0 (or leave blank).';
  }
  return errors;
}

function Field({ id, label, hint, error, children, optional }) {
  return (
    <div className={clsx('field', error && 'has-error')}>
      <label htmlFor={id}>
        {label}
        {optional && <span className="optional">optional</span>}
      </label>
      {children}
      {error ? (
        <p className="field-error" id={`${id}-err`}>{error}</p>
      ) : hint ? (
        <p className="field-hint" id={`${id}-hint`}>{hint}</p>
      ) : null}
    </div>
  );
}

export default function EventControls({ token, products, health, onSimulate, simulating, onEventsApplied, onUnauthorized }) {
  const kafkaEnabled = Boolean(health?.kafka?.enabled);
  const kafkaLive = kafkaEnabled && Boolean(health?.kafka?.connected);
  const [count, setCount] = useState(8);
  const [mode, setMode] = useState(null); // null = auto (kafka when available)
  const effectiveMode = mode ?? (kafkaEnabled ? 'kafka' : 'direct');

  const [type, setType] = useState('purchase');
  const [form, setForm] = useState({ productId: '', productName: '', quantity: '10', unitPrice: '', salePrice: '' });
  const [touched, setTouched] = useState({});
  const [submitted, setSubmitted] = useState(false);
  const [sending, setSending] = useState(false);

  const errors = validate(form, type);
  const showErr = (k) => (touched[k] || submitted) && errors[k];
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const blur = (k) => () => setTouched((t) => ({ ...t, [k]: true }));

  const product = useMemo(
    () => (products || []).find((p) => p.product_id.toLowerCase() === form.productId.trim().toLowerCase()),
    [products, form.productId]
  );
  const onHand = Number(product?.current_quantity || 0);
  const oversell = type === 'sale' && product && Number(form.quantity) > onHand;

  async function handleSubmit(e) {
    e.preventDefault();
    setSubmitted(true);
    if (Object.keys(errors).length) return;
    const payload = {
      product_id: form.productId.trim(),
      event_type: type,
      quantity: Number.parseInt(form.quantity, 10),
    };
    if (type === 'purchase') {
      payload.unit_price = Number(form.unitPrice);
      if (form.productName.trim()) payload.product_name = form.productName.trim();
    } else if (form.salePrice !== '') {
      payload.unit_price = Number(form.salePrice);
    }

    setSending(true);
    try {
      const res = await submitInventoryEvent(token, payload);
      const r = res.result || {};
      const dup = res.duplicate || res.already_processed;
      if (type === 'purchase') {
        const batchId = pick(r.batch, 'id');
        toast.success(dup ? 'Duplicate ignored — purchase already recorded' : 'Purchase recorded', {
          description: `${formatQuantity(payload.quantity)} × ${payload.product_id} @ ${formatUnitCost(payload.unit_price)} = ${formatMoney(
            payload.quantity * payload.unit_price
          )}${batchId ? ` · Batch #${batchId}` : ''}`,
        });
      } else {
        const sale = r.sale || {};
        const cost = pick(sale, 'totalFifoCost', 'total_fifo_cost');
        const revenue = pick(sale, 'revenue');
        const gp = pick(sale, 'grossProfit', 'gross_profit');
        const allocs = r.allocations || [];
        const chain = allocs
          .map((a) => `#${pick(a, 'batchId', 'batch_id')}: ${formatQuantity(pick(a, 'quantityUsed', 'quantity_used'))} @ ${formatUnitCost(pick(a, 'unitPrice', 'unit_price'))}`)
          .join(' → ');
        toast.success(dup ? 'Duplicate ignored — sale already recorded' : 'Sale recorded', {
          description: [
            `${formatQuantity(payload.quantity)} × ${payload.product_id} · FIFO cost ${formatMoney(cost)}`,
            revenue !== undefined ? `Revenue ${formatMoney(revenue)} · Profit ${formatMoney(gp)}` : null,
            chain || null,
          ]
            .filter(Boolean)
            .join('\n'),
        });
      }
      setSubmitted(false);
      setTouched({});
      await onEventsApplied?.();
    } catch (err) {
      if (err.status === 401) {
        onUnauthorized();
        return;
      }
      if (err.code === 'INSUFFICIENT_STOCK') {
        const p = err.payload || {};
        toast.error('Not enough stock for this sale', {
          description: `${payload.product_id}: requested ${formatQuantity(p.requested_quantity ?? payload.quantity)}, available ${formatQuantity(
            p.available_quantity ?? onHand
          )}. Nothing was recorded.`,
        });
      } else if (err.code === 'IDEMPOTENCY_CONFLICT') {
        toast.error('Event ID already used with different data', { description: err.message });
      } else {
        toast.error(err.status === 400 ? 'Event rejected' : 'Could not record event', {
          description: err.message,
        });
      }
      onEventsApplied?.(); // rejected-events counters may have moved
    } finally {
      setSending(false);
    }
  }

  const simLabel = effectiveMode === 'kafka' ? `Publish ${count} events to Kafka` : `Ingest ${count} events`;
  const simCaption =
    effectiveMode === 'kafka'
      ? `Producer → topic “${health?.kafka?.topic || 'inventory-events'}” → consumer → FIFO engine${kafkaLive ? '' : ' (broker reconnecting)'}`
      : kafkaEnabled
        ? 'Bypasses Kafka; events go straight into the FIFO engine.'
        : 'Kafka is disabled on this server — events go straight into the FIFO engine.';

  return (
    <Panel id="console" info="Push test data. ‘Publish to Kafka’ sends 5–10 realistic purchase/sale events to the inventory-events topic, where the consumer applies FIFO. ‘Direct’ skips Kafka. Single event lets you record one purchase or sale by hand." title="Event console" icon={Zap} className="console">
      <div className="console-block">
        <div className="console-row">
          <span className="console-label" id="sim-count-label">Events</span>
          <Segmented label="Number of events to simulate" options={COUNT_OPTIONS} value={count} onChange={setCount} />
        </div>
        <div className="console-row">
          <span className="console-label">Route</span>
          <Segmented
            label="Ingestion route"
            options={[
              {
                value: 'kafka',
                label: 'Kafka',
                disabled: !kafkaEnabled,
                title: kafkaEnabled ? 'Publish through the Kafka topic' : 'Kafka consumer is disabled on this server',
              },
              { value: 'direct', label: 'Direct' },
            ]}
            value={effectiveMode}
            onChange={setMode}
          />
        </div>
        <button
          type="button"
          className="btn btn-primary btn-block"
          onClick={() => onSimulate({ count, direct: effectiveMode !== 'kafka' })}
          disabled={simulating}
        >
          {simulating ? <Spinner /> : <Play size={14} aria-hidden="true" />}
          {simulating ? 'Simulating…' : simLabel}
        </button>
        <p className="console-caption">{simCaption}</p>
      </div>

      <div className="console-divider" role="separator" />

      <form className="console-block manual" onSubmit={handleSubmit} noValidate aria-label="Record a single event">
        <div className="console-row">
          <span className="console-label">Single event</span>
          <Segmented
            label="Event type"
            options={[
              { value: 'purchase', label: 'Purchase', icon: <ArrowDownToLine size={13} aria-hidden="true" /> },
              { value: 'sale', label: 'Sale', icon: <ArrowUpFromLine size={13} aria-hidden="true" /> },
            ]}
            value={type}
            onChange={(v) => {
              setType(v);
              setSubmitted(false);
            }}
          />
        </div>

        <div className="form-grid">
          <Field
            id="ev-product"
            label="Product ID"
            error={showErr('productId')}
            hint={
              product
                ? `${product.product_name || 'Existing product'} · ${formatQuantity(onHand)} on hand${
                    onHand ? ` · avg ${formatUnitCost(product.average_cost_per_unit)}` : ''
                  }`
                : type === 'purchase' && form.productId.trim()
                  ? 'New product — will be created'
                  : 'e.g. PRD001'
            }
          >
            <input
              id="ev-product"
              list="product-ids"
              className="mono-input"
              autoComplete="off"
              spellCheck={false}
              value={form.productId}
              onChange={set('productId')}
              onBlur={blur('productId')}
              aria-invalid={Boolean(showErr('productId'))}
              aria-describedby={showErr('productId') ? 'ev-product-err' : 'ev-product-hint'}
              placeholder="PRD001"
            />
            <datalist id="product-ids">
              {(products || []).map((p) => (
                <option key={p.product_id} value={p.product_id}>{p.product_name}</option>
              ))}
            </datalist>
          </Field>

          {type === 'purchase' && (
            <Field id="ev-name" label="Product name" optional>
              <input id="ev-name" value={form.productName} onChange={set('productName')} placeholder={product?.product_name || 'Wireless Barcode Scanner'} />
            </Field>
          )}

          <Field
            id="ev-qty"
            label="Quantity"
            error={showErr('quantity')}
            hint={oversell ? `Exceeds ${formatQuantity(onHand)} on hand — the API will reject it` : undefined}
          >
            <input
              id="ev-qty"
              inputMode="numeric"
              className={clsx('num-input', oversell && 'is-warn')}
              value={form.quantity}
              onChange={set('quantity')}
              onBlur={blur('quantity')}
              aria-invalid={Boolean(showErr('quantity'))}
              aria-describedby={showErr('quantity') ? 'ev-qty-err' : oversell ? 'ev-qty-hint' : undefined}
            />
          </Field>

          {type === 'purchase' ? (
            <Field id="ev-cost" label="Unit cost" error={showErr('unitPrice')}>
              <div className="affix">
                <span aria-hidden="true">$</span>
                <input
                  id="ev-cost"
                  inputMode="decimal"
                  className="num-input"
                  value={form.unitPrice}
                  onChange={set('unitPrice')}
                  onBlur={blur('unitPrice')}
                  placeholder="0.00"
                  aria-invalid={Boolean(showErr('unitPrice'))}
                  aria-describedby={showErr('unitPrice') ? 'ev-cost-err' : undefined}
                />
              </div>
            </Field>
          ) : (
            <Field
              id="ev-sell"
              label="Sell price / unit"
              optional
              error={showErr('salePrice')}
              hint={!showErr('salePrice') && product && onHand ? `Cost basis ≈ ${formatUnitCost(product.average_cost_per_unit)}` : undefined}
            >
              <div className="affix">
                <span aria-hidden="true">$</span>
                <input
                  id="ev-sell"
                  inputMode="decimal"
                  className="num-input"
                  value={form.salePrice}
                  onChange={set('salePrice')}
                  onBlur={blur('salePrice')}
                  placeholder="0.00"
                  aria-invalid={Boolean(showErr('salePrice'))}
                  aria-describedby={showErr('salePrice') ? 'ev-sell-err' : product && onHand ? 'ev-sell-hint' : undefined}
                />
              </div>
            </Field>
          )}
        </div>

        <button type="submit" className={clsx('btn btn-block', type === 'sale' ? 'btn-sale' : 'btn-purchase')} disabled={sending}>
          {sending ? <Spinner /> : <Send size={14} aria-hidden="true" />}
          {type === 'sale' ? 'Record sale' : 'Record purchase'}
        </button>
        <p className="console-caption">Each submit carries a unique Idempotency-Key, so retries never double-book.</p>
      </form>
    </Panel>
  );
}
