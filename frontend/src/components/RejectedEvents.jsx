import { Ban, CheckCircle2 } from 'lucide-react';
import { formatRelative, formatTimestamp } from '../utils/format.js';
import { Panel, Skeleton } from './ui.jsx';

export default function RejectedEvents({ events, loading }) {
  const unavailable = events === null && !loading;
  return (
    <Panel
      id="rejected" info="Events refused during ingestion, e.g. invalid JSON, missing fields, or a sale larger than available stock. They never change inventory and are stored here for audit."
      title="Rejected events"
      icon={Ban}
      subtitle="Ingestion failures from HTTP and Kafka — nothing here touched inventory."
      actions={events?.length ? <span className="count-pill num">{events.length}</span> : null}
    >
      {loading && !events ? (
        <div className="stack-sm">
          <Skeleton height={36} />
          <Skeleton height={36} />
        </div>
      ) : unavailable ? (
        <p className="muted small">The rejected-event log isn’t exposed by this API version yet.</p>
      ) : events.length === 0 ? (
        <div className="all-clear">
          <CheckCircle2 size={16} aria-hidden="true" />
          <span>No rejected events. Every event passed validation.</span>
        </div>
      ) : (
        <ul className="rejected-list">
          {events.slice(0, 20).map((e) => (
            <li key={e.id} className="rejected-item">
              <div className="rejected-top">
                <code className="err-code">{e.error_code || 'ERROR'}</code>
                <span className="src-tag">{e.source}</span>
                {e.product_id && <span className="sku sku-sm">{e.product_id}</span>}
                <time className="muted small" dateTime={e.created_at} title={formatTimestamp(e.created_at)}>
                  {formatRelative(e.created_at)}
                </time>
              </div>
              <p className="rejected-msg">{e.error_message}</p>
              {e.payload != null && (
                <details className="payload">
                  <summary>Payload</summary>
                  <pre>{typeof e.payload === 'string' ? e.payload : JSON.stringify(e.payload, null, 2)}</pre>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
