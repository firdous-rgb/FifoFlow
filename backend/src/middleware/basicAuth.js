import crypto from 'node:crypto';
import { env } from '../config/env.js';

/**
 * Constant-time string comparison. Both inputs are hashed first so timingSafeEqual always
 * compares equal-length buffers and the length of the secret is not leaked.
 */
function constantTimeMatch(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a)).digest();
  const hashB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Small fixed-window limiter for FAILED authentication attempts, keyed by client IP.
 * Successful requests are never throttled; a success clears the counter for that IP.
 */
export function createFailedAuthLimiter({
  maxFailures = env.authMaxFailures,
  windowMs = env.authFailureWindowMs,
  maxTrackedClients = 10_000,
  now = () => Date.now(),
} = {}) {
  const failures = new Map();

  function prune(current) {
    for (const [key, entry] of failures) {
      if (entry.resetAt <= current) failures.delete(key);
    }
  }

  return {
    /** Returns seconds until retry when the client is blocked, otherwise 0. */
    blockedFor(key) {
      const entry = failures.get(key);
      if (!entry) return 0;
      const current = now();
      if (entry.resetAt <= current) {
        failures.delete(key);
        return 0;
      }
      return entry.count >= maxFailures ? Math.ceil((entry.resetAt - current) / 1000) : 0;
    },
    recordFailure(key) {
      const current = now();
      if (failures.size >= maxTrackedClients) prune(current);
      const entry = failures.get(key);
      if (!entry || entry.resetAt <= current) {
        failures.set(key, { count: 1, resetAt: current + windowMs });
      } else {
        entry.count += 1;
      }
    },
    recordSuccess(key) {
      failures.delete(key);
    },
  };
}

function reject(res, status, error, code) {
  if (status === 401) res.setHeader('WWW-Authenticate', 'Basic realm="FifoFlow", charset="UTF-8"');
  return res.status(status).json({ error, code });
}

/**
 * HTTP Basic Auth middleware protecting API routes against BASIC_AUTH_USER / BASIC_AUTH_PASS.
 */
export function createBasicAuthMiddleware({
  username = env.basicAuthUser,
  password = env.basicAuthPass,
  limiter = createFailedAuthLimiter(),
} = {}) {
  return function basicAuth(req, res, next) {
    const clientKey = req.ip || req.socket?.remoteAddress || 'unknown';

    const retryAfter = limiter.blockedFor(clientKey);
    if (retryAfter > 0) {
      res.setHeader('Retry-After', String(retryAfter));
      return reject(res, 429, 'Too many failed authentication attempts. Try again later.', 'TOO_MANY_AUTH_FAILURES');
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || typeof authHeader !== 'string') {
      return reject(res, 401, 'Authentication required', 'UNAUTHORIZED');
    }

    const spaceIdx = authHeader.indexOf(' ');
    const scheme = spaceIdx === -1 ? authHeader : authHeader.slice(0, spaceIdx);
    const encoded = spaceIdx === -1 ? '' : authHeader.slice(spaceIdx + 1).trim();

    if (scheme.toLowerCase() !== 'basic' || !encoded) {
      limiter.recordFailure(clientKey);
      return reject(res, 401, 'Basic authentication scheme required', 'UNAUTHORIZED');
    }

    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    const colonIdx = decoded.indexOf(':');
    if (colonIdx === -1) {
      limiter.recordFailure(clientKey);
      return reject(res, 401, 'Malformed credentials', 'UNAUTHORIZED');
    }

    const suppliedUser = decoded.slice(0, colonIdx);
    const suppliedPass = decoded.slice(colonIdx + 1);

    // Evaluate BOTH comparisons unconditionally (no short-circuit) so response timing does not
    // reveal whether the username alone was correct.
    const userOk = constantTimeMatch(suppliedUser, username);
    const passOk = constantTimeMatch(suppliedPass, password);
    if (!(userOk & passOk)) {
      limiter.recordFailure(clientKey);
      return reject(res, 401, 'Invalid username or password', 'UNAUTHORIZED');
    }

    limiter.recordSuccess(clientKey);
    req.authUser = suppliedUser;
    return next();
  };
}
