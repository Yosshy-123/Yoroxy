/*
 * The plain-HTTP request handler: the shell and internal pages (with
 * their CSP) and the static assets. Routing is a Map from exact URL path
 * to a preloaded body, matched case-sensitively: /CONTAINER.HTML and
 * /container.html/ are not the page, they are 404s. One canonical URL
 * per resource keeps caches and the CSP story unambiguous. Only GET and
 * HEAD are served; another method on a known resource (or OPTIONS *)
 * is a 405, on an unknown path a 404. Wisp (/wisp/) is a WebSocket
 * upgrade handled in create-server.js, and there are no CORS headers on
 * purpose - every page that loads these assets is on this same origin.
 *
 *   - HTML pages are served from memory (pages/page-registry.js builds
 *     them) so that no page can be delivered without its
 *     Content-Security-Policy;
 *   - static files come from exactly the served directories
 *     (static-dirs.js: the asset bundles under /assets/dist and the
 *     vendored files under /scramjet), preloaded into memory at
 *     start-up. Nothing else under public/ is reachable, whatever its
 *     extension - the asset sources under assets/js/ and assets/css/
 *     included: an allow-list of directories rather than a deny-list
 *     of file types. Dotfiles are skipped;
 *   - /sw.js serves the service worker script (public/scramjet/sw.js) at
 *     the root, because the worker must control the root scope;
 *   - the wasm modules (/scramjet/scramjet.wasm and
 *     /scramjet/libcurl.wasm) are validated at start-up; a corrupt
 *     module fails the start-up instead of a later request.
 *
 * Bodies large enough to benefit are compressed (gzip and brotli,
 * node:zlib) and served by Accept-Encoding, with a strong ETag per
 * variant. A variant is built on the first request that selects it -
 * only that encoding, only that file - and cached on the entry for the
 * life of the server, so start-up compresses nothing and a first visit
 * pays for the files it actually fetches. The content hash behind the
 * ETag and the version check is likewise computed once, on first use.
 *
 * Caching: a static asset requested with a `v` query parameter equal
 * to its content-hash version (`?v=<hash>`, see versionHashOf in
 * static-dirs.js) is immutable for a year - the URL changes when the
 * content does. A mismatched or invented `v` gets no-cache instead,
 * so a stale version URL can never pin a body it does not name.
 * /sw.js is no-cache the same way. Pages are private, no-cache: a
 * page body and its CSP spell the origin the page was requested from
 * (pages/csp.js), so the response depends on the Host header - and,
 * behind a trusted proxy, on X-Forwarded-Host / X-Forwarded-Proto -
 * which the Vary header names (only the headers actually read: with
 * no trusted proxy the forwarded ones are ignored and not named).
 * Private keeps a shared cache from storing one host's rendering at
 * all; the client's own cache revalidates and gets a 304 when
 * nothing changed. The query string is otherwise ignored; it never
 * selects a different body.
 *
 * The large vendored bodies a first web navigation needs (both wasm
 * modules, scramjet.js, libcurl.js) have both compressed variants
 * built once the server is listening and idle
 * (prewarmLargeVariants): brotli is offered only in secure contexts,
 * so a plain-HTTP first navigation asks for gzip instead, and
 * neither should pay the compression. Start-up itself still
 * compresses nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { notFound, sendJsonError } from './error-handlers.js';
import { applyAssetHeaders, applyPageHeaders } from './security-headers.js';
import { SERVED_DIRS, VERSION_HASH_LENGTH } from './static-dirs.js';
import { clientKey, hasDuplicateHost, isMissingHost, isSecureRequest, requestOrigin } from './request-guard.js';
import { count } from './metrics.js';
// Below this, compression costs more in headers and CPU than it saves.
const COMPRESS_MIN_BYTES = 1024;
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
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
// The large bodies a first web navigation needs, prewarmed after listen.
const PREWARM_PATHS = [
  '/scramjet/libcurl.wasm',
  '/scramjet/scramjet.wasm',
  '/scramjet/scramjet.js',
  '/scramjet/libcurl.js',
];

/*
 * One servable body. `variants` fills in lazily: identity is always
 * there, a compressed variant appears when a request first selects it,
 * and null records "built, but not smaller than identity" so it is not
 * rebuilt. `pending` coalesces concurrent first requests for the same
 * variant into one compression. The content hash every variant's
 * ETag and the version check derive from is computed once, on
 * first use.
 */
