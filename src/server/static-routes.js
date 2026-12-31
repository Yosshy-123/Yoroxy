/*
 * The plain-HTTP request handler: the shell and internal pages (with
 * their CSP) and the static assets. Routing is a Map from exact URL path
 * to a preloaded body, matched case-sensitively: /CONTAINER.HTML and
 * /container.html/ are not the page, they are 404s. One canonical URL
 * per resource keeps caches and the CSP story unambiguous. Only GET and
 * HEAD are served; another method on a known resource (or OPTIONS *)
 * is a 405, on an unknown path a 404. An absolute-form request
 * target (RFC 9112 3.2.2) is accepted as an origin server must:
 * its authority replaces the Host header and its raw path routes,
 * dot segments unresolved, exactly as the same path in
 * origin-form would. A malformed absolute-form target is a 400.
 * Wisp (/wisp/) is a WebSocket
 * upgrade handled in create-server.js, and there are no CORS headers on
 * purpose - every page that loads these assets is on this same origin.
 * A proxied address (/sj/..., the client's PROXY_PREFIX) is normally
 * answered by the service worker before it reaches this server; one
 * that arrives here as a document navigation - the worker gone or
 * not yet controlling the tab - is redirected to the shell's error
 * page (sw-failed) instead of the bare 404 JSON, which a tab would
 * show as its page. A request that is not a document navigation (a
 * fetch, a subresource, a download) keeps the 404: the error page
 * as a fetch body, or saved as a download, would be a worse answer
 * than the refusal.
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
 *     of file types. Dotfiles are skipped; a non-dot symlink or
 *     special file (a FIFO, a socket, a device) anywhere the
 *     start-up reads - a served directory, a page's script, a wasm
 *     module - is a start-up error naming it, never followed,
 *     silently skipped, or read in a way that could block;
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
 * ETag and the version check is likewise computed once - at prewarm
 * for the large bodies below, on first use for the rest -
 * so a first request for one of those bodies does not pay a
 * synchronous SHA-256 over it on the event loop.
 * Page entries are per requested origin, so a client varying its
 * Host header can ask for a fresh page compression per name; the
 * number of compressions running or waiting process-wide is
 * therefore bounded (buildVariant), and a request past that bound
 * is served the identity body instead of queueing without limit
 * behind the zlib thread pool - or a 503 with Retry-After when
 * the client refused identity, since a retry once the gate has
 * room can succeed where a 406 would say nothing acceptable
 * exists.
 *
 * In local mode the plain-HTTP routes are gated on the local user
 * (isLocalUser, request-guard.js) exactly as the Wisp upgrade is
 * (wisp-gateway.js): a rebound name resolving to loopback gets a
 * 403 for the shell and assets too, not just for the proxy. The
 * shell is useless without the upgrade, but serving it to that
 * name would still hand a cross-site page this origin's pages
 * and assets to read; local mode is for the person on this
 * machine, on every route.
 *
 * Caching: a static asset requested with a `v` query parameter equal
 * to its content-hash version (`?v=<hash>`, see versionHashOf in
 * static-dirs.js) is immutable for a year - the URL changes when the
 * content does. A mismatched or invented `v` gets no-cache instead,
 * so a stale version URL can never pin a body it does not name.
 * A repeated `v` is judged on its first occurrence alone, so
 * `?v=<hash>&v=wrong` is immutable and `?v=wrong&v=<hash>` is
 * no-cache. Revalidation is by ETag only (If-Match /
 * If-None-Match, judged before the method, existence and
 * content negotiation - preconditionOutcome below): there is
 * no Last-Modified, the date preconditions (If-Modified-Since,
 * If-Unmodified-Since) are ignored, and Range / If-Range are
 * ignored with no Accept-Ranges advertised, so a range request
 * gets the whole body with a 200.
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
 * The large bodies a first visit needs (the shell bundles, then
 * both wasm modules, scramjet.js, libcurl.js and the
 * controller-host bundle) have both compressed variants
 * built and their content hash computed once the server is
 * listening and idle (prewarmLargeVariants): brotli is offered only
 * in secure contexts, so a plain-HTTP first visit asks for
 * gzip instead, and neither should pay the compression - or the
 * hash. Start-up itself still compresses nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { notFound, refuseSocket, sendJsonError } from './error-handlers.js';
import { errorLimited } from './log-limit.js';
import { applyAssetHeaders, applyPageHeaders } from './security-headers.js';
import { SERVED_DIRS, VERSION_HASH_LENGTH } from './static-dirs.js';
import { clientKey, hasDuplicateHost, hasInvalidHost, hasUnsupportedHttpVersion, isLocalUser, isMissingHost, isSecureRequest, parseRequestTarget, requestOrigin } from './request-guard.js';
import { count } from './metrics.js';
// Below this, compression costs more in headers and CPU than it saves.
const COMPRESS_MIN_BYTES = 1024;
// Bodies are written in slices of this size, waiting for drain
// between them and for the last slice to flush (writeBody
// below), instead of one res.end(body): a single multi-megabyte
// chunk counts into the socket's bytesWritten whole the moment
// it is handed over and sits in writableLength at its full
// length until it has flushed entire, so neither backpressure
// nor the response-flush stall deadline (create-server.js,
// which judges progress by bytesWritten advancing while bytes
// stay buffered) can see a slow reader progressing through it -
// a reader draining steadily would look exactly like one that
// stopped. Slices are views on the cached body, not copies.
// The size is a design choice: large enough that a shell asset
// is a handful of writes, small enough that flushing progress
// is visible well inside the stall window at any reader speed
// worth keeping.
const BODY_WRITE_CHUNK_BYTES = 64 * 1024;
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
/* The served directories hold exactly these kinds of file: the asset
 * bundles (js/css) and the vendored modules (js/wasm). Anything else
 * placed there is served as application/octet-stream below. */
const CONTENT_TYPES = Object.freeze({
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
});
const COMPRESSIBLE = new Set(['.js', '.css', '.wasm']);
// The large bodies a first visit needs, prewarmed after listen, in
// the order it needs them: the shell bundles, then the vendored
// bodies and the controller-host bundle a first web navigation loads.
const PREWARM_PATHS = [
  '/assets/dist/container.js',
  '/assets/dist/newtab.js',
  '/scramjet/libcurl.wasm',
  '/scramjet/scramjet.wasm',
  '/scramjet/scramjet.js',
  '/scramjet/libcurl.js',
  '/assets/dist/controller-host.js',
];

/*
 * One servable body. `variants` fills in lazily: identity is always
 * there, a compressed variant appears when a request first selects it,
 * and null records exactly one thing - "built, but not smaller than
 * identity" - so it is not rebuilt. A build the compression gate
 * refused and a build zlib failed are not recorded at all: both are
 * transient, and caching either as null would retire the variant
 * for the life of the entry. `pending` coalesces concurrent first
 * requests for the same variant into one compression. The content
 * hash every variant's ETag and the version check derive from is
 * computed once: at prewarm for the large bodies, on
 * first use for the rest.
 */
