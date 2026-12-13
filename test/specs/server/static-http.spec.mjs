/*
 * HTTP semantics of the static delivery (src/server/static-routes.js and
 * security-headers.js) that the route/wasm specs do not pin down: the
 * document-only Permissions-Policy / Referrer-Policy / COOP set versus
 * the nosniff + CORP set on assets and errors, immutable caching of the
 * versioned bundles, ETag revalidation (304), HEAD, and Accept-Encoding
 * q values.
 *
 * Raw http requests throughout: fetch would decompress transparently,
 * add its own Accept-Encoding, and hide the wire headers under test.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { covers } from '../../support/traceability.mjs';
import { createServer } from '../../../src/server/create-server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// A compressible asset well over the 1 KiB compression threshold, so the
// identity, gzip and br variants all exist.
const ASSET = '/assets/dist/shell-ui.css';

async function start(publicDir, { trustedProxy = 0 } = {}) {
  const app = createServer({ publicDir, trustedProxy, testOnly: { disableRateLimit: true } });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  return { port: app.server.address().port, close: app.close };
}

function rawRequest(port, method, requestPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: requestPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(30000, () => req.destroy(new Error(`${method} ${requestPath} timed out`)));
    req.on('error', reject);
    req.end();
  });
}

const get = (port, requestPath, headers) => rawRequest(port, 'GET', requestPath, headers);

describe('server: security headers by response kind', () => {
  it('HTTP-T1: HTML pages carry Permissions-Policy, Referrer-Policy and COOP', async () => {
    covers('HTTP-T1', ['SERVER-STATIC-HTTP']);
    const app = await start();
    try {
      const res = await get(app.port, '/container.html');
      assert.equal(res.status, 200);
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.equal(res.headers['referrer-policy'], 'no-referrer');
      assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin-allow-popups');
      assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin');
      const header = res.headers['permissions-policy'];
      assert.ok(header, 'the page carries Permissions-Policy');
      const directives = new Map(
        header.split(',').map((part) => {
          const [name, value] = part.trim().split('=');
          return [name, value];
        })
      );
      // The container delegates the prompted features to this origin so
      // its tab frames can be delegated them; the shell's permission
      // prompt decides per site (see the comment in
      // security-headers.js).
      for (const feature of [
        'camera',
        'microphone',
        'geolocation',
        'display-capture',
        'payment',
        'usb',
        'midi',
        'screen-wake-lock',
        'publickey-credentials-get',
        'publickey-credentials-create',
        'clipboard-read',
        'clipboard-write',
        'fullscreen',
        'picture-in-picture',
        'autoplay',
        'gamepad',
        'identity-credentials-get',
        'otp-credentials',
        'web-share',
      ]) {
        assert.equal(directives.get(feature), '(self)', `${feature} is delegated on the container`);
      }
      // The features with no intercepted request API to prompt on stay
      // denied for everyone, including this origin: every feature the
      // tab frame delegation denies outright, plus the header-only
      // features no frame delegation names.
      for (const feature of [
        'accelerometer',
        'ambient-light-sensor',
        'attribution-reporting',
        'battery',
        'browsing-topics',
        'compute-pressure',
        'document-domain',
        'gyroscope',
        'interest-cohort',
        'join-ad-interest-group',
        'keyboard-map',
        'magnetometer',
        'navigation-override',
        'run-ad-auction',
        'shared-autofill',
        'shared-storage',
        'shared-storage-select-url',
        'sync-xhr',
        'unload',
        'vertical-scroll',
      ]) {
        assert.equal(directives.get(feature), '()', `${feature} is denied`);
      }
      // Every other document denies the prompted features outright.
      const other = await get(app.port, '/internal/newtab.html');
      const otherDirectives = new Map(
        other.headers['permissions-policy'].split(',').map((part) => {
          const [name, value] = part.trim().split('=');
          return [name, value];
        })
      );
      for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'autoplay']) {
        assert.equal(otherDirectives.get(feature), '()', `${feature} is denied outside the container`);
      }
      // Nothing is granted to every origin.
      for (const [feature, value] of directives) {
        assert.ok(!value.includes('*'), `${feature} must not allow *`);
      }
    } finally {
      await app.close();
    }
  });

  it('HTTP-T2: static assets and errors carry only nosniff and CORP', async () => {
    covers('HTTP-T2', ['SERVER-STATIC-HTTP']);
    const app = await start();
    try {
      // A stylesheet, a script and a 404: the document-only headers mean
      // nothing on a subresource response and are not repeated there.
      // The stylesheet is the CORP exception (the sandboxed interface
      // document fetches it cross-origin by construction).
      const cases = [
        [ASSET, 'cross-origin'],
        ['/assets/dist/container.js', 'same-origin'],
        ['/scramjet/scramjet.js', 'same-origin'],
        ['/nope', 'same-origin'],
      ];
      for (const [requestPath, corp] of cases) {
        const res = await get(app.port, requestPath);
        assert.equal(res.headers['x-content-type-options'], 'nosniff', requestPath);
        assert.equal(res.headers['cross-origin-resource-policy'], corp, requestPath);
        assert.equal(res.headers['permissions-policy'], undefined, `${requestPath}: no Permissions-Policy`);
        assert.equal(res.headers['referrer-policy'], undefined, `${requestPath}: no Referrer-Policy`);
        assert.equal(res.headers['cross-origin-opener-policy'], undefined, `${requestPath}: no COOP`);
      }
    } finally {
      await app.close();
    }
  });
});

describe('server: immutable caching', () => {
  it('HTTP-T3: a bundle is immutable only under its own content hash', async () => {
    covers('HTTP-T3', ['SERVER-STATIC-HTTP']);
    const app = await start();
    try {
      const body = fs.readFileSync(path.join(root, 'public/assets/dist/container.js'));
      const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 12);
      const immutable = 'public, max-age=31536000, immutable';

      const named = await get(app.port, `/assets/dist/container.js?v=${hash}`);
      assert.equal(named.status, 200);
      assert.equal(named.headers['cache-control'], immutable, 'the hash the page references pins the body');

      // Any other v - stale, invented, or bare - must not pin this body
      // in a cache for a year under a URL that does not name it.
      for (const query of ['?v=000000000000', '?v=', '?v', `?v=${hash}00`, '']) {
        const res = await get(app.port, `/assets/dist/container.js${query}`);
        assert.equal(res.status, 200, query);
        assert.equal(res.headers['cache-control'], 'no-cache', `container.js${query} revalidates`);
      }
    } finally {
      await app.close();
    }
  });

  it('HTTP-T4: vendored assets are immutable only under their own content hash too', async () => {
    covers('HTTP-T4', ['SERVER-STATIC-HTTP']);
    const app = await start();
    try {
      const body = fs.readFileSync(path.join(root, 'public/scramjet/scramjet.js'));
      const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 12);
      const named = await get(app.port, `/scramjet/scramjet.js?v=${hash}`);
      assert.equal(named.status, 200);
      assert.equal(named.headers['cache-control'], 'public, max-age=31536000, immutable');
      for (const query of ['?v=anything', '']) {
        const res = await get(app.port, `/scramjet/scramjet.js${query}`);
        assert.equal(res.status, 200, query);
        assert.equal(res.headers['cache-control'], 'no-cache', `scramjet.js${query} revalidates`);
      }
    } finally {
      await app.close();
    }
  });
});

describe('server: ETag revalidation', () => {
  it('HTTP-T5: If-None-Match with the served ETag answers 304 with no body', async () => {
    covers('HTTP-T5', ['SERVER-STATIC-HTTP']);
    const app = await start();
    try {
      const first = await get(app.port, ASSET);
      assert.equal(first.status, 200);
      const etag = first.headers.etag;
      assert.match(etag, /^"[^"]+"$/, 'a strong ETag');
      assert.equal(first.headers['cache-control'], 'no-cache', 'clients revalidate instead of trusting a stale copy');

      // Exact, weak-prefixed, in a list, and "*": all match (RFC 9110
      // weak comparison for If-None-Match).
      for (const header of [etag, `W/${etag}`, `"stale", ${etag}`, '*']) {
        const res = await get(app.port, ASSET, { 'If-None-Match': header });
        assert.equal(res.status, 304, `If-None-Match: ${header}`);
        assert.equal(res.body.length, 0, 'a 304 carries no body');
        assert.equal(res.headers.etag, etag, 'the 304 repeats the ETag');
      }

      const stale = await get(app.port, ASSET, { 'If-None-Match': '"stale"' });
      assert.equal(stale.status, 200, 'a non-matching ETag gets the full body');
      assert.deepEqual(stale.body, first.body);
    } finally {
      await app.close();
    }
  });

  it('HTTP-T6: ETags are per encoding variant: the identity tag does not validate the gzip body', async () => {
    covers('HTTP-T6', ['SERVER-STATIC-HTTP']);
    const app = await start();
    try {
      const identity = await get(app.port, ASSET);
      const gzip = await get(app.port, ASSET, { 'Accept-Encoding': 'gzip' });
      assert.equal(gzip.headers['content-encoding'], 'gzip');
      assert.notEqual(gzip.headers.etag, identity.headers.etag, 'each variant has its own ETag');

      const revalidated = await get(app.port, ASSET, {
        'Accept-Encoding': 'gzip',
        'If-None-Match': gzip.headers.etag,
      });
      assert.equal(revalidated.status, 304, 'the gzip tag validates the gzip variant');

      const crossed = await get(app.port, ASSET, {
        'Accept-Encoding': 'gzip',
        'If-None-Match': identity.headers.etag,
      });
      assert.equal(crossed.status, 200, 'the identity tag must not validate a different body');
      assert.deepEqual(zlib.gunzipSync(crossed.body), identity.body);
    } finally {
      await app.close();
    }
  });
});

describe('server: HEAD', () => {
  it('HTTP-T7: HEAD answers like GET, with the same Content-Length and no body', async () => {
    covers('HTTP-T7', ['SERVER-STATIC-HTTP']);
    const app = await start();
    try {
      for (const headers of [{}, { 'Accept-Encoding': 'gzip' }, { 'Accept-Encoding': 'br' }]) {
        const label = headers['Accept-Encoding'] ?? 'identity';
        const getRes = await get(app.port, ASSET, headers);
        const headRes = await rawRequest(app.port, 'HEAD', ASSET, headers);
        assert.equal(headRes.status, 200, label);
        assert.equal(headRes.body.length, 0, `${label}: HEAD carries no body`);
        assert.equal(headRes.headers['content-length'], String(getRes.body.length), `${label}: Content-Length matches the GET body`);
        assert.equal(headRes.headers['content-length'], getRes.headers['content-length'], label);
        assert.equal(headRes.headers.etag, getRes.headers.etag, label);
        assert.equal(headRes.headers['content-type'], getRes.headers['content-type'], label);
        assert.equal(headRes.headers['content-encoding'], getRes.headers['content-encoding'], label);
      }
    } finally {
      await app.close();
    }
  });
});

describe('server: Accept-Encoding q values', () => {
  it('HTTP-T8: q=0 refuses that encoding; a higher q beats the brotli tie-break', async () => {
    covers('HTTP-T8', ['SERVER-STATIC-HTTP']);
    const app = await start();
    try {
      const identity = await get(app.port, ASSET);

      // gzip refused and nothing else offered: the identity body, not a
      // compressed one and not a 406 (identity was never refused).
      const noGzip = await get(app.port, ASSET, { 'Accept-Encoding': 'gzip;q=0' });
      assert.equal(noGzip.status, 200);
      assert.equal(noGzip.headers['content-encoding'], undefined, 'gzip;q=0 is not compressed');
      assert.deepEqual(noGzip.body, identity.body);

      const cases = [
        // [Accept-Encoding, expected Content-Encoding, decoder]
        ['br;q=0, gzip;q=0.5', 'gzip', (buf) => zlib.gunzipSync(buf)],
        ['gzip;q=0, br;q=1', 'br', (buf) => zlib.brotliDecompressSync(buf)],
        ['br;q=0.5, gzip;q=1', 'gzip', (buf) => zlib.gunzipSync(buf)],
        ['gzip;q=0.5, br;q=1', 'br', (buf) => zlib.brotliDecompressSync(buf)],
      ];
      for (const [header, encoding, decode] of cases) {
        const res = await get(app.port, ASSET, { 'Accept-Encoding': header });
        assert.equal(res.status, 200, header);
        assert.equal(res.headers['content-encoding'], encoding, header);
        assert.deepEqual(decode(res.body), identity.body, `${header} decodes to the identity body`);
      }
    } finally {
      await app.close();
    }
  });

  it('HTTP-T9: an explicit q=0 wins over the wildcard', async () => {
    covers('HTTP-T9', ['SERVER-STATIC-HTTP']);
    const app = await start();
    try {
      const res = await get(app.port, ASSET, { 'Accept-Encoding': 'br;q=0, *;q=1' });
      assert.equal(res.status, 200);
      assert.notEqual(res.headers['content-encoding'], 'br', 'br;q=0 refuses brotli even when * allows the rest');
      assert.ok(
        res.headers['content-encoding'] === 'gzip' || res.headers['content-encoding'] === undefined,
        'gzip (via *) or identity are the acceptable answers'
      );

      const refused = await get(app.port, ASSET, { 'Accept-Encoding': '*;q=0' });
      assert.equal(refused.status, 406, '*;q=0 without an identity entry refuses identity as well');
    } finally {
      await app.close();
    }
  });
});

/*
 * A scratch public/ tree: one page plus the asset files given, so the
 * compression cases can use bodies of exact sizes and compressibility
 * instead of whatever the real assets happen to be.
 */
function makeSite(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-http-'));
  const put = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  };
  put('index.html', '<!doctype html><html><head><title>t</title></head><body></body></html>');
  for (const [rel, body] of Object.entries(files)) put(rel, body);
  return dir;
}

describe('server: lazy compression', () => {
  it('HTTP-T10: concurrent first requests share one variant; an incompressible body falls back to identity or 406', async () => {
    covers('HTTP-T10', ['SERVER-STATIC-HTTP']);
    const compressible = Buffer.from('var x = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";\n'.repeat(4000));
    const incompressible = crypto.randomBytes(8192);
    const app = await start(makeSite({
      'assets/dist/big.js': compressible,
      'assets/dist/random.js': incompressible,
    }));
    try {
      // Ten first requests for the same variant at once: one
      // compression serves them all, and every answer is the same
      // variant (same body, same ETag), never a mix of identity and
      // compressed while the variant is being built.
      const answers = await Promise.all(
        Array.from({ length: 10 }, () => get(app.port, '/assets/dist/big.js', { 'Accept-Encoding': 'br' }))
      );
      for (const res of answers) {
        assert.equal(res.status, 200);
        assert.equal(res.headers['content-encoding'], 'br');
        assert.deepEqual(res.body, answers[0].body);
        assert.equal(res.headers.etag, answers[0].headers.etag);
      }
      assert.deepEqual(zlib.brotliDecompressSync(answers[0].body), compressible);
      const again = await get(app.port, '/assets/dist/big.js', { 'Accept-Encoding': 'br' });
      assert.deepEqual(again.body, answers[0].body, 'the built variant is cached for later requests');

      // Revalidation is answered from the ETag alone, before any
      // variant is built: this body's brotli variant does not exist
      // (it cannot shrink, as shown below), yet a request naming the
      // brotli ETag still revalidates instead of paying for the
      // compression and falling back to identity.
      const brEtag = `"${Buffer.from(crypto.createHash('sha256').update(incompressible).digest('hex'), 'hex').toString('base64url').slice(0, 27)}-br"`;
      const revalidated = await get(app.port, '/assets/dist/random.js', {
        'Accept-Encoding': 'br',
        'If-None-Match': brEtag,
      });
      assert.equal(revalidated.status, 304, 'If-None-Match is judged before the variant is built');
      assert.equal(revalidated.headers.etag, brEtag);

      // A body compression cannot shrink has no compressed variant:
      // identity when the client accepts it, 406 when it refuses
      // identity and only offers encodings that do not beat identity.
      for (const encoding of ['br', 'gzip']) {
        const res = await get(app.port, '/assets/dist/random.js', { 'Accept-Encoding': encoding });
        assert.equal(res.status, 200, encoding);
        assert.equal(res.headers['content-encoding'], undefined, `${encoding} does not shrink random bytes`);
        assert.deepEqual(res.body, incompressible);

        const refused = await get(app.port, '/assets/dist/random.js', {
          'Accept-Encoding': `${encoding}, identity;q=0`,
        });
        assert.equal(refused.status, 406, `${encoding} with identity refused has nothing acceptable`);
        assert.deepEqual(JSON.parse(refused.body.toString('utf8')), { error: 'not acceptable' });
      }
    } finally {
      await app.close();
    }
  });

  it('HTTP-T11: compression starts at exactly 1 KiB', async () => {
    covers('HTTP-T11', ['SERVER-STATIC-HTTP']);
    const app = await start(makeSite({
      'assets/dist/1023.js': Buffer.alloc(1023, 'a'),
      'assets/dist/1024.js': Buffer.alloc(1024, 'a'),
      'assets/dist/1025.js': Buffer.alloc(1025, 'a'),
    }));
    try {
      const under = await get(app.port, '/assets/dist/1023.js', { 'Accept-Encoding': 'br' });
      assert.equal(under.status, 200);
      assert.equal(under.headers['content-encoding'], undefined, 'below 1 KiB the identity body is served');
      assert.equal(under.body.length, 1023);
      assert.equal(under.headers.vary, undefined, 'no variant selection, no Vary');

      for (const size of [1024, 1025]) {
        const res = await get(app.port, `/assets/dist/${size}.js`, { 'Accept-Encoding': 'br' });
        assert.equal(res.status, 200, String(size));
        assert.equal(res.headers['content-encoding'], 'br', `${size} bytes compresses`);
        assert.deepEqual(zlib.brotliDecompressSync(res.body), Buffer.alloc(size, 'a'));
        assert.equal(res.headers.vary, 'Accept-Encoding');
      }
    } finally {
      await app.close();
    }
  });
});

describe('server: methods and versioned pages', () => {
  it('HTTP-T12: anything but GET and HEAD is a JSON error: 405 on known resources, 404 elsewhere', async () => {
    covers('HTTP-T12', ['SERVER-STATIC-HTTP']);
    const app = await start();
    try {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
        for (const requestPath of ['/container.html', ASSET, '/nope', '/wisp/']) {
          const res = await rawRequest(app.port, method, requestPath);
          const label = `${method} ${requestPath}`;
          const known = requestPath === '/container.html' || requestPath === ASSET;
          assert.equal(res.status, known ? 405 : 404, label);
          if (known) assert.equal(res.headers.allow, 'GET, HEAD', label);
          assert.equal(res.headers['content-type'], 'application/json', label);
          assert.deepEqual(
            JSON.parse(res.body.toString('utf8')),
            { error: known ? 'method not allowed' : 'not found' },
            label,
          );
          assert.equal(res.headers['x-content-type-options'], 'nosniff', label);
          assert.equal(
            res.headers['access-control-allow-origin'],
            undefined,
            `${label}: no CORS grant, OPTIONS included`
          );
        }
      }
    } finally {
      await app.close();
    }
  });

  it('HTTP-T13: pages and /sw.js revalidate even with a v parameter', async () => {
    covers('HTTP-T13', ['SERVER-STATIC-HTTP']);
    const app = await start();
    try {
      // A v parameter earns immutable caching only on versionable
      // assets. Pages and the service worker script keep stable URLs,
      // so a versioned spelling of either must still revalidate.
      // Pages spell the requested origin into the body and CSP, so
      // they are private: a shared cache must not store one host's
      // rendering to serve to another. /sw.js names no origin and
      // stays plain no-cache.
      for (const requestPath of [
        '/container.html?v=anything',
        '/index.html?v=anything',
        '/internal/settings.html?v=anything',
      ]) {
        const res = await get(app.port, requestPath);
        assert.equal(res.status, 200, requestPath);
        assert.equal(res.headers['cache-control'], 'private, no-cache', requestPath);
      }
      const sw = await get(app.port, '/sw.js?v=anything');
      assert.equal(sw.headers['cache-control'], 'no-cache');
      assert.equal(sw.headers['service-worker-allowed'], '/');

      // Vary names only the headers the rendering reads: with no
      // trusted proxy the forwarded headers are ignored, so they are
      // not named.
      const page = await get(app.port, '/container.html', {
        'Accept-Encoding': 'br',
        'X-Forwarded-Host': 'ignored.example',
        'X-Forwarded-Proto': 'https',
      });
      assert.equal(page.headers.vary, 'Accept-Encoding, Host');
      assert.doesNotMatch(page.headers['content-security-policy'], /ignored\.example/);
    } finally {
      await app.close();
    }

    // Behind a trusted proxy the forwarded pair is read, so Vary
    // names it and the CSP spells the forwarded origin.
    const proxied = await start(undefined, { trustedProxy: 1 });
    try {
      const page = await get(proxied.port, '/container.html', {
        'Accept-Encoding': 'br',
        'X-Forwarded-Host': 'spoofed.example, real.example',
        'X-Forwarded-Proto': 'https, http',
      });
      assert.equal(page.headers.vary, 'Accept-Encoding, Host, X-Forwarded-Host, X-Forwarded-Proto');
      assert.match(page.headers['content-security-policy'], /'self' http:\/\/real\.example(?:;| )/);
      assert.equal(page.headers['strict-transport-security'], undefined, 'the trusted segment said http, so no HSTS');
    } finally {
      await proxied.close();
    }
  });

  it('HTTP-T13b: a duplicate Host header is a 400, on a page and on the upgrade alike', async () => {
    covers('HTTP-T13b', ['SERVER-STATIC-HTTP']);
    const app = await start();
    const raw = (request) => new Promise((resolve, reject) => {
      const socket = net.connect(app.port, '127.0.0.1', () => socket.end(request));
      const chunks = [];
      socket.on('data', (c) => chunks.push(c));
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.on('error', reject);
    });
    try {
      const page = await raw('GET /container.html HTTP/1.1\r\nHost: a.example\r\nHost: b.example\r\nConnection: close\r\n\r\n');
      assert.match(page, /^HTTP\/1\.1 400 /, 'two Host headers on a page request');
      assert.match(page, /"error":"bad request"/);
      const upgrade = await raw(
        'GET /wisp/ HTTP/1.1\r\nHost: a.example\r\nhost: b.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'
      );
      assert.match(upgrade, /^HTTP\/1\.1 400 /, 'two Host headers on a WebSocket upgrade');
      const single = await raw('GET /container.html HTTP/1.1\r\nHost: a.example\r\nConnection: close\r\n\r\n');
      assert.match(single, /^HTTP\/1\.1 200 /, 'one Host header is served as usual');
    } finally {
      await app.close();
    }
  });
});

describe('server: gateway shutdown', () => {
  it('GW-T1: closing while the gateway import is still in flight refuses the upgrade and completes', async () => {
    covers('GW-T1', ['SERVER-GATEWAY-SHUTDOWN']);
    const app = await start();
    const socket = net.connect(app.port, '127.0.0.1');
    socket.on('error', () => {});
    let received = Buffer.alloc(0);
    socket.on('data', (chunk) => { received = Buffer.concat([received, chunk]); });
    const socketClosed = new Promise((resolve) => socket.once('close', resolve));
    try {
      await new Promise((resolve) => socket.once('connect', resolve));
      // A well-formed upgrade: the first one, so the gateway module is
      // still being imported when close() runs.
      socket.write(
        'GET /wisp/ HTTP/1.1\r\n' +
        `Host: 127.0.0.1:${app.port}\r\n` +
        'Connection: Upgrade\r\n' +
        'Upgrade: websocket\r\n' +
        'Sec-WebSocket-Version: 13\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
        `Origin: http://127.0.0.1:${app.port}\r\n` +
        '\r\n'
      );
      const closing = app.close();
      const outcome = await Promise.race([
        Promise.all([closing, socketClosed]).then(() => 'closed'),
        new Promise((resolve) => setTimeout(() => resolve('timed out'), 30000)),
      ]);
      assert.equal(outcome, 'closed', 'close() completes and the pending upgrade socket is dropped');
      assert.ok(!received.toString('latin1').includes('101'), 'the upgrade was never accepted');
    } finally {
      socket.destroy();
      await app.close();
    }
    // Nothing listens any more: a later upgrade cannot be accepted by
    // a gateway that finished loading after the close.
    await assert.rejects(
      new Promise((resolve, reject) => {
        const late = net.connect(app.port, '127.0.0.1');
        late.once('connect', () => { late.destroy(); resolve(); });
        late.once('error', reject);
      }),
      /ECONNREFUSED/
    );
  });
});

