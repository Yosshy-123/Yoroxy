/*
 * HTTP semantics of the static delivery (src/server/static-routes.js and
 * security-headers.js) that the route/wasm specs do not pin down:
 * Permissions-Policy on every response, ETag revalidation (304), HEAD,
 * and Accept-Encoding q values.
 *
 * Raw http requests throughout: fetch would decompress transparently,
 * add its own Accept-Encoding, and hide the wire headers under test.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { createServer } from '../../../src/server/create-server.js';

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

describe('server: Permissions-Policy', () => {
  it('every response denies the powerful features the shell never uses', async () => {
    const app = await start();
    try {
      // A shell page, a static asset and a 404: the header is added by
      // middleware, so no response class may miss it.
      for (const requestPath of ['/container.html', ASSET, '/nope']) {
        const res = await get(app.port, requestPath);
        const header = res.headers['permissions-policy'];
        assert.ok(header, `${requestPath} carries Permissions-Policy`);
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
          assert.equal(directives.get(feature), '()', `${requestPath}: ${feature} is denied`);
        }
        // The shell actions that stay available to this origin only
        // (see the comment in security-headers.js).
        for (const feature of ['clipboard-write', 'fullscreen', 'picture-in-picture']) {
          assert.equal(directives.get(feature), '(self)', `${requestPath}: ${feature} is self-only`);
        }
        // Nothing is granted to every origin.
        for (const [feature, value] of directives) {
          assert.ok(!value.includes('*'), `${requestPath}: ${feature} must not allow *`);
        }
      }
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
