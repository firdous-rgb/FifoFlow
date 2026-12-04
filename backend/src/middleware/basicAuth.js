import crypto from 'node:crypto';
import { env } from '../config/env.js';

function constantTimeMatch(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a)).digest();
  const hashB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * HTTP Basic Auth middleware protecting API routes against BASIC_AUTH_USER / BASIC_AUTH_PASS.
 */
export function createBasicAuthMiddleware({
  username = env.basicAuthUser,
  password = env.basicAuthPass,
} = {}) {
  return function basicAuth(req, res, next) {
    const authHeader = req.headers.authorization;
    if (!authHeader || typeof authHeader !== 'string') {
      res.setHeader('WWW-Authenticate', 'Basic realm="FifoFlow"');
      return res.status(401).json({ error: 'Authentication required' });
    }

    const spaceIdx = authHeader.indexOf(' ');
    if (spaceIdx === -1) {
      res.setHeader('WWW-Authenticate', 'Basic realm="FifoFlow"');
      return res.status(401).json({ error: 'Invalid Authorization header format' });
    }

    const scheme = authHeader.slice(0, spaceIdx);
    const encoded = authHeader.slice(spaceIdx + 1).trim();

    if (scheme.toLowerCase() !== 'basic' || !encoded) {
      res.setHeader('WWW-Authenticate', 'Basic realm="FifoFlow"');
      return res.status(401).json({ error: 'Basic authentication scheme required' });
    }

    let decoded;
    try {
      decoded = Buffer.from(encoded, 'base64').toString('utf8');
    } catch {
      res.setHeader('WWW-Authenticate', 'Basic realm="FifoFlow"');
      return res.status(401).json({ error: 'Invalid Base64 credentials' });
    }

    const colonIdx = decoded.indexOf(':');
    if (colonIdx === -1) {
      res.setHeader('WWW-Authenticate', 'Basic realm="FifoFlow"');
      return res.status(401).json({ error: 'Malformed credentials' });
    }

    const suppliedUser = decoded.slice(0, colonIdx);
    const suppliedPass = decoded.slice(colonIdx + 1);

    if (!constantTimeMatch(suppliedUser, username) || !constantTimeMatch(suppliedPass, password)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="FifoFlow"');
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    req.authUser = suppliedUser;
    return next();
  };
}