function createEntry(body, contentType, { compressible = false, page = false, container = false, versionable = false, stylesheet = false, headers = [] } = {}) {
  return {
    body,
    contentType,
    compressible: compressible && body.length >= COMPRESS_MIN_BYTES,
    page,
    container,
    versionable,
    stylesheet,
    headers,
    // The body's SHA-256 (hex), computed once on first use and
    // shared by the ETag and the version hash: hashing a multi-MB
    // wasm twice, once per purpose, is startup work for nothing.
    hash: null,
    variants: { identity: body, br: undefined, gzip: undefined },
    pending: new Map(),
  };
}

function hashOfEntry(entry) {
  if (entry.hash === null) {
    entry.hash = crypto.createHash('sha256').update(entry.body).digest('hex');
  }
  return entry.hash;
}

function etagFor(entry, encoding) {
  const base = Buffer.from(hashOfEntry(entry), 'hex').toString('base64url').slice(0, 27);
  return `"${base}${encoding === 'identity' ? '' : '-' + encoding}"`;
}

function compress(fn, body, options) {
  return new Promise((resolve, reject) => {
    fn(body, options, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

/*
 * Brotli quality 5 and gzip level 6. Measured on the two large
 * vendored scripts (227 KB and 238 KB): brotli 6 makes the brotli
 * body a further 0.5-1.4% smaller and gzip 9 the gzip body a further
 * 0.1-0.6% smaller, each at longer compression time, which the first
 * request for a file would pay. Returns the compressed body, or null
 * when it is not smaller than identity (or compression failed): the
 * variant then does not exist and identity is served instead.
 */
function buildVariant(entry, encoding) {
  const existing = entry.variants[encoding];
  if (existing !== undefined) return Promise.resolve(existing);
  let pending = entry.pending.get(encoding);
  if (pending) return pending;
  const built = encoding === 'br'
    ? compress(zlib.brotliCompress, entry.body, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
    })
    : compress(zlib.gzip, entry.body, { level: 6 });
  pending = built.then(
    (out) => (out.length < entry.body.length ? out : null),
    () => null,
  ).then((variant) => {
    entry.variants[encoding] = variant;
    entry.pending.delete(encoding);
    return variant;
  });
  entry.pending.set(encoding, pending);
  return pending;
}

/*
 * Picks the encoding the client accepts best. Rules (RFC 9110 12.5.3):
 * an explicit entry beats '*', a q of 0 refuses that encoding even when
 * '*' would allow it, identity is acceptable unless refused explicitly
 * or by '*;q=0' without an identity entry - but a listed compressed
 * coding is preferred over it, since listing one is asking for it - and
 * a q outside 0..1 makes the entry invalid. Brotli wins ties as the
 * smaller body. Returns 'br' | 'gzip' | 'identity', or null when the
 * client refuses everything available. `available` says which
 * compressed variants may be selected: one not built yet counts as
 * available, one known not to beat identity does not.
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

async function sendEntry(req, res, entry, version, secure, varyHeaders) {
  const acceptEncoding = req.headers['accept-encoding'];
  // Which compressed variants may still be selected. A variant
  // found not to beat identity is struck from this set and the
  // choice is made again, so the other coding the client offered
  // is tried before identity (or a 406) settles it.
  const available = {
    br: entry.compressible && entry.variants.br !== null,
    gzip: entry.compressible && entry.variants.gzip !== null,
  };
  let encoding = pickEncoding(acceptEncoding, available);
  if (encoding === null) {
    sendJsonError(req, res, 406, 'not acceptable');
    return;
  }

  // Headers go on only once the response is known to be this entry:
  // a 406 carries the error body's headers and nothing of the page's
  // (no CSP, no Permissions-Policy). sendJsonError also strips
  // anything already set, but not setting them is the clearer rule.
  //
  // A 304 carries only the header fields RFC 9110 15.4.5 names for
  // it that this server sends (Cache-Control, ETag, Vary; Date is
  // Node's) plus the security headers: representation metadata
  // (Content-Type, Content-Encoding, Service-Worker-Allowed)
  // describes a body the 304 does not carry, and a cache updating
  // its stored response from the 304 keeps the stored values.
  const applyHeaders = (forEncoding, { notModified = false } = {}) => {
    if (entry.page) applyPageHeaders(res, { container: entry.container, secure });
    else applyAssetHeaders(res, { stylesheet: entry.stylesheet });
    for (const [name, value] of entry.headers) {
      if (notModified && name !== 'Content-Security-Policy' && name !== 'X-Frame-Options') continue;
      res.setHeader(name, value);
    }
    if (!notModified) res.setHeader('Content-Type', entry.contentType);
    const immutable = entry.versionable && version !== null &&
      version === hashOfEntry(entry).slice(0, VERSION_HASH_LENGTH);
    // A page spells the requested origin into its body and CSP, so a
    // shared cache must not store it for another host to be served;
    // private, no-cache still lets the client's own cache revalidate.
    res.setHeader('Cache-Control',
      immutable ? IMMUTABLE_CACHE_CONTROL : entry.page ? 'private, no-cache' : 'no-cache');
    res.setHeader('ETag', etagFor(entry, forEncoding));
    const vary = [];
    if (entry.compressible) vary.push('Accept-Encoding');
    if (entry.page) vary.push(...varyHeaders);
    if (vary.length) res.setHeader('Vary', vary.join(', '));
    if (!notModified && forEncoding !== 'identity') res.setHeader('Content-Encoding', forEncoding);
  };

  // Revalidation is answered before any compression variant is built:
  // the ETag is a function of the body hash and the encoding, so a
  // matching If-None-Match needs no variant to exist yet, and a first
  // request that revalidates must not pay for compressing a body it
  // will not receive.
  const ifNoneMatch = req.headers['if-none-match'];
  if (typeof ifNoneMatch === 'string') {
    const etag = etagFor(entry, encoding);
    const tags = ifNoneMatch.split(',').map((t) => t.trim().replace(/^W\//, ''));
    if (tags.includes('*') || tags.includes(etag)) {
      applyHeaders(encoding, { notModified: true });
      res.statusCode = 304;
      res.end();
      return;
    }
  }

  let body = entry.body;
  while (encoding !== 'identity') {
    // The first request to select a variant waits for that one
    // compression rather than silently getting identity.
    body = await buildVariant(entry, encoding);
    if (body !== null) break;
    // The variant does not beat identity, so it does not exist:
    // strike only that coding and choose again - the other coding
    // may shrink the body where this one did not, and identity is
    // the fallback only when no acceptable coding remains.
    available[encoding] = false;
    encoding = pickEncoding(acceptEncoding, available);
    if (encoding === null) {
      sendJsonError(req, res, 406, 'not acceptable');
      return;
    }
    body = entry.body;
  }

  applyHeaders(encoding);
  res.setHeader('Content-Length', body.length);
  res.end(req.method === 'HEAD' ? undefined : body);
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
 * A wasm module under public/scramjet/, validated at start-up.
 * Returns null when there is no module (a fixture tree); a module
 * that exists but does not validate throws. Validation is the
 * engine's own (WebAssembly.validate): a truncated or corrupt
 * module fails the start-up here, before it can fail in a
 * visitor's browser.
 */
function loadWasm(publicDir, name) {
  const source = path.join(publicDir, 'scramjet', `${name}.wasm`);
  let body;
  try {
    body = fs.readFileSync(source);
  } catch {
    return null;
  }
  if (!WebAssembly.validate(body)) {
    throw new Error(`scramjet/${name}.wasm is not a WebAssembly module`);
  }
  return body;
}

/*
 * Splits a request target into the exact path to route on and the value
 * of its `v` version parameter (null when there is none; a bare `v`
 * counts as the empty value). The path is matched raw, never
 * percent-decoded: file names are literal paths, so an encoded spelling
 * of one is a different path and a 404. Absolute-form targets
 * (http://host/path, as a proxy would send) route on their path part.
 */
function parseTarget(url) {
  let target = typeof url === 'string' ? url : '';
  if (target.startsWith('http://') || target.startsWith('https://')) {
    try {
      const parsed = new URL(target);
      target = parsed.pathname + parsed.search;
    } catch {
      return { pathname: target, version: null };
    }
  }
  const queryAt = target.indexOf('?');
  if (queryAt === -1) return { pathname: target, version: null };
  const query = target.slice(queryAt + 1);
  const match = /(?:^|&)v(?:=([^&]*))?(?:&|$)/.exec(query);
  return {
    pathname: target.slice(0, queryAt),
    version: match ? (match[1] ?? '') : null,
  };
}

/**
 * Builds the route table and returns the (req, res) handler for plain
 * HTTP requests.
 *
 * @param {{ publicDir: string, pages: { pages: Map, routes: Map } }} deps
 *   `pages` is the result of buildShellPages().
 */
export function createRequestHandler({ publicDir, pages, trustedProxy = 0, trustedProxySources = null, staticLimiter = null }) {
  const routes = new Map();

  /*
   * A page body depends on the origin it was requested from: the CSP
   * spells that origin next to 'self' (pages/csp.js). Entries are
   * therefore built per (page, origin) and cached; the cache is
   * bounded because the origin comes from the Host header, which a
   * client can vary at will. The origin-less rendering is the entry
   * for a request whose host cannot be spelled (requestOrigin null).
   */
  const pageEntries = new Map(); // `${rel}\n${origin}` -> entry
  const PAGE_ENTRY_LIMIT = 64;
  function pageEntry(rel, origin) {
    const key = `${rel}\n${origin ?? ''}`;
    let entry = pageEntries.get(key);
    if (entry) {
      pageEntries.delete(key);
      pageEntries.set(key, entry); // most recently used last
      return entry;
    }
    const page = pages.pages.get(rel);
    const rendered = origin ? page.render(origin) : { html: page.html, csp: page.csp };
    entry = createEntry(Buffer.from(rendered.html, 'utf8'), 'text/html; charset=utf-8', {
      compressible: true,
      page: true,
      container: rel === 'container.html',
      headers: [
        ['Content-Security-Policy', rendered.csp],
        // The header twin of frame-ancestors, for browsers that
        // honour only X-Frame-Options.
        ['X-Frame-Options', page.framed ? 'SAMEORIGIN' : 'DENY'],
      ],
    });
    pageEntries.set(key, entry);
    if (pageEntries.size > PAGE_ENTRY_LIMIT) {
      pageEntries.delete(pageEntries.keys().next().value);
    }
    return entry;
  }
  const pageRoutes = new Map(); // urlPath -> rel
  for (const [urlPath, rel] of pages.routes) pageRoutes.set(urlPath, rel);

  for (const name of ['scramjet', 'libcurl']) {
    const wasm = loadWasm(publicDir, name);
    if (wasm) {
      routes.set(`/scramjet/${name}.wasm`, createEntry(wasm, 'application/wasm', {
        compressible: true,
        versionable: true,
      }));
    }
  }

  let swBody = null;
  for (const [dir, urlPrefix] of SERVED_DIRS) {
    for (const rel of listFiles(path.join(publicDir, dir))) {
      if (dir === 'scramjet' && (rel === 'scramjet.wasm' || rel === 'libcurl.wasm')) continue; // registered above, validated
      const body = fs.readFileSync(path.join(publicDir, dir, rel));
      if (dir === 'scramjet' && rel === 'sw.js') swBody = body;
      const ext = path.extname(rel).toLowerCase();
      const headers = [];
      if (ext === '.svg') {
        // An SVG is a document that can carry script; served from this
        // origin it must not run any when navigated to directly.
        headers.push(['Content-Security-Policy', "default-src 'none'; sandbox"]);
      }
      routes.set(`${urlPrefix}/${rel}`, createEntry(body, CONTENT_TYPES[ext] || 'application/octet-stream', {
        compressible: COMPRESSIBLE.has(ext),
        versionable: true,
        // The sandboxed interface document has an opaque origin; its
        // stylesheet fetch is cross-origin by construction (see
        // security-headers.js).
        stylesheet: ext === '.css',
        headers,
      }));
    }
  }

  /*
   * The service worker script at the root path, with the header that
   * allows its root scope. It is one of the preloaded static files;
   * when it does not exist the route simply is not registered (404).
   * It is never immutable: the registration URL is stable, so an update
   * check must always be able to see a new script.
   */
  if (swBody !== null) {
    routes.set('/sw.js', createEntry(swBody, 'text/javascript; charset=utf-8', {
      compressible: true,
      headers: [['Service-Worker-Allowed', '/']],
    }));
  }

  // The request headers a page rendering actually depends on, for
  // Vary: the Host always (it is the fallback origin), the forwarded
  // pair only when a trusted proxy makes them readable. Naming a
  // header the server ignores would split caches for nothing.
  const pageVaryHeaders = trustedProxy > 0
    ? ['Host', 'X-Forwarded-Host', 'X-Forwarded-Proto']
    : ['Host'];

  function handleRequest(req, res) {
    // The per-client request rate (create-server.js) is charged
    // before routing, so malformed and unknown-path requests cost
    // the same as real ones and cannot be used to bypass it.
    if (staticLimiter) {
      const key = clientKey(req, trustedProxy, trustedProxySources);
      if (!staticLimiter.take(key)) {
        count('http_rate_refused');
        res.setHeader('Retry-After', String(staticLimiter.retryAfterSeconds(key)));
        sendJsonError(req, res, 429, 'too many requests');
        return;
      }
    }
    // A duplicate or missing Host header is refused before routing:
    // which host the request was for is ambiguous or unstated (see
    // request-guard.js).
    if (hasDuplicateHost(req) || isMissingHost(req)) {
      sendJsonError(req, res, 400, 'bad request');
      return;
    }
    const { pathname, version } = parseTarget(req.url);
    const pageRel = pageRoutes.get(pathname);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      // A known resource with a wrong method is a 405 naming the
      // methods it does take; an unknown path is a 404 whatever the
      // method. The asterisk-form target (OPTIONS *, RFC 9110
      // 9.3.7) asks about the server as a whole, so it is answered
      // like a known resource: 405 with the methods served, never
      // a CORS grant. No CORS headers either way. The method is
      // judged before any page entry is built: a refused method
      // must not spend a rendering (or a slot in the bounded entry
      // cache) on a body it will never receive.
      if (pageRel !== undefined || routes.has(pathname) ||
          (req.method === 'OPTIONS' && pathname === '*')) {
        res.setHeader('Allow', 'GET, HEAD');
        sendJsonError(req, res, 405, 'method not allowed');
      } else {
        notFound(req, res);
      }
      return;
    }
    const entry = pageRel !== undefined
      ? pageEntry(pageRel, requestOrigin(req, trustedProxy, trustedProxySources))
      : routes.get(pathname);
    if (!entry) {
      notFound(req, res);
      return;
    }
    // HSTS rides only on a page the client reached over HTTPS,
    // directly or through a trusted proxy reporting the scheme it
    // terminated (request-guard.js counts the hops).
    sendEntry(req, res, entry, version, isSecureRequest(req, trustedProxy, trustedProxySources), pageVaryHeaders).catch(() => {
      sendJsonError(req, res, 500, 'internal error');
    });
  }

  /*
   * Builds both compressed variants of the large vendored bodies a
   * first web navigation fetches, one at a time so the compression
   * does not compete with itself for the thread pool. Brotli is
   * offered only in secure contexts, so the gzip variant is the one
   * a plain-HTTP first navigation selects. Called by
   * create-server.js once the server is listening and idle; a
   * variant a request built meanwhile is reused, and a body that
   * does not exist is skipped.
   */
  handleRequest.prewarmLargeVariants = async () => {
    for (const urlPath of PREWARM_PATHS) {
      const entry = routes.get(urlPath);
      if (!entry || !entry.compressible) continue;
      await buildVariant(entry, 'br');
      await buildVariant(entry, 'gzip');
    }
  };

  return handleRequest;
}
