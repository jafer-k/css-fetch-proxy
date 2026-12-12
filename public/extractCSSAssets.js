/**
 * extract-css-assets.js
 * Browser/Node ES module.
 *
 * Scans CSS text and extracts every asset URL it references:
 *   - url(...)           — background, border-image, src, cursor, mask, content, ...
 *   - @import "..."      — bare-string form (the url() form is caught above)
 *   - image-set("...")   — bare-string form inside image-set / -webkit-image-set
 *
 * Each result carries the raw URL, the resolved absolute URL (if a base was given),
 * a coarse type, and the CSS property / at-rule it came from, plus the source sheet.
 */

const URL_RE      = /url\(\s*(?:"([^"]*)"|'([^']*)'|((?:[^)\\]|\\.)*?))\s*\)/gi;
const IMPORT_RE   = /@import\s+(?:"([^"]+)"|'([^']+)')/gi;
const IMAGESET_RE = /(?:-webkit-)?image-set\(/gi;
const DATA_URI_RE = /^data:/i;

const IMAGE_PROP_RE = /^(background|border-image|list-style|mask|content)\b/i;

function resolveUrl(href, base) {
  if (!base) return href;
  if (DATA_URI_RE.test(href)) return href;
  if (href.startsWith('//')) {
    const proto = typeof location !== 'undefined' ? location.protocol : 'https:';
    return proto + href;
  }
  try { return new URL(href, base).href; } catch { return href; }
}

/** Was the url() at `idx` part of an @import rule? */
function isAfterImport(css, idx) {
  let start = 0;
  for (let j = idx - 1; j >= 0; j--) {
    const c = css[j];
    if (c === ';' || c === '{' || c === '}') { start = j + 1; break; }
  }
  return /@import\b/i.test(css.slice(start, idx));
}

/** Nearest `property:` before `idx` within the current declaration block. */
function findDeclaration(css, idx) {
  let start = 0;
  for (let j = idx - 1; j >= 0; j--) {
    const c = css[j];
    if (c === ';' || c === '{' || c === '}') { start = j + 1; break; }
  }
  const m = css.slice(start, idx).match(/([a-zA-Z-]+)\s*:/);
  return m ? m[1].toLowerCase() : null;
}

/** Nearest enclosing at-rule (e.g. 'font-face'), or null for a plain rule. */
function findAtRule(css, idx) {
  let depth = 0;
  for (let j = idx - 1; j >= 0; j--) {
    const c = css[j];
    if (c === '}') depth++;
    else if (c === '{') {
      if (depth === 0) {
        const at = css.slice(0, j).match(/@([a-zA-Z-]+)[^{;]*$/);
        return at ? at[1].toLowerCase() : null;
      }
      depth--;
    }
  }
  return null;
}

/** Return the text between a `(` at `openIdx` and its matching `)`. */
function readBalancedParens(css, openIdx) {
  if (css[openIdx] !== '(') return null;
  let depth = 1, inStr = null;
  for (let i = openIdx + 1; i < css.length; i++) {
    const c = css[i];
    if (inStr) {
      if (c === '\\') { i++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "'") { inStr = c; continue; }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return css.slice(openIdx + 1, i);
    }
  }
  return null;
}

function classify(property, atRule) {
  if (atRule === 'import' || property === '@import') return 'import';
  if (atRule === 'font-face') return 'font';
  if (!property) return 'other';
  if (IMAGE_PROP_RE.test(property)) return 'image';
  return 'other';
}

/**
 * Extract asset URLs from a single stylesheet's CSS text.
 *
 * @param {string} cssText
 * @param {object} [options]
 * @param {string}  [options.baseUrl]          Base URL for resolving relative paths.
 * @param {boolean} [options.includeDataUris]  Include data: URIs. Default false.
 * @param {boolean} [options.dedupe]           Dedupe by resolved URL. Default true.
 * @param {string}  [options.sourceUrl]        Tag each asset with the sheet it came from.
 * @returns {Array<{url:string,resolved:string,type:string,property:string|null,atRule:string|null,source:string|null}>}
 */
export function extractCssAssets(cssText, options = {}) {
  if (typeof cssText !== 'string' || !cssText) return [];

  const {
    baseUrl,
    includeDataUris = false,
    dedupe = true,
    sourceUrl = null,
  } = options;

  const assets = [];
  const seen = dedupe ? new Set() : null;

  const emit = (raw, property, atRule) => {
    raw = (raw || '').trim();
    if (!raw) return;
    if (!includeDataUris && DATA_URI_RE.test(raw)) return;
    const resolved = resolveUrl(raw, baseUrl);
    if (seen) {
      if (seen.has(resolved)) return;
      seen.add(resolved);
    }
    assets.push({
      url: raw,
      resolved,
      type: classify(property, atRule),
      property,
      atRule,
      source: sourceUrl,
    });
  };

  let m;

  // 1) url(...)
  URL_RE.lastIndex = 0;
  while ((m = URL_RE.exec(cssText))) {
    const raw = m[1] ?? m[2] ?? m[3] ?? '';
    const isImport = isAfterImport(cssText, m.index);
    const property = isImport ? '@import' : findDeclaration(cssText, m.index);
    const atRule   = isImport ? 'import'   : findAtRule(cssText, m.index);
    emit(raw, property, atRule);
  }

  // 2) @import "..." (bare string, not url())
  IMPORT_RE.lastIndex = 0;
  while ((m = IMPORT_RE.exec(cssText))) {
    emit(m[1] ?? m[2] ?? '', '@import', 'import');
  }

  // 3) image-set("...", "...") bare strings
  IMAGESET_RE.lastIndex = 0;
  while ((m = IMAGESET_RE.exec(cssText))) {
    const openIdx = m.index + m[0].length - 1;
    const inner = readBalancedParens(cssText, openIdx);
    if (!inner) continue;
    // strip url(...) so we don't double-count what pass 1 already caught
    const stripped = inner.replace(URL_RE, '');
    const STR_RE = /"([^"]*)"|'([^']*)'/g;
    let sm;
    while ((sm = STR_RE.exec(stripped))) {
      const raw = sm[1] ?? sm[2] ?? '';
      const property = findDeclaration(cssText, m.index);
      const atRule   = findAtRule(cssText, m.index);
      emit(raw, property, atRule);
    }
  }

  return assets;
}

