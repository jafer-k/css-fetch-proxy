/**
 * extract-css-urls.js
 *
 * Browser ES module.
 * Accepts an HTML file (File/Blob), an HTML string, an ArrayBuffer, or a Document,
 * finds every <link rel="stylesheet"> in <head> AND <body>, extracts the href
 * of each external stylesheet, and returns them as a JSON array (or JSON string).
 *
 * Note: DOMParser does NOT fetch or execute anything. It only parses markup,
 * so nothing is loaded over the network while extracting.
 */

const STYLESHEET_REL_RE = /(?:^|\s)stylesheet(?:\s|$)/i;

/** @param {Element} link */
function isStylesheetLink(link) {
  const rel = link.getAttribute('rel');
  return typeof rel === 'string' && STYLESHEET_REL_RE.test(rel);
}

/** Resolve `href` against `base`; return raw href if it cannot be resolved. */
function toAbsoluteUrl(href, base) {
  if (!base) return href;
  try {
    return new URL(href, base).href;
  } catch {
    return href;
  }
}

/** Determine the effective base URL for the parsed document. */
function resolveBaseUrl(doc, fallbackBase) {
  const baseEl = doc.querySelector('base[href]');
  if (!baseEl) return fallbackBase;
  const href = (baseEl.getAttribute('href') || '').trim();
  if (!href) return fallbackBase;
  return toAbsoluteUrl(href, fallbackBase);
}

/** Coerce any supported input into an HTML string. */
async function inputToHtmlString(input) {
  if (typeof input === 'string') return input;
  
  if (typeof input === 'object' && input !== null) {
    // File / Blob / Response
    if (typeof input.text === 'function') {
      return await input.text();
    }
    if (input instanceof ArrayBuffer) {
      return new TextDecoder('utf-8').decode(input);
    }
    if (ArrayBuffer.isView(input)) {
      return new TextDecoder('utf-8').decode(input);
    }
    // Older-browser fallback for Blob/File without .text()
    if (typeof FileReader !== 'undefined' && typeof input.size === 'number') {
      return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(input);
      });
    }
  }
  
  throw new TypeError(
    'Unsupported input: expected a File, Blob, HTML string, ArrayBuffer, or Document.'
  );
}

/** Coerce any supported input into a Document. */
async function inputToDocument(input) {
  if (typeof Document !== 'undefined' && input instanceof Document) return input;
  const html = await inputToHtmlString(input);
  return new DOMParser().parseFromString(html, 'text/html');
}

/**
 * Core extraction (synchronous once a Document exists).
 * @param {Document} doc
 * @param {object} opts
 * @returns {string[]}
 */
function collectStylesheetUrls(doc, opts) {
  const {
    baseUrl,
    absolute = true,
    includeDataUrls = true,
    dedupe = false,
  } = opts;
  
  const fallbackBase =
    baseUrl ?? (typeof document !== 'undefined' ? document.baseURI : undefined);
  const base = resolveBaseUrl(doc, fallbackBase);
  
  const urls = [];
  const seen = dedupe ? new Set() : null;
  
  // querySelectorAll on the document reaches <link> elements in both <head> and <body>.
  for (const link of doc.querySelectorAll('link[rel]')) {
    if (!isStylesheetLink(link)) continue;
    
    const rawHref = (link.getAttribute('href') || '').trim();
    if (!rawHref || rawHref === '#') continue;
    if (!includeDataUrls && rawHref.toLowerCase().startsWith('data:')) continue;
    
    const value = absolute ? toAbsoluteUrl(rawHref, base) : rawHref;
    
    if (seen) {
      if (seen.has(value)) continue;
      seen.add(value);
    }
    urls.push(value);
  }
  
  return urls;
}

/**
 * Extract all external stylesheet URLs from an HTML file/document/string.
 *
 * @param {File|Blob|string|ArrayBuffer|Document} input
 *        The incoming HTML (e.g. a File from <input type="file">).
 * @param {object} [options]
 * @param {string}  [options.baseUrl]         Base URL used to resolve relative hrefs.
 *                                            Defaults to document.baseURI, or <base href>.
 * @param {boolean} [options.absolute=true]   Resolve hrefs to absolute URLs.
 * @param {boolean} [options.includeDataUrls=true] Keep data: URIs.
 * @param {boolean} [options.dedupe=false]    Remove duplicate URLs.
 * @param {boolean} [options.asJson=false]    Return a JSON string instead of an array.
 * @returns {Promise<string[]|string>}
 */
export async function extractStylesheetUrls(input, options = {}) {
  const { asJson = false, ...rest } = options;
  const doc = await inputToDocument(input);
  const urls = collectStylesheetUrls(doc, rest);
  return asJson ? JSON.stringify(urls) : urls;
}

/**
 * Convenience helper: fetch an HTML page by URL, then extract its stylesheet URLs.
 * Relative hrefs are resolved against the final (post-redirect) page URL.
 *
 * @param {string|URL} url
 * @param {object} [options] Same options as extractStylesheetUrls().
 * @returns {Promise<string[]|string>}
 */
export async function extractStylesheetUrlsFromUrl(url, options = {}) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch "${url}": ${response.status} ${response.statusText}`);
  }
  const html = await response.text();
  return extractStylesheetUrls(html, { baseUrl: response.url || String(url), ...options });
}

export default { extractStylesheetUrls, extractStylesheetUrlsFromUrl };