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
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { createServer } from '../../../src/server/create-server.js';
import { createRequestHandler } from '../../../src/server/static-routes.js';
import { buildShellPages } from '../../../src/server/pages/page-registry.js';
import { resolveLimits } from '../../../src/server/limits.js';
import { metricsSnapshot, resetMetrics } from '../../../src/server/metrics.js';
import { listenLoopback, makeSite, rawRequest } from '../../support/in-process-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// A compressible asset well over the 1 KiB compression threshold, so the
// identity, gzip and br variants all exist.
const ASSET = '/assets/dist/shell-ui.css';

async function start(publicDir, { trustedProxy = 0, limits, testOnly = {} } = {}) {
  const app = createServer({
    publicDir, trustedProxy, limits,
    testOnly: { disableRateLimit: true, ...testOnly },
  });
  return { port: await listenLoopback(app.server), close: app.close, server: app.server };
}

const get = (port, requestPath, headers) => rawRequest(port, 'GET', requestPath, headers);

describe('server: security headers by response kind', () => {
  it('HTTP-T1: HTML pages carry Permissions-Policy, Referrer-Policy and COOP', async () => {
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
      // denied for everyone, including this origin: exactly the
      // features the tab frame delegation denies outright.
      for (const feature of [
        'accelerometer',
        'ambient-light-sensor',
        'aria-notify',
        'attribution-reporting',
        'battery',
        'browsing-topics',
        'captured-surface-control',
        'ch-device-memory',
        'ch-downlink',
        'ch-dpr',
        'ch-ect',
        'ch-prefers-color-scheme',
        'ch-prefers-reduced-motion',
        'ch-prefers-reduced-transparency',
        'ch-rtt',
        'ch-save-data',
        'ch-ua',
        'ch-ua-arch',
        'ch-ua-bitness',
        'ch-ua-form-factors',
        'ch-ua-full-version',
        'ch-ua-full-version-list',
        'ch-ua-high-entropy-values',
        'ch-ua-mobile',
        'ch-ua-model',
        'ch-ua-platform',
        'ch-ua-platform-version',
        'ch-ua-wow64',
        'ch-viewport-height',
        'ch-viewport-width',
        'ch-width',
        'compute-pressure',
        'cross-origin-isolated',
        'deferred-fetch',
        'deferred-fetch-minimal',
        'digital-credentials-create',
        'digital-credentials-get',
        'document-domain',
        'focus-without-user-activation',
        'gyroscope',
        'interest-cohort',
        'join-ad-interest-group',
        'keyboard-map',
        'language-detector',
        'language-model',
        'local-network',
        'local-network-access',
        'loopback-network',
        'magnetometer',
        'navigation-override',
        'on-device-speech-recognition',
        'private-aggregation',
        'private-state-token-issuance',
        'private-state-token-redemption',
        'proofreader',
        'rewriter',
        'run-ad-auction',
        'shared-autofill',
        'shared-storage',
        'shared-storage-select-url',
        'summarizer',
        'sync-xhr',
        'translator',
        'unload',
        'vertical-scroll',
        'web-app-installation',
        'writer',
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
      // An error answering for the stylesheet carries its CORP
      // exception too: the sandboxed interface document must be
      // able to read the 412, where a script's error keeps
      // same-origin.
      const stylesheetError = await get(app.port, ASSET, { 'If-Match': '"no-such-tag"' });
      assert.equal(stylesheetError.status, 412);
      assert.equal(stylesheetError.headers['cross-origin-resource-policy'], 'cross-origin',
        'a stylesheet 412 keeps cross-origin CORP');
      const scriptError = await get(app.port, '/assets/dist/container.js', { 'If-Match': '"no-such-tag"' });
      assert.equal(scriptError.status, 412);
      assert.equal(scriptError.headers['cross-origin-resource-policy'], 'same-origin',
        'a script 412 keeps same-origin CORP');
    } finally {
      await app.close();
    }
  });
});

describe('server: stylesheet CORP on errors outside the entry', () => {
  it('HTTP-T2b: every error answering a stylesheet request carries its CORP exception', async () => {
    const app = await start();
    // One raw exchange, for the bare-socket refusals: the answer
    // is read to close, headers and all.
    const exchange = (payload) => new Promise((resolve, reject) => {
      const socket = net.connect(app.port, '127.0.0.1', () => socket.write(payload));
      let received = '';
      socket.on('data', (chunk) => { received += chunk.toString('latin1'); });
      socket.on('error', reject);
      socket.on('close', () => resolve(received));
      socket.setTimeout(10000, () => socket.destroy(new Error('exchange timed out')));
    });
    try {
      // The entry-outside refusals a stylesheet fetch can meet:
      // a wrong method and an unknown Expect, where a script's
      // same refusals keep the same-origin default.
      const method = await rawRequest(app.port, 'POST', ASSET);
      assert.equal(method.status, 405);
      assert.equal(method.headers['cross-origin-resource-policy'], 'cross-origin',
        'a stylesheet 405 keeps cross-origin CORP');
      const scriptMethod = await rawRequest(app.port, 'POST', '/assets/dist/container.js');
      assert.equal(scriptMethod.status, 405);
      assert.equal(scriptMethod.headers['cross-origin-resource-policy'], 'same-origin',
        'a script 405 keeps same-origin CORP');
      const expectation = await get(app.port, ASSET, { Expect: 'banana' });
      assert.equal(expectation.status, 417);
      assert.equal(expectation.headers['cross-origin-resource-policy'], 'cross-origin',
        'a stylesheet 417 keeps cross-origin CORP');
      // A bare refusal: an upgrade to the stylesheet path is a
      // 404 written to the socket, with the same exception; a
      // path-form CONNECT to it is the bare 405.
      const upgrade = await exchange(
        `GET ${ASSET} HTTP/1.1\r\nHost: a.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
      );
      assert.match(upgrade, /^HTTP\/1\.1 404 /);
      assert.match(upgrade, /\r\nCross-Origin-Resource-Policy: cross-origin\r\n/,
        'a stylesheet upgrade refusal keeps cross-origin CORP');
      const connect = await exchange(
        `CONNECT ${ASSET} HTTP/1.1\r\nHost: a.example\r\n\r\n`,
      );
      assert.match(connect, /^HTTP\/1\.1 405 /);
      assert.match(connect, /\r\nCross-Origin-Resource-Policy: cross-origin\r\n/,
        'a stylesheet CONNECT refusal keeps cross-origin CORP');
      // An unknown .css path is no stylesheet entry: the
      // exception belongs to the entry, not the extension.
      const unknown = await rawRequest(app.port, 'POST', '/assets/dist/nope.css');
      assert.equal(unknown.status, 404);
      assert.equal(unknown.headers['cross-origin-resource-policy'], 'same-origin');
    } finally {
      await app.close();
    }

    // Admission's refusals, judged through the handler directly:
    // an empty rate bucket (the 429) and a rebound name in local
    // mode (the 403), each answering a stylesheet request.
    const publicDir = path.join(root, 'public');
    const pages = buildShellPages({ publicDir });
    const fakeRes = () => ({
      headersSent: false,
      statusCode: 200,
      headers: {},
      getHeaderNames() { return Object.keys(this.headers); },
      removeHeader(name) { delete this.headers[name]; },
      setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
      end() {},
      destroy() {},
    });
    const fakeReq = (headers) => ({
      method: 'GET',
      url: ASSET,
      headers,
      rawHeaders: Object.entries(headers).flatMap(([k, v]) => [k, v]),
      httpVersionMajor: 1,
      httpVersionMinor: 1,
      socket: { remoteAddress: '127.0.0.1' },
    });
    {
      const handler = createRequestHandler({
        publicDir,
        pages,
        staticLimiter: { take: () => false, retryAfterSeconds: () => 1 },
      });
      const res = fakeRes();
      assert.equal(handler.admitRequest(fakeReq({ host: 'a.example' }), res), null);
      assert.equal(res.statusCode, 429);
      assert.equal(res.headers['cross-origin-resource-policy'], 'cross-origin',
        'a stylesheet 429 keeps cross-origin CORP');
    }
    {
      const handler = createRequestHandler({ publicDir, pages, local: true });
      const res = fakeRes();
      assert.equal(handler.admitRequest(fakeReq({ host: 'proxy.example.com' }), res), null);
      assert.equal(res.statusCode, 403);
      assert.equal(res.headers['cross-origin-resource-policy'], 'cross-origin',
        'a stylesheet 403 keeps cross-origin CORP');
    }
  });
});

describe('server: immutable caching', () => {
  it('HTTP-T3: a bundle is immutable only under its own content hash', async () => {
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
      // A repeated v is judged on its first occurrence alone.
      const firstWins = await get(app.port, `/assets/dist/container.js?v=${hash}&v=wrong`);
      assert.equal(firstWins.headers['cache-control'], immutable,
        'the first v names the body, the second is not read');
      const firstLoses = await get(app.port, `/assets/dist/container.js?v=wrong&v=${hash}`);
      assert.equal(firstLoses.headers['cache-control'], 'no-cache',
        'a wrong first v revalidates however the second reads');
    } finally {
      await app.close();
    }
  });

  it('HTTP-T4: vendored assets are immutable only under their own content hash too', async () => {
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

      // W/* names no tag: the "*" of the precondition is the
      // bare element, and the weak prefix prefixes a quoted
      // tag only. Stripping it unconditionally answered a
      // 304 for these.
      for (const header of ['W/*', '"stale", W/*']) {
        const res = await get(app.port, ASSET, { 'If-None-Match': header });
        assert.equal(res.status, 200, `If-None-Match: ${header} gets the full body`);
        assert.deepEqual(res.body, first.body);
      }
    } finally {
      await app.close();
    }
  });

  it('HTTP-T5b: If-Match is judged strongly, before If-None-Match', async () => {
    const app = await start();
    try {
      const first = await get(app.port, ASSET);
      const etag = first.headers.etag;
      for (const header of [etag, `"stale", ${etag}`, '*']) {
        const res = await get(app.port, ASSET, { 'If-Match': header });
        assert.equal(res.status, 200, `If-Match: ${header}`);
        assert.deepEqual(res.body, first.body);
      }
      // A passing If-Match does not suppress If-None-Match
      // (RFC 9110 13.2.2): both matching is the 304
      // If-None-Match alone would answer, not a 200. A passing
      // If-Match with a stale If-None-Match still serves.
      const both = await get(app.port, ASSET, { 'If-Match': etag, 'If-None-Match': etag });
      assert.equal(both.status, 304, 'a matching If-Match does not suppress If-None-Match');
      const staleNone = await get(app.port, ASSET,
        { 'If-Match': etag, 'If-None-Match': '"stale"' });
      assert.equal(staleNone.status, 200, 'a stale If-None-Match passes after If-Match');
      assert.deepEqual(staleNone.body, first.body);
      // Strong comparison: a weak tag never matches, and a stale
      // tag is a 412 - even when If-None-Match names the current
      // tag and would otherwise answer 304.
      for (const headers of [
        { 'If-Match': `W/${etag}` },
        { 'If-Match': '"stale"' },
        { 'If-Match': '"stale"', 'If-None-Match': etag },
      ]) {
        const res = await get(app.port, ASSET, headers);
        assert.equal(res.status, 412, JSON.stringify(headers));
        assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'precondition failed' });
      }
    } finally {
      await app.close();
    }
  });

  it('HTTP-T5b2: an empty precondition list is no precondition, in either header', async () => {
    const app = await start();
    try {
      const first = await get(app.port, ASSET);
      const etag = first.headers.etag;
      // Empty elements name no tag: dropped from either header
      // alike, and a header of empty elements alone is no
      // precondition at all - the asset serves, and an unknown
      // path keeps its 404 instead of a 412 only If-Match gave.
      for (const headers of [
        { 'If-Match': '' },
        { 'If-None-Match': '' },
        { 'If-Match': ',' },
        { 'If-None-Match': ' , , ' },
      ]) {
        const res = await get(app.port, ASSET, headers);
        assert.equal(res.status, 200, JSON.stringify(headers));
        assert.deepEqual(res.body, first.body, JSON.stringify(headers));
        const unknown = await get(app.port, '/nope', headers);
        assert.equal(unknown.status, 404, `unknown path ${JSON.stringify(headers)}`);
      }
      // Empty elements beside a named tag change nothing: a
      // stale tag still fails If-Match, the current tag still
      // answers 304 to If-None-Match, and "*" still passes.
      const stale = await get(app.port, ASSET, { 'If-Match': ', "stale",' });
      assert.equal(stale.status, 412, 'a named stale tag still fails');
      const current = await get(app.port, ASSET, { 'If-None-Match': `, ${etag}` });
      assert.equal(current.status, 304, 'the current tag still matches');
      const star = await get(app.port, ASSET, { 'If-Match': ', *' });
      assert.equal(star.status, 200, '"*" still passes');
    } finally {
      await app.close();
    }
  });

  it('HTTP-T5c: preconditions are judged before existence, method and negotiation; Range and date preconditions are ignored', async () => {
    const app = await start();
    try {
      const first = await get(app.port, ASSET);
      const etag = first.headers.etag;
      // RFC 9110 13.2.2 order: a failing precondition answers
      // 412 ahead of the 404 for an unknown path, the 405 for a
      // method the resource does not take, and the 406 for an
      // Accept-Encoding that accepts nothing; a matching
      // If-None-Match answers 304 ahead of that 406. Only a
      // passing precondition falls through to those outcomes.
      const cases = [
        ['GET', '/nope', { 'If-Match': '*' }, 412],
        ['GET', '/nope', { 'If-Match': '"stale"' }, 412],
        ['GET', '/nope', { 'If-None-Match': '*' }, 404],
        ['POST', '/nope', { 'If-Match': '*' }, 412],
        ['POST', '/container.html', { 'If-Match': '"stale"' }, 412],
        ['POST', ASSET, { 'If-Match': '"stale"' }, 412],
        ['POST', ASSET, { 'If-Match': etag }, 405],
        ['POST', ASSET, { 'If-Match': '*' }, 405],
        ['POST', ASSET, { 'If-None-Match': etag }, 412],
        ['POST', ASSET, { 'If-None-Match': '*' }, 412],
        ['POST', ASSET, { 'If-None-Match': '"stale"' }, 405],
        // If-Match present and passing does not suppress
        // If-None-Match here either: its match is a 412 for a
        // method that is not GET/HEAD, ahead of the 405.
        ['POST', ASSET, { 'If-Match': etag, 'If-None-Match': etag }, 412],
        ['POST', ASSET, { 'If-Match': '*', 'If-None-Match': '*' }, 412],
        ['GET', ASSET, { 'If-None-Match': etag, 'Accept-Encoding': 'identity;q=0' }, 304],
        ['GET', ASSET, { 'If-None-Match': '*', 'Accept-Encoding': 'identity;q=0' }, 304],
        ['GET', ASSET, { 'If-None-Match': '"stale"', 'Accept-Encoding': 'identity;q=0' }, 406],
        ['GET', ASSET, { 'If-Match': '"stale"', 'Accept-Encoding': 'identity;q=0' }, 412],
        ['GET', ASSET, { 'If-Match': etag, 'Accept-Encoding': 'identity;q=0' }, 406],
      ];
      for (const [method, requestPath, headers, status] of cases) {
        const res = await rawRequest(app.port, method, requestPath, headers);
        assert.equal(res.status, status, `${method} ${requestPath} ${JSON.stringify(headers)}`);
        if (status === 304) assert.equal(res.headers.etag, etag, 'the 304 repeats the matched ETag');
        if (status === 412) {
          assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'precondition failed' });
        }
      }
      // The stylesheet 412 on the method path keeps its CORP
      // exception, as the 405 it precedes does.
      const stylesheet = await rawRequest(app.port, 'POST', ASSET, { 'If-Match': '"stale"' });
      assert.equal(stylesheet.headers['cross-origin-resource-policy'], 'cross-origin');

      // Revalidation is by ETag only and ranges are not served:
      // no Last-Modified, no Accept-Ranges, and Range / If-Range
      // / the date preconditions are ignored - the whole body
      // with a 200, however the dates read.
      assert.equal(first.headers['last-modified'], undefined, 'no Last-Modified is sent');
      assert.equal(first.headers['accept-ranges'], undefined, 'no Accept-Ranges is advertised');
      for (const headers of [
        { Range: 'bytes=0-9' },
        { Range: 'bytes=0-9', 'If-Range': etag },
        { 'If-Modified-Since': new Date(Date.now() + 86400000).toUTCString() },
        { 'If-Unmodified-Since': new Date(0).toUTCString() },
      ]) {
        const res = await get(app.port, ASSET, headers);
        assert.equal(res.status, 200, JSON.stringify(headers));
        assert.deepEqual(res.body, first.body, `${JSON.stringify(headers)} gets the whole body`);
        assert.equal(res.headers['content-range'], undefined);
      }
    } finally {
      await app.close();
    }
  });

  it('HTTP-T6: ETags are per encoding variant: the identity tag does not validate the gzip body', async () => {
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
    const app = await start();
    try {
      const identity = await get(app.port, ASSET);

      // gzip refused and nothing else offered: the identity body, not a
      // compressed one and not a 406 (identity was never refused).
      const noGzip = await get(app.port, ASSET, { 'Accept-Encoding': 'gzip;q=0' });
      assert.equal(noGzip.status, 200);
      assert.equal(noGzip.headers['content-encoding'], undefined, 'gzip;q=0 is not compressed');
      assert.deepEqual(noGzip.body, identity.body);

      // A q that is malformed or repeated makes the entry
      // invalid, the same disposition as q=2: recorded as an
      // explicit q=0, not read as q=1, so none of these
      // spellings of a refusal (or of an acceptance
      // contradicted by a refusal) yields gzip.
      for (const header of [
        'gzip;q = 0', 'gzip;q= 0', 'gzip;q=0;q=1', 'gzip;q=1;q=0', 'gzip;q=2',
        'gzip;q=1, gzip;q=0', 'gzip;q=0, gzip;q=1',
      ]) {
        const res = await get(app.port, ASSET, { 'Accept-Encoding': header });
        assert.equal(res.status, 200, header);
        assert.equal(res.headers['content-encoding'], undefined,
          `${header} does not select gzip`);
        assert.deepEqual(res.body, identity.body, header);
      }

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
    const app = await start();
    try {
      const res = await get(app.port, ASSET, { 'Accept-Encoding': 'br;q=0, *;q=1' });
      assert.equal(res.status, 200);
      assert.notEqual(res.headers['content-encoding'], 'br', 'br;q=0 refuses brotli even when * allows the rest');
      assert.ok(
        res.headers['content-encoding'] === 'gzip' || res.headers['content-encoding'] === undefined,
        'gzip (via *) or identity are the acceptable answers'
      );

      // A duplicated or malformed-q entry is an explicit q=0
      // for every coding, not a dropped entry the wildcard
      // then allows: each spelling below refuses br - a
      // duplicate (a third listing and a case-differing one
      // included), a malformed q (out of range, spaced, a
      // second q, q alone, q= with nothing after it), either
      // order of a malformed and a well-formed listing, and
      // even a duplicated acceptance - so gzip, allowed by
      // '*', is served instead of br.
      for (const header of [
        'br;q=0, br;q=0, *;q=1', 'br;q=0, br;q=0, br;q=0, *;q=1',
        'BR;q=0, br;q=0, *;q=1', 'br, br, *;q=1',
        'br;q=bad, *;q=1', 'br;q=2, *;q=1', 'br;q = 0, *;q=1',
        'br;q= 0, *;q=1', 'br;q=0;q=1, *;q=1', 'br;q, *;q=1',
        'br;q=, *;q=1', 'br;q=bad, br;q=1, *;q=1',
        'br;q=1, br;q=bad, *;q=1',
      ]) {
        const dup = await get(app.port, ASSET, { 'Accept-Encoding': header });
        assert.equal(dup.status, 200, header);
        assert.equal(dup.headers['content-encoding'], 'gzip',
          `${header} refuses br; the wildcard allows gzip`);
      }
      // Both compressed codings refused that way leaves the
      // identity body the wildcard allows; with identity
      // refused as well, nothing acceptable remains.
      for (const header of [
        'gzip;q=0, gzip;q=0, *;q=1, br;q=0',
        'gzip;q = 0, *;q=1, br;q=0',
        'br;q=bad, gzip;q=bad, *;q=1',
        'br;q=0, br;q=0, gzip;q=0, gzip;q=0, *;q=1',
      ]) {
        const both = await get(app.port, ASSET, { 'Accept-Encoding': header });
        assert.equal(both.status, 200, header);
        assert.equal(both.headers['content-encoding'], undefined,
          `${header} refuses both codings; identity is served`);
      }
      for (const header of [
        'br;q=bad, gzip;q=bad, identity;q=0, *;q=1',
        'br;q=0, br;q=0, gzip;q=0, gzip;q=0, identity;q=0, *;q=1',
      ]) {
        const none = await get(app.port, ASSET, { 'Accept-Encoding': header });
        assert.equal(none.status, 406, `${header} refuses everything available`);
      }

      const refused = await get(app.port, ASSET, { 'Accept-Encoding': '*;q=0' });
      assert.equal(refused.status, 406, '*;q=0 without an identity entry refuses identity as well');
      // The 406 answers for a stylesheet, so it carries the
      // stylesheet's CORP exception, not the error default.
      assert.equal(refused.headers['cross-origin-resource-policy'], 'cross-origin',
        'a stylesheet 406 keeps cross-origin CORP');

      // Identity and '*' with a malformed or duplicated q are
      // an explicit q=0, not a dropped entry: dropped, identity
      // would fall back to acceptable (and '*' to that fallback)
      // and a later listing could overwrite the refusal. None
      // of these spellings is served the identity body.
      for (const header of [
        'identity;q=bad', 'identity;q=0, identity;q=1', 'identity;q=1, identity;q=1',
        'identity;q=bad, identity;q=1',
        '*;q=bad', '*;q=0, *;q=1', '*;q=1, *;q=1', '*;q=bad, *;q=1',
      ]) {
        const res = await get(app.port, ASSET, { 'Accept-Encoding': header });
        assert.equal(res.status, 406, `${header} refuses everything available`);
        assert.equal(res.headers['cross-origin-resource-policy'], 'cross-origin', header);
      }
      // The explicit q=0 refuses only identity (or the
      // wildcard): a compressed coding actually offered is
      // still served.
      for (const header of ['identity;q=bad, br', '*;q=bad, br']) {
        const res = await get(app.port, ASSET, { 'Accept-Encoding': header });
        assert.equal(res.status, 200, header);
        assert.equal(res.headers['content-encoding'], 'br', header);
      }
    } finally {
      await app.close();
    }
  });
});

/* The compression cases build scratch trees (makeSite) with bodies
 * of exact sizes and compressibility, instead of whatever the real
 * assets happen to be. */

describe('server: lazy compression', () => {
  it('HTTP-T10: concurrent first requests share one variant; an incompressible body falls back to identity or 406', async (t) => {
    const compressible = Buffer.from('var x = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";\n'.repeat(4000));
    const incompressible = crypto.randomBytes(8192);
    const app = await start(makeSite(t, {
      'assets/dist/big.js': compressible,
      'assets/dist/random.js': incompressible,
    }).dir);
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

      // A precondition is judged against the encoding that will
      // actually be served, not the candidate: this body's
      // brotli variant cannot shrink it, so the final encoding
      // is identity and a request naming the brotli ETag does
      // not revalidate against a body it will not receive
      // (HTTP-T10d covers the combinations).
      const brEtag = `"${Buffer.from(crypto.createHash('sha256').update(incompressible).digest('hex'), 'hex').toString('base64url').slice(0, 27)}-br"`;
      const revalidated = await get(app.port, '/assets/dist/random.js', {
        'Accept-Encoding': 'br',
        'If-None-Match': brEtag,
      });
      assert.equal(revalidated.status, 200, 'the brotli tag does not validate the identity fallback');
      assert.equal(revalidated.headers['content-encoding'], undefined);
      assert.deepEqual(revalidated.body, incompressible);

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

  it('HTTP-T10d: preconditions are judged on the final encoding, not the candidate', async (t) => {
    // An incompressible body: brotli is the candidate encoding,
    // identity is what will actually be served. Each case gets
    // a fresh server, so the variant is unbuilt when the
    // precondition arrives - the case where judging against the
    // candidate answered 304/412 for the wrong body, or served
    // the fallback past a precondition matching only it.
    const incompressible = crypto.randomBytes(8192);
    const base = Buffer.from(
      crypto.createHash('sha256').update(incompressible).digest('hex'), 'hex',
    ).toString('base64url').slice(0, 27);
    const identityEtag = `"${base}"`;
    const brEtag = `"${base}-br"`;
    const cases = [
      [{ 'If-None-Match': brEtag }, 200, 'the candidate tag does not revalidate the fallback'],
      [{ 'If-None-Match': identityEtag }, 304, 'the fallback tag revalidates the fallback'],
      [{ 'If-Match': brEtag }, 412, 'the candidate tag does not satisfy If-Match for the fallback'],
      [{ 'If-Match': identityEtag }, 200, 'the fallback tag satisfies If-Match'],
    ];
    for (const [headers, status, why] of cases) {
      const app = await start(makeSite(t, { 'assets/dist/random.js': incompressible }).dir);
      try {
        const res = await get(app.port, '/assets/dist/random.js', {
          'Accept-Encoding': 'br',
          ...headers,
        });
        assert.equal(res.status, status, why);
        if (status !== 412) {
          assert.equal(res.headers.etag, identityEtag, `${why}: the identity ETag is the one judged`);
        }
        if (status === 200) assert.deepEqual(res.body, incompressible, why);
      } finally {
        await app.close();
      }
    }
    // And when the candidate variant does build, the
    // precondition is judged on it: a first revalidation naming
    // the brotli tag of a compressible body is a 304.
    const compressible = Buffer.from('var x = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";\n'.repeat(4000));
    const brBase = Buffer.from(
      crypto.createHash('sha256').update(compressible).digest('hex'), 'hex',
    ).toString('base64url').slice(0, 27);
    const app = await start(makeSite(t, { 'assets/dist/big.js': compressible }).dir);
    try {
      const res = await get(app.port, '/assets/dist/big.js', {
        'Accept-Encoding': 'br',
        'If-None-Match': `"${brBase}-br"`,
      });
      assert.equal(res.status, 304, 'the built variant tag revalidates');
      assert.equal(res.headers.etag, `"${brBase}-br"`);
    } finally {
      await app.close();
    }
  });

  it('HTTP-T10e: a precondition with no encoding selected is judged on settled variants, not build order', async (t) => {
    // An incompressible body has no br or gzip variant, but
    // that is only known once a build has run. Counting the
    // unbuilt variants as candidates made the same precondition
    // answer 304 (or pass to a 405) while they were unbuilt and
    // 406 (or 412) after a build found them not smaller. Each
    // case gets a fresh server, so the variants are unbuilt
    // when the precondition arrives, and the answer must be the
    // settled one at once - and the same again afterwards.
    const incompressible = crypto.randomBytes(8192);
    const base = Buffer.from(
      crypto.createHash('sha256').update(incompressible).digest('hex'), 'hex',
    ).toString('base64url').slice(0, 27);
    const cases = [
      // Negotiation selects nothing (identity refused, no
      // coding offered): the br tag names no servable variant.
      ['GET', { 'Accept-Encoding': 'identity;q=0', 'If-None-Match': `"${base}-br"` }, 406],
      // The offered coding does not shrink and identity is
      // refused; the gzip tag, for a coding never offered,
      // names no servable variant either.
      ['GET', { 'Accept-Encoding': 'br, identity;q=0', 'If-None-Match': `"${base}-gzip"` }, 406],
      // A method the resource does not serve: If-Match naming
      // the br tag fails, ahead of the 405.
      ['POST', { 'If-Match': `"${base}-br"` }, 412],
    ];
    for (const [method, headers, status] of cases) {
      const app = await start(makeSite(t, { 'assets/dist/random.js': incompressible }).dir);
      try {
        const first = await rawRequest(app.port, method, '/assets/dist/random.js', headers);
        assert.equal(first.status, status,
          `${method} ${JSON.stringify(headers)} with variants unbuilt`);
        const again = await rawRequest(app.port, method, '/assets/dist/random.js', headers);
        assert.equal(again.status, status,
          `${method} ${JSON.stringify(headers)} with variants settled`);
      } finally {
        await app.close();
      }
    }
    // The compressible counterpart: the variant does exist
    // once built, so the same shapes keep their 304 and their
    // pass to the 405, unbuilt or not.
    const compressible = Buffer.from('var x = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";\n'.repeat(4000));
    const brBase = Buffer.from(
      crypto.createHash('sha256').update(compressible).digest('hex'), 'hex',
    ).toString('base64url').slice(0, 27);
    const app = await start(makeSite(t, { 'assets/dist/big.js': compressible }).dir);
    try {
      const revalidated = await get(app.port, '/assets/dist/big.js', {
        'Accept-Encoding': 'identity;q=0',
        'If-None-Match': `"${brBase}-br"`,
      });
      assert.equal(revalidated.status, 304, 'the br tag revalidates once its build settles');
      assert.equal(revalidated.headers.etag, `"${brBase}-br"`);
      const posted = await rawRequest(app.port, 'POST', '/assets/dist/big.js', {
        'If-Match': `"${brBase}-gzip"`,
      });
      assert.equal(posted.status, 405, 'a passing If-Match still falls through to the 405');
    } finally {
      await app.close();
    }
  });

  it('HTTP-T10b: a burst of first variants past the compression gate falls back to identity, then retries', async (t) => {
    // Many distinct compressible bodies asked for at once, as a
    // client varying its Host header does to page variants: the
    // process-wide gate (static-routes.js) runs three
    // compressions and queues sixteen more - one pool thread
    // stays free for DNS - and the rest of a burst of 24 past
    // that bound are served identity for that request instead
    // of queueing without limit. The refused variant is not
    // cached as unshrinkable:
    // asking again once the burst has drained builds it.
    const files = {};
    const bodies = new Map();
    for (let i = 0; i < 24; i++) {
      // High-entropy but shrinkable body (every second byte
      // zero): brotli takes long enough on it that the burst
      // overlaps, and each file is distinct so no variant is
      // shared between requests.
      const body = crypto.randomBytes(1024 * 1024);
      for (let j = 0; j < body.length; j += 2) body[j] = 0;
      files[`assets/dist/burst-${i}.js`] = body;
      bodies.set(i, body);
    }
    const app = await start(makeSite(t, files).dir);
    try {
      resetMetrics();
      const answers = await Promise.all(
        Array.from({ length: 24 }, (_, i) =>
          get(app.port, `/assets/dist/burst-${i}.js`, { 'Accept-Encoding': 'br' })),
      );
      let compressed = 0;
      const identityIndexes = [];
      answers.forEach((res, i) => {
        assert.equal(res.status, 200, `burst-${i}`);
        if (res.headers['content-encoding'] === 'br') {
          compressed += 1;
          assert.deepEqual(zlib.brotliDecompressSync(res.body), bodies.get(i), `burst-${i} decodes`);
        } else {
          assert.equal(res.headers['content-encoding'], undefined, `burst-${i} identity fallback`);
          assert.deepEqual(res.body, bodies.get(i), `burst-${i} identity body is exact`);
          identityIndexes.push(i);
        }
      });
      assert.ok(compressed > 0, 'some variants were built during the burst');
      assert.ok(identityIndexes.length > 0,
        'the gate refused some builds instead of queueing every one');
      // Each identity fallback here is one gate-refused build
      // (distinct bodies, one encoding), and the counter says
      // so: the cause is visible in metrics, not only in the
      // larger bodies. A zlib failure would count apart, as
      // compression_failed.
      assert.equal(metricsSnapshot().compression_gate_refused, identityIndexes.length,
        'each gate-refused build counts once');
      assert.equal(metricsSnapshot().compression_failed, undefined);
      const retry = await get(
        app.port,
        `/assets/dist/burst-${identityIndexes[0]}.js`,
        { 'Accept-Encoding': 'br' },
      );
      assert.equal(retry.headers['content-encoding'], 'br',
        'a gate-refused variant builds on a later request, not cached as unshrinkable');
      assert.deepEqual(zlib.brotliDecompressSync(retry.body), bodies.get(identityIndexes[0]));
    } finally {
      resetMetrics();
      await app.close();
    }
  });

  it('HTTP-T10c: a gate-refused variant with identity refused is a 503 with Retry-After, not a 406', async (t) => {
    // The same burst as HTTP-T10b, but the client refuses
    // identity: a variant the gate refused may exist on a retry,
    // so the answer is a transient 503, where a body that cannot
    // shrink at all (HTTP-T10) is the 406. Nothing is cached as
    // unshrinkable either way. The burst files are stylesheets,
    // so the 503 also pins a stylesheet error's CORP exception.
    const files = {};
    const bodies = new Map();
    for (let i = 0; i < 24; i++) {
      const body = crypto.randomBytes(1024 * 1024);
      for (let j = 0; j < body.length; j += 2) body[j] = 0;
      files[`assets/dist/burst-${i}.css`] = body;
      bodies.set(i, body);
    }
    const app = await start(makeSite(t, files).dir);
    try {
      const answers = await Promise.all(
        Array.from({ length: 24 }, (_, i) =>
          get(app.port, `/assets/dist/burst-${i}.css`, { 'Accept-Encoding': 'br, identity;q=0' })),
      );
      const refusedIndexes = [];
      answers.forEach((res, i) => {
        assert.notEqual(res.status, 406, `burst-${i} is never a 406 for a transient refusal`);
        if (res.status === 200) {
          assert.equal(res.headers['content-encoding'], 'br', `burst-${i}`);
          assert.deepEqual(zlib.brotliDecompressSync(res.body), bodies.get(i), `burst-${i} decodes`);
        } else {
          assert.equal(res.status, 503, `burst-${i}`);
          assert.ok(Number(res.headers['retry-after']) >= 1, `burst-${i} carries Retry-After`);
          assert.equal(res.headers['cross-origin-resource-policy'], 'cross-origin',
            `burst-${i} 503 keeps the stylesheet CORP exception`);
          refusedIndexes.push(i);
        }
      });
      assert.ok(refusedIndexes.length > 0, 'the gate refused some builds in the burst');
      const retry = await get(
        app.port,
        `/assets/dist/burst-${refusedIndexes[0]}.css`,
        { 'Accept-Encoding': 'br, identity;q=0' },
      );
      assert.equal(retry.status, 200, 'the refused variant builds on a later request');
      assert.equal(retry.headers['content-encoding'], 'br');
      assert.deepEqual(zlib.brotliDecompressSync(retry.body), bodies.get(refusedIndexes[0]));
    } finally {
      await app.close();
    }
  });

  it('HTTP-T11: compression starts at exactly 1 KiB', async (t) => {
    const app = await start(makeSite(t, {
      'assets/dist/1023.js': Buffer.alloc(1023, 'a'),
      'assets/dist/1024.js': Buffer.alloc(1024, 'a'),
      'assets/dist/1025.js': Buffer.alloc(1025, 'a'),
    }).dir);
    try {
      const under = await get(app.port, '/assets/dist/1023.js', { 'Accept-Encoding': 'br' });
      assert.equal(under.status, 200);
      assert.equal(under.headers['content-encoding'], undefined, 'below 1 KiB the identity body is served');
      assert.equal(under.body.length, 1023);
      // Vary names Accept-Encoding even though nothing
      // compresses here: that header still selects between
      // this 200 and a 406 for a client refusing identity, so
      // a cache must key on it. The 304 revalidation carries
      // it too.
      assert.equal(under.headers.vary, 'Accept-Encoding', 'a non-compressed 200 still varies on Accept-Encoding');
      const revalidated = await get(app.port, '/assets/dist/1023.js', {
        'Accept-Encoding': 'br',
        'If-None-Match': under.headers.etag,
      });
      assert.equal(revalidated.status, 304);
      assert.equal(revalidated.headers.vary, 'Accept-Encoding', 'a non-compressed 304 still varies on Accept-Encoding');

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
      // An invalid Host value is a 400 on the page and the
      // upgrade alike: a bracketed literal that is not IPv6, a
      // port that is not a port, an unbracketed IPv6 spelling.
      for (const host of ['[example.com]', '[127.0.0.1]', 'a.example:99999', 'a.example:abc', '::1']) {
        const res = await raw(`GET /container.html HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
        assert.match(res, /^HTTP\/1\.1 400 /, `invalid Host ${host} on a page request`);
      }
      const invalidUpgrade = await raw(
        'GET /wisp/ HTTP/1.1\r\nHost: [example.com]\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'
      );
      assert.match(invalidUpgrade, /^HTTP\/1\.1 400 /, 'invalid Host on a WebSocket upgrade');
      // A bracketed IPv6 Host is a host, and an HTTP/1.0
      // request without Host is still served; an invalid one
      // at 1.0 is refused like any other.
      const bracketed = await raw('GET /container.html HTTP/1.1\r\nHost: [::1]\r\nConnection: close\r\n\r\n');
      assert.match(bracketed, /^HTTP\/1\.1 200 /, 'a bracketed IPv6 Host is served');
      const noHost10 = await raw('GET /container.html HTTP/1.0\r\nConnection: close\r\n\r\n');
      assert.match(noHost10, /^HTTP\/1\.1 200 /, 'HTTP/1.0 without Host is served');
      const invalid10 = await raw('GET /container.html HTTP/1.0\r\nHost: [example.com]\r\nConnection: close\r\n\r\n');
      assert.match(invalid10, /^HTTP\/1\.1 400 /, 'HTTP/1.0 with an invalid Host is refused');
      // An absolute-form authority replaces the Host value for
      // routing but does not excuse an invalid Host header, as
      // with a duplicate or a missing one.
      const absoluteInvalid = await raw(
        `GET http://127.0.0.1:${app.port}/container.html HTTP/1.1\r\nHost: [example.com]\r\nConnection: close\r\n\r\n`
      );
      assert.match(absoluteInvalid, /^HTTP\/1\.1 400 /, 'absolute-form with an invalid Host');
    } finally {
      await app.close();
    }
  });
});

describe('server: gateway shutdown', () => {
  it('GW-T1: closing with an upgrade still awaiting the gateway refuses it and completes', async () => {
    const app = await start(undefined, { testOnly: { headerDeadlineMs: 500 } });
    const socket = net.connect(app.port, '127.0.0.1');
    socket.on('error', () => {});
    let received = Buffer.alloc(0);
    socket.on('data', (chunk) => { received = Buffer.concat([received, chunk]); });
    const socketClosed = new Promise((resolve) => socket.once('close', resolve));
    try {
      await new Promise((resolve) => socket.once('connect', resolve));
      // A well-formed upgrade: the first one on this server and
      // inside the prewarm window, so this server's gateway has
      // not loaded yet and the upgrade is still awaiting it
      // when close() runs. Whether the module import itself is
      // in flight or already cached from another server is not
      // observable here; what is pinned is the outcome - the
      // upgrade is never accepted, close() completes, and
      // nothing listens afterwards.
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
      let timer;
      const outcome = await Promise.race([
        Promise.all([closing, socketClosed]).then(() => 'closed'),
        new Promise((resolve) => { timer = setTimeout(() => resolve('timed out'), 30000); }),
      ]);
      clearTimeout(timer);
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

  it('HTTP-T15: when the preferred coding does not shrink the body, the other coding is tried', async (t) => {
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
    const app = await start(makeSite(t, { 'assets/dist/mixed.js': body }).dir);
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
      // The asterisk-form names the server as a whole, a known
      // resource with no representation ETag: If-Match: * passes
      // to the 405, If-None-Match: * fails as a 412, and a named
      // tag matches nothing either way.
      for (const [headers, status] of [
        ['If-Match: *\r\n', 405],
        ['If-None-Match: *\r\n', 412],
        ['If-Match: "stale"\r\n', 412],
        ['If-None-Match: "stale"\r\n', 405],
      ]) {
        const judged = await raw(
          `OPTIONS * HTTP/1.1\r\nHost: a.example\r\n${headers}Connection: close\r\n\r\n`,
        );
        assert.match(judged, new RegExp(`^HTTP/1\\.1 ${status} `), headers.trim());
      }
    } finally {
      await app.close();
    }
  });

  it('HTTP-T16b: an absolute-form request target routes on its raw path, authority replacing Host', async () => {
    const app = await start();
    const raw = (request) => new Promise((resolve, reject) => {
      const socket = net.connect(app.port, '127.0.0.1', () => socket.end(request));
      const chunks = [];
      socket.on('data', (c) => chunks.push(c));
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.on('error', reject);
    });
    try {
      // RFC 9112 3.2.2: an origin server accepts absolute-form,
      // ignores the Host header, and uses the authority as the
      // host - here visible in the origin the page CSP spells,
      // which names the authority, not the Host the client sent.
      assert.equal((await get(app.port, '/container.html')).status, 200, 'origin-form is served');
      for (const target of [
        `http://127.0.0.1:${app.port}/container.html`,
        'https://evil.example/container.html',
        'HTTP://evil.example/container.html',
      ]) {
        assert.equal((await get(app.port, target)).status, 200, target);
      }
      const evil = await get(app.port, 'http://evil.example/container.html');
      assert.match(evil.headers['content-security-policy'], /http:\/\/evil\.example/,
        'the authority, not the Host header, is the requested host');
      // An empty path is the root, a bare query keeps it.
      assert.equal((await get(app.port, `http://127.0.0.1:${app.port}`)).status, 200, 'empty path');
      assert.equal((await get(app.port, `http://127.0.0.1:${app.port}?x=1`)).status, 200, 'bare query');
      // The path is raw: dot segments are not resolved away in
      // absolute-form any more than in origin-form.
      assert.equal((await get(app.port, '/a/../container.html')).status, 404, 'origin-form dot segment');
      assert.equal(
        (await get(app.port, `http://127.0.0.1:${app.port}/a/../container.html`)).status,
        404,
        'absolute-form dot segment is the same 404, not a resolved route',
      );
      // The authority replaces the Host value, but HTTP/1.1
      // still requires exactly one Host header: missing or
      // duplicated is the same 400 as in origin-form.
      const noHost = await raw(
        `GET http://127.0.0.1:${app.port}/container.html HTTP/1.1\r\nConnection: close\r\n\r\n`,
      );
      assert.match(noHost, /^HTTP\/1\.1 400 /, 'absolute-form without Host');
      const duplicateHost = await raw(
        `GET http://127.0.0.1:${app.port}/container.html HTTP/1.1\r\n` +
        'Host: a.example\r\nHost: b.example\r\nConnection: close\r\n\r\n',
      );
      assert.match(duplicateHost, /^HTTP\/1\.1 400 /, 'absolute-form with duplicate Host');
      // A malformed absolute-form target is a 400: a scheme this
      // server does not speak, userinfo, a bad port, no
      // authority, a fragment.
      for (const target of [
        'ftp://evil.example/container.html',
        'http://user@evil.example/container.html',
        'http://evil.example:99999/container.html',
        'http:///container.html',
        'http://evil.example/container.html#fragment',
      ]) {
        const res = await get(app.port, target);
        assert.equal(res.status, 400, target);
        assert.deepEqual(JSON.parse(res.body.toString()), { error: 'bad request' }, target);
      }
    } finally {
      await app.close();
    }
  });

  it('HTTP-T16c: HSTS rides on page, asset, error, redirect and refusal answers to a secure request, not only pages', async () => {
    // Behind a trusted proxy reporting https, an asset, an error,
    // the proxied-navigation redirect and a bare refusal all carry
    // the same HSTS a page does; the asset names X-Forwarded-Proto
    // in Vary because the header's presence depends on it, while
    // the no-store answers need no Vary for it. A trusted segment
    // reporting http, and an untrusted proto claim, earn none.
    const app = await start(undefined, { trustedProxy: 1 });
    const raw = (request) => new Promise((resolve, reject) => {
      const socket = net.connect(app.port, '127.0.0.1', () => socket.end(request));
      const chunks = [];
      socket.on('data', (c) => chunks.push(c));
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.on('error', reject);
    });
    const secure = { 'X-Forwarded-Proto': 'https' };
    try {
      const asset = await get(app.port, ASSET, secure);
      assert.equal(asset.status, 200);
      assert.equal(asset.headers['strict-transport-security'], 'max-age=31536000', 'asset');
      assert.equal(asset.headers.vary, 'Accept-Encoding, X-Forwarded-Proto', 'asset Vary');
      const revalidated = await get(app.port, ASSET, { ...secure, 'If-None-Match': asset.headers.etag });
      assert.equal(revalidated.status, 304);
      assert.equal(revalidated.headers['strict-transport-security'], 'max-age=31536000', '304');
      assert.equal(revalidated.headers.vary, 'Accept-Encoding, X-Forwarded-Proto', '304 Vary');
      const plain = await get(app.port, ASSET, { 'X-Forwarded-Proto': 'http' });
      assert.equal(plain.headers['strict-transport-security'], undefined, 'trusted segment said http');
      assert.equal(plain.headers.vary, 'Accept-Encoding, X-Forwarded-Proto', 'Vary either way');
      for (const [method, requestPath, headers, status] of [
        ['GET', '/nope', secure, 404],
        ['POST', ASSET, secure, 405],
        ['POST', ASSET, { ...secure, 'If-Match': '"stale"' }, 412],
        ['GET', ASSET, { ...secure, 'Accept-Encoding': 'identity;q=0, gzip;q=0, br;q=0' }, 406],
      ]) {
        const res = await rawRequest(app.port, method, requestPath, headers);
        assert.equal(res.status, status, `${method} ${requestPath}`);
        assert.equal(res.headers['strict-transport-security'], 'max-age=31536000',
          `${method} ${requestPath} ${status}`);
      }
      const redirect = await get(app.port, '/sj/a/b/~.abc', {
        ...secure, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document',
      });
      assert.equal(redirect.status, 303);
      assert.equal(redirect.headers['strict-transport-security'], 'max-age=31536000', 'redirect');
      // Bare refusals: a CONNECT's 405 and an upgrade's refusal
      // have no response object, so the header is a raw line.
      const connect = await raw(
        'CONNECT example.com:443 HTTP/1.1\r\nHost: a.example\r\n' +
        'X-Forwarded-Proto: https\r\nConnection: close\r\n\r\n',
      );
      assert.match(connect, /^HTTP\/1\.1 405 /);
      assert.match(connect, /\r\nStrict-Transport-Security: max-age=31536000\r\n/i, 'CONNECT refusal');
      const upgrade = await raw(
        'GET /wisp/ HTTP/1.1\r\nHost: a.example\r\nX-Forwarded-Proto: https\r\n' +
        'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n' +
        'Origin: https://evil.example\r\n\r\n',
      );
      assert.match(upgrade, /^HTTP\/1\.1 403 /);
      assert.match(upgrade, /\r\nStrict-Transport-Security: max-age=31536000\r\n/i, 'upgrade refusal');
      // An admission refusal (duplicate Host) is an error like any
      // other, judged before routing.
      const admission = await raw(
        'GET /container.html HTTP/1.1\r\nHost: a.example\r\nHost: b.example\r\n' +
        'X-Forwarded-Proto: https\r\nConnection: close\r\n\r\n',
      );
      assert.match(admission, /^HTTP\/1\.1 400 /);
      assert.match(admission, /\r\nStrict-Transport-Security: max-age=31536000\r\n/i, 'admission refusal');
    } finally {
      await app.close();
    }
    const direct = await start();
    try {
      const asset = await get(direct.port, ASSET, secure);
      assert.equal(asset.headers['strict-transport-security'], undefined,
        'an untrusted proto claim earns no HSTS');
      assert.equal(asset.headers.vary, 'Accept-Encoding',
        'an ignored header is not named in Vary');
    } finally {
      await direct.close();
    }
  });

  it('HTTP-T17: a missing or empty Host is a 400 on page and upgrade alike', async () => {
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
    const app = await start();
    const socket = net.connect(app.port, '127.0.0.1');
    socket.on('error', () => {});
    let received = '';
    socket.on('data', (chunk) => { received += chunk.toString('latin1'); });
    try {
      // Observed on the server socket, not slept on: this data
      // listener is registered after create-server's own (its
      // connection handler runs first), so when it fires the
      // partial header is already accounted there. A fixed sleep
      // instead raced the server reading the bytes under load,
      // and close() then judged the socket idle.
      const serverSawPartial = new Promise((resolve) => {
        app.server.once('connection', (serverSocket) => serverSocket.once('data', resolve));
      });
      await new Promise((resolve) => socket.once('connect', resolve));
      // A request in flight when close() begins: headers incomplete,
      // so the connection is not idle yet.
      socket.write('GET /container.html HTTP/1.1\r\nHost: a.example\r\n');
      await serverSawPartial;
      // close() marks the drain admission synchronously, so the
      // completion below is during shutdown by construction.
      const closing = app.close();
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

  it('GW-T2b: a draining socket admits at most one new request, however much it pipelines', async () => {
    const app = await start();
    const socket = net.connect(app.port, '127.0.0.1');
    socket.on('error', () => {});
    let received = '';
    socket.on('data', (chunk) => { received += chunk.toString('latin1'); });
    try {
      resetMetrics();
      // Server-side observation, as GW-T2: no sleep races the
      // server accounting the partial header before close().
      // Registered before the connect completes, or the
      // connection event it waits for has already fired.
      const serverSawPartial = new Promise((resolve) => {
        app.server.once('connection', (serverSocket) => serverSocket.once('data', resolve));
      });
      await new Promise((resolve) => socket.once('connect', resolve));
      // A partial request when close() begins: this socket may
      // finish it during the drain. Completing it and pipelining
      // further requests behind it must not turn that into
      // unbounded service for the length of the drain - the
      // first request admitted after close consumes the mark,
      // and the next is the drain 503.
      socket.write('GET /container.html HTTP/1.1\r\nHost: a.example\r\n');
      await serverSawPartial;
      const closing = app.close();
      const pipelined = `GET ${ASSET} HTTP/1.1\r\nHost: a.example\r\n\r\n`.repeat(4);
      socket.write(`\r\n${pipelined}`);
      const outcome = await Promise.race([
        closing.then(() => 'closed'),
        new Promise((resolve) => setTimeout(() => resolve('timed out'), 5000)),
      ]);
      assert.equal(outcome, 'closed');
      // The 503 ends the connection, so requests pipelined
      // behind it may never be emitted; what must hold either
      // way is exactly one served request and a drain refusal.
      assert.equal((received.match(/HTTP\/1\.1 200 /g) || []).length, 1,
        'only the first post-close request is served');
      assert.match(received, /HTTP\/1\.1 503 /, 'the next pipelined request is refused');
      assert.match(received, /\r\nConnection: close\r\n/i,
        'the drain 503 says the connection closes');
      assert.match(received, /HTTP\/1\.1 503 [\s\S]*?\r\nCross-Origin-Resource-Policy: cross-origin\r\n/i,
        'a stylesheet drain 503 keeps cross-origin CORP');
      assert.ok(metricsSnapshot().http_drain_refused >= 1,
        'the drain refusal is counted as such');
    } finally {
      resetMetrics();
      socket.destroy();
      await app.close();
    }
  });

  it('GW-T2c: an unknown Expect keeps the plain path priority during the drain', async () => {
    const app = await start();
    const socket = net.connect(app.port, '127.0.0.1');
    socket.on('error', () => {});
    let received = '';
    socket.on('data', (chunk) => { received += chunk.toString('latin1'); });
    try {
      resetMetrics();
      const serverSawPartial = new Promise((resolve) => {
        app.server.once('connection', (serverSocket) => serverSocket.once('data', resolve));
      });
      await new Promise((resolve) => socket.once('connect', resolve));
      // A partial request when close() begins, completed during
      // the drain with an unknown Expect pipelined behind it:
      // the first admitted request consumes the drain
      // admission, so the expectation request meets the drain
      // refusal (503), not its own 417 - the plain path's
      // priority.
      socket.write('GET /container.html HTTP/1.1\r\nHost: a.example\r\n');
      await serverSawPartial;
      const closing = app.close();
      socket.write(
        '\r\nGET /container.html HTTP/1.1\r\nHost: a.example\r\nExpect: banana\r\n\r\n',
      );
      const outcome = await Promise.race([
        closing.then(() => 'closed'),
        new Promise((resolve) => setTimeout(() => resolve('timed out'), 5000)),
      ]);
      assert.equal(outcome, 'closed');
      assert.equal((received.match(/HTTP\/1\.1 200 /g) || []).length, 1,
        'only the first post-close request is served');
      assert.match(received, /HTTP\/1\.1 503 /, 'the expectation request meets the drain refusal');
      assert.doesNotMatch(received, /HTTP\/1\.1 417 /, 'no 417 during the drain');
      assert.equal(metricsSnapshot().http_expectation_refused, undefined,
        'no expectation refusal was answered');
      assert.ok(metricsSnapshot().http_drain_refused >= 1,
        'the drain refusal is counted as such');
    } finally {
      resetMetrics();
      socket.destroy();
      await app.close();
    }
  });

  it('GW-T2d: a request admission refuses does not consume the drain admission', async () => {
    // The drain mark admits one new request per socket, and
    // it is consumed by the first request admission passes,
    // not the first presented: a malformed completion (no
    // Host) and a malformed request pipelined behind it are
    // each answered their own 400 and spend a static token
    // each - the bucket holds exactly the three tokens the
    // two refusals and the admitted request spend - and the
    // well-formed request behind them is still the one the
    // mark admits. The next meets the drain 503, and close()
    // completes: repeating malformed requests neither spends
    // the mark nor holds shutdown, priced by the bucket and
    // ended by the close sweep once idle.
    const app = createServer({
      testOnly: { staticRateLimit: { capacity: 3, refillPerSecond: 0.001 } },
    });
    const port = await listenLoopback(app.server);
    const socket = net.connect(port, '127.0.0.1');
    socket.on('error', () => {});
    let received = '';
    socket.on('data', (chunk) => { received += chunk.toString('latin1'); });
    try {
      resetMetrics();
      const serverSawPartial = new Promise((resolve) => {
        app.server.once('connection', (serverSocket) => serverSocket.once('data', resolve));
      });
      await new Promise((resolve) => socket.once('connect', resolve));
      socket.write('GET /container.html HTTP/1.1\r\n');
      await serverSawPartial;
      const closing = app.close();
      socket.write(
        '\r\n' +
        'GET /container.html HTTP/1.1\r\n\r\n' +
        'GET /container.html HTTP/1.1\r\nHost: a.example\r\n\r\n' +
        'GET /container.html HTTP/1.1\r\nHost: a.example\r\n\r\n',
      );
      const outcome = await Promise.race([
        closing.then(() => 'closed'),
        new Promise((resolve) => setTimeout(() => resolve('timed out'), 5000)),
      ]);
      assert.equal(outcome, 'closed');
      const statuses = [...received.matchAll(/HTTP\/1\.1 (\d+) /g)].map((m) => m[1]);
      assert.deepEqual(statuses, ['400', '400', '200', '503'],
        'each malformed request is its own 400, the well-formed one is admitted, the next is the drain refusal');
      assert.equal(metricsSnapshot().http_drain_refused, 1,
        'only the request past the admitted one is a drain refusal');
      assert.equal(metricsSnapshot().http_rate_refused, undefined,
        'no request met the rate refusal: each malformed one spent a token, none was uncharged');
    } finally {
      resetMetrics();
      socket.destroy();
      await app.close();
    }
  });
});

describe('server: response flush stall', () => {
  it('HTTP-T18: a reader that stops draining is cut and frees its slot; a slow progressing reader finishes', async (t) => {
    // One HTTP slot and a body far larger than the kernel buffers, so
    // a reader that stops leaves most of it buffered in the server
    // (writableLength > 0) with the slot held: a second request is
    // the upgrade-only 503. The flush-stall deadline (shortened to
    // 400 ms) must cut that socket, counted, and free the slot. A
    // reader that keeps draining at a throttled rate for many stall
    // windows must instead receive the whole body: progress, not
    // total time, is the test. Finally the same stall during
    // shutdown must end close() instead of holding the drain.
    const body = crypto.randomBytes(16 * 1024 * 1024);
    const app = await start(makeSite(t, {
      'assets/dist/big.js': body,
      'assets/dist/small.js': 'small',
    }).dir, {
      limits: resolveLimits('standard', { maxHttpConnections: 1 }),
      testOnly: { responseFlushStallMs: 400 },
    });
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const rawGet = (requestPath) => {
      const socket = net.connect(app.port, '127.0.0.1');
      socket.on('error', () => {});
      socket.on('connect', () => {
        socket.write(`GET ${requestPath} HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\nConnection: close\r\n\r\n`);
      });
      return socket;
    };
    const sockets = [];
    // The single slot is free only once the server has seen the
    // previous socket close; connecting before that lands on an
    // upgrade-only socket and draws its 503 instead of the body.
    const waitNoConnections = async () => {
      const deadline = Date.now() + 10000;
      for (;;) {
        const count = await new Promise((resolve) => {
          app.server.getConnections((_err, n) => resolve(n));
        });
        if (count === 0) return;
        assert.ok(Date.now() < deadline, `${count} server sockets still open`);
        await sleep(10);
      }
    };
    try {
      resetMetrics();
      // The stalled reader: read the first chunk, then stop.
      const stalled = rawGet('/assets/dist/big.js');
      sockets.push(stalled);
      let stalledReceived = 0;
      let stalledClosed = false;
      let stalledPaused = false;
      stalled.on('data', (data) => {
        stalledReceived += data.length;
        if (!stalledPaused) {
          stalledPaused = true;
          stalled.pause();
        }
      });
      stalled.on('close', () => { stalledClosed = true; });
      const startDeadline = Date.now() + 10000;
      while (stalledReceived === 0) {
        assert.ok(Date.now() < startDeadline, 'the stalled download never started');
        await sleep(10);
      }
      const refused = await get(app.port, '/assets/dist/small.js');
      assert.equal(refused.status, 503, 'the stalled reader holds the only HTTP slot');
      const stallDeadline = Date.now() + 5000;
      while (metricsSnapshot().http_response_flush_stall !== 1) {
        assert.ok(Date.now() < stallDeadline, 'the stalled socket was not cut');
        await sleep(25);
      }
      stalled.resume();
      const closeDeadline = Date.now() + 5000;
      while (!stalledClosed) {
        assert.ok(Date.now() < closeDeadline, 'the cut socket did not close');
        await sleep(25);
      }
      assert.ok(stalledReceived < body.length,
        `the cut download delivered ${stalledReceived} of ${body.length} body bytes`);
      // The slot is free again.
      let freed = null;
      const freeDeadline = Date.now() + 5000;
      while (Date.now() < freeDeadline) {
        freed = await get(app.port, '/assets/dist/small.js');
        if (freed.status === 200) break;
        await sleep(50);
      }
      assert.equal(freed.status, 200, 'the freed slot serves the next request');
      await waitNoConnections();

      // The progressing reader: up to 64 KiB read every 5 ms,
      // many stall windows end to end, never a stall window
      // without progress.
      const slow = rawGet('/assets/dist/big.js');
      sockets.push(slow);
      let slowReceived = 0;
      let slowEnded = false;
      slow.on('end', () => { slowEnded = true; });
      const slowStarted = Date.now();
      const pump = setInterval(() => {
        const chunk = slow.read(64 * 1024);
        if (chunk) slowReceived += chunk.length;
      }, 5);
      try {
        const slowDeadline = Date.now() + 30000;
        while (!slowEnded) {
          assert.ok(Date.now() < slowDeadline, `slow reader got ${slowReceived} bytes and stalled`);
          await sleep(25);
        }
      } finally {
        clearInterval(pump);
      }
      const slowElapsed = Date.now() - slowStarted;
      assert.ok(slowReceived > body.length,
        `slow reader received the whole body (${slowReceived} bytes with headers)`);
      assert.ok(slowElapsed > 1200,
        `slow download took ${slowElapsed} ms, over three stall windows, and was not cut`);
      assert.equal(metricsSnapshot().http_response_flush_stall, 1,
        'the progressing reader was never counted as stalled');
      await waitNoConnections();

      // Shutdown drain: a fresh stalled download must not hold
      // close() past the stall window.
      const drainStalled = rawGet('/assets/dist/big.js');
      sockets.push(drainStalled);
      let drainStarted = false;
      drainStalled.once('data', () => { drainStarted = true; drainStalled.pause(); });
      const drainDeadline = Date.now() + 10000;
      while (!drainStarted) {
        assert.ok(Date.now() < drainDeadline, 'the drain download never started');
        await sleep(10);
      }
      const outcome = await Promise.race([
        app.close().then(() => 'closed'),
        sleep(5000).then(() => 'timed out'),
      ]);
      assert.equal(outcome, 'closed', 'close() ends once the stalled download is cut');
      assert.equal(metricsSnapshot().http_response_flush_stall, 2,
        'the drain stall is cut and counted the same way');
    } finally {
      resetMetrics();
      for (const socket of sockets) socket.destroy();
      await app.close();
    }
  });

  it('HTTP-T19: a page rendered per Host spells that origin in body and CSP, with a per-origin ETag', async () => {
    // The rendering is a template split once at start-up plus
    // the origin's policy meta element, and the ETag derives
    // from the template and the rendered policy: varying the
    // Host must still produce each origin's own body, header
    // policy and validator, and revalidation must answer 304
    // only for the origin the validator came from.
    const app = await start();
    try {
      const a = await get(app.port, '/shell-ui.html', { Host: 'a.example.com' });
      const b = await get(app.port, '/shell-ui.html', { Host: 'b.example.com' });
      assert.equal(a.status, 200);
      assert.equal(b.status, 200);
      assert.match(a.headers['content-security-policy'], /'self' http:\/\/a\.example\.com(?:;| )/);
      assert.match(b.headers['content-security-policy'], /'self' http:\/\/b\.example\.com(?:;| )/);
      assert.ok(a.body.includes('http://a.example.com'), 'the meta policy spells the requested origin');
      assert.ok(!a.body.includes('b.example.com'), 'and no other origin');
      assert.ok(b.body.includes('http://b.example.com'), 'the other Host gets its own rendering');
      assert.ok(!b.body.includes('a.example.com'), 'and no other origin');
      // Outside the policy spellings the two renderings are the
      // same page: same length once the origin names (equal
      // length here) are blanked.
      const blank = (body, origin) => body.toString('utf8').split(origin).join('');
      assert.equal(
        blank(a.body, 'http://a.example.com'),
        blank(b.body, 'http://b.example.com'),
        'the renderings differ only in the spelled origin'
      );
      assert.ok(a.headers.etag, 'the rendering carries an ETag');
      assert.notEqual(a.headers.etag, b.headers.etag, 'each origin has its own validator');
      const revalidated = await get(app.port, '/shell-ui.html', {
        Host: 'a.example.com',
        'If-None-Match': a.headers.etag,
      });
      assert.equal(revalidated.status, 304, 'the same origin revalidates');
      const crossed = await get(app.port, '/shell-ui.html', {
        Host: 'b.example.com',
        'If-None-Match': a.headers.etag,
      });
      assert.equal(crossed.status, 200, "another origin's validator does not revalidate");
    } finally {
      await app.close();
    }
  });
});

describe('server: rate refusal closing and pipelined body writes', () => {
  // A response whose buffer never drains on its own: write
  // reports full, and only an emitted 'drain' lets the next
  // slice out, so a test can hold one response mid-body while
  // pipelined responses wait behind it (HTTP-T21, HTTP-T22).
  // A write's flush callback fires at once unless holdFlush
  // holds it for flush() to release, so a test can also hold
  // a body in the outgoing queue, written but unflushed
  // (HTTP-T24).
  class FakeRes extends EventEmitter {
    constructor() {
      super();
      this.headers = {};
      this.headersSent = false;
      this.statusCode = 200;
      this.destroyed = false;
      this.writableEnded = false;
      this.writes = [];
      this.chunks = [];
      this.ended = false;
      this.holdFlush = false;
      this.pendingFlush = [];
    }
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; }
    getHeaderNames() { return Object.keys(this.headers); }
    removeHeader(name) { delete this.headers[name.toLowerCase()]; }
    write(chunk, callback) {
      this.writes.push(chunk.length);
      this.chunks.push(chunk);
      if (callback) {
        if (this.holdFlush) this.pendingFlush.push(callback);
        else callback();
      }
      return false;
    }
    end(chunk, callback) {
      if (chunk) {
        this.writes.push(chunk.length);
        this.chunks.push(chunk);
      }
      this.ended = true;
      this.writableEnded = true;
      if (callback) callback();
    }
    flush() {
      for (const callback of this.pendingFlush.splice(0)) callback();
    }
    destroy() { this.destroyed = true; this.emit('close'); }
  }
  const fakeReq = (socket, url = '/assets/dist/big.js', host = 'a.example',
    { method = 'GET', headers = {} } = {}) => ({
    method,
    url,
    headers: { host, ...headers },
    rawHeaders: ['Host', host],
    httpVersionMajor: 1,
    httpVersionMinor: 1,
    socket,
  });
  const tick = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  };
  it('HTTP-T20: a plain rate refusal answers 429 with Connection: close and ends the socket', async () => {
    // The 429 itself spends no static token, so on keep-alive a
    // client past the bucket could pipeline or repeat requests
    // and draw uncharged 429s at line rate (measured at roughly
    // ten thousand a second), where the bare CONNECT shape
    // already closed its socket. One token in the bucket: the
    // first pipelined request is admitted, the second meets
    // the 429, and the third - pipelined behind an answer that
    // said close - is not answered at all; the socket closes
    // after the 429 instead of staying open for more.
    const app = createServer({
      testOnly: { staticRateLimit: { capacity: 1, refillPerSecond: 0.001 } },
    });
    const port = await listenLoopback(app.server);
    const exchange = (payload) => new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => socket.write(payload));
      let received = '';
      socket.on('data', (chunk) => { received += chunk.toString('latin1'); });
      socket.on('error', reject);
      socket.on('close', () => resolve(received));
      socket.setTimeout(10000, () => socket.destroy(new Error('exchange timed out')));
    });
    try {
      const one = 'GET /nope HTTP/1.1\r\nHost: a.example\r\n\r\n';
      const pipelined = await exchange(one.repeat(3));
      const statuses = [...pipelined.matchAll(/HTTP\/1\.1 (\d+) /g)].map((m) => m[1]);
      assert.deepEqual(statuses, ['404', '429'],
        'the admitted request and the 429 are answered; the request behind the close is not');
      assert.match(pipelined, /\r\nConnection: close\r\n/i,
        'the 429 says the connection ends with it');
      assert.match(pipelined, /\r\nRetry-After: \d+\r\n/i,
        'Retry-After still rides along');
      // A fresh connection past the bucket gets the same
      // closing 429, not a keep-alive one it can repeat on.
      const again = await exchange(one);
      assert.match(again, /^HTTP\/1\.1 429 /);
      assert.match(again, /\r\nConnection: close\r\n/i);
    } finally {
      await app.close();
    }
  });

  it('HTTP-T21: pipelined entry bodies write one at a time per socket', async (t) => {
    // Node emits pipelined requests however many responses are
    // still unflushed, so a pipelined large body running its
    // own slice loop at once would queue its slices behind the
    // responses ahead of it - up to the per-socket request cap
    // of queued bodies per socket. One body writes at a time
    // per socket instead. Driven through the handler
    // with a response whose buffer never drains: the second
    // response on the socket must not write a slice until the
    // first has finished, while a response on another socket
    // writes at once - the bound is per socket, not global.
    const site = makeSite(t, { 'assets/dist/big.js': 'x'.repeat(200_000) });
    const handler = createRequestHandler({
      publicDir: site.dir,
      pages: buildShellPages({ publicDir: site.dir }),
    });
    const socket = { remoteAddress: '127.0.0.1' };
    const first = new FakeRes();
    const second = new FakeRes();
    const otherSocket = new FakeRes();
    handler(fakeReq(socket), first);
    handler(fakeReq(socket), second);
    handler(fakeReq({ remoteAddress: '127.0.0.1' }), otherSocket);
    await tick();
    assert.equal(first.writes.length, 1, 'the first response writes its first slice');
    assert.deepEqual(second.writes, [],
      'the pipelined response queues no slices behind the first');
    assert.equal(second.ended, false);
    assert.equal(otherSocket.writes.length, 1,
      'another socket is not held behind this one');
    // Drain the first response slice by slice; only once it
    // has ended may the second start writing.
    for (let i = 0; i < 10 && !first.ended; i += 1) {
      first.emit('drain');
      await tick();
      if (!first.ended) {
        assert.deepEqual(second.writes, [],
          'the second response still waits while the first is writing');
      }
    }
    assert.equal(first.ended, true);
    assert.equal(first.writes.reduce((a, b) => a + b, 0), 200_000,
      'the first body is written whole');
    await tick();
    assert.equal(second.writes.length, 1,
      'the second response starts once the first has finished');
    for (let i = 0; i < 10 && !second.ended; i += 1) {
      second.emit('drain');
      await tick();
    }
    assert.equal(second.ended, true);
    assert.equal(second.writes.reduce((a, b) => a + b, 0), 200_000,
      'the second body is written whole, in its turn');
    otherSocket.destroy();
  });

  it('HTTP-T22: a pipelined page response holds no per-origin entry while it waits its turn', async (t) => {
    // A page entry is a per-origin copy of the page body, held
    // in a bounded cache; materialised at routing, every
    // pipelined page response kept its own origin's copy alive
    // while it waited for its body-write turn, past that
    // bound - varying the Host per pipelined request held a
    // fresh copy per request. The entry is therefore built
    // only at the response's turn. Observed through the page's
    // render: behind a first response held mid-body, eight
    // pipelined page requests for eight origins render
    // nothing; once the first finishes, each renders once, in
    // its turn, and answers with its own origin spelled.
    const site = makeSite(t, { 'assets/dist/big.js': 'x'.repeat(200_000) });
    const pages = buildShellPages({ publicDir: site.dir });
    const page = pages.pages.get('index.html');
    let renders = 0;
    const render = page.render;
    page.render = (origin) => {
      renders += 1;
      return render(origin);
    };
    const handler = createRequestHandler({ publicDir: site.dir, pages });
    const socket = { remoteAddress: '127.0.0.1' };
    const first = new FakeRes();
    handler(fakeReq(socket), first);
    const waiting = [];
    for (let i = 0; i < 8; i += 1) {
      const res = new FakeRes();
      waiting.push(res);
      handler(fakeReq(socket, '/', `h${i}.example`), res);
    }
    await tick();
    assert.equal(first.writes.length, 1, 'the first response is held mid-body');
    assert.equal(renders, 0,
      'no waiting page response has materialised its per-origin entry');
    assert.ok(waiting.every((res) => !res.ended && res.writes.length === 0),
      'the waiting page responses have written nothing');
    for (let i = 0; i < 10 && !first.ended; i += 1) {
      first.emit('drain');
      await tick();
    }
    assert.equal(first.ended, true);
    for (let i = 0; i < 20 && !waiting.every((res) => res.ended); i += 1) {
      await tick();
    }
    assert.ok(waiting.every((res) => res.ended),
      'every waiting page response answers once its turn comes');
    assert.equal(renders, 8, 'each origin rendered once, at its turn');
    waiting.forEach((res, i) => {
      assert.ok(
        Buffer.concat(res.chunks).toString('utf8').includes(`http://h${i}.example`),
        `response ${i} spells its own origin`,
      );
    });
  });

  it('HTTP-T24: a pipelined small page response materialises only after the body ahead flushes', async (t) => {
    // A page body of one slice or less handed to res.end
    // without waiting for its flush would release the
    // body-write slot while its per-origin copy still sat in
    // Node's outgoing queue: every pipelined page response
    // behind it would materialise its own copy and queue it
    // the same way, past the entry cache's bound (HTTP-T22
    // holds only while a large body ahead is still draining).
    // The slot is therefore held until the last slice flushes,
    // whatever the body's size. Driven through the handler
    // with each response's flush held: eight pipelined page
    // requests for eight origins render one entry and queue
    // one body; flushing it lets exactly the next one
    // materialise, and so on in turn.
    const site = makeSite(t, {});
    const pages = buildShellPages({ publicDir: site.dir });
    const page = pages.pages.get('index.html');
    let renders = 0;
    const render = page.render;
    page.render = (origin) => {
      renders += 1;
      return render(origin);
    };
    const handler = createRequestHandler({ publicDir: site.dir, pages });
    const socket = { remoteAddress: '127.0.0.1' };
    const waiting = [];
    for (let i = 0; i < 8; i += 1) {
      const res = new FakeRes();
      res.holdFlush = true;
      waiting.push(res);
      handler(fakeReq(socket, '/', `h${i}.example`), res);
    }
    await tick();
    assert.equal(renders, 1,
      'only the first page response has materialised its per-origin entry');
    assert.equal(waiting[0].writes.length, 1,
      'the first body is written, in one slice');
    assert.equal(waiting[0].ended, false,
      'the first response ends only once its body has flushed');
    assert.ok(waiting.slice(1).every((res) => !res.ended && res.writes.length === 0),
      'no waiting page response has queued a body behind the unflushed one');
    for (let i = 0; i < waiting.length; i += 1) {
      waiting[i].flush();
      await tick();
      assert.equal(waiting[i].ended, true,
        `response ${i} ends once its body has flushed`);
      if (i + 1 < waiting.length) {
        assert.equal(renders, i + 2,
          'flushing one body lets exactly the next entry materialise');
        assert.equal(waiting[i + 1].writes.length, 1,
          'the next body is written in its turn');
        assert.ok(waiting.slice(i + 2).every((res) => res.writes.length === 0),
          'the responses behind it still hold no entry and queue nothing');
      }
    }
    assert.equal(renders, 8, 'each origin rendered once, at its turn');
    waiting.forEach((res, i) => {
      assert.ok(
        Buffer.concat(res.chunks).toString('utf8').includes(`http://h${i}.example`),
        `response ${i} spells its own origin`,
      );
    });
  });

  it('HTTP-T25: a pipelined wrong-method page precondition builds no entry while it waits its turn', async (t) => {
    // Judging a precondition on a known page under a method
    // other than GET/HEAD builds the page's per-origin entry
    // (and settles its variants) in routing, the one page path
    // HTTP-T22's factory did not defer: behind a first response
    // held mid-body, eight pipelined POSTs carrying a
    // precondition for eight origins each materialised their
    // own copy at once, past the entry cache's bound. The
    // judgement therefore waits for the response's body-write
    // turn, as a GET's does, and the slot is held through the
    // answer it leads to - a failing precondition's 412 and a
    // passing one's 405 alike. Observed through the page's
    // render, as in HTTP-T22.
    const site = makeSite(t, { 'assets/dist/big.js': 'x'.repeat(200_000) });
    const pages = buildShellPages({ publicDir: site.dir });
    const page = pages.pages.get('index.html');
    let renders = 0;
    const render = page.render;
    page.render = (origin) => {
      renders += 1;
      return render(origin);
    };
    const handler = createRequestHandler({ publicDir: site.dir, pages });
    const socket = { remoteAddress: '127.0.0.1' };
    const first = new FakeRes();
    handler(fakeReq(socket), first);
    const waiting = [];
    for (let i = 0; i < 8; i += 1) {
      const res = new FakeRes();
      waiting.push(res);
      handler(fakeReq(socket, '/', `h${i}.example`, {
        method: 'POST',
        headers: { 'if-match': i % 2 === 0 ? '"stale"' : '*' },
      }), res);
    }
    await tick();
    assert.equal(first.writes.length, 1, 'the first response is held mid-body');
    assert.equal(renders, 0,
      'no waiting precondition judgement has materialised its per-origin entry');
    assert.ok(waiting.every((res) => !res.ended && res.writes.length === 0),
      'the waiting precondition responses have written nothing');
    for (let i = 0; i < 10 && !first.ended; i += 1) {
      first.emit('drain');
      await tick();
    }
    assert.equal(first.ended, true);
    for (let i = 0; i < 20 && !waiting.every((res) => res.ended); i += 1) {
      await tick();
    }
    assert.ok(waiting.every((res) => res.ended),
      'every waiting precondition response answers once its turn comes');
    assert.equal(renders, 8, 'each origin rendered once, at its turn');
    waiting.forEach((res, i) => {
      assert.equal(res.statusCode, i % 2 === 0 ? 412 : 405,
        `response ${i} answers the judgement it waited for`);
    });
  });

  it('HTTP-T23: flushed page and static body bytes count in metrics, apart from proxied bytes', async (t) => {
    // Page and static bodies are not charged to the proxied
    // byte rate, so their volume is counted where it can be
    // seen: http_static_bytes_sent, as each write flushes, in
    // the encoding sent. A small body (one res.end), a large
    // one (sliced writes) and a compressed variant each count
    // the bytes the client received; a HEAD and a 404 error
    // body count nothing.
    const site = makeSite(t, {
      'assets/dist/small.js': 'x'.repeat(100),
      'assets/dist/big.js': 'y'.repeat(200_000),
    });
    const app = await start(site.dir);
    const counted = () => metricsSnapshot().http_static_bytes_sent ?? 0;
    const waitCounted = async (expected) => {
      const deadline = Date.now() + 5000;
      while (counted() !== expected) {
        assert.ok(Date.now() < deadline,
          `counted ${counted()} static bytes, expected ${expected}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    try {
      resetMetrics();
      const small = await get(app.port, '/assets/dist/small.js');
      assert.equal(small.status, 200);
      await waitCounted(small.body.length);
      const big = await get(app.port, '/assets/dist/big.js');
      assert.equal(big.status, 200);
      assert.equal(big.body.length, 200_000);
      await waitCounted(small.body.length + big.body.length);
      const gzipped = await get(app.port, '/assets/dist/big.js',
        { 'Accept-Encoding': 'gzip' });
      assert.equal(gzipped.headers['content-encoding'], 'gzip');
      assert.ok(gzipped.body.length < big.body.length,
        'the compressed variant is the smaller body sent');
      await waitCounted(small.body.length + big.body.length + gzipped.body.length);
      const head = await rawRequest(app.port, 'HEAD', '/assets/dist/big.js');
      assert.equal(head.status, 200);
      assert.equal(head.body.length, 0);
      const missing = await get(app.port, '/assets/dist/nope.js');
      assert.equal(missing.status, 404);
      const again = await get(app.port, '/assets/dist/small.js');
      assert.equal(again.status, 200);
      // The last small body landing on the total proves the
      // HEAD and the 404 between the two counted nothing.
      await waitCounted(
        small.body.length * 2 + big.body.length + gzipped.body.length);
      assert.equal(metricsSnapshot().bytes_to_client, undefined,
        'static bytes are not proxied bytes');
    } finally {
      resetMetrics();
      await app.close();
    }
  });
});
