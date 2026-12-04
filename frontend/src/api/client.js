const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');
const AUTH_STORAGE_KEY = 'fifoflow_basic_auth_token';
const USER_STORAGE_KEY = 'fifoflow_auth_username';

/**
 * Encodes username:password into a UTF-8 safe Base64 Basic Auth token.
 */
export function encodeBasicAuthToken(username, password) {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function getStoredAuth() {
  try {
    const token = sessionStorage.getItem(AUTH_STORAGE_KEY);
    const username = sessionStorage.getItem(USER_STORAGE_KEY);
    if (!token) return null;
    return { token, username: username || '' };
  } catch {
    return null;
  }
}

export function saveStoredAuth(username, token) {
  try {
    sessionStorage.setItem(AUTH_STORAGE_KEY, token);
    sessionStorage.setItem(USER_STORAGE_KEY, username);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function clearStoredAuth() {
  try {
    sessionStorage.removeItem(AUTH_STORAGE_KEY);
    sessionStorage.removeItem(USER_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export class ApiError extends Error {
  constructor(message, { status, code, payload } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

/** True when the backend does not (yet) expose an endpoint — callers degrade gracefully. */
export function isNotAvailable(err) {
  return err instanceof ApiError && (err.status === 404 || err.status === 405 || err.status === 501);
}

function authHeaders(token) {
  return token ? { Authorization: `Basic ${token}` } : {};
}

async function request(
  path,
  { method = 'GET', token = null, body = undefined, signal = undefined, headers: extra = {} } = {}
) {
  const headers = { Accept: 'application/json', ...authHeaders(token), ...extra };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (networkErr) {
    if (networkErr?.name === 'AbortError') {
      throw networkErr;
    }
    throw new ApiError('Cannot reach the FifoFlow API. Check your connection and try again.', {
      status: 0,
      code: 'NETWORK_ERROR',
    });
  }

  // Unknown routes on older backends answer with an HTML error page; treat as "no JSON body".
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new ApiError(data.error || `Request failed (HTTP ${response.status})`, {
      status: response.status,
      code: data.code,
      payload: data,
    });
  }

  return data;
}

export function fetchHealth({ signal } = {}) {
  return request('/health', { signal });
}

export function fetchStockOverview(token, { productId = '', signal } = {}) {
  const query = productId ? `?product_id=${encodeURIComponent(productId)}` : '';
  return request(`/api/stock${query}`, { token, signal });
}

export function fetchLedgerEvents(
  token,
  { productId = '', eventType = '', limit = 100, offset = 0, beforeId = null, order = '', signal } = {}
) {
  const params = new URLSearchParams();
  if (productId) params.set('product_id', productId);
  if (eventType && eventType !== 'all') params.set('event_type', eventType);
  if (limit) params.set('limit', String(limit));
  if (beforeId !== null && beforeId !== undefined) params.set('before_id', String(beforeId));
  else if (offset) params.set('offset', String(offset));
  if (order) params.set('order', order);
  const qs = params.toString();
  return request(`/api/ledger${qs ? `?${qs}` : ''}`, { token, signal });
}

export function fetchMetricsSummary(token, { signal } = {}) {
  return request('/api/metrics/summary', { token, signal });
}

export function fetchMetricsTimeseries(token, { limit = 200, signal } = {}) {
  return request(`/api/metrics/timeseries?limit=${limit}`, { token, signal });
}

export function fetchRejectedEvents(token, { limit = 50, signal } = {}) {
  return request(`/api/rejected-events?limit=${limit}`, { token, signal });
}

export function fetchProductBatches(token, productId, { signal } = {}) {
  return request(`/api/products/${encodeURIComponent(productId)}/batches`, { token, signal });
}

export function fetchSaleDetail(token, saleId, { signal } = {}) {
  return request(`/api/sales/${encodeURIComponent(saleId)}`, { token, signal });
}

export function triggerSimulation(token, { count = 8, direct = true } = {}) {
  return request('/api/simulate', {
    method: 'POST',
    token,
    body: { count, direct },
  });
}

function newIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Non-secure contexts (plain http on a public IP) lack randomUUID; fall back to getRandomValues.
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Each submit carries a fresh Idempotency-Key so a network retry can never double-book stock. */
export function submitInventoryEvent(token, payload, { idempotencyKey = newIdempotencyKey() } = {}) {
  return request('/api/events', {
    method: 'POST',
    token,
    body: payload,
    headers: { 'Idempotency-Key': idempotencyKey },
  });
}

/**
 * Consumes the SSE endpoint with fetch + ReadableStream (EventSource cannot send Authorization).
 * Resolves when the stream ends; rejects on HTTP/network error. Abort via `signal`.
 */
export async function consumeEventStream(token, { signal, onEvent, onOpen }) {
  const response = await fetch(`${API_BASE_URL}/api/stream`, {
    headers: { Accept: 'text/event-stream', ...authHeaders(token) },
    signal,
    cache: 'no-store',
  });
  if (!response.ok || !response.body) {
    throw new ApiError(`Stream unavailable (HTTP ${response.status})`, { status: response.status });
  }
  const type = response.headers.get('content-type') || '';
  if (!type.includes('text/event-stream')) {
    throw new ApiError('Stream unavailable (unexpected content type)', { status: 415 });
  }
  onOpen?.();

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    let sep;
    while ((sep = buffer.search(/\r?\n\r?\n/)) !== -1) {
      const raw = buffer.slice(0, sep);
      buffer = buffer.slice(sep).replace(/^\r?\n\r?\n/, '');
      let event = 'message';
      const dataLines = [];
      for (const line of raw.split(/\r?\n/)) {
        if (!line || line.startsWith(':')) continue;
        const idx = line.indexOf(':');
        const field = idx === -1 ? line : line.slice(0, idx);
        const val = idx === -1 ? '' : line.slice(idx + 1).replace(/^ /, '');
        if (field === 'event') event = val;
        else if (field === 'data') dataLines.push(val);
      }
      if (!dataLines.length && event === 'message') continue;
      let data = dataLines.join('\n');
      try {
        data = JSON.parse(data);
      } catch {
        // keep as string
      }
      onEvent?.({ event, data });
    }
  }
}
