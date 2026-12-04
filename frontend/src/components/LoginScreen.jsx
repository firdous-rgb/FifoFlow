import { useEffect, useState } from 'react';
import { encodeBasicAuthToken, fetchHealth, fetchStockOverview } from '../api/client.js';

const DEFAULT_USERNAME = import.meta.env.VITE_DEFAULT_USERNAME || '';
const LOGIN_HINT =
  import.meta.env.VITE_LOGIN_HINT ||
  'Sign in with the BASIC_AUTH_USER and BASIC_AUTH_PASS configured on your backend.';

export default function LoginScreen({ onLoginSuccess, initialError = '' }) {
  const [username, setUsername] = useState(DEFAULT_USERNAME);
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(initialError);
  const [health, setHealth] = useState(null);

  useEffect(() => {
    setError(initialError);
  }, [initialError]);

  useEffect(() => {
    let active = true;
    fetchHealth()
      .then((data) => {
        if (active) setHealth(data);
      })
      .catch(() => {
        if (active) setHealth({ status: 'unreachable' });
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(event) {
    event.preventDefault();
    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setError('Please enter both username and password.');
      return;
    }

    setSubmitting(true);
    setError('');
    const token = encodeBasicAuthToken(trimmedUser, password);

    try {
      const initialStock = await fetchStockOverview(token);
      onLoginSuccess({ username: trimmedUser, token, initialStock });
    } catch (err) {
      if (err.status === 401) {
        setError('Invalid username or password. Please check your Basic Auth credentials.');
      } else {
        setError(err.message || 'Unable to sign in.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-header">
          <div className="brand-mark">FF</div>
          <div>
            <h1>FifoFlow</h1>
            <p className="subtitle">Real-Time FIFO Inventory &amp; Costing</p>
          </div>
        </div>

        {health && (
          <div
            className={`status-banner ${
              health.status === 'ok' ? 'status-ok' : 'status-warn'
            }`}
          >
            <span className="status-dot" />
            <span>
              {health.status === 'ok'
                ? `Backend online · PostgreSQL ${health.database}`
                : health.status === 'degraded'
                ? `Backend degraded · DB ${health.database}${
                    health.schema && health.schema !== 'ready'
                      ? ` (schema ${health.schema})`
                      : ''
                  }`
                : 'Backend API currently unreachable'}
            </span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="login-form">
          <div className="field">
            <label htmlFor="auth-username">Username</label>
            <input
              id="auth-username"
              type="text"
              autoComplete="username"
              placeholder="e.g. admin"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              disabled={submitting}
              autoFocus
            />
          </div>

          <div className="field">
            <label htmlFor="auth-password">Password</label>
            <input
              id="auth-password"
              type="password"
              autoComplete="current-password"
              placeholder="Enter password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
            />
          </div>

          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}

          <button type="submit" className="btn btn-primary btn-full" disabled={submitting}>
            {submitting ? 'Verifying credentials…' : 'Sign In to Dashboard'}
          </button>
        </form>

        <p className="login-hint">{LOGIN_HINT}</p>
      </div>
    </div>
  );
}

