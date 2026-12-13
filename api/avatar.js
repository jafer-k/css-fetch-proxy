// api/avatar.js
export const config = { runtime: 'edge' };

const UPSTREAM = 'https://tokboostly.com/api/tiktok/profile-picture/avatar';
const USERNAME_RE = /^[A-Za-z0-9._]{1,64}$/;
const TIMEOUT_MS = 10000;
const MAX_BYTES = 8 * 1024 * 1024; // 8 MB sanity cap

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

function err(status, msg) {
  return new Response(msg, { status, headers: CORS });
}

export default async function handler(request) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }
  if (request.method !== 'GET') {
    return err(405, 'Method Not Allowed');
  }

  const username = new URL(request.url).searchParams.get('username');
  if (!username || !USERNAME_RE.test(username)) {
    return err(400, 'Invalid or missing username');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let upstream;
  try {
    upstream = await fetch(UPSTREAM + '?username=' + encodeURIComponent(username), {
      signal: controller.signal,
      headers: {
        'Accept': 'image/*',
        'User-Agent': 'Mozilla/5.0 (compatible; AvatarProxy/1.0)',
      },
    });
  } catch (e) {
    clearTimeout(timer);
    return err(e.name === 'AbortError' ? 504 : 502, 'Upstream fetch failed: ' + e.message);
  }
  clearTimeout(timer);

  if (!upstream.ok) {
    return err(upstream.status === 404 ? 404 : 502, 'Upstream ' + upstream.status);
  }

  const ct = (upstream.headers.get('content-type') || '').toLowerCase();
  if (!ct.startsWith('image/')) {
    return err(502, 'Upstream did not return an image (got ' + (ct || 'unknown') + ')');
  }

  const len = Number(upstream.headers.get('content-length'));
  if (Number.isFinite(len) && len > MAX_BYTES) {
    return err(502, 'Upstream image too large');
  }

  const buf = await upstream.arrayBuffer();
  if (buf.byteLength > MAX_BYTES) {
    return err(502, 'Upstream image too large');
  }

  return new Response(buf, {
    status: 200,
    headers: {
      ...CORS,
      'Content-Type': ct,
      'Content-Length': String(buf.byteLength),
      'Cache-Control': 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
