/*
 * The Express app: the shell and internal pages (with their CSP) and the
 * static assets.
 *
 *   - HTML pages are served from memory (pages/page-registry.js builds
 *     them) so that no page can be delivered without its
 *     Content-Security-Policy;
 *   - static files come from exactly two directories, /assets and
 *     /scramjet, preloaded into memory at start-up. Nothing else under
 *     public/ is reachable, whatever its extension: an allow-list of
 *     directories rather than a deny-list of file types. Dotfiles are
 *     skipped and the base64 wasm source is never served;
 *   - /sw.js serves the service worker script (public/scramjet/sw.js) at
 *     the root, because the worker must control the root scope;
 *   - /scramjet/scramjet.wasm is decoded from its base64 source at
 *     start-up (the repository holds text files only); a corrupt source
 *     fails the start-up instead of a later request.
 *
 * Bodies large enough to benefit are compressed once at start-up (gzip
 * and brotli, node:zlib) and served by Accept-Encoding, with a strong
 * ETag per variant. Cache-Control is no-cache throughout: URLs are not
 * versioned, so clients revalidate and get a 304 when nothing changed.
 *
 * Express serves nothing of its own accord beyond this: Wisp (/wisp/) is
 * a WebSocket upgrade handled in create-server.js, and there is no CORS
 * middleware on purpose - every page that loads these assets is on this
 * same origin.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import express from 'express';
import { notFound, expressErrorHandler } from './error-handlers.js';
import { securityHeaders } from './security-headers.js';

const STATIC_DIRS = ['assets', 'scramjet'];
const COMPRESS_MIN_BYTES = 1024;
const CONTENT_TYPES = Object.freeze({
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
});
const COMPRESSIBLE = new Set(['.js', '.css', '.wasm', '.json', '.svg', '.txt']);

/*
 * Compressed variants are cached by content hash across createApp calls:
 * the test suite builds many servers over the same public/ tree, and
 * recompressing the multi-megabyte bundles each time would dominate it.
 */
const variantCache = new Map(); // sha256 -> variants

function etagFor(body, encoding) {
  const hash = crypto.createHash('sha256').update(body).digest('base64url').slice(0, 27);
  return `"${hash}${encoding ? '-' + encoding : ''}"`;
}

/** { identity: {body, etag}, gzip?: {...}, br?: {...} } for one body. */
function variantsFor(body, compressible) {
  const key = crypto.createHash('sha256').update(body).digest('hex');
  let variants = variantCache.get(key);
  if (variants) return variants;
  variants = { identity: { body, etag: etagFor(body, '') } };
  if (compressible && body.length >= COMPRESS_MIN_BYTES) {
    const gzip = zlib.gzipSync(body, { level: 6 });
    if (gzip.length < body.length) variants.gzip = { body: gzip, etag: etagFor(body, 'gzip') };
    const br = zlib.brotliCompressSync(body, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
    });
    if (br.length < body.length) variants.br = { body: br, etag: etagFor(body, 'br') };
  }
  if (variantCache.size >= 128) variantCache.clear();
  variantCache.set(key, variants);
  return variants;
}

/*
 * Picks the encoding the client accepts best (q values honoured; brotli
 * wins ties as the smaller body). Returns 'br' | 'gzip' | 'identity',
 * or null when the client refuses everything we have.
 */
function pickEncoding(header, variants) {
  if (!variants.gzip && !variants.br) return 'identity';
  if (typeof header !== 'string' || header === '') return 'identity';
  const quality = { br: 0, gzip: 0, identity: 1, '*': 0 };
  let identityListed = false;
  for (const part of header.split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const value = q ? Number(q.slice(2)) : 1;
    if (!(name in quality) || Number.isNaN(value)) continue;
    quality[name] = value;
    if (name === 'identity') identityListed = true;
  }
  if (!identityListed && quality['*'] === 0 && (quality.br > 0 || quality.gzip > 0)) {
    quality.identity = 0; // an explicit compressed list without identity
  }
  const candidates = [
    ['br', variants.br ? Math.max(quality.br, quality['*']) : 0],
    ['gzip', variants.gzip ? Math.max(quality.gzip, quality['*']) : 0],
    ['identity', Math.max(quality.identity, quality['*'])],
  ].filter(([, q]) => q > 0);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b[1] - a[1]);
  return candidates[0][0];
}