function createEntry(body, contentType, { compressible = false, page = false, container = false, versionable = false, stylesheet = false, headers = [], hash = null } = {}) {
  return {
    body,
    contentType,
    compressible: compressible && body.length >= COMPRESS_MIN_BYTES,
    page,
    container,
    versionable,
    stylesheet,
    headers,
    // The body's SHA-256 (hex), computed once (hashOfEntry) and
    // shared by the ETag and the version hash: hashing a multi-MB
    // wasm twice, once per purpose, is work for nothing. A page
    // entry is preset instead with a hash of its template and
    // rendered policy (pageEntry below): its body differs per
    // requested origin only in the policy meta element, so
    // hashing the whole body per Host header a client varies
    // is synchronous work for an ETag the template hash and
    // the policy already determine. Page entries are never
    // versionable, so no version hash reads the preset.
    hash,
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

/*
 * Precondition evaluation (RFC 9110 13.2.2), shared by the paths
 * that select an encoding and the ones that do not. `candidates`
 * is the list of { encoding, etag } the precondition is judged
 * against: the one selected encoding when a body will be served
 * (sendEntry), every variant that could be served when none will
 * be - an unknown path (no candidates at all), a method this
 * server does not serve, or a negotiation that found nothing
 * acceptable - because in those cases no encoding is selected for
 * the precondition to name, and answering 404/405/406 first would
 * report a routing, method or negotiation outcome for a request
 * whose precondition already failed. If-Match is judged first,
 * strongly (a weak tag never matches, "*" matches only when a
 * current representation exists) and a failure answers 412 at
 * once; a passing If-Match does not suppress If-None-Match,
 * which is judged next, weakly (the weak prefix is stripped
 * only where it prefixes a quoted tag: W/* names no tag, the "*"
 * of the precondition being the bare element), and a match is a
 * 304 for GET/HEAD and a failure for any other method. The
 * outcome is 'pass', 'failed' (412), or { notModified: encoding }
 * naming the candidate a 304 repeats.
 *
 * An empty list element names no tag and is dropped from either
 * header alike; a header of empty elements alone is no
 * precondition at all (hasPrecondition reads the same list), so
 * the same empty list does not fail as If-Match and pass as
 * If-None-Match. A named tag that matches nothing still fails
 * If-Match exactly as before.
 */
function preconditionTags(value) {
  if (typeof value !== 'string') return [];
  return value.split(',').map((t) => t.trim()).filter((t) => t !== '');
}

function preconditionOutcome(req, candidates) {
  const ifMatch = preconditionTags(req.headers['if-match']);
  if (ifMatch.length > 0) {
    const matches = ifMatch.includes('*')
      ? candidates.length > 0
      : candidates.some((candidate) => ifMatch.includes(candidate.etag));
    if (!matches) return 'failed';
  }
  const ifNoneMatch = preconditionTags(req.headers['if-none-match'])
    .map((t) => t.replace(/^W\/(?=")/, ''));
  if (ifNoneMatch.length > 0) {
    const matched = ifNoneMatch.includes('*')
      ? candidates[0]
      : candidates.find((candidate) => ifNoneMatch.includes(candidate.etag));
    if (matched) {
      return req.method === 'GET' || req.method === 'HEAD'
        ? { notModified: matched.encoding }
        : 'failed';
    }
  }
  return 'pass';
}

function hasPrecondition(req) {
  return preconditionTags(req.headers['if-match']).length > 0 ||
    preconditionTags(req.headers['if-none-match']).length > 0;
}

/*
 * One Sec-Fetch-* header judged as a token list, the way
 * Sec-Fetch-Site is judged (request-guard.js isSameSiteRequest):
 * Node joins a repeated header into a comma list and a proxy may
 * re-case the value, so the elements are split, trimmed and
 * lower-cased before comparison. Every element must name an
 * allowed token - a list that also says cors or empty is not a
 * document navigation however else it reads - and a missing or
 * empty header names nothing.
 */
function fetchMetadataNames(value, tokens) {
  return typeof value === 'string' &&
    value.split(',').every((element) => tokens.includes(element.trim().toLowerCase()));
}

/*
 * Every variant of an entry that could be served, identity first:
 * a compressed variant known not to beat identity does not count
 * (its ETag is never issued). The candidate list for a
 * precondition judged with no encoding selected (above) - read
 * only once the entry's variants are settled
 * (settledVariantCandidates below), so an unbuilt variant is
 * never counted on the guess that it would shrink the body:
 * counted, the same precondition answered 304 or passed while
 * the variant was unbuilt and 406 or 412 once a build had found
 * it not smaller, the answer depending on which request happened
 * to build it first.
 */
function variantCandidates(entry) {
  const candidates = [{ encoding: 'identity', etag: etagFor(entry, 'identity') }];
  for (const encoding of ['br', 'gzip']) {
    if (entry.compressible && entry.variants[encoding] !== null) {
      candidates.push({ encoding, etag: etagFor(entry, encoding) });
    }
  }
  return candidates;
}

/*
 * The candidate list with every compressed variant's build
 * settled first: each variant not yet known is built (once per
 * entry - a built variant and a not-smaller verdict are both
 * remembered), so the precondition is judged against the
 * variants that can actually be served, the same judgement
 * sendEntry makes on the final encoding when one is selected.
 * The cost is that a precondition-bearing request that selects
 * no encoding - or a method this server does not serve - pays
 * for the builds a selecting request would have paid for, both
 * codings in turn, once per entry; a page entry is per requested
 * origin, so varying the Host header mints an entry whose
 * variants such a request builds again, bounded by the
 * compression gate like any other build. A build the gate
 * refuses or zlib fails settles nothing: null, and the caller
 * answers the transient 503 rather than judging against a
 * candidate set that may still change.
 */
async function settledVariantCandidates(entry) {
  if (entry.compressible) {
    for (const encoding of ['br', 'gzip']) {
      if (entry.variants[encoding] !== undefined) continue;
      const built = await buildVariant(entry, encoding);
      if (!built.body && built.unavailable !== 'not-smaller') return null;
    }
  }
  return variantCandidates(entry);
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
 * request for a file would pay.
 */
/*
 * The process-wide compression gate. Static variants are a fixed
 * set, but page variants are per requested origin (the entry
 * cache below), so varying the Host header mints a new variant
 * to build per name; without a bound, each one queues a brotli
 * or gzip job on the zlib thread pool and the queue - and the
 * responses parked on it - grows with the request rate. At most
 * MAX_CONCURRENT_COMPRESSIONS run at once and at most
 * MAX_QUEUED_COMPRESSIONS wait; a build past that is refused
 * for this request and the caller serves identity (or 503 with
 * Retry-After when the client refused identity: the variant may
 * exist on a retry, so 406 would be the wrong answer). The
 * refusal is not cached as "does not shrink": the next request
 * for the same variant tries again once the gate has room. A
 * zlib failure is the same shape - transient, uncached, and a
 * 503 when identity was refused. Both numbers are design
 * choices, not measured optima: three running leaves one
 * thread of the default four-thread pool the zlib jobs share
 * with DNS lookups (getaddrinfo runs on the same pool) and
 * other pool work, so a burst of first variants cannot occupy
 * every thread and stall resolution behind compression, and
 * sixteen waiting covers a shell load's worth of first
 * variants while keeping the parked responses - each holding
 * its entry - bounded. The cost is that a burst of first
 * requests past the bound gets identity bodies (larger, but
 * correct) until a later request builds the variant, and one
 * fewer variant builds at a time than the pool could run.
 */
const MAX_CONCURRENT_COMPRESSIONS = 3;
const MAX_QUEUED_COMPRESSIONS = 16;
let activeCompressions = 0;
const compressionWaiters = []; // FIFO of resolve(granted)

function acquireCompression() {
  if (activeCompressions < MAX_CONCURRENT_COMPRESSIONS) {
    activeCompressions += 1;
    return Promise.resolve(true);
  }
  if (compressionWaiters.length >= MAX_QUEUED_COMPRESSIONS) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => compressionWaiters.push(resolve));
}

function releaseCompression() {
  const next = compressionWaiters.shift();
  // The slot passes straight to the next waiter; the active
  // count only falls when nobody is waiting for it.
  if (next) next(true);
  else activeCompressions -= 1;
}

/*
 * Builds one compressed variant. The outcome names which of the
 * three ways it can go happened, because the caller answers each
 * differently and only one is cached:
 *   { body }                      built and smaller; cached
 *   { unavailable: 'not-smaller' } built, does not beat identity;
 *                                 cached as null, never rebuilt
 *   { unavailable: 'gate' }       the compression gate refused
 *                                 this build; nothing cached
 *   { unavailable: 'failed' }     zlib failed; nothing cached, so
 *                                 a later request retries instead
 *                                 of the variant being retired by
 *                                 one transient failure
 */
function buildVariant(entry, encoding) {
  const existing = entry.variants[encoding];
  if (existing !== undefined) {
    return Promise.resolve(existing === null ? { unavailable: 'not-smaller' } : { body: existing });
  }
  let pending = entry.pending.get(encoding);
  if (pending) return pending;
  pending = (async () => {
    if (!(await acquireCompression())) {
      entry.pending.delete(encoding);
      // Counted apart from a zlib failure below: a gate refusal
      // is load working as designed, a failure is not, and one
      // shared counter would hide which of the two a burst of
      // identity fallbacks (or 503s) came from. Once per build
      // attempt, however many requests coalesced onto it.
      count('compression_gate_refused');
      return { unavailable: 'gate' };
    }
    try {
      let out;
      try {
        out = encoding === 'br'
          ? await compress(zlib.brotliCompress, entry.body, {
            params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
          })
          : await compress(zlib.gzip, entry.body, { level: 6 });
      } catch (err) {
        count('compression_failed');
        // The counter alone cannot say why zlib failed, so the
        // error is logged too - rate-limited, and only its code
        // (or name): no origin, no path, nothing of the request
        // that happened to trigger the build.
        errorLimited('compression-failed', 'Compression failed:', err.code || err.name);
        return { unavailable: 'failed' };
      }
      if (out.length >= entry.body.length) {
        entry.variants[encoding] = null;
        return { unavailable: 'not-smaller' };
      }
      entry.variants[encoding] = out;
      return { body: out };
    } finally {
      entry.pending.delete(encoding);
      releaseCompression();
    }
  })();
  entry.pending.set(encoding, pending);
  return pending;
}

/*
 * Picks the encoding the client accepts best. Rules (RFC 9110 12.5.3):
 * an explicit entry beats '*', a q of 0 refuses that encoding even when
 * '*' would allow it, identity is acceptable unless refused explicitly
 * or by '*;q=0' without an identity entry - but a listed compressed
 * coding is preferred over it, since listing one is asking for it.
 * A parameter that names q but is not exactly one well-formed
 * qvalue (a q outside 0..1, spaces inside "q=...", a second q
 * in the entry, the same coding listed twice) makes the entry
 * invalid: the coding is recorded as an explicit q=0, never
 * read as the q=1 an absent q would mean. Dropping it instead
 * would let a '*' entry - or, for identity, the fallback -
 * turn the malformed (or duplicated) entry into the
 * acceptance it may have been refusing; an explicit q=0
 * beats the wildcard and no later entry overwrites it.
 * Brotli wins ties as the smaller body. Returns
 * 'br' | 'gzip' | 'identity',
 * or null when the client refuses everything available.
 * `available` says which
 * compressed variants may be selected: one not built yet counts as
 * available, one known not to beat identity does not.
 */
function pickEncoding(header, available) {
  if (typeof header !== 'string' || header.trim() === '') return 'identity';
  const explicit = new Map();
  const seen = new Set();
  for (const part of header.split(',')) {
    const [rawName, ...params] = part.trim().toLowerCase().split(';');
    const name = rawName.trim();
    if (name === '') continue;
    if (seen.has(name)) {
      // The same coding listed twice carries two qualities;
      // neither is picked over the other, so the coding is
      // recorded as an explicit q=0 (above), like any other
      // malformed-q entry. A third listing cannot overwrite
      // it either: it lands here again and records the same
      // q=0.
      explicit.set(name, 0);
      continue;
    }
    seen.add(name);
    let q = 1;
    let valid = true;
    let qSeen = false;
    for (const param of params) {
      const p = param.trim();
      // A parameter naming q, however it is spelled around the
      // '=': anything but the one exact "q=<qvalue>" form is a
      // malformed quality, not a parameter to ignore.
      const eq = p.indexOf('=');
      const paramName = (eq === -1 ? p : p.slice(0, eq)).trim();
      if (paramName !== 'q') continue;
      if (qSeen || !p.startsWith('q=')) { valid = false; break; }
      qSeen = true;
      const text = p.slice(2);
      // qvalue: 0, 0.xxx, 1 or 1.000 - nothing else is a quality.
      if (!/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(text)) { valid = false; break; }
      q = Number(text);
    }
    explicit.set(name, valid ? q : 0);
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

/*
 * Body writes are serialized per socket, in request order: a
 * pipelined response does not start writing its body until
 * every earlier entry response on the socket has finished
 * writing its own. Node emits pipelined requests as it parses
 * them, however many responses are still unflushed, so without
 * this each pipelined large body ran its own writeBody loop
 * and queued its slices - buffer references into Node's
 * outgoing queue - behind the responses ahead of it: up to
 * the per-socket request cap (create-server.js) of queued
 * bodies per socket, times the socket count, with no
 * aggregate bound. Serialized, at most one response per
 * socket is writing slices at a time, that writer waits for
 * drain between slices, and its slot is released only once
 * the last slice has flushed - a body handed over without
 * waiting for that flush (one res.end(body) for a body of a
 * slice or less) would release the slot while its copy still
 * sits in Node's outgoing queue, and every pipelined response
 * behind it would materialise and queue its own copy the
 * same way, past the cache bound below. So the queued body
 * bytes a socket holds are the socket buffer's own bound
 * plus one slice. A static response
 * behind it holds only a reference to its shared, preloaded
 * entry; a page response behind it holds no entry at all - its
 * entry is a per-origin copy of the page body (pageEntry), so
 * routing hands sendEntry a factory for it and the entry is
 * materialised only once this response's turn to write comes,
 * encoding and precondition judgement included; the
 * wrong-method precondition judgement in routing, which builds
 * the same entry to judge against, likewise waits for the turn
 * before building it. Materialised
 * at routing instead, every pipelined page response kept its
 * own origin's copy alive for as long as it waited, past the
 * entry cache's bound: varying the Host header per pipelined
 * request held a fresh copy per request, up to the per-socket
 * request cap, on every socket. Deferred, the copies a socket
 * holds are the one whose turn it is, plus the bounded cache
 * they are shared through. The cost is that a page response's
 * variant, when it needs building, builds after its turn
 * comes instead of while it waited. The slot is reserved
 * when sendEntry starts, not when the body is ready: a
 * response whose variant builds first must not write ahead
 * of an earlier response still building, or its slices queue
 * behind that response in Node exactly as before. A static
 * response that answers without an entry body (a HEAD, a
 * 304, a 406, a precondition failure) releases its slot as it
 * answers, but the next writer still waits for every slot
 * ahead of it, so
 * an early exit cannot let a later body overtake an earlier
 * one; a page response answers those outcomes only at its
 * turn, its entry not existing before then. The
 * cost is that a pipelined response's headers also wait for
 * the body ahead of it - they could not reach the client
 * sooner in any case, HTTP/1.1 answering in request order -
 * and a slow reader now delays the next response's first
 * write as well as its arrival, which is the bound working.
 * The tail is a WeakMap entry per live socket, dropped when
 * the last writer settles; no new limit number is introduced.
 */
const bodyWriteTails = new WeakMap(); // socket -> Promise
function reserveBodyWrite(socket) {
  const previous = bodyWriteTails.get(socket) ?? Promise.resolve();
  let release;
  const own = new Promise((resolve) => { release = resolve; });
  const tail = previous.then(() => own);
  bodyWriteTails.set(socket, tail);
  tail.then(() => {
    if (bodyWriteTails.get(socket) === tail) bodyWriteTails.delete(socket);
  });
  return { previous, release };
}

/*
 * Writes a body in slices of BODY_WRITE_CHUNK_BYTES, waiting
 * for drain whenever the response buffer is full, so the
 * socket's bytesWritten advances slice by slice as the reader
 * drains (the constant above), and waiting for the last
 * slice's flush before returning, so the caller's body-write
 * slot is held until the body has actually left the outgoing
 * queue (reserveBodyWrite above) - drain alone does not say
 * that for a body of one slice, whose write can report room
 * while the slice still sits queued behind the responses
 * ahead of it. A reader that goes away mid-body ends either
 * wait through close, and the loop stops instead of writing
 * into a destroyed response; the response's own close is
 * what settles its accounting (create-server.js).
 */
/*
 * Page and static body bytes are charged to their own byte
 * bucket at the per-client byte rate
 * (MAX_CLIENT_BYTES_PER_SECOND, rate-limit.js chargeStatic),
 * separate from the proxied bucket so neither spends the
 * other's; they are also counted here, as each write
 * flushes, in the metrics snapshot (metrics.js
 * http_static_bytes_sent). A slice whose write fails - the
 * reader went away before it flushed - counts nothing, the
 * same flushed-only rule bytes_to_client follows for proxied
 * bytes (connection.js); its charge stands, as a proxied
 * chunk's does once charged.
 */
function countStaticBytes(err, bytes) {
  if (!err && bytes > 0) count('http_static_bytes_sent', bytes);
}

async function writeBody(res, body) {
  for (let offset = 0; offset < body.length; offset += BODY_WRITE_CHUNK_BYTES) {
    if (res.destroyed || res.writableEnded) return;
    const slice = body.subarray(offset, offset + BODY_WRITE_CHUNK_BYTES);
    const last = offset + slice.length === body.length;
    let wake;
    const flushed = new Promise((resolve) => { wake = resolve; });
    const buffered = !res.write(slice, (err) => {
      countStaticBytes(err, slice.length);
      wake();
    });
    if (!last && !buffered) continue;
    await new Promise((resolve) => {
      const done = () => {
        res.removeListener('drain', done);
        res.removeListener('close', done);
        resolve();
      };
      // The last slice waits for its flush, not drain: drain
      // says the buffer has room again, which a queued slice
      // behind earlier responses can satisfy without having
      // left the outgoing queue at all.
      if (last) flushed.then(done);
      else res.once('drain', done);
      res.once('close', done);
    });
  }
  if (!res.destroyed && !res.writableEnded) res.end();
}

async function sendEntry(req, res, entryOrFactory, version, secure, varyHeaders, chargeStaticBody = null) {
  // Reserve this response's body-write slot in request order
  // (reserveBodyWrite above); released however this response
  // answers, so a refusal or a throw cannot wedge the socket's
  // later responses behind a slot nobody will write from.
  const { previous, release } = reserveBodyWrite(req.socket);
  try {
    await sendEntryReserved(req, res, entryOrFactory, version, secure, varyHeaders, previous, chargeStaticBody);
  } finally {
    release();
  }
}

async function sendEntryReserved(req, res, entryOrFactory, version, secure, varyHeaders, previousBodyWrite, chargeStaticBody) {
  // A page entry arrives as a factory and is materialised
  // only at this response's turn to write (reserveBodyWrite
  // above), so a pipelined page response waiting behind an
  // earlier body holds no per-origin copy of its page; a
  // static entry is shared and preloaded, and is judged -
  // encoding, precondition, variant build - while it waits,
  // as before.
  let entry = entryOrFactory;
  if (typeof entry === 'function') {
    await previousBodyWrite;
    entry = entry();
  }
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
  // An error answering for this entry carries the entry's CORP:
  // a stylesheet's cross-origin exception (security-headers.js)
  // is what lets the sandboxed interface document read the
  // response at all, and a 406/412/503 it cannot read is no
  // answer. Other entries keep the same-origin default.
  const sendEntryError = (status, error) =>
    sendJsonError(req, res, status, error, { stylesheet: entry.stylesheet, secure });
  // A variant build the gate refused or zlib failed may exist on
  // a retry, so the answer is the transient 503, never a 406 or
  // a precondition judgement against an unsettled candidate set.
  const sendTransient503 = () => {
    res.setHeader('Retry-After', '1');
    sendEntryError(503, 'service unavailable');
  };

  // Headers go on only once the response is known to be this entry:
  // a 406 carries the error body's headers and nothing of the page's
  // (no CSP, no Permissions-Policy). sendJsonError also strips
  // anything already set, but not setting them is the clearer rule.
  //
  // A 304 carries only the header fields RFC 9110 15.4.5 names for
  // it that this server sends (Cache-Control, ETag, Vary; Date and
  // the connection headers - keep-alive, or close when the
  // connection ends with the answer - are Node's and
  // create-server.js's) plus the security headers: representation
  // metadata (Content-Type, Content-Encoding,
  // Service-Worker-Allowed)
  // describes a body the 304 does not carry, and a cache updating
  // its stored response from the 304 keeps the stored values.
  const applyHeaders = (forEncoding, { notModified = false } = {}) => {
    if (entry.page) applyPageHeaders(res, { container: entry.container, secure });
    else applyAssetHeaders(res, { stylesheet: entry.stylesheet, secure });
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
    // Accept-Encoding is named whether or not this entry
    // compresses: a body under the threshold, or of a kind
    // never compressed, is still selected by that header -
    // a client refusing identity (or everything) gets a 406
    // where another gets the 200 - so a cache keying only on
    // the URL could serve one client's answer to the other.
    const vary = ['Accept-Encoding', ...varyHeaders];
    res.setHeader('Vary', vary.join(', '));
    if (!notModified && forEncoding !== 'identity') res.setHeader('Content-Encoding', forEncoding);
  };

  // Preconditions are judged against the ETag of the encoding
  // that will actually be served, never a tentative one: the
  // first choice is only a candidate until its variant exists,
  // and a variant that does not shrink the body, or that the
  // compression gate refuses, falls back to another encoding
  // with another ETag. Judging If-Match / If-None-Match against
  // the candidate answered 304 or 412 for a body the client was
  // not going to receive, and served the fallback body past a
  // precondition that matched only the candidate. So when a
  // precondition is present and the candidate variant is not
  // built yet, the variant is resolved first (the loop below)
  // and the precondition judged once, on the final encoding;
  // the cost is that a first revalidation pays for the
  // compression it may then not receive, once per variant.
  // When the candidate is identity or its variant is already
  // known (built, or known not to shrink and so never picked),
  // the candidate is the final encoding and the precondition is
  // judged before any build, as before. Returns true when the
  // precondition answered the request (412 or 304).
  const answerPrecondition = (candidates) => {
    const outcome = preconditionOutcome(req, candidates);
    if (outcome === 'failed') {
      sendEntryError(412, 'precondition failed');
      return true;
    }
    if (outcome !== 'pass') {
      applyHeaders(outcome.notModified, { notModified: true });
      res.statusCode = 304;
      res.end();
      return true;
    }
    return false;
  };
  const judgePreconditions = (forEncoding) =>
    answerPrecondition([{ encoding: forEncoding, etag: etagFor(entry, forEncoding) }]);
  const preconditionPresent = hasPrecondition(req);
  // Negotiation found nothing acceptable: no encoding is
  // selected, so the precondition is judged against every
  // variant that could be served before the 406 answers
  // (preconditionOutcome above) - a matching If-None-Match is
  // a 304 and a failing If-Match a 412, not a 406 either way.
  // The candidate builds settle first (settledVariantCandidates
  // above), as the selected candidate's build does below: an
  // unbuilt variant counted on guesswork made the answer depend
  // on whether an earlier request had built it.
  if (encoding === null) {
    if (preconditionPresent) {
      const candidates = await settledVariantCandidates(entry);
      if (candidates === null) {
        sendTransient503();
        return;
      }
      if (answerPrecondition(candidates)) return;
    }
    sendEntryError(406, 'not acceptable');
    return;
  }
  const candidateIsFinal = encoding === 'identity' || entry.variants[encoding] !== undefined;
  if (preconditionPresent && candidateIsFinal && judgePreconditions(encoding)) return;

  let body = entry.body;
  // A variant the gate refused or zlib failed to build may exist
  // on a retry; one that does not beat identity never will. When
  // no acceptable coding remains, that difference is the answer:
  // 503 with Retry-After for the transient case, 406 only when
  // nothing the client accepts can ever be served. A transient
  // 503 is answered without judging a precondition that was
  // waiting on the final encoding: there is no final encoding
  // to judge it against until a retry builds one.
  let transientUnavailable = false;
  while (encoding !== 'identity') {
    // The first request to select a variant waits for that one
    // compression rather than silently getting identity - unless
    // the build is unavailable (buildVariant), in which case the
    // choice is made again without that coding, identity
    // included.
    const built = await buildVariant(entry, encoding);
    if (built.body) {
      body = built.body;
      break;
    }
    if (built.unavailable !== 'not-smaller') transientUnavailable = true;
    // Strike only that coding and choose again - the other coding
    // may shrink the body where this one did not, and identity is
    // the fallback only when no acceptable coding remains.
    available[encoding] = false;
    encoding = pickEncoding(acceptEncoding, available);
    if (encoding === null) {
      if (transientUnavailable) {
        sendTransient503();
      } else {
        // As when negotiation finds nothing at the outset:
        // the precondition is judged before the 406, against
        // candidates whose builds have settled - the coding
        // the client never offered is built here too, since
        // its ETag is one the precondition could name.
        if (preconditionPresent) {
          const candidates = await settledVariantCandidates(entry);
          if (candidates === null) {
            sendTransient503();
            return;
          }
          if (answerPrecondition(candidates)) return;
        }
        sendEntryError(406, 'not acceptable');
      }
      return;
    }
    body = entry.body;
  }

  // The encoding is final now; a precondition that waited for
  // it is judged here, once.
  if (preconditionPresent && !candidateIsFinal && judgePreconditions(encoding)) return;

  // This response's turn to write (reserveBodyWrite): every
  // earlier entry response on the socket has finished writing
  // its body, so these slices are the only ones this socket
  // queues. A peer that went away while this waited is met by
  // writeBody's destroyed check, or by the HEAD res.end on a
  // destroyed response, either of which settles at once. A
  // HEAD carries no body, so it releases the slot as it
  // answers; every body, one slice or many, holds the slot
  // until it has flushed (writeBody).
  await previousBodyWrite;
  // The static byte charge (countStaticBytes above): a GET
  // body only - a HEAD carries none, and a 304, 406, 412 or
  // 503 answered above carries none either, so none of them
  // is charged. Judged at this response's write turn, in
  // request order on the socket, against the body actually
  // served (the selected encoding's length). A bucket in
  // debt refuses the whole body with the seconds until it
  // clears, counted as the request-rate refusal is.
  if (chargeStaticBody && req.method !== 'HEAD') {
    const retryAfter = chargeStaticBody(req, body.length);
    if (retryAfter > 0) {
      count('http_rate_refused');
      res.setHeader('Retry-After', String(retryAfter));
      sendEntryError(429, 'too many requests');
      return;
    }
  }
  applyHeaders(encoding);
  res.setHeader('Content-Length', body.length);
  if (req.method === 'HEAD') {
    res.end();
  } else {
    await writeBody(res, body);
  }
}

function listFiles(dir, base = dir, publicReal = null) {
  const out = [];
  let entries;
  try {
    // The served directory itself must not be a symlink either:
    // following one would serve a tree outside the allow-list
    // while looking like the served directory.
    if (fs.lstatSync(dir).isSymbolicLink()) {
      throw new Error(`static directory ${dir} is a symlink; served directories must be real directories`);
    }
    if (dir === base && publicReal !== null) {
      // A parent component can be the symlink instead: assets/
      // pointing outside public/ makes assets/dist a real
      // directory in the wrong tree, and no entry inside it is
      // a symlink to catch. The served directory must resolve
      // inside the public directory. The public directory
      // itself may be a symlink - that is the operator's choice
      // of where the tree lives - so both sides are compared
      // resolved.
      const real = fs.realpathSync(dir);
      if (real !== publicReal && !real.startsWith(publicReal + path.sep)) {
        throw new Error(`static directory ${dir} resolves outside the public directory; served directories must be inside it`);
      }
    }
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    // A missing static directory serves nothing (a fixture tree);
    // any other failure - permissions, a file where a directory
    // belongs, the symlink above - is a start-up error, not an
    // silently empty route table.
    if (err.code === 'ENOENT') return out;
    throw err;
  }
  for (const entry of entries) {
    // Dotfiles are skipped first, symlink or not, as on the page
    // side (pages/page-registry.js): a dot entry is never
    // served, so its being a link publishes nothing.
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    // A symlink inside a served directory would publish whatever
    // it points at, outside the allow-list of directories, under
    // a served URL. That is a deployment error to surface at
    // start-up, not a file to skip silently or follow.
    if (entry.isSymbolicLink()) {
      throw new Error(`static file ${full} is a symlink; symlinks are not served`);
    }
    if (entry.isDirectory()) out.push(...listFiles(full, base, publicReal));
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
    else {
      // A special file - a FIFO, a socket, a device - is not a
      // body to preload: reading one could block the start-up
      // forever, and skipping it silently would leave a route
      // missing with nothing naming why. The same start-up error
      // a symlink gets, as on the page side
      // (pages/page-registry.js listHtml).
      throw new Error(`static file ${full} is not a regular file or directory; special files are not served`);
    }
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
 *
 * The module and its directory are judged before anything is read,
 * as listFiles judges the served tree below - this runs first, so
 * it cannot lean on that: a symlinked scramjet/ would read a module
 * from outside the allow-list, and a FIFO in the module's place
 * would block the read forever. Either is a start-up error naming
 * the path; only absence is the fixture case.
 */
function loadWasm(publicDir, name) {
  const dir = path.join(publicDir, 'scramjet');
  const source = path.join(dir, `${name}.wasm`);
  let stat;
  try {
    if (fs.lstatSync(dir).isSymbolicLink()) {
      throw new Error(`static directory ${dir} is a symlink; served directories must be real directories`);
    }
    stat = fs.lstatSync(source);
  } catch (err) {
    // Only absence is the fixture case above. A module that
    // exists but cannot be judged - permissions, a file where
    // the directory belongs - fails the start-up instead of
    // silently becoming a 404 in production.
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  if (!stat.isFile()) {
    throw new Error(`scramjet/${name}.wasm is not a regular file`);
  }
  const body = fs.readFileSync(source);
  if (!WebAssembly.validate(body)) {
    throw new Error(`scramjet/${name}.wasm is not a WebAssembly module`);
  }
  return body;
}

/*
 * Splits an origin-form target (parseRequestTarget has already
 * stripped an absolute-form authority, request-guard.js) into the
 * exact path to route on and the value of its `v` version
 * parameter (null when there is none; a bare `v` counts as the
 * empty value; a repeated `v` counts on its first occurrence
 * alone, the match below being the first). The path is matched
 * raw, never percent-decoded or dot-segment-resolved: file
 * names are literal paths, so an
 * encoded or dotted spelling of one is a different path and a
 * 404, in absolute-form exactly as in origin-form.
 */
function parseTarget(target) {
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
export function createRequestHandler({ publicDir, pages, trustedProxy = 0, trustedProxySources = null, staticLimiter = null, staticByteLimiter = null, local = false }) {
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
      hash: crypto.createHash('sha256')
        .update(page.templateHash).update('\n').update(rendered.csp).digest('hex'),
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
  // Resolved once: the boundary every served directory must
  // resolve inside (listFiles). A public directory that does not
  // exist fails here, as it does building the pages.
  const publicReal = fs.realpathSync(publicDir);
  for (const [dir, urlPrefix] of SERVED_DIRS) {
    for (const rel of listFiles(path.join(publicDir, dir), path.join(publicDir, dir), publicReal)) {
      if (dir === 'scramjet' && (rel === 'scramjet.wasm' || rel === 'libcurl.wasm')) continue; // registered above, validated
      const body = fs.readFileSync(path.join(publicDir, dir, rel));
      if (dir === 'scramjet' && rel === 'sw.js') swBody = body;
      const ext = path.extname(rel).toLowerCase();
      routes.set(`${urlPrefix}/${rel}`, createEntry(body, CONTENT_TYPES[ext] || 'application/octet-stream', {
        compressible: COMPRESSIBLE.has(ext),
        versionable: true,
        // The sandboxed interface document has an opaque origin; its
        // stylesheet fetch is cross-origin by construction (see
        // security-headers.js).
        stylesheet: ext === '.css',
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
  // An asset body names no origin, but its HSTS header is present
  // only when the trusted segment reports https, so behind a
  // trusted proxy the response still depends on that header and
  // Vary names it; without one the header is ignored and not
  // named. The error, redirect and bare-refusal answers are
  // no-store, so no cache can serve one scheme's answer to the
  // other and they carry no Vary for it.
  const assetVaryHeaders = trustedProxy > 0 ? ['X-Forwarded-Proto'] : [];
  const secureRequest = (req) => isSecureRequest(req, trustedProxy, trustedProxySources);

  /*
   * Admission, before routing: the static rate charge, the
   * request-target, Host and HTTP-version judgements, and the local-mode
   * gate, in that order. The judgement is one function; only
   * the refusal's shape differs by caller - the JSON error
   * body where a response object exists (every plain path in
   * create-server.js: a routed request, and the Expect paths,
   * whose 417 is answered only for an admitted request), and
   * the bare
   * status line where none does (a CONNECT, refused 405 only
   * once admitted). Neither shape is a way around the rate
   * charge, the Host judgement, or the local gate: a rebound
   * name in local mode gets the same 403 with an unknown
   * Expect or a CONNECT as without one, not a 417 or a 405.
   * The reason counters (http_rate_refused, http_local_refused)
   * are counted here, once, whichever shape answers; a target
   * or Host 400 has no reason counter on any path.
   */
  function judgeAdmission(req) {
    // The per-client request rate (create-server.js) is charged
    // before routing, so malformed and unknown-path requests cost
    // the same as real ones and cannot be used to bypass it.
    if (staticLimiter) {
      const key = clientKey(req, trustedProxy, trustedProxySources);
      if (!staticLimiter.take(key)) {
        count('http_rate_refused');
        return {
          refusal: {
            status: 429,
            error: 'too many requests',
            headers: { 'Retry-After': String(staticLimiter.retryAfterSeconds(key)) },
          },
        };
      }
    }
    // A malformed absolute-form target is refused before
    // routing; a well-formed one routes on its raw path with
    // its authority as the host (request-guard.js). An
    // authority-form CONNECT target is returned as-is by
    // parseRequestTarget: it names the tunnel destination this
    // server refuses to open, not the host being addressed,
    // so it replaces nothing here. An absolute-form CONNECT
    // target is judged as any absolute-form target is, its
    // authority replacing the Host header below.
    const parsed = parseRequestTarget(req.url);
    if (parsed === null) {
      return { refusal: { status: 400, error: 'bad request', headers: {} } };
    }
    // A duplicate, missing or invalid Host header is refused
    // before routing: which host the request was for is
    // ambiguous, unstated or unspellable (see request-guard.js).
    // An absolute-form authority replaces the Host value, but
    // does not excuse the header's absence, duplication or
    // invalidity.
    if (hasDuplicateHost(req) || isMissingHost(req) || hasInvalidHost(req)) {
      return { refusal: { status: 400, error: 'bad request', headers: {} } };
    }
    // A version this server does not speak (HTTP/2.0, HTTP/0.9 -
    // request-guard.js) is a 505, judged with the other
    // malformed-request refusals before the local gate: it is
    // not served as HTTP/1.1 on the plain path, and a CONNECT
    // meets the same 505 in the bare shape instead of its 405.
    if (hasUnsupportedHttpVersion(req)) {
      return { refusal: { status: 505, error: 'http version not supported', headers: {} } };
    }
    // Local mode serves only the person on this machine, on the
    // plain-HTTP routes as on the upgrade (see the top of this
    // file): a rebound Host name is refused before routing, so
    // it cannot read the shell or assets either. isLocalUser
    // reads the addressed host - the Host header, or an
    // absolute-form authority in its place - never an
    // authority-form CONNECT target: a rebound page asking to
    // tunnel to loopback in that form is still a rebound page
    // (403), and the local user asking to tunnel elsewhere is
    // still the local user (admitted, then refused 405 like
    // every CONNECT). An absolute-form CONNECT target's
    // authority is the addressed host, so one naming loopback
    // from a loopback connection is admitted to that same 405
    // whatever its Host header says; no tunnel opens either
    // way. Local mode and a
    // trusted proxy cannot be combined (create-server.js), so
    // the judgement needs no hop count.
    if (local && !isLocalUser(req, 0)) {
      count('http_local_refused');
      return { refusal: { status: 403, error: 'forbidden', headers: {} } };
    }
    return { parsed };
  }

  // Admission with a response object: returns the parsed
  // target when admitted, or null when refused here and the
  // JSON refusal already answered.
  /*
   * Whether this request addresses a stylesheet entry, for the
   * errors that answer before (or without) routing: admission's
   * 429/400/403, the Expect 417, the drain 503 and the
   * upgrade-only refusal in
   * create-server.js, a bare CONNECT or upgrade refusal. Every
   * error answering a request for a stylesheet carries that
   * entry's CORP exception (security-headers.js), exactly as an
   * error from inside sendEntry does: the sandboxed interface
   * document's stylesheet fetch is cross-origin by construction,
   * so a same-origin error is one it cannot read at all. A target
   * that does not parse, or names no stylesheet entry, is not one
   * - an unknown .css path keeps the same-origin default, the
   * exception belonging to the entry, not the extension. The one
   * error shape this cannot cover is the parser-level clientError
   * refusal (error-handlers.js), where no request was parsed to
   * judge a target from.
   */
  function isStylesheetRequest(req) {
    const parsed = parseRequestTarget(req.url);
    if (parsed === null) return false;
    const { pathname } = parseTarget(parsed.target);
    return routes.get(pathname)?.stylesheet === true;
  }

  function admitRequest(req, res) {
    const { parsed, refusal } = judgeAdmission(req);
    if (!refusal) return parsed;
    for (const [name, value] of Object.entries(refusal.headers)) res.setHeader(name, value);
    // A rate refusal ends the connection, as the bare shape
    // already does (admitBareRequest, refuseSocket): the 429
    // itself spends no token, so on a keep-alive connection a
    // client past the bucket could pipeline or repeat requests
    // and draw 429s at line rate - measured at roughly ten
    // thousand a second - where every other answered refusal
    // closes its socket and is priced by reconnecting. Node
    // closes the socket once this response has flushed, and
    // requests pipelined behind it are not answered: the
    // client was told the connection ends here and retries
    // them on a new one. Their admission is still judged and
    // counted as it is parsed, as a pipelined request behind
    // any closing answer is. The other admission refusals
    // (400, 403, 505) keep the connection: each spent a static
    // token to be judged, so the bucket already prices them.
    if (refusal.status === 429) res.setHeader('Connection', 'close');
    sendJsonError(req, res, refusal.status, refusal.error, {
      stylesheet: isStylesheetRequest(req), secure: secureRequest(req),
    });
    return null;
  }

  // Admission on a bare socket (a CONNECT): true when admitted,
  // false when refused here and the bare refusal already
  // written, destroyed once it flushes (refuseSocket).
  function admitBareRequest(req, socket) {
    const { refusal } = judgeAdmission(req);
    if (!refusal) return true;
    refuseSocket(socket, refusal.status, refusal.headers, {
      stylesheet: isStylesheetRequest(req), secure: secureRequest(req),
    });
    return false;
  }

  /*
   * A proxied address that reached this server as a document
   * navigation (the top of this file): the service worker that
   * answers /sj/ addresses is gone or not controlling this tab,
   * so the tab is sent to the error page the worker itself sends
   * a failed navigation to (public/scramjet/sw.js), in the same
   * form - a 303 the browser follows in the same history entry,
   * the destination carried only as the codec-encoded segment of
   * the proxied address, never as a plain real address in the
   * error page's address or query, and the proxied address's own
   * query not carried (it can hold form values in plain form).
   * The segment is the fourth path component
   * (/sj/<controller>/<frame>/<segment>); one not in codec form
   * names no destination the error page may retry, so none is
   * carried. A submitted form is told apart, as the worker tells
   * it, so the error page can say reloading opens the address
   * again without resending what was submitted.
   *
   * A document navigation is judged by the fetch metadata the
   * browser sends for one: Sec-Fetch-Mode navigate with a
   * document or iframe destination, each judged as a token list
   * (fetchMetadataNames above). A download also navigates
   * but names an empty destination, and keeps the 404 its
   * cancellation depends on; a fetch or subresource load is not
   * a navigation at all. A client sending no fetch metadata
   * keeps the 404 too: without it, a navigation cannot be told
   * from a fetch that would read the error page as its body.
   * Returns true when the redirect answered the request.
   */
  function redirectProxiedNavigation(req, res, pathname) {
    if (!pathname.startsWith('/sj/')) return false;
    if (!fetchMetadataNames(req.headers['sec-fetch-mode'], ['navigate'])) return false;
    if (!fetchMetadataNames(req.headers['sec-fetch-dest'], ['document', 'iframe'])) return false;
    const params = new URLSearchParams({ type: 'sw-failed' });
    const segment = pathname.split('/')[4] || '';
    // Codec form only: the '~.' marker and the base64url
    // alphabet the codec writes (url-codec.js). A segment that
    // merely starts with '~' can spell a plain host name, and
    // carrying it would put that name in the error page's query
    // as written; the charset cannot spell one.
    if (/^~\.[A-Za-z0-9_-]+$/.test(segment)) params.set('url', segment);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      params.set('submitted', '1');
    }
    applyAssetHeaders(res, { secure: secureRequest(req) });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Location', '/internal/error.html?' + params.toString());
    res.setHeader('Content-Length', 0);
    res.statusCode = 303;
    res.end();
    return true;
  }

  function handleRequest(req, res) {
    const parsed = admitRequest(req, res);
    if (parsed === null) return;
    routeAdmittedRequest(req, res, parsed).catch((err) => {
      errorLimited('static-entry', 'Static entry error:', err);
      sendJsonError(req, res, 500, 'internal error', {
        stylesheet: isStylesheetRequest(req), secure: secureRequest(req),
      });
    });
  }

  // Routing for a request admission already admitted, on the
  // parsed target admission returned: create-server.js judges
  // the Expect header between admission and routing (an
  // unknown expectation is a 417; a 100-continue is never
  // answered with a 100), so routing must not admit - and
  // charge the rate bucket - a second time.
  async function routeAdmittedRequest(req, res, parsed) {
    const { pathname, version } = parseTarget(parsed.target);
    const pageRel = pageRoutes.get(pathname);
    // The asterisk-form target (OPTIONS *, RFC 9110 9.3.7) asks
    // about the server as a whole: a known resource, answered
    // 405 below, with no representation and so no ETag a
    // precondition could name.
    const asterisk = req.method === 'OPTIONS' && pathname === '*';
    const known = pageRel !== undefined || routes.has(pathname) || asterisk;
    // A precondition is judged before the method and before
    // existence (RFC 9110 13.2.2): an If-Match naming no current
    // representation - an unknown path, or a tag no variant of a
    // known resource carries - is a 412, not the 404 or 405 the
    // request would otherwise get, and an If-None-Match matching
    // a known resource under a method other than GET/HEAD is a
    // 412 too. No encoding is selected on either path, so the
    // judgement is against every variant that could be served
    // (preconditionOutcome); a passing precondition falls through
    // to the 404/405 below. A GET/HEAD on a known resource is
    // judged in sendEntry, against the encoding actually served.
    // Judging a page's precondition builds its entry, which the
    // method judgement below otherwise avoids; only a request
    // carrying a precondition spends that rendering, as a GET
    // for the same page would, and it is spent at the response's
    // body-write turn, as a GET's is (reserveBodyWrite above):
    // built at routing, every pipelined wrong-method request
    // carrying a precondition kept its own origin's copy - and
    // its variant builds - alive behind the body ahead of it,
    // past the entry cache's bound, the one page path the
    // factory below did not defer. The slot is held through the
    // answer the judgement leads to (the 412, the transient
    // 503, or the 405 a passing precondition falls through to),
    // so the next writer's entry cannot materialise ahead of
    // it; the answer waits for the body ahead to flush, which
    // HTTP/1.1 order already made it wait for on the wire. A
    // static entry is shared and preloaded, so its precondition
    // is judged while it waits, as in sendEntry, and an unknown
    // path or the asterisk-form builds nothing. The entry's
    // compressed variants settle before the judgement too
    // (settledVariantCandidates above), so the answer does not
    // depend on whether an earlier request built them; a build
    // that cannot settle answers the transient 503 instead of a
    // judgement against a candidate set that may still change.
    let releaseTurn = null;
    try {
      if (hasPrecondition(req) &&
          ((req.method !== 'GET' && req.method !== 'HEAD') || !known)) {
        if (pageRel !== undefined) {
          const turn = reserveBodyWrite(req.socket);
          releaseTurn = turn.release;
          await turn.previous;
        }
        const entry = !known ? null
          : pageRel !== undefined
            ? pageEntry(pageRel, requestOrigin(req, trustedProxy, trustedProxySources))
            : routes.get(pathname) ?? null;
        // The asterisk-form's one candidate carries no ETag: "*"
        // matches the server that exists (If-Match passes to the
        // 405, If-None-Match fails as a 412), a named tag matches
        // nothing.
        const candidates = entry ? await settledVariantCandidates(entry)
          : asterisk ? [{ encoding: 'identity', etag: null }] : [];
        if (candidates === null) {
          res.setHeader('Retry-After', '1');
          sendJsonError(req, res, 503, 'service unavailable', {
            stylesheet: entry?.stylesheet === true, secure: secureRequest(req),
          });
          return;
        }
        if (preconditionOutcome(req, candidates) === 'failed') {
          sendJsonError(req, res, 412, 'precondition failed', {
            stylesheet: entry?.stylesheet === true, secure: secureRequest(req),
          });
          return;
        }
      }
      // A proxied address navigated to without the service worker
      // is redirected to the error page, whatever the method: a
      // submitted form's POST is a navigation too. Judged after
      // the precondition above, as the 404 it replaces was, and
      // only for an unknown path - no route is named /sj/... .
      if (!known && redirectProxiedNavigation(req, res, pathname)) return;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        // A known resource with a wrong method is a 405 naming the
        // methods it does take - the asterisk-form included, never
        // a CORS grant; an unknown path is a 404 whatever the
        // method. No CORS headers either way. The method is
        // judged before any page entry is built (a precondition
        // above aside): a refused method must not spend a rendering
        // (or a slot in the bounded entry cache) on a body it will
        // never receive.
        if (known) {
          res.setHeader('Allow', 'GET, HEAD');
          sendJsonError(req, res, 405, 'method not allowed', {
            stylesheet: routes.get(pathname)?.stylesheet === true, secure: secureRequest(req),
          });
        } else {
          notFound(req, res, { secure: secureRequest(req) });
        }
        return;
      }
    } finally {
      releaseTurn?.();
    }
    const entry = pageRel !== undefined ? null : routes.get(pathname);
    if (pageRel === undefined && !entry) {
      notFound(req, res, { secure: secureRequest(req) });
      return;
    }
    // HSTS rides on the answer when the client reached this
    // server over HTTPS, directly or through a trusted proxy
    // reporting the scheme it terminated (request-guard.js
    // counts the hops) - on the entry, page or asset, and on
    // the errors above alike. A page entry is handed over as a
    // factory, materialised at the response's body-write turn
    // rather than here (reserveBodyWrite above); a page is
    // never a stylesheet, so the error below needs no entry to
    // name its CORP.
    sendEntry(
      req, res,
      pageRel !== undefined
        ? () => pageEntry(pageRel, requestOrigin(req, trustedProxy, trustedProxySources))
        : entry,
      version, secureRequest(req),
      pageRel !== undefined ? pageVaryHeaders : assetVaryHeaders,
      staticByteLimiter
        ? (request, bytes) => staticByteLimiter.chargeStatic(
            clientKey(request, trustedProxy, trustedProxySources), bytes)
        : null,
    ).catch((err) => {
      // Recorded, rate-limited like the routing error handler:
      // a 500 with nothing in the log is a bug nobody can find.
      errorLimited('static-entry', 'Static entry error:', err);
      sendJsonError(req, res, 500, 'internal error', {
        stylesheet: entry?.stylesheet === true, secure: secureRequest(req),
      });
    });
  }

  // Admission and routing separately, for the paths
  // create-server.js answers itself: the plain Expect
  // judgement (its 417) sits between the two, and
  // CONNECT's 405 waits
  // behind the same rate charge, target, Host and version judgements,
  // and local gate as a routed request - the plain paths in
  // the JSON shape, CONNECT bare, there being no response
  // object for it.
  handleRequest.admitRequest = admitRequest;
  handleRequest.admitBareRequest = admitBareRequest;
  handleRequest.isStylesheetRequest = isStylesheetRequest;
  handleRequest.routeAdmittedRequest = routeAdmittedRequest;

  /*
   * Builds both compressed variants of the large bodies a first
   * visit fetches (PREWARM_PATHS, in order), two bodies at a
   * time: the compression gate (buildVariant) admits three
   * builds at once, so one slot stays free for a variant a
   * request that arrives during the prewarm selects itself,
   * while the prewarm's own wall time - the window in which a
   * first visit still pays for a body the prewarm has not
   * reached - is roughly halved where a second core is idle.
   * The total compression work is unchanged. Each body's
   * content hash is computed here too: the hash is
   * synchronous, so left to first use it would stall the event
   * loop on the first request for a multi-MB body, where the
   * prewarm's idle moment pays it instead. Brotli is offered only
   * in secure contexts, so the gzip variant is the one a
   * plain-HTTP first visit selects. Called by create-server.js once the server is
   * listening and idle; a variant a request built meanwhile is
   * reused, a body that does not exist is skipped, and a build the
   * compression gate refuses under load is left for the first
   * request to retry.
   */
  handleRequest.prewarmLargeVariants = async () => {
    const entries = PREWARM_PATHS
      .map((urlPath) => routes.get(urlPath))
      .filter((entry) => entry && entry.compressible);
    let next = 0;
    const worker = async () => {
      while (next < entries.length) {
        const entry = entries[next];
        next += 1;
        hashOfEntry(entry);
        await buildVariant(entry, 'br');
        await buildVariant(entry, 'gzip');
      }
    };
    await Promise.all([worker(), worker()]);
  };

  return handleRequest;
}
