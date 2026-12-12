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
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../../src/server/create-server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// A compressible asset well over the 1 KiB compression threshold, so the
// identity, gzip and br variants all exist.
const ASSET = '/assets/css/shell.css';

async function start() {
  const app = createServer({ testOnly: { disableRateLimit: true } });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  return { port: app.server.address().port, close: app.close };
}

function rawRequest(port, method, requestPath, headers = {}) {
  return new Promise((resolve, reject) => {
    http
      .request({ host: '127.0.0.1', port, path: requestPath, method, headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      })
      .on('error', reject)
      .end();
  });
}

const get = (port, requestPath, headers) => rawRequest(port, 'GET', requestPath, headers);

describe('server: security headers by response kind', () => {
  it('HTML pages carry Permissions-Policy, Referrer-Policy and COOP', async () => {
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
      // Denied for everyone, including this origin.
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
        'clipboard-read',
        'autoplay',
      ]) {
        assert.equal(directives.get(feature), '()', `${feature} is denied`);
      }
      // The shell actions that stay available to this origin only
      // (see the comment in security-headers.js).
      for (const feature of ['clipboard-write', 'fullscreen', 'picture-in-picture']) {
        assert.equal(directives.get(feature), '(self)', `${feature} is self-only`);
      }
      // Nothing is granted to every origin.
      for (const [feature, value] of directives) {
        assert.ok(!value.includes('*'), `${feature} must not allow *`);
      }
    } finally {
      await app.close();
    }
  });

  it('static assets and errors carry only nosniff and CORP', async () => {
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
  it('a bundle is immutable only under its own content hash', async () => {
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

  it('other versioned assets are immutable under any v', async () => {
    const app = await start();
    try {
      const res = await get(app.port, '/scramjet/scramjet.js?v=anything');
      assert.equal(res.status, 200);
      assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable');
      const plain = await get(app.port, '/scramjet/scramjet.js');
      assert.equal(plain.headers['cache-control'], 'no-cache', 'without v it revalidates');
    } finally {
      await app.close();
    }
  });
});

describe('server: ETag revalidation', () => {
  it('If-None-Match with the served ETag answers 304 with no body', async () => {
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

  it('ETags are per encoding variant: the identity tag does not validate the gzip body', async () => {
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
  it('HEAD answers like GET, with the same Content-Length and no body', async () => {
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
  it('q=0 refuses that encoding; a higher q beats the brotli tie-break', async () => {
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

  it('an explicit q=0 wins over the wildcard', async () => {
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
