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

async function request(
  path,
  { method = 'GET', token = null, body = undefined, signal = undefined } = {}
) {
  const headers = {};
  if (token) {
    headers.Authorization = `Basic ${token}`;
  }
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
    throw new ApiError(
      `Cannot reach backend server (${networkErr.message}). Verify the API URL and server status.`,
      { status: 0, code: 'NETWORK_ERROR' }
    );
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new ApiError(data.error || `Request failed with status ${response.status}`, {
      status: response.status,
      code: data.code,
      payload: data,
    });
  }

  return data;
}

export function fetchHealth({ signal = undefined } = {}) {
  return request('/health', { signal });
}

export function fetchStockOverview(token, { productId = '', signal = undefined } = {}) {
  const query = productId ? `?product_id=${encodeURIComponent(productId)}` : '';
  return request(`/api/stock${query}`, { token, signal });
}

export function fetchLedgerEvents(
  token,
  { productId = '', eventType = '', limit = 100, signal = undefined } = {}
) {
  const params = new URLSearchParams();
  if (productId) params.set('product_id', productId);
  if (eventType && eventType !== 'all') params.set('event_type', eventType);
  if (limit) params.set('limit', String(limit));
  const qs = params.toString();
  return request(`/api/ledger${qs ? `?${qs}` : ''}`, { token, signal });
}

export function triggerSimulation(token, { count = 8, direct = false } = {}) {
  return request('/api/simulate', {
    method: 'POST',
    token,
    body: { count, direct },
  });
}

export function submitInventoryEvent(token, payload) {
  return request('/api/events', {
    method: 'POST',
    token,
    body: payload,
  });
}

