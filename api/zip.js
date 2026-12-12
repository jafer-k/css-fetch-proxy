// api/zip.js
import { zipSync, strToU8 } from 'fflate';

export const config = { runtime: 'nodejs' };

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
const UA = 'Mozilla/5.0 (compatible; CSS-Zip-Proxy/1.0)';

function isPrivateHost(hostname) {
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === 'metadata.google.internal' ||
    h === 'metadata' ||
    h === '169.254.169.254'
  ) return true;

  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 0) return true;
  }

  if (h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) {
    return true;
  }
  return false;
}

function extractFilename(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol === 'data:' || u.protocol === 'blob:') return null;
    const seg = u.pathname.split('/').pop() || '';
    if (!seg) return null;
    let name = seg;
    try { name = decodeURIComponent(name); } catch { /* keep raw */ }
    return name;
  } catch {
    return null;
  }
}

function uniqueName(name, used) {
  if (!used.has(name)) { used.add(name); return name; }
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext  = dot > 0 ? name.slice(dot) : '';
  let i = 1;
  while (used.has(`${base}-${i}${ext}`)) i++;
  const finalName = `${base}-${i}${ext}`;
  used.add(finalName);
  return finalName;
}

function safeFolderName(s) {
  return (s || 'stylesheets').trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 100) || 'stylesheets';
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return null; }
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return null;
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return null; }
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
    return res.status(204).end();
  }
  if (req.method !== 'POST' && req.method !== 'GET') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(405).json({ error: 'Method not allowed. Use POST or GET.' });
  }

  let urls = [];
  let folderName = 'stylesheets';

  if (req.method === 'POST') {
    const body = await readJsonBody(req);
    if (!body || !Array.isArray(body.urls)) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.status(400).json({ error: 'Body must be { urls: string[], folderName?: string }' });
    }
    urls = body.urls;
    if (typeof body.folderName === 'string') folderName = safeFolderName(body.folderName);
  } else {
    const q = req.query.url;
    urls = Array.isArray(q) ? q : (q ? [q] : []);
    if (typeof req.query.folderName === 'string') folderName = safeFolderName(req.query.folderName);
  }

  if (!urls.length) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(400).json({ error: 'No urls provided.' });
  }
  if (urls.length > 100) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(400).json({ error: 'Too many URLs (max 100 per request).' });
  }

  const files  = {};
  const used   = new Set();
  const errors = [];

  await Promise.all(urls.map(async (rawUrl, idx) => {
    const tag = `[${idx + 1}/${urls.length}]`;
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      errors.push(`${tag} invalid entry`);
      return;
    }
    let parsed;
    try { parsed = new URL(rawUrl); } catch {
      errors.push(`${tag} invalid URL: ${rawUrl}`);
      return;
    }
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
      errors.push(`${tag} disallowed protocol: ${rawUrl}`);
      return;
    }
    if (isPrivateHost(parsed.hostname)) {
      errors.push(`${tag} blocked private host: ${rawUrl}`);
      return;
    }

    try {
      const upstream = await fetch(parsed.href, {
        method: 'GET',
        headers: { 'user-agent': UA },
        redirect: 'follow',
      });
      if (!upstream.ok) {
        errors.push(`${tag} HTTP ${upstream.status}: ${rawUrl}`);
        return;
      }
      const text = await upstream.text();

      let name = extractFilename(parsed.href);
      if (!name) name = `stylesheet-${idx + 1}.css`;
      if (!/\.[a-z0-9]{1,8}$/i.test(name)) name += '.css';
      name = uniqueName(name, used);

      files[name] = strToU8(text);
    } catch (err) {
      errors.push(`${tag} ${err.message}: ${rawUrl}`);
    }
  }));

  if (errors.length) {
    files['_errors.txt'] = strToU8(
      `Errors while fetching stylesheets:\n\n${errors.join('\n')}\n`
    );
  }

  const fileCount = Object.keys(files).filter(n => n !== '_errors.txt').length;
  if (fileCount === 0) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(502).json({
      error: 'All URLs failed.',
      failures: errors,
    });
  }

  const zipBytes = zipSync(files, { level: 6 });
  const safeName = safeFolderName(folderName);

  res.status(200);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Error-Count, X-File-Count');
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}.zip"`);
  res.setHeader('X-File-Count', String(fileCount));
  res.setHeader('X-Error-Count', String(errors.length));
  // Intentionally no Content-Length: lets Vercel stream past the 4.5 MB body cap.
  const CHUNK = 64 * 1024;
  for (let i = 0; i < zipBytes.length; i += CHUNK) {
    res.write(Buffer.from(zipBytes.subarray(i, i + CHUNK)));
  }
  return res.end();
}
