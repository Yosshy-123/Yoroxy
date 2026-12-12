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
 * Bodies large enough to benefit are compressed (gzip and brotli,
 * node:zlib) and served by Accept-Encoding, with a strong ETag per
 * variant. Compression runs asynchronously off the start-up path: the
 * server listens immediately, and a request that accepts a compressed
 * variant waits for that variant rather than being served identity.
 * Cache-Control is no-cache throughout: URLs are not versioned, so
 * clients revalidate and get a 304 when nothing changed.
 *
 * Routing is case-sensitive and strict: /CONTAINER.HTML and
 * /container.html/ are not the page, they are 404s. One canonical URL
 * per resource keeps caches and the CSP story unambiguous.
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
 * Compressed variants, cached by content hash and compressibility for
 * the lifetime of one app: two servers over different trees never share
 * bodies, and the cache dies with the server that built it.
 */
function etagFor(body, encoding) {
  const hash = crypto.createHash('sha256').update(body).digest('base64url').slice(0, 27);
  return `"${hash}${encoding ? '-' + encoding : ''}"`;
}

function createVariantCache() {
  const cache = new Map(); // `${sha256}:${compressible}` -> variants

  function variantsFor(body, compressible) {
    const hash = crypto.createHash('sha256').update(body).digest('hex');
    const key = `${hash}:${compressible ? 1 : 0}`;
    let variants = cache.get(key);
    if (variants) return variants;
    variants = { identity: { body, etag: etagFor(body, '') }, ready: null };
    if (compressible && body.length >= COMPRESS_MIN_BYTES) {
      // Filled in asynchronously; sendVariant waits on `ready` when the
      // client accepts a compressed variant that is not built yet.
      variants.ready = Promise.all([
        compress(zlib.gzip, body, { level: 6 }).then((gzip) => {
          if (gzip.length < body.length) variants.gzip = { body: gzip, etag: etagFor(body, 'gzip') };
        }),
        compress(zlib.brotliCompress, body, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
        }).then((br) => {
          if (br.length < body.length) variants.br = { body: br, etag: etagFor(body, 'br') };
        }),
      ]).then(() => { variants.ready = null; }, () => { variants.ready = null; });
    }
    if (cache.size >= 128) cache.clear();
    cache.set(key, variants);
    return variants;
  }

  return { variantsFor };
}

function compress(fn, body, options) {
  return new Promise((resolve, reject) => {
    fn(body, options, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

/*
 * Picks the encoding the client accepts best. Rules (RFC 9110 12.5.3):
 * an explicit entry beats '*', a q of 0 refuses that encoding even when
 * '*' would allow it, identity is acceptable unless refused explicitly
 * or by '*;q=0' without an identity entry - but a listed compressed
 * coding is preferred over it, since listing one is asking for it - and
 * a q outside 0..1 makes
 * the entry invalid. Brotli wins ties as the smaller body. Returns
 * 'br' | 'gzip' | 'identity', or null when the client refuses
 * everything available. `available` says which compressed variants
 * exist (or are still being built).
 */
function pickEncoding(header, available) {
  if (typeof header !== 'string' || header.trim() === '') return 'identity';
  const explicit = new Map();
  for (const part of header.split(',')) {
    const [rawName, ...params] = part.trim().toLowerCase().split(';');
    const name = rawName.trim();
    if (name === '' || explicit.has(name)) continue;
    let q = 1;
    let valid = true;
    for (const param of params) {
      const p = param.trim();
      if (!p.startsWith('q=')) continue;
      const text = p.slice(2).trim();
      // qvalue: 0, 0.xxx, 1 or 1.000 - nothing else is a quality.
      if (!/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(text)) { valid = false; break; }
      q = Number(text);
    }
    if (valid) explicit.set(name, q);
  }
  const qualityOf = (name) => {
    if (explicit.has(name)) return explicit.get(name);
    if (explicit.has('*')) return explicit.get('*');
    if (name !== 'identity') return 0;
    // Identity is the fallback: acceptable, but below any compressed
    // coding the client actually listed with a positive q.
    const listed = ['br', 'gzip'].some((coding) => (explicit.get(coding) ?? 0) > 0);
    return listed ? 0.001 : 1;
  };
  const candidates = [
    ['br', available.br ? qualityOf('br') : 0],
    ['gzip', available.gzip ? qualityOf('gzip') : 0],
    ['identity', qualityOf('identity')],
  ].filter(([, q]) => q > 0);
  if (candidates.length === 0) return null;
  // Stable sort: equal q keeps the br > gzip > identity order above.
  candidates.sort((a, b) => b[1] - a[1]);
  return candidates[0][0];
}

async function sendVariant(req, res, variants, contentType) {
  try {
    await sendVariantInner(req, res, variants, contentType);
  } catch {
    if (!res.headersSent) res.status(500).json({ error: 'internal error' });
    else res.destroy();
  }
}

async function sendVariantInner(req, res, variants, contentType) {
  // A compressed variant may still be building; a client that accepts
  // one waits for it instead of silently getting identity.
  if (variants.ready && typeof req.headers['accept-encoding'] === 'string') {
    const wanted = pickEncoding(req.headers['accept-encoding'], { br: true, gzip: true });
    if (wanted === 'br' || wanted === 'gzip') await variants.ready;
  }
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
  app.enable('case sensitive routing');
  app.enable('strict routing');
  app.use(securityHeaders);
  const { variantsFor } = createVariantCache();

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
      app.get(route, (req, res) => {
        if (ext === '.svg') {
          // An SVG is a document that can carry script; served from this
          // origin it must not run any when navigated to directly.
          res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        }
        if (ext === '.css') {
          // The sandboxed interface document has an opaque origin; its
          // stylesheet fetch is cross-origin by construction (see
          // security-headers.js).
          res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        }
        sendVariant(req, res, variants, contentType);
      });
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