function sendVariant(req, res, variants, contentType) {
  const encoding = pickEncoding(req.headers['accept-encoding'], variants);
  if (encoding === null) {
    res.status(406).json({ error: 'not acceptable' });
    return;
  }
  const variant = variants[encoding];
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('ETag', variant.etag);
  if (variants.gzip || variants.br) res.setHeader('Vary', 'Accept-Encoding');
  if (encoding !== 'identity') res.setHeader('Content-Encoding', encoding);
  const ifNoneMatch = req.headers['if-none-match'];
  if (typeof ifNoneMatch === 'string') {
    const tags = ifNoneMatch.split(',').map((t) => t.trim().replace(/^W\//, ''));
    if (tags.includes('*') || tags.includes(variant.etag)) {
      res.status(304).end();
      return;
    }
  }
  res.setHeader('Content-Length', variant.body.length);
  res.end(req.method === 'HEAD' ? undefined : variant.body);
}

function listFiles(dir, base = dir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out; // a missing static directory serves nothing
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

/*
 * The Scramjet wasm, decoded and validated at start-up. Returns null
 * when there is no base64 source (a fixture tree); a source that exists
 * but does not decode to a wasm module throws.
 */
function loadWasm(publicDir) {
  const source = path.join(publicDir, 'scramjet', 'scramjet.wasm.b64');
  let text;
  try {
    text = fs.readFileSync(source, 'utf8');
  } catch {
    return null;
  }
  if (!/^[A-Za-z0-9+/=\s]+$/.test(text)) {
    throw new Error('scramjet/scramjet.wasm.b64 is not valid base64');
  }
  const body = Buffer.from(text, 'base64');
  if (body.length < 4 || body[0] !== 0x00 || body[1] !== 0x61 || body[2] !== 0x73 || body[3] !== 0x6d) {
    throw new Error('scramjet/scramjet.wasm.b64 does not decode to a WebAssembly module');
  }
  return body;
}

/**
 * @param {{ publicDir: string, pages: { pages: Map, routes: Map } }} deps
 *   `pages` is the result of buildShellPages().
 */
export function createApp({ publicDir, pages }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);

  for (const [urlPath, rel] of pages.routes) {
    const page = pages.pages.get(rel);
    const variants = variantsFor(Buffer.from(page.html, 'utf8'), true);
    app.get(urlPath, (req, res) => {
      res.setHeader('Content-Security-Policy', page.csp);
      // The header twin of frame-ancestors, for browsers that honour
      // only X-Frame-Options.
      res.setHeader('X-Frame-Options', page.framed ? 'SAMEORIGIN' : 'DENY');
      sendVariant(req, res, variants, 'text/html; charset=utf-8');
    });
  }

  const wasm = loadWasm(publicDir);
  if (wasm) {
    const variants = variantsFor(wasm, true);
    app.get('/scramjet/scramjet.wasm', (req, res) => {
      sendVariant(req, res, variants, 'application/wasm');
    });
  }

  for (const dir of STATIC_DIRS) {
    for (const rel of listFiles(path.join(publicDir, dir))) {
      if (rel.endsWith('.b64')) continue; // sources, not served files
      const body = fs.readFileSync(path.join(publicDir, dir, rel));
      const ext = path.extname(rel).toLowerCase();
      const variants = variantsFor(body, COMPRESSIBLE.has(ext));
      const contentType = CONTENT_TYPES[ext] || 'application/octet-stream';
      // File names are literal paths, not Express patterns.
      const route = `/${dir}/${rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`;
      app.get(route, (req, res) => sendVariant(req, res, variants, contentType));
    }
  }

  /*
   * The service worker script at the root path, with the header that
   * allows its root scope. It is one of the preloaded static files;
   * when it does not exist the route simply is not registered (404).
   */
  const swPath = path.join(publicDir, 'scramjet', 'sw.js');
  if (fs.existsSync(swPath)) {
    const variants = variantsFor(fs.readFileSync(swPath), true);
    app.get('/sw.js', (req, res) => {
      res.setHeader('Service-Worker-Allowed', '/');
      sendVariant(req, res, variants, 'text/javascript; charset=utf-8');
    });
  }

  app.use(notFound);
  app.use(expressErrorHandler);
  return app;
}
