import { useState } from 'react';
import { submitInventoryEvent, triggerSimulation } from '../api/client.js';

export default function EventControls({ token, onEventsApplied, onUnauthorized }) {
  const [simCount, setSimCount] = useState(8);
  const [simulating, setSimulating] = useState(false);
  const [simNotice, setSimNotice] = useState(null);

  const [showManualForm, setShowManualForm] = useState(false);
  const [eventType, setEventType] = useState('purchase');
  const [productId, setProductId] = useState('PRD001');
  const [productName, setProductName] = useState('');
  const [quantity, setQuantity] = useState('10');
  const [unitPrice, setUnitPrice] = useState('25.00');
  const [submittingEvent, setSubmittingEvent] = useState(false);
  const [manualNotice, setManualNotice] = useState(null);

  async function handleSimulate() {
    setSimulating(true);
    setSimNotice(null);

    try {
      const res = await triggerSimulation(token, { count: simCount });
      const modeLabel =
        res.mode === 'kafka'
          ? `Published to Kafka topic "${res.topic}"`
          : res.mode === 'direct_fallback'
          ? 'Kafka unavailable — ingested directly into FIFO engine'
          : 'Ingested directly into FIFO engine';

      setSimNotice({
        type: res.warning ? 'warn' : 'success',
        title: `${res.count} events ${res.mode === 'kafka' ? 'queued' : 'processed'} (${modeLabel})`,
        events: res.events || [],
        warning: res.warning || '',
      });

      await onEventsApplied({ waitForKafka: res.mode === 'kafka' });
    } catch (err) {
      if (err.status === 401) {
        onUnauthorized();
        return;
      }
      setSimNotice({
        type: 'error',
        title: err.message || 'Simulation failed',
        events: [],
      });
    } finally {
      setSimulating(false);
    }
  }

  async function handleManualSubmit(e) {
    e.preventDefault();
    setSubmittingEvent(true);
    setManualNotice(null);

    const payload = {
      product_id: productId.trim(),
      event_type: eventType,
      quantity: Number.parseInt(quantity, 10),
    };

    if (eventType === 'purchase') {
      payload.unit_price = Number(unitPrice);
      if (productName.trim()) {
        payload.product_name = productName.trim();
      }
    }

    try {
      const res = await submitInventoryEvent(token, payload);
      setManualNotice({
        type: 'success',
        message:
          eventType === 'purchase'
            ? `Recorded purchase of ${payload.quantity} × ${payload.product_id} @ $${payload.unit_price}.`
            : `Recorded FIFO sale of ${payload.quantity} × ${payload.product_id} (Total FIFO cost: $${res.result?.sale?.totalFifoCost ?? 0}).`,
      });
      await onEventsApplied({ waitForKafka: false });
    } catch (err) {
      if (err.status === 401) {
        onUnauthorized();
        return;
      }
      const stockDetail =
        err.code === 'INSUFFICIENT_STOCK' && err.payload
          ? ` (Available: ${err.payload.available_quantity}, Requested: ${err.payload.requested_quantity})`
          : '';
      setManualNotice({
        type: 'error',
        message: `${err.message || 'Failed to record event.'}${stockDetail}`,
      });
    } finally {
      setSubmittingEvent(false);
    }
  }

  return (
    <section className="panel controls-panel" aria-label="Event Simulator and Manual Ingestion">
      <div className="controls-top">
        <div>
          <h2>Real-Time Event Ingestion &amp; Simulator</h2>
          <p className="panel-subtitle">
            Push a realistic batch of 5–10 purchase &amp; sale events or test an individual event.
          </p>
        </div>

        <div className="controls-actions">
          <label className="inline-label">
            <span>Events:</span>
            <select
              className="select-input"
              value={simCount}
              onChange={(e) => setSimCount(Number(e.target.value))}
              disabled={simulating}
            >
              <option value={5}>5</option>
              <option value={6}>6</option>
              <option value={8}>8</option>
              <option value={10}>10</option>
            </select>
          </label>

          <button
            type="button"
            className="btn btn-primary"
            onClick={handleSimulate}
            disabled={simulating}
          >
            {simulating ? 'Simulating Events…' : `Simulate ${simCount} Kafka Events`}
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setShowManualForm((prev) => !prev)}
          >
            {showManualForm ? 'Hide Manual Event' : '+ Single Event'}
          </button>
        </div>
      </div>

      {simNotice && (
        <div
          className={`alert ${
            simNotice.type === 'error'
              ? 'alert-error'
              : simNotice.type === 'warn'
              ? 'alert-warn'
              : 'alert-success'
          }`}
        >
          <div className="alert-header-row">
            <strong>{simNotice.title}</strong>
            <button
              type="button"
              className="btn-link"
              onClick={() => setSimNotice(null)}
            >
              Dismiss
            </button>
          </div>
          {simNotice.warning && <p className="alert-detail">{simNotice.warning}</p>}
          {simNotice.events.length > 0 && (
            <div className="sim-event-pills">
              {simNotice.events.map((evt) => (
                <span key={evt.event_id} className="sim-pill tabular">
                  {evt.event_type === 'purchase' ? '+' : '−'}
                  {evt.quantity} {evt.product_id}
                  {evt.unit_price !== undefined ? ` @$${evt.unit_price}` : ''}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {showManualForm && (
        <form onSubmit={handleManualSubmit} className="manual-form">
          <div className="manual-grid">
            <div className="field">
              <label htmlFor="manual-type">Event Type</label>
              <select
                id="manual-type"
                value={eventType}
                onChange={(e) => setEventType(e.target.value)}
              >
                <option value="purchase">Purchase (Add Batch)</option>
                <option value="sale">Sale (Consume FIFO)</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="manual-product-id">Product ID</label>
              <input
                id="manual-product-id"
                type="text"
                value={productId}
                onChange={(e) => setProductId(e.target.value)}
                placeholder="PRD001"
                required
              />
            </div>

            {eventType === 'purchase' && (
              <div className="field">
                <label htmlFor="manual-product-name">Product Name (optional)</label>
                <input
                  id="manual-product-name"
                  type="text"
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  placeholder="Wireless Barcode Scanner"
                />
              </div>
            )}

            <div className="field">
              <label htmlFor="manual-qty">Quantity</label>
              <input
                id="manual-qty"
                type="number"
                min="1"
                step="1"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                required
              />
            </div>

            {eventType === 'purchase' && (
              <div className="field">
                <label htmlFor="manual-price">Unit Price ($)</label>
                <input
                  id="manual-price"
                  type="number"
                  min="0"
                  step="0.01"
                  value={unitPrice}
                  onChange={(e) => setUnitPrice(e.target.value)}
                  required
                />
              </div>
            )}

            <div className="field field-submit">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={submittingEvent}
              >
                {submittingEvent ? 'Sending…' : 'Send Event'}
              </button>
            </div>
          </div>

          {manualNotice && (
            <div
              className={`alert ${
                manualNotice.type === 'error' ? 'alert-error' : 'alert-success'
              }`}
            >
              {manualNotice.message}
            </div>
          )}
        </form>
      )}
    </section>
  );
}