/**
 * Extract assets from an array of sheets — shape matching your `fetchedSheets`
 * ({ url, resolved, text } | { raw, resolved, text } | { error }).
 * Each sheet's own resolved URL is used as its base, so relative paths
 * (e.g. ../fonts/x.woff2) resolve correctly per-sheet.
 */
export function extractCssAssetsFromSheets(sheets, options = {}) {
  const { dedupe = true, ...rest } = options;
  const all = [];
  const seen = dedupe ? new Set() : null;

  for (const sheet of sheets || []) {
    if (!sheet || sheet.error || typeof sheet.text !== 'string') continue;
    const sheetBase   = sheet.resolved || sheet.url || rest.baseUrl;
    const sheetSource = sheet.resolved || sheet.url || null;
    const found = extractCssAssets(sheet.text, {
      ...rest,
      baseUrl: sheetBase,
      sourceUrl: sheetSource,
      dedupe: false, // dedupe globally below
    });
    for (const a of found) {
      if (seen) {
        if (seen.has(a.resolved)) continue;
        seen.add(a.resolved);
      }
      all.push(a);
    }
  }
  return all;
}

/** Group by type for display: { import, font, image, other }. */
export function groupAssetsByType(assets) {
  const groups = { import: [], font: [], image: [], other: [] };
  for (const a of assets || []) {
    (groups[a.type] || groups.other).push(a);
  }
  return groups;
}

export default { extractCssAssets, extractCssAssetsFromSheets, groupAssetsByType };