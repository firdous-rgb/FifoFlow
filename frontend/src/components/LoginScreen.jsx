import clsx from 'clsx';
import { ArrowRight, CircleAlert, Eye, EyeOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { encodeBasicAuthToken, fetchHealth, fetchStockOverview } from '../api/client.js';
import Logo from './Logo.jsx';
import { Spinner } from './ui.jsx';

const DEFAULT_USERNAME = import.meta.env.VITE_DEFAULT_USERNAME || '';
const LOGIN_HINT = import.meta.env.VITE_LOGIN_HINT || '';

const DEMO_BATCHES = [
  { id: 3, qty: 20, used: 20, price: '45.00' },
  { id: 5, qty: 30, used: 5, price: '52.00' },
  { id: 8, qty: 25, used: 0, price: '49.50' },
];

function PitchVisual() {
  return (
    <div className="pitch-card" aria-hidden="true">
      <div className="pitch-card-head">
        <span className="sku">PRD001</span>
        <span>Sale · 25 units</span>
      </div>
      <div className="pitch-queue">
        {DEMO_BATCHES.map((b, i) => (
          <div key={b.id} className="pitch-seg" style={{ flexGrow: b.qty }}>
            <span className="pitch-used" style={{ width: `${(b.used / b.qty) * 100}%`, animationDelay: `${400 + i * 500}ms` }} />
            <span className="pitch-seg-label">#{b.id} · ${b.price}</span>
          </div>
        ))}
      </div>
      <div className="pitch-chain">
        <span>#3: 20 @ $45.00</span>
        <ArrowRight size={12} />
        <span>#5: 5 @ $52.00</span>
        <span className="pitch-eq">= $1,160.00</span>
      </div>
    </div>
  );
}

export default function LoginScreen({ onLoginSuccess, initialError = '' }) {
  const [username, setUsername] = useState(DEFAULT_USERNAME);
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(initialError);
  const [fieldErr, setFieldErr] = useState({});
  const [health, setHealth] = useState(null);
  const userRef = useRef(null);
  const pwRef = useRef(null);

  useEffect(() => setError(initialError), [initialError]);

  useEffect(() => {
    const controller = new AbortController();
    fetchHealth({ signal: controller.signal })
      .then(setHealth)
      .catch((err) => err?.name !== 'AbortError' && setHealth({ status: 'unreachable' }));
    return () => controller.abort();
  }, []);

  async function handleSubmit(event) {
    event.preventDefault();
    const user = username.trim();
    const fe = {};
    if (!user) fe.username = 'Enter your username.';
    if (!password) fe.password = 'Enter your password.';
    setFieldErr(fe);
    if (fe.username) return userRef.current?.focus();
    if (fe.password) return pwRef.current?.focus();

    setSubmitting(true);
    setError('');
    const token = encodeBasicAuthToken(user, password);
    try {
      const initialStock = await fetchStockOverview(token);
      onLoginSuccess({ username: user, token, initialStock });
    } catch (err) {
      if (err.status === 401) {
        setError('That username and password don’t match. Check them and try again.');
        setPassword('');
        pwRef.current?.focus();
      } else if (err.status === 0) {
        setError('Can’t reach the FifoFlow API. The server may be restarting — try again in a moment.');
      } else {
        setError(err.message || 'Sign-in failed. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  const apiState = !health ? 'checking' : health.status === 'ok' ? 'ok' : health.status === 'degraded' ? 'warn' : 'down';
  const apiText = {
    checking: 'Checking API…',
    ok: 'All systems operational',
    warn: `Degraded · database ${health?.database ?? 'unknown'}`,
    down: 'API unreachable',
  }[apiState];

  return (
    <div className="login">
      <section className="login-pitch" aria-label="About FifoFlow">
        <div className="brand brand-light">
          <Logo size={36} />
          <span className="brand-text">
            <span className="brand-name">FifoFlow</span>
            <span className="brand-tag">First in. First out. Always in flow.</span>
          </span>
        </div>
        <div className="pitch-body">
          <p className="eyebrow eyebrow-light">Real-time FIFO inventory</p>
          <h1>Every sale costed from the oldest batch — to the cent.</h1>
          <p className="pitch-lede">
            Purchases and sales stream in from Kafka or HTTP. FifoFlow allocates each sale across batches in
            strict arrival order, inside a single transaction, and shows you the trail.
          </p>
          <PitchVisual />
          <ul className="pitch-points">
            <li>Exact per-batch cost allocation with 4-dp precision</li>
            <li>Idempotent ingestion — retries never double-book stock</li>
            <li>Live ledger, batch queues, COGS and gross margin</li>
          </ul>
        </div>
        <p className="pitch-foot">Built as a take-home: React · Node · PostgreSQL · Kafka</p>
      </section>

      <section className="login-form-side">
        <form className="login-form" onSubmit={handleSubmit} noValidate>
          <div className="brand mobile-only">
            <Logo size={36} />
            <span className="brand-text">
              <span className="brand-name">FifoFlow</span>
              <span className="brand-tag">First in. First out. Always in flow.</span>
            </span>
          </div>
          <h2>Sign in</h2>
          <p className="muted">Use the operator credentials configured on the backend.</p>

          {error && (
            <div className="form-alert" role="alert">
              <CircleAlert size={16} aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <div className={clsx('field', fieldErr.username && 'has-error')}>
            <label htmlFor="auth-username">Username</label>
            <input
              ref={userRef}
              id="auth-username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              disabled={submitting}
              aria-invalid={Boolean(fieldErr.username)}
              aria-describedby={fieldErr.username ? 'auth-username-err' : undefined}
              autoFocus
            />
            {fieldErr.username && <p className="field-error" id="auth-username-err">{fieldErr.username}</p>}
          </div>

          <div className={clsx('field', fieldErr.password && 'has-error')}>
            <label htmlFor="auth-password">Password</label>
            <div className="pw-wrap">
              <input
                ref={pwRef}
                id="auth-password"
                type={showPw ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting}
                aria-invalid={Boolean(fieldErr.password)}
                aria-describedby={fieldErr.password ? 'auth-password-err' : undefined}
              />
              <button
                type="button"
                className="pw-toggle"
                onClick={() => setShowPw((v) => !v)}
                aria-label={showPw ? 'Hide password' : 'Show password'}
                aria-pressed={showPw}
              >
                {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            {fieldErr.password && <p className="field-error" id="auth-password-err">{fieldErr.password}</p>}
          </div>

          <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={submitting}>
            {submitting ? <Spinner /> : null}
            {submitting ? 'Verifying…' : 'Sign in'}
          </button>

          <div className={clsx('api-status', `api-${apiState}`)}>
            <span className="status-dot" aria-hidden="true" />
            {apiText}
          </div>
          {LOGIN_HINT && <p className="login-hint">{LOGIN_HINT}</p>}
        </form>
      </section>
    </div>
  );
}
