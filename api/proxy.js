// api/proxy.js
// Vercel Serverless Function – CORS proxy for stylesheets.
// Deploy: push to GitHub, import repo in Vercel, no build step needed.

export const config = {
  // Use the Node.js runtime (default). Edge also works but has a 25s start limit.
  runtime: 'nodejs',
};

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

/** Block SSRF targets: loopback, private IPv4, link-local, metadata, etc. */
function isPrivateHost(hostname) {
  const h = hostname.toLowerCase();

  // Explicitly dangerous hostnames
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === 'metadata.google.internal' ||
    h === 'metadata' ||
    h === '169.254.169.254'
  ) return true;

  // IPv4 private / loopback / link-local ranges
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10) return true;                       // 10.0.0.0/8
    if (a === 127) return true;                      // loopback
    if (a === 169 && b === 254) return true;         // link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true;         // 192.168.0.0/16
    if (a === 0) return true;                        // 0.0.0.0/8
  }

  // IPv6 loopback / link-local / unique-local
  if (h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) {
    return true;
  }

  return false;
}

/** Headers we must not forward upstream or return downstream. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
  'content-encoding',
  'origin',
  'referer',
]);

export default async function handler(req, res) {
  // 1. CORS preflight
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
    res.setHeader('Access-Control-Max-Age', '86400');
    return res.status(204).end();
  }

  // 2. Only GET / HEAD allowed
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(405).json({ error: 'Method not allowed. Use GET or HEAD.' });
  }

  // 3. Extract and validate target URL
  const target = req.query.url;
  if (!target || typeof target !== 'string') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(400).json({ error: 'Missing ?url= parameter.' });
  }

  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(400).json({ error: 'Invalid URL.' });
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(403).json({ error: 'Only http and https are allowed.' });
  }

  if (isPrivateHost(parsed.hostname)) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(403).json({ error: 'Blocked private or internal host.' });
  }

  // 4. Build upstream request headers (forward safe ones only)
  const forwardHeaders = {};
  for (const [key, value] of Object.entries(req.headers)) {
    const k = key.toLowerCase();
    if (!HOP_BY_HOP.has(k) && value) {
      forwardHeaders[key] = Array.isArray(value) ? value.join(', ') : value;
    }
  }
  // Identify ourselves politely; some CDNs reject unknown UAs
  if (!forwardHeaders['user-agent']) {
    forwardHeaders['user-agent'] = 'Mozilla/5.0 (compatible; CSS-Proxy/1.0)';
  }

  // 5. Fetch with redirect handling (manual to re-validate each hop against SSRF)
  let currentUrl = parsed.href;
  let upstream;
  const MAX_REDIRECTS = 5;

  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    upstream = await fetch(currentUrl, {
      method: req.method,
      headers: forwardHeaders,
      redirect: 'manual',
    });

    if (upstream.status >= 300 && upstream.status < 400 && upstream.headers.get('location')) {
      const next = new URL(upstream.headers.get('location'), currentUrl);
      if (!ALLOWED_PROTOCOLS.has(next.protocol) || isPrivateHost(next.hostname)) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        return res.status(403).json({ error: 'Redirect to disallowed host.' });
      }
      currentUrl = next.href;
      continue;
    }
    break;
  }

  // 6. Stream response back to browser with CORS headers
  res.status(upstream.status);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Type');

  // Copy safe response headers (skip hop-by-hop and CORS managed above)
  for (const [key, value] of upstream.headers.entries()) {
    const k = key.toLowerCase();
    if (!HOP_BY_HOP.has(k) && k !== 'access-control-allow-origin' && k !== 'access-control-expose-headers') {
      res.setHeader(key, value);
    }
  }

  if (req.method === 'HEAD') return res.end();

  // Stream the body (works with Vercel's Node.js runtime)
  const reader = upstream.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
  } finally {
    res.end();
  }
}