describe('server: response metadata and shutdown', () => {
  it('HTTP-T14: a 304 carries cache and security headers, no representation metadata', async () => {
    covers('HTTP-T14', ['SERVER-STATIC-HTTP']);
    const app = await start();
    try {
      const first = await get(app.port, ASSET, { 'Accept-Encoding': 'gzip' });
      const revalidated = await get(app.port, ASSET, {
        'Accept-Encoding': 'gzip',
        'If-None-Match': first.headers.etag,
      });
      assert.equal(revalidated.status, 304);
      assert.equal(revalidated.headers.etag, first.headers.etag);
      assert.equal(revalidated.headers['cache-control'], first.headers['cache-control']);
      assert.equal(revalidated.headers.vary, first.headers.vary);
      assert.equal(revalidated.headers['x-content-type-options'], 'nosniff');
      assert.equal(revalidated.headers['content-type'], undefined, 'no body, no Content-Type');
      assert.equal(revalidated.headers['content-encoding'], undefined, 'no body, no Content-Encoding');
      assert.equal(revalidated.headers['content-length'], undefined);

      // A page 304 keeps its security headers (CSP included) and
      // still drops the representation metadata.
      const page = await get(app.port, '/container.html', { 'Accept-Encoding': 'br' });
      const pageRevalidated = await get(app.port, '/container.html', {
        'Accept-Encoding': 'br',
        'If-None-Match': page.headers.etag,
      });
      assert.equal(pageRevalidated.status, 304);
      assert.equal(
        pageRevalidated.headers['content-security-policy'],
        page.headers['content-security-policy']
      );
      assert.equal(pageRevalidated.headers['content-type'], undefined);
      assert.equal(pageRevalidated.headers['content-encoding'], undefined);

      // Service-Worker-Allowed describes the script response, not a
      // 304; a cache updating its stored response keeps the stored
      // value.
      const sw = await get(app.port, '/sw.js');
      const swRevalidated = await get(app.port, '/sw.js', {
        'If-None-Match': sw.headers.etag,
      });
      assert.equal(swRevalidated.status, 304);
      assert.equal(swRevalidated.headers['service-worker-allowed'], undefined);
    } finally {
      await app.close();
    }
  });

  it('HTTP-T15: when the preferred coding does not shrink the body, the other coding is tried', async () => {
    covers('HTTP-T15', ['SERVER-STATIC-HTTP']);
    // A body gzip cannot shrink but brotli can: mostly random bytes
    // with a repeated chunk, searched deterministically so the
    // precondition is checked, not assumed.
    let body = null;
    for (let seed0 = 1; seed0 < 400 && !body; seed0 += 1) {
      let seed = seed0 * 7919 + 32;
      const rnd = () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return seed / 0x7fffffff;
      };
      const chunk = Buffer.from(Array.from({ length: 32 }, () => Math.floor(rnd() * 256)));
      const parts = [];
      for (let i = 0; i < 64; i += 1) {
        parts.push(rnd() < 0.1
          ? chunk
          : Buffer.from(Array.from({ length: 32 }, () => Math.floor(rnd() * 256))));
      }
      const candidate = Buffer.concat(parts);
      const gzipSize = zlib.gzipSync(candidate, { level: 6 }).length;
      const brSize = zlib.brotliCompressSync(candidate, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
      }).length;
      if (gzipSize >= candidate.length && brSize < candidate.length) body = candidate;
    }
    assert.ok(body, 'found a body only brotli shrinks');
    const app = await start(makeSite({ 'assets/dist/mixed.js': body }));
    try {
      // gzip is preferred and identity refused: the answer is the
      // brotli variant, not a 406 and not identity.
      const res = await get(app.port, '/assets/dist/mixed.js', {
        'Accept-Encoding': 'gzip;q=1, br;q=0.5, identity;q=0',
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers['content-encoding'], 'br');
      assert.deepEqual(zlib.brotliDecompressSync(res.body), body);
    } finally {
      await app.close();
    }
  });

  it('HTTP-T16: OPTIONS * is a 405 with Allow, never a CORS grant', async () => {
    covers('HTTP-T16', ['SERVER-STATIC-HTTP']);
    const app = await start();
    const raw = (request) => new Promise((resolve, reject) => {
      const socket = net.connect(app.port, '127.0.0.1', () => socket.end(request));
      const chunks = [];
      socket.on('data', (c) => chunks.push(c));
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.on('error', reject);
    });
    try {
      const res = await raw('OPTIONS * HTTP/1.1\r\nHost: a.example\r\nConnection: close\r\n\r\n');
      assert.match(res, /^HTTP\/1\.1 405 /);
      assert.match(res, /\r\nAllow: GET, HEAD\r\n/i);
      assert.doesNotMatch(res, /access-control-allow-origin/i);
    } finally {
      await app.close();
    }
  });

  it('HTTP-T17: a missing or empty Host is a 400 on page and upgrade alike', async () => {
    covers('HTTP-T17', ['SERVER-STATIC-HTTP']);
    const app = await start();
    const raw = (request) => new Promise((resolve, reject) => {
      const socket = net.connect(app.port, '127.0.0.1', () => socket.end(request));
      const chunks = [];
      socket.on('data', (c) => chunks.push(c));
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.on('error', reject);
    });
    try {
      const noHost = await raw('GET /container.html HTTP/1.1\r\nConnection: close\r\n\r\n');
      assert.match(noHost, /^HTTP\/1\.1 400 /, 'HTTP/1.1 without Host');
      const emptyHost = await raw('GET /container.html HTTP/1.1\r\nHost:\r\nConnection: close\r\n\r\n');
      assert.match(emptyHost, /^HTTP\/1\.1 400 /, 'empty Host');
      const upgrade = await raw(
        'GET /wisp/ HTTP/1.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'
      );
      assert.match(upgrade, /^HTTP\/1\.1 400 /, 'upgrade without Host is not accepted');
      const http10 = await raw('GET /container.html HTTP/1.0\r\n\r\n');
      assert.match(http10, /^HTTP\/1\.1 200 /, 'HTTP/1.0 without Host is served');
    } finally {
      await app.close();
    }
  });

  it('GW-T2: close() does not wait out the keep-alive timeout for a request that finishes during shutdown', async () => {
    covers('GW-T2', ['SERVER-GATEWAY-SHUTDOWN']);
    const app = await start();
    const socket = net.connect(app.port, '127.0.0.1');
    socket.on('error', () => {});
    let received = '';
    socket.on('data', (chunk) => { received += chunk.toString('latin1'); });
    try {
      await new Promise((resolve) => socket.once('connect', resolve));
      // A request in flight when close() begins: headers incomplete,
      // so the connection is not idle yet.
      socket.write('GET /container.html HTTP/1.1\r\nHost: a.example\r\n');
      await new Promise((resolve) => setTimeout(resolve, 50));
      const closing = app.close();
      await new Promise((resolve) => setTimeout(resolve, 50));
      // The request completes during shutdown and the connection
      // becomes an idle keep-alive one; close() must drop it on its
      // sweep, not after the 65-second keep-alive timeout.
      socket.write('\r\n');
      const outcome = await Promise.race([
        closing.then(() => 'closed'),
        new Promise((resolve) => setTimeout(() => resolve('timed out'), 5000)),
      ]);
      assert.equal(outcome, 'closed');
      assert.match(received, /^HTTP\/1\.1 200 /, 'the in-flight request was answered');
    } finally {
      socket.destroy();
      await app.close();
    }
  });
});
