/*
 * R-ERR-01  Last-resort routing errors answer with JSON, like every other error.
 * R-LOG-01  A malformed request does not put its raw bytes (cookies,
 *           credentials) into the server log.
 * R-VAL-01  Configuration values are validated at their boundaries.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { exchangeRaw, listenLoopback } from '../../support/in-process-server.mjs';
import util from 'node:util';
import { createServer } from '../../../src/server/create-server.js';
import { handleRoutingError, installServerErrorHandlers, sendJsonError, watchStreams } from '../../../src/server/error-handlers.js';
import { createRequestHandler } from '../../../src/server/static-routes.js';
import { buildShellPages } from '../../../src/server/pages/page-registry.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { metricsSnapshot, resetMetrics } from '../../../src/server/metrics.js';
import { EventEmitter } from 'node:events';
import { readConfig } from '../../../src/server/config.js';
import { resolveLimits } from '../../../src/server/limits.js';
import { warn_limited } from '../../../src/server/wisp/logging.js';
import { warnLimited, errorLimited } from '../../../src/server/log-limit.js';

function fakeResponse({ headersSent = false } = {}) {
  const res = {
    headersSent,
    statusCode: 200,
    headers: {},
    body: null,
    destroyed: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(body) { this.body = body; },
    destroy() { this.destroyed = true; },
  };
  return res;
}

function silenced(fn) {
  const original = console.error;
  console.error = () => {};
  try {
    return fn();
  } finally {
    console.error = original;
  }
}

describe('server errors, logs and configuration', () => {
  it('R-ERR-01: a routing error is a JSON 500; a dropped connection is destroyed; a started response is destroyed', () => {
    const res = fakeResponse();
    silenced(() => handleRoutingError(new Error('boom'), res));
    assert.equal(res.statusCode, 500);
    assert.equal(res.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(res.body), { error: 'internal error' });
    assert.ok(!String(res.body).includes('boom'), 'the message of the error is not sent');

    const dropped = fakeResponse();
    handleRoutingError(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }), dropped);
    assert.equal(dropped.body, null);
    assert.equal(dropped.destroyed, true, 'a dropped connection is destroyed, not left open');

    const started = fakeResponse({ headersSent: true });
    silenced(() => handleRoutingError(new Error('late'), started));
    assert.equal(started.destroyed, true);
    assert.equal(started.body, null);
  });

  it('R-ERR-01b: a JSON error keeps Connection, Allow and Retry-After, strips the rest', () => {
    // The drain and upgrade-only 503s set Connection: close
    // before calling sendJsonError (create-server.js); stripping
    // it answered a closing connection as keep-alive. Headers
    // of the response the error replaces still go.
    const headers = new Map([
      ['connection', 'close'],
      ['allow', 'GET, HEAD'],
      ['retry-after', '1'],
      ['content-security-policy', "default-src 'none'"],
      ['content-encoding', 'br'],
    ]);
    const res = {
      headersSent: false,
      statusCode: 200,
      body: null,
      getHeaderNames: () => [...headers.keys()],
      removeHeader: (name) => headers.delete(name),
      setHeader: (name, value) => headers.set(name.toLowerCase(), value),
      end(body) { this.body = body; },
    };
    sendJsonError({ method: 'GET' }, res, 503, 'service unavailable');
    assert.equal(res.statusCode, 503);
    assert.equal(headers.get('connection'), 'close', 'Connection survives the error body');
    assert.equal(headers.get('allow'), 'GET, HEAD');
    assert.equal(headers.get('retry-after'), '1');
    assert.equal(headers.get('content-security-policy'), undefined, 'page headers do not ride along');
    assert.equal(headers.get('content-encoding'), undefined, 'variant headers do not ride along');
  });

  it('R-ERR-01c: CONNECT is a counted bare 405 and an unknown Expect a counted JSON 417', async () => {
    const app = createServer({ testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    try {
      resetMetrics();
      // CONNECT: an origin server, not a tunnel. The bare 405
      // names the methods served and carries the security
      // headers; it is counted under its own counter and is
      // not a finished response.
      const connect = await exchangeRaw(port,
        'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n');
      assert.match(connect, /^HTTP\/1\.1 405 /, 'CONNECT is refused 405');
      assert.match(connect, /\r\nAllow: GET, HEAD\r\n/, 'Allow names the methods served');
      assert.match(connect, /\r\nX-Content-Type-Options: nosniff\r\n/, 'security headers ride along');
      // Every bare refusal carries a Date, as every other
      // response does (RFC 9110 requires one in every
      // response); refuseSocket is the one shape they share.
      const date = /\r\nDate: ([^\r\n]+)\r\n/.exec(connect);
      assert.ok(date, `the bare refusal carries a Date header: ${connect}`);
      assert.ok(Math.abs(Date.parse(date[1]) - Date.now()) < 60000,
        `the Date is the time of the refusal: ${date[1]}`);
      let snapshot = metricsSnapshot();
      assert.equal(snapshot.http_connect_refused, 1, 'the CONNECT is counted');
      assert.equal(snapshot.http_response_4xx, undefined, 'a bare refusal is not a finished response');
      // An Expect this server does not understand: a 417 in the
      // ordinary JSON error shape, counted, and a finished
      // response like any other.
      const expectation = await exchangeRaw(port,
        'GET /container.html HTTP/1.1\r\nHost: a.example\r\nExpect: banana\r\n' +
        'Content-Length: 3\r\nConnection: close\r\n\r\nabc');
      assert.match(expectation, /^HTTP\/1\.1 417 /, 'an unknown Expect is a 417');
      assert.match(expectation, /\r\nContent-Type: application\/json\r\n/, 'the ordinary error shape');
      assert.match(expectation, /\{"error":"expectation failed"\}/, 'the ordinary error body');
      snapshot = metricsSnapshot();
      assert.equal(snapshot.http_expectation_refused, 1, 'the expectation refusal is counted');
      assert.equal(snapshot.http_response_4xx, 1, 'the finished 417 counts as a response');
      // 100-continue is understood and routed, not a 417, and
      // never answered with a 100: no route reads a body, so
      // a bodyless request has nothing to continue and the
      // final response is the only answer.
      const continued = await exchangeRaw(port,
        'GET /container.html HTTP/1.1\r\nHost: a.example\r\nExpect: 100-continue\r\n' +
        'Content-Length: 0\r\nConnection: close\r\n\r\n');
      assert.match(continued, /^HTTP\/1\.1 200 /, '100-continue is routed');
      assert.doesNotMatch(continued, /HTTP\/1\.1 100 /, 'with no 100 before it');
      assert.equal(metricsSnapshot().http_expectation_refused, 1, 'no second expectation refusal');
      // The judgement is over the Expect list, not Node's
      // substring classification of the entry: a value merely
      // containing the text 100-continue - mixed with another
      // expectation, repeated Expect lines, a parameter, a
      // value, a quoted string - names an expectation this
      // server does not understand, and is a 417 with no 100
      // before it, as the same header on a CONNECT is below.
      const plainExpect = (expectLines, version = '1.1') =>
        `GET /container.html HTTP/${version}\r\nHost: a.example\r\n${expectLines}` +
        'Connection: close\r\n\r\n';
      const unknownExpect = [
        'Expect: 100-continue, banana\r\n',
        'Expect: banana, 100-continue\r\n',
        'Expect: 100-continue\r\nExpect: banana\r\n',
        'Expect: foo=100-continue\r\n',
        'Expect: "100-continue"\r\n',
        'Expect: 100-continue;foo=bar\r\n',
      ];
      for (const lines of unknownExpect) {
        const answer = await exchangeRaw(port, plainExpect(lines));
        assert.match(answer, /^HTTP\/1\.1 417 /, `${lines.trim()} is a 417`);
        assert.doesNotMatch(answer, /HTTP\/1\.1 100 /, `${lines.trim()} gets no 100 first`);
        assert.match(answer, /\{"error":"expectation failed"\}/, 'the ordinary error body');
      }
      // Empty elements name no expectation, and a list of
      // nothing but 100-continue is understood however often
      // it repeats: served, and never with a 100.
      for (const lines of [
        'Expect:\r\n',
        'Expect: ,\r\n',
        'Expect: 100-continue, 100-continue\r\n',
        'Expect: 100-continue\r\nExpect: 100-continue\r\n',
        'Expect: 100-continue,\r\n',
        'Expect: , 100-continue\r\n',
      ]) {
        const answer = await exchangeRaw(port, plainExpect(lines));
        assert.match(answer, /^HTTP\/1\.1 200 /, `${lines.trim()} is served`);
        assert.doesNotMatch(answer, /HTTP\/1\.1 100 /, `${lines.trim()} gets no 100`);
      }
      // The version does not change the judgement: an unknown
      // expectation on HTTP/1.0 is a 417 too (Node emits no
      // Expect entry there, so the ordinary request path
      // judges it), while a known 100-continue is served its
      // final response, with no 100 on either version.
      for (const lines of ['Expect: banana\r\n', 'Expect: 100-continue, banana\r\n']) {
        const answer = await exchangeRaw(port, plainExpect(lines, '1.0'));
        assert.match(answer, /^HTTP\/1\.1 417 /, `HTTP/1.0 ${lines.trim()} is a 417`);
      }
      const http10Continued = await exchangeRaw(port, plainExpect('Expect: 100-continue\r\n', '1.0'));
      assert.match(http10Continued, /^HTTP\/1\.1 200 /, 'HTTP/1.0 100-continue is served');
      assert.doesNotMatch(http10Continued, /HTTP\/1\.1 100 /, 'with no interim 100');
      // Admission still judges first: a request admission
      // refuses meets its final refusal, not a 417 or a 200.
      const refusedFirst = await exchangeRaw(port,
        'GET /container.html HTTP/1.1\r\nHost: a.example\r\nHost: b.example\r\n' +
        'Expect: 100-continue\r\nConnection: close\r\n\r\n');
      assert.match(refusedFirst, /^HTTP\/1\.1 400 /, 'a duplicate Host with 100-continue is a 400');
      assert.doesNotMatch(refusedFirst, /HTTP\/1\.1 100 /, 'and gets no 100 before it');
      snapshot = metricsSnapshot();
      assert.equal(snapshot.http_expectation_refused, 1 + unknownExpect.length + 2,
        'every unknown expectation above is counted, and nothing else');
    } finally {
      resetMetrics();
      await app.close();
    }

    // On an upgrade-only socket both keep the plain path's
    // priority: the upgrade-only 503 answers first, not the
    // 405 or the 417, and each is counted as what it was.
    const capped = createServer({
      limits: resolveLimits('standard', { maxHttpConnections: 1, maxHttpConnectionsPerClient: 1 }),
      testOnly: { disableRateLimit: true },
    });
    const cappedPort = await listenLoopback(capped.server);
    // Observed on the server, not slept on: the held socket is
    // the one counted HTTP socket once the server has taken
    // the connection, and the next sockets are upgrade-only.
    const serverTookHeld = new Promise((resolve) => capped.server.once('connection', resolve));
    const held = net.connect(cappedPort, '127.0.0.1');
    held.on('error', () => {});
    try {
      resetMetrics();
      await serverTookHeld;
      const connect = await exchangeRaw(cappedPort,
        'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n');
      assert.match(connect, /^HTTP\/1\.1 503 /, 'upgrade-only answers CONNECT before the 405');
      const expectation = await exchangeRaw(cappedPort,
        'GET /assets/dist/shell-ui.css HTTP/1.1\r\nHost: a.example\r\nExpect: banana\r\nConnection: close\r\n\r\n');
      assert.match(expectation, /^HTTP\/1\.1 503 /, 'upgrade-only answers Expect before the 417');
      assert.match(expectation, /\r\nCross-Origin-Resource-Policy: cross-origin\r\n/i,
        'a stylesheet upgrade-only 503 keeps cross-origin CORP');
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.http_connect_refused, 1, 'the CONNECT is still counted as one');
      assert.equal(snapshot.http_expectation_refused, undefined, 'no 417 was answered');
      assert.equal(snapshot.http_connection_refused_total, 2, 'both counted as upgrade-only refusals');
    } finally {
      resetMetrics();
      held.destroy();
      await capped.close();
    }
  });

  it('R-ERR-01d: an unknown Expect is admitted like a routed request before its 417', async () => {

    // The static rate bucket is charged: pipelined unknown-Expect
    // requests past the 1,200 burst meet the 429, not a 417 each.
    // The 429 ends its socket (HTTP-T20), so each socket answers
    // at most one of them and the requests pipelined behind it
    // are judged and counted but not answered. Eighty sockets of
    // 32 (the per-socket request cap) spend the burst with room
    // to spare for the 200/s refill while they are answered.
    const limited = createServer({});
    const limitedPort = await listenLoopback(limited.server);
    try {
      resetMetrics();
      const one = 'GET /container.html HTTP/1.1\r\nHost: a.example\r\nExpect: banana\r\n\r\n';
      const batches = await Promise.all(Array.from({ length: 80 }, () =>
        exchangeRaw(limitedPort, one.repeat(31) +
          'GET /container.html HTTP/1.1\r\nHost: a.example\r\nExpect: banana\r\nConnection: close\r\n\r\n')));
      const answers = batches.join('');
      const refused417 = answers.split('HTTP/1.1 417 ').length - 1;
      const refused429 = answers.split('HTTP/1.1 429 ').length - 1;
      assert.ok(refused417 >= 1000, `the burst is answered 417 (got ${refused417})`);
      assert.ok(refused429 > 0, 'past the burst the rate refusal answers, not the 417');
      assert.ok(refused429 <= 80,
        `at most one answered 429 per socket, the close cutting the rest (got ${refused429})`);
      const snapshot = metricsSnapshot();
      assert.ok(snapshot.http_expectation_refused >= refused417,
        'answered 417s are counted as such; one admitted behind a closing 429 on refill is counted though unanswered');
      assert.ok(snapshot.http_rate_refused > refused429,
        'requests pipelined behind a closing 429 are counted as rate refusals though unanswered');
      assert.equal(snapshot.http_rate_refused + snapshot.http_expectation_refused, 2560,
        'every pipelined request is counted as exactly one of the two');
    } finally {
      resetMetrics();
      await limited.close();
    }

    // The target and Host judgements come first too: each is the
    // same 400 a routed request gets, and no 417 is answered.
    const app = createServer({ testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    try {
      resetMetrics();
      for (const [why, payload] of Object.entries({
        'duplicate Host': 'GET /container.html HTTP/1.1\r\nHost: a.example\r\nHost: b.example\r\nExpect: banana\r\nConnection: close\r\n\r\n',
        'missing Host': 'GET /container.html HTTP/1.1\r\nExpect: banana\r\nConnection: close\r\n\r\n',
        'malformed absolute-form': 'GET ftp://evil.example/container.html HTTP/1.1\r\nHost: a.example\r\nExpect: banana\r\nConnection: close\r\n\r\n',
      })) {
        const answer = await exchangeRaw(port, payload);
        assert.match(answer, /^HTTP\/1\.1 400 /, `${why} with an unknown Expect is a 400`);
      }
      assert.equal(metricsSnapshot().http_expectation_refused, undefined, 'no 417 was answered');
    } finally {
      resetMetrics();
      await app.close();
    }

    // The local gate comes first as well: a rebound name gets the
    // 403 a routed request gets, not a 417; the local user still
    // gets the 417.
    const local = createServer({ local: true });
    const localPort = await listenLoopback(local.server);
    try {
      resetMetrics();
      const rebound = await exchangeRaw(localPort,
        'GET /container.html HTTP/1.1\r\nHost: proxy.example.com\r\nExpect: banana\r\nConnection: close\r\n\r\n');
      assert.match(rebound, /^HTTP\/1\.1 403 /, 'a rebound name with an unknown Expect is a 403');
      let snapshot = metricsSnapshot();
      assert.equal(snapshot.http_local_refused, 1, 'counted as a local refusal');
      assert.equal(snapshot.http_expectation_refused, undefined, 'no 417 was answered');
      const own = await exchangeRaw(localPort,
        `GET /container.html HTTP/1.1\r\nHost: 127.0.0.1:${localPort}\r\nExpect: banana\r\nConnection: close\r\n\r\n`);
      assert.match(own, /^HTTP\/1\.1 417 /, 'the local user still gets the 417');
      snapshot = metricsSnapshot();
      assert.equal(snapshot.http_expectation_refused, 1, 'and it is counted');
    } finally {
      resetMetrics();
      await local.close();
    }
  });


  it('R-ERR-01e: a missing Host is this server\'s JSON 400 on the plain and Expect paths; HTTP/1.0 without Host is served', async () => {
    const app = createServer({ testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    try {
      resetMetrics();
      // Node must not answer this itself (requireHostHeader:
      // false): its bare 400 carried no security headers, no
      // JSON body and no counter, and bypassed admission. The
      // shape is the ordinary JSON error, counted as a
      // finished response, and not a clientError.
      const plain = await exchangeRaw(port,
        'GET /container.html HTTP/1.1\r\nConnection: close\r\n\r\n');
      assert.match(plain, /^HTTP\/1\.1 400 /, 'a missing Host is a 400');
      assert.match(plain, /\r\nContent-Type: application\/json\r\n/, 'the ordinary error shape');
      assert.match(plain, /\{"error":"bad request"\}/, 'the ordinary error body');
      assert.match(plain, /\r\nX-Content-Type-Options: nosniff\r\n/, 'security headers ride along');
      assert.match(plain, /\r\nCross-Origin-Resource-Policy: same-origin\r\n/, 'security headers ride along');
      let snapshot = metricsSnapshot();
      assert.equal(snapshot.http_response_4xx, 1, 'counted as a finished response');
      assert.equal(snapshot.http_client_error, undefined, 'not a parser clientError');
      // With an unknown Expect the Host judgement still comes
      // first: the same JSON 400, not a 417 and not Node's bare
      // answer either.
      const expectation = await exchangeRaw(port,
        'GET /container.html HTTP/1.1\r\nExpect: banana\r\nConnection: close\r\n\r\n');
      assert.match(expectation, /^HTTP\/1\.1 400 /, 'a missing Host with an unknown Expect is a 400');
      assert.match(expectation, /\{"error":"bad request"\}/, 'the ordinary error body');
      snapshot = metricsSnapshot();
      assert.equal(snapshot.http_response_4xx, 2, 'counted as a finished response');
      assert.equal(snapshot.http_expectation_refused, undefined, 'no 417 was answered');
      // An absolute-form authority does not excuse the missing
      // header.
      const absolute = await exchangeRaw(port,
        'GET http://a.example/container.html HTTP/1.1\r\nConnection: close\r\n\r\n');
      assert.match(absolute, /^HTTP\/1\.1 400 /, 'absolute-form without Host is a 400');
      assert.match(absolute, /\{"error":"bad request"\}/, 'the ordinary error body');
      // A Host that cannot be a host at all is the same 400,
      // not a 200 with a truncated CSP origin: an empty
      // hostname, brackets around a name, and '\', '?' or '#'
      // in the value (request-guard.js splitHost, SEC-T6e).
      for (const host of [
        '[]', ':8080', '[example.com]',
        'example.com\\evil.com', 'example.com#evil.com', 'example.com?evil.com',
      ]) {
        const answer = await exchangeRaw(port,
          `GET /container.html HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
        assert.match(answer, /^HTTP\/1\.1 400 /, `Host: ${host} is a 400`);
        assert.doesNotMatch(answer, /http:\/\/example\.com/,
          `Host: ${host} spells no truncated origin`);
      }
      // Routable spellings a browser would not put in an
      // origin are still served, origin-less.
      for (const host of ['a_b.example', '%65xample.com']) {
        const answer = await exchangeRaw(port,
          `GET /container.html HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
        assert.match(answer, /^HTTP\/1\.1 200 /, `Host: ${host} is served`);
      }
      // HTTP/1.0 predates Host and is still served.
      const http10 = await exchangeRaw(port, 'GET /container.html HTTP/1.0\r\n\r\n');
      assert.match(http10, /^HTTP\/1\.1 200 /, 'HTTP/1.0 without Host is served');
      assert.equal(metricsSnapshot().http_response_2xx, 3, 'and counted as served');
    } finally {
      resetMetrics();
      await app.close();
    }
  });

  it('R-ERR-01f: CONNECT is admitted like a plain request - rate, target and Host, local gate, then Expect - before its bare 405', async () => {
    const app = createServer({ testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    try {
      resetMetrics();
      for (const [why, payload] of Object.entries({
        'missing Host': 'CONNECT example.com:443 HTTP/1.1\r\n\r\n',
        'duplicate Host': 'CONNECT example.com:443 HTTP/1.1\r\nHost: a.example\r\nHost: b.example\r\n\r\n',
        'invalid Host': 'CONNECT example.com:443 HTTP/1.1\r\nHost: bad host\r\n\r\n',
        'malformed absolute-form': 'CONNECT ftp://example.com:443 HTTP/1.1\r\nHost: a.example\r\n\r\n',
      })) {
        const answer = await exchangeRaw(port, payload);
        assert.match(answer, /^HTTP\/1\.1 400 /, `${why} CONNECT is a bare 400, not a 405`);
        assert.match(answer, /\r\nContent-Length: 0\r\n/, 'the bare shape, no JSON body');
        assert.match(answer, /\r\nX-Content-Type-Options: nosniff\r\n/, 'security headers ride along');
      }
      // An unknown Expect on an admitted CONNECT is a bare 417,
      // counted as an expectation refusal as on the plain path;
      // 100-continue is understood and meets the 405.
      const expectation = await exchangeRaw(port,
        'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\nExpect: banana\r\n\r\n');
      assert.match(expectation, /^HTTP\/1\.1 417 /, 'an unknown Expect CONNECT is a bare 417');
      assert.match(expectation, /\r\nX-Content-Type-Options: nosniff\r\n/, 'security headers ride along');
      const continued = await exchangeRaw(port,
        'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\nExpect: 100-continue\r\n\r\n');
      assert.match(continued, /^HTTP\/1\.1 405 /, '100-continue CONNECT meets the 405');
      // The same list judgement as the plain path: a mixed
      // list names an unknown expectation and is a 417, an
      // empty list and a repeated 100-continue name nothing
      // unknown and meet the 405, and HTTP/1.0 is judged the
      // same way.
      const connectExpect = (lines, version = '1.1') =>
        `CONNECT example.com:443 HTTP/${version}\r\nHost: example.com:443\r\n${lines}\r\n`;
      for (const [lines, version, status] of [
        ['Expect: 100-continue, banana\r\n', '1.1', 417],
        ['Expect: 100-continue;foo=bar\r\n', '1.1', 417],
        ['Expect:\r\n', '1.1', 405],
        ['Expect: ,\r\n', '1.1', 405],
        ['Expect: 100-continue, 100-continue\r\n', '1.1', 405],
        ['Expect: banana\r\n', '1.0', 417],
        ['Expect: 100-continue\r\n', '1.0', 405],
      ]) {
        const answer = await exchangeRaw(port, connectExpect(lines, version));
        assert.match(answer, new RegExp(`^HTTP/1\\.1 ${status} `),
          `CONNECT HTTP/${version} ${lines.trim()} is a ${status}`);
      }
      const valid = await exchangeRaw(port,
        'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n');
      assert.match(valid, /^HTTP\/1\.1 405 /, 'an admitted CONNECT meets the 405');
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.http_connect_refused, 14, 'every CONNECT is counted as one');
      assert.equal(snapshot.http_expectation_refused, 4, 'the 417s are counted as expectation refusals');
      assert.equal(snapshot.http_response_4xx, undefined, 'bare refusals are not finished responses');
    } finally {
      resetMetrics();
      await app.close();
    }

    // The local gate reads the Host header, never the CONNECT
    // target: the target is the tunnel destination being asked
    // for, not the host being addressed.
    const local = createServer({ local: true });
    const localPort = await listenLoopback(local.server);
    try {
      resetMetrics();
      const rebound = await exchangeRaw(localPort,
        'CONNECT example.com:443 HTTP/1.1\r\nHost: proxy.example.com\r\n\r\n');
      assert.match(rebound, /^HTTP\/1\.1 403 /, 'a rebound name CONNECT is a bare 403, not a 405');
      const ownElsewhere = await exchangeRaw(localPort,
        `CONNECT proxy.example.com:443 HTTP/1.1\r\nHost: 127.0.0.1:${localPort}\r\n\r\n`);
      assert.match(ownElsewhere, /^HTTP\/1\.1 405 /, 'the local user tunnelling elsewhere meets the 405');
      const reboundToLoopback = await exchangeRaw(localPort,
        'CONNECT 127.0.0.1:443 HTTP/1.1\r\nHost: proxy.example.com\r\n\r\n');
      assert.match(reboundToLoopback, /^HTTP\/1\.1 403 /, 'naming loopback as the destination does not make a rebound page local');
      const reboundExpect = await exchangeRaw(localPort,
        'CONNECT example.com:443 HTTP/1.1\r\nHost: proxy.example.com\r\nExpect: banana\r\n\r\n');
      assert.match(reboundExpect, /^HTTP\/1\.1 403 /, 'the local gate answers before the Expect judgement');
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.http_connect_refused, 4, 'every CONNECT is counted as one');
      assert.equal(snapshot.http_local_refused, 3, 'counted as local refusals, as on the plain path');
      assert.equal(snapshot.http_expectation_refused, undefined, 'no 417 was answered');
    } finally {
      resetMetrics();
      await local.close();
    }

    // The static rate charge comes first, in the bare shape:
    // past the bucket a CONNECT is a 429 with Retry-After -
    // even one whose Host would also be refused - counted as
    // a rate refusal as on the plain path. Judged through the
    // bare admission directly, with a bucket that is empty by
    // construction instead of 1,200 live CONNECTs.
    const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../public');
    let bucketHasToken = false;
    const handler = createRequestHandler({
      publicDir,
      pages: buildShellPages({ publicDir }),
      staticLimiter: { take: () => bucketHasToken, retryAfterSeconds: () => 7 },
    });
    const written = [];
    const fakeSocket = {
      end(data, done) { written.push(data); done(); },
      destroy() {},
    };
    const connectReq = (headers, rawHeaders) => ({
      method: 'CONNECT',
      url: 'example.com:443',
      headers,
      rawHeaders,
      httpVersionMajor: 1,
      httpVersionMinor: 1,
      socket: { remoteAddress: '127.0.0.1' },
    });
    try {
      resetMetrics();
      assert.equal(handler.admitBareRequest(connectReq({}, []), fakeSocket), false,
        'past the bucket the CONNECT is not admitted');
      assert.match(written[0], /^HTTP\/1\.1 429 /, 'a bare 429, before the Host judgement');
      assert.match(written[0], /\r\nRetry-After: 7\r\n/, 'Retry-After rides along');
      assert.match(written[0], /\r\nX-Content-Type-Options: nosniff\r\n/, 'security headers ride along');
      assert.equal(metricsSnapshot().http_rate_refused, 1, 'counted as a rate refusal');
      bucketHasToken = true;
      assert.equal(handler.admitBareRequest(
        connectReq({ host: 'example.com:443' }, ['Host', 'example.com:443']), fakeSocket), true,
        'with a token and a usable Host the CONNECT is admitted to its 405');
      assert.equal(written.length, 1, 'nothing was written for the admitted CONNECT');
    } finally {
      resetMetrics();
    }
  });

  it('R-ERR-01g: an unknown Expect on a well-formed upgrade is a bare 417 before the rate charge, not a 101', async () => {
    // One connection token, effectively no refill: the 417
    // must not spend it, the accepted upgrade must, and the
    // next well-formed upgrade then meets the rate refusal.
    const app = createServer({ testOnly: { rateLimit: { capacity: 1, refillPerSecond: 0.001 } } });
    const port = await listenLoopback(app.server);
    const handshake = (extra = '', key = 'dGhlIHNhbXBsZSBub25jZQ==') =>
      `GET /wisp/ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\n` +
      `Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\n${extra}\r\n`;
    const exchangeUntil101 = (payload) => new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => socket.write(payload));
      let data = '';
      const timer = setTimeout(() => { socket.destroy(); reject(new Error('no 101')); }, 10000);
      socket.on('data', (chunk) => {
        data += chunk.toString('latin1');
        if (data.includes('HTTP/1.1 101 ')) {
          clearTimeout(timer);
          socket.destroy();
          resolve(data);
        }
      });
      socket.on('error', () => {});
    });
    try {
      resetMetrics();
      const expectation = await exchangeRaw(port, handshake('Expect: banana\r\n'));
      assert.match(expectation, /^HTTP\/1\.1 417 /, 'an unknown Expect upgrade is a bare 417');
      assert.match(expectation, /\r\nX-Content-Type-Options: nosniff\r\n/, 'security headers ride along');
      let snapshot = metricsSnapshot();
      assert.equal(snapshot.wisp_upgrade_rejected_417, 1, 'counted as a 417 upgrade refusal');
      assert.equal(snapshot.wisp_upgrade_accepted, undefined, 'not accepted');
      assert.equal(snapshot.http_expectation_refused, undefined, 'not the plain-path counter');
      // The same list judgement as the plain and CONNECT
      // paths: a mixed list is a 417 too, and spends no token
      // either.
      const mixed = await exchangeRaw(port, handshake('Expect: 100-continue, banana\r\n'));
      assert.match(mixed, /^HTTP\/1\.1 417 /, 'a mixed Expect list upgrade is a bare 417');
      assert.equal(metricsSnapshot().wisp_upgrade_rejected_417, 2, 'counted as a 417 upgrade refusal');
      const accepted = await exchangeUntil101(handshake());
      assert.match(accepted, /^HTTP\/1\.1 101 /, 'the token the 417 did not spend admits the next upgrade');
      const rated = await exchangeRaw(port, handshake());
      assert.match(rated, /^HTTP\/1\.1 429 /, 'the accepted upgrade spent the one token');
      // A malformed handshake is still its 400, Expect or not,
      // and still spends nothing: it answers ahead of the rate
      // refusal the empty bucket would otherwise give.
      const malformed = await exchangeRaw(port, handshake('Expect: banana\r\n', 'not-a-key'));
      assert.match(malformed, /^HTTP\/1\.1 400 /, 'a malformed handshake with an unknown Expect is a 400');
      // An empty Expect list and a repeated 100-continue name
      // nothing unknown: both pass the Expect judgement and
      // meet the rate refusal the empty bucket gives, not a
      // 417.
      for (const lines of ['Expect:\r\n', 'Expect: 100-continue, 100-continue\r\n']) {
        const known = await exchangeRaw(port, handshake(lines));
        assert.match(known, /^HTTP\/1\.1 429 /, `${lines.trim()} upgrade meets the rate refusal, not a 417`);
      }
      snapshot = metricsSnapshot();
      assert.equal(snapshot.wisp_upgrade_accepted, 1);
      assert.equal(snapshot.wisp_upgrade_rejected_429, 3);
      assert.equal(snapshot.wisp_upgrade_rejected_429_rate, 3, 'counted as the rate cause');
      assert.equal(snapshot.wisp_upgrade_rejected_400, 1);
      assert.equal(snapshot.wisp_upgrade_rejected_417, 2, 'no further 417 was answered');
    } finally {
      resetMetrics();
      await app.close();
    }
  });

  it('R-ERR-01h: a new connection during the shutdown drain is destroyed and counted', async () => {
    const app = createServer({ testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const socket = net.connect(port, '127.0.0.1');
    socket.on('error', () => {});
    let received = '';
    socket.on('data', (chunk) => { received += chunk.toString('latin1'); });
    try {
      resetMetrics();
      // Server-side observation, as the drain tests in
      // static-http.spec.mjs: the partial header is accounted
      // before close() begins, so the drain - and the listening
      // socket staying open through it - is by construction.
      const serverSawPartial = new Promise((resolve) => {
        app.server.once('connection', (serverSocket) => serverSocket.once('data', resolve));
      });
      await new Promise((resolve) => socket.once('connect', resolve));
      socket.write('GET /container.html HTTP/1.1\r\nHost: a.example\r\n');
      await serverSawPartial;
      const closing = app.close();
      // A fresh connection while draining: destroyed at
      // connect, nothing written, and counted like the other
      // connect-time drops instead of vanishing unrecorded.
      const refused = await exchangeRaw(port,
        'GET /container.html HTTP/1.1\r\nHost: a.example\r\nConnection: close\r\n\r\n');
      assert.equal(refused, '', 'nothing is written to a connection refused by the drain');
      assert.equal(metricsSnapshot().http_socket_refused_drain, 1, 'the drain drop is counted');
      socket.write('\r\n');
      const outcome = await Promise.race([
        closing.then(() => 'closed'),
        new Promise((resolve) => setTimeout(() => resolve('timed out'), 5000)),
      ]);
      assert.equal(outcome, 'closed');
      assert.match(received, /^HTTP\/1\.1 200 /, 'the in-flight request was still answered');
    } finally {
      resetMetrics();
      socket.destroy();
      await app.close();
    }
  });

  it('R-ERR-01i: a request carrying a body is answered with Connection: close, and an unsupported HTTP version is a 505', async () => {
    const app = createServer({ testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const pipe = 'GET /nope2 HTTP/1.1\r\nHost: a.example\r\n\r\n';
    try {
      // No route reads a body, so the answer closes the
      // connection instead of promising keep-alive over bytes
      // nobody parses: a malformed chunk, a trailer naming
      // Content-Length, a non-chunked Transfer-Encoding and a
      // chunk extension with bad whitespace all meet the one
      // answer that said close, never a keep-alive answer the
      // parser then breaks, and no bare 400 follows it.
      for (const [label, payload] of [
        ['valid Content-Length body',
          `POST /nope HTTP/1.1\r\nHost: a.example\r\nContent-Length: 4\r\n\r\nabcd${pipe}`],
        ['valid chunked body',
          `POST /nope HTTP/1.1\r\nHost: a.example\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nabcd\r\n0\r\n\r\n${pipe}`],
        ['chunk extension with bad whitespace',
          `POST /nope HTTP/1.1\r\nHost: a.example\r\nTransfer-Encoding: chunked\r\n\r\n4; e=v\r\nabcd\r\n0\r\n\r\n${pipe}`],
        ['invalid chunk size',
          `POST /nope HTTP/1.1\r\nHost: a.example\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\nabcd\r\n0\r\n\r\n${pipe}`],
        ['trailer naming Content-Length',
          `POST /nope HTTP/1.1\r\nHost: a.example\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nabcd\r\n0\r\nContent-Length: 4\r\n\r\n${pipe}`],
        ['non-chunked Transfer-Encoding',
          `POST /nope HTTP/1.1\r\nHost: a.example\r\nTransfer-Encoding: gzip\r\n\r\nabcd${pipe}`],
        ['GET with a body on a known resource',
          `GET /container.html HTTP/1.1\r\nHost: a.example\r\nContent-Length: 4\r\n\r\nabcd${pipe}`],
      ]) {
        const answer = await exchangeRaw(port, payload);
        const statuses = [...answer.matchAll(/HTTP\/1\.1 (\d+)/g)].map((m) => m[1]);
        assert.equal(statuses.length, 1, `${label}: one answer, no bare refusal after it`);
        assert.match(answer, /\r\nConnection: close\r\n/i, `${label}: the answer says close`);
        assert.doesNotMatch(answer, /keep-alive/i, `${label}: keep-alive is not promised`);
      }
      // The same malformed framing on a known resource, under
      // GET and HEAD: the answer is still building when the
      // parser reports the body, and it is owed whole - the
      // one 200 that said close, its body complete under GET
      // and its headers alone under HEAD, never a connection
      // cut instead of it and no bare 400 after it.
      for (const method of ['GET', 'HEAD']) {
        for (const [label, framing] of [
          ['non-chunked Transfer-Encoding', `Transfer-Encoding: gzip\r\n\r\nabcd${pipe}`],
          ['invalid chunk size',
            `Transfer-Encoding: chunked\r\n\r\nzz\r\nabcd\r\n0\r\n\r\n${pipe}`],
          ['chunk extension with bad whitespace',
            `Transfer-Encoding: chunked\r\n\r\n4; e=v\r\nabcd\r\n0\r\n\r\n${pipe}`],
          ['trailer naming Content-Length',
            `Transfer-Encoding: chunked\r\n\r\n4\r\nabcd\r\n0\r\nContent-Length: 4\r\n\r\n${pipe}`],
        ]) {
          const answer = await exchangeRaw(port,
            `${method} /container.html HTTP/1.1\r\nHost: a.example\r\n${framing}`);
          const split = answer.indexOf('\r\n\r\n');
          const head = answer.slice(0, split);
          const body = answer.slice(split + 4);
          assert.match(head, /^HTTP\/1\.1 200 /, `${method} ${label}: the known resource answers`);
          assert.equal([...answer.matchAll(/HTTP\/1\.1 (\d+)/g)].length, 1,
            `${method} ${label}: one answer, no bare refusal after it`);
          assert.match(head, /\r\nConnection: close\r\n/i,
            `${method} ${label}: the answer says close`);
          const length = Number(/\r\nContent-Length: (\d+)\r\n/i.exec(head)[1]);
          assert.equal(body.length, method === 'HEAD' ? 0 : length,
            `${method} ${label}: the body the headers promised arrives whole`);
        }
      }
      // A Content-Length of 0 carries no body and keeps the
      // connection; a body held for a 100 is not invited, the
      // final answer closing the connection instead.
      const empty = await exchangeRaw(port,
        'POST /nope HTTP/1.1\r\nHost: a.example\r\nContent-Length: 0\r\n\r\n' + pipe.replace('\r\n\r\n', '\r\nConnection: close\r\n\r\n'));
      assert.deepEqual([...empty.matchAll(/HTTP\/1\.1 (\d+)/g)].map((m) => m[1]), ['404', '404'],
        'an empty body keeps the connection for the next request');
      const held = await exchangeRaw(port,
        'POST /nope HTTP/1.1\r\nHost: a.example\r\nExpect: 100-continue\r\nContent-Length: 4\r\n\r\n');
      assert.match(held, /^HTTP\/1\.1 404 /, 'a held body meets the final answer');
      assert.doesNotMatch(held, /HTTP\/1\.1 100 /, 'with no 100 inviting the body');
      assert.match(held, /\r\nConnection: close\r\n/i, 'and the connection closes');
      // A version this server does not speak is a 505 on every
      // path, not served as HTTP/1.1; HTTP/1.0 and 1.1 stand.
      for (const version of ['2.0', '0.9']) {
        const plain = await exchangeRaw(port,
          `GET /container.html HTTP/${version}\r\nHost: a.example\r\n\r\n`);
        assert.match(plain, /^HTTP\/1\.1 505 /, `HTTP/${version} plain is a 505`);
        assert.match(plain, /\{"error":"http version not supported"\}/, 'in the JSON error shape');
        const connect = await exchangeRaw(port,
          `CONNECT example.com:443 HTTP/${version}\r\nHost: example.com:443\r\n\r\n`);
        assert.match(connect, /^HTTP\/1\.1 505 /, `HTTP/${version} CONNECT is a bare 505`);
        const upgrade = await exchangeRaw(port,
          `GET /wisp/ HTTP/${version}\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\n` +
          'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
        assert.match(upgrade, /^HTTP\/1\.1 505 /, `HTTP/${version} upgrade is a bare 505`);
      }
      // A WebSocket handshake carrying a body is malformed:
      // its bytes would reach the frame receiver as frames.
      for (const framing of ['Content-Length: 4\r\n\r\nabcd', 'Transfer-Encoding: chunked\r\n\r\n0\r\n\r\n']) {
        const upgrade = await exchangeRaw(port,
          `GET /wisp/ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\n` +
          'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\n' +
          `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${framing}`);
        assert.match(upgrade, /^HTTP\/1\.1 400 /, 'a body-carrying handshake is a 400, not a 101');
      }
    } finally {
      await app.close();
    }
  });

  it('R-LOG-01: a malformed request does not leak its raw bytes into the log', async () => {
    const app = createServer({ testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const logged = [];
    const originals = {};
    for (const level of ['log', 'info', 'warn', 'error']) {
      originals[level] = console[level];
      console[level] = (...args) => logged.push(util.format(...args.map((a) => (typeof a === 'string' ? a : util.inspect(a, { depth: 4 })))));
    }
    try {
      // Wait until the clientError line has actually been logged (the
      // socket closing alone does not order it), bounded so a server
      // that never logs fails the assertions below instead of hanging.
      // The line is rate-limited (log-limit.js) and earlier tests in
      // this file spend from the same burst, so one malformed
      // request may be the suppressed one: resend until a line
      // goes out, which a refill guarantees inside the deadline.
      const logDeadline = Date.now() + 10000;
      await new Promise((resolve) => {
        const sockets = new Set();
        const send = () => {
          const socket = net.connect(port, '127.0.0.1', () => {
            socket.write('BAD / HTTP/1.1\r\nCookie: s3cr3t-cookie\r\nAuthorization: Bearer s3cr3t-token\r\n\r\n');
          });
          sockets.add(socket);
          socket.on('data', () => {});
          socket.on('error', () => {});
          socket.once('close', () => sockets.delete(socket));
        };
        send();
        const resend = setInterval(send, 500);
        const check = () => {
          if (logged.some((line) => line.includes('clientError')) || Date.now() >= logDeadline) {
            clearInterval(resend);
            for (const socket of sockets) socket.destroy();
            resolve();
          } else {
            setTimeout(check, 25);
          }
        };
        check();
      });
    } finally {
      for (const [level, fn] of Object.entries(originals)) console[level] = fn;
      await app.close();
    }
    const output = logged.join('\n');
    assert.match(output, /clientError/, 'the problem is still logged');
    assert.match(output, /HPE_INVALID_METHOD/, 'with its error code');
    const hex = Buffer.from('s3cr3t').toString('hex').replace(/(..)/g, '$1 ').trim();
    assert.ok(!output.includes('s3cr3t') && !output.includes(hex) && !/rawPacket/.test(output), 'no raw request bytes in the log');
  });

  it('R-LOG-01b: an oversized header block is a 431, other malformed requests a 400, both counted', async () => {
    const app = createServer({ testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const originals = { warn: console.warn, error: console.error };
    console.warn = () => {};
    console.error = () => {};
    try {
      resetMetrics();
      const oversized = await exchangeRaw(port,
        `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Pad: ${'a'.repeat(20 * 1024)}\r\n\r\n`,
      );
      assert.match(oversized, /^HTTP\/1\.1 431 /, 'HPE_HEADER_OVERFLOW is a 431');
      // A method token the parser does not recognise never
      // becomes a request: bare 400, counted as a client
      // error, not the 405/404 a recognised method meets.
      const malformed = await exchangeRaw(port, 'FOO /container.html HTTP/1.1\r\nHost: x\r\n\r\n');
      assert.match(malformed, /^HTTP\/1\.1 400 /, 'an unrecognised method is a bare 400');
      assert.equal(metricsSnapshot().http_client_error, 2, 'both client errors are counted');
    } finally {
      console.warn = originals.warn;
      console.error = originals.error;
      resetMetrics();
      await app.close();
    }
  });

  it('R-LOG-01c: request and response stream errors log code/name only, not the error object', () => {
    const req = new EventEmitter();
    const res = new EventEmitter();
    watchStreams(req, res);
    const logged = [];
    const original = console.warn;
    console.warn = (...args) => logged.push(args.map(String).join(' '));
    try {
      req.emit('error', Object.assign(new Error('s3cr3t-request-detail'), { code: 'E_TEST_STREAM' }));
      const named = new Error('s3cr3t-response-detail');
      named.name = 'TestStreamError';
      res.emit('error', named);
    } finally {
      console.warn = original;
    }
    const output = logged.join('\n');
    assert.match(output, /Request stream error: E_TEST_STREAM/, 'the code is logged');
    assert.match(output, /Response stream error: TestStreamError/, 'the name is logged when there is no code');
    assert.ok(!output.includes('s3cr3t'), 'the error message - and the object carrying it - is not logged');
  });

  it('R-LOG-02: a recurring server error is logged rate-limited, and only once listening', () => {
    const server = new EventEmitter();
    server.listening = false;
    installServerErrorHandlers(server);
    const logged = [];
    const original = console.error;
    console.error = (...args) => logged.push(args.map(String).join(' '));
    try {
      // Before listen the caller owns the failure: nothing logged.
      server.emit('error', new Error('bind failed'));
      assert.equal(logged.length, 0);
      server.listening = true;
      for (let i = 0; i < 25; i++) server.emit('error', new Error(`listener error ${i}`));
    } finally {
      console.error = original;
    }
    assert.ok(logged.length > 0, 'the error is still logged');
    assert.ok(logged.length < 25, `the burst is capped (saw ${logged.length} lines for 25 errors)`);
    assert.match(logged[0], /HTTP server error:/);
  });

  it('R-LOG-02b: every rate-limited log line carries a UTC timestamp and its level, Wisp and HTTP alike', () => {
    // The format is made in log-limit.js alone: a Wisp warning
    // through wisp/logging.js, an HTTP warning and an error
    // through the limiter directly all read the same way, and
    // the level is in the line, not only in its stream. The
    // timestamp ends in Z, so it is not read as local time.
    const logged = [];
    const originals = { warn: console.warn, error: console.error };
    console.warn = (...args) => logged.push(args.map(String).join(' '));
    console.error = (...args) => logged.push(args.map(String).join(' '));
    try {
      warn_limited('timestamp-z-wisp-test', 'hello');
      warnLimited('timestamp-z-warn-test', 'hello');
      errorLimited('timestamp-z-error-test', 'hello');
    } finally {
      console.warn = originals.warn;
      console.error = originals.error;
    }
    assert.equal(logged.length, 3);
    assert.match(logged[0], /^\[\d{4}\/\d{2}\/\d{2} - \d{2}:\d{2}:\d{2}Z\] warn: hello$/,
      'a Wisp warning carries the shared format');
    assert.match(logged[1], /^\[\d{4}\/\d{2}\/\d{2} - \d{2}:\d{2}:\d{2}Z\] warn: hello$/,
      'an HTTP warning carries the same format');
    assert.match(logged[2], /^\[\d{4}\/\d{2}\/\d{2} - \d{2}:\d{2}:\d{2}Z\] error: hello$/,
      'an error names its level in the line');
  });

  it('R-VAL-01: PORT, TRUSTED_PROXY and HOST are validated at their boundaries', () => {
    assert.equal(readConfig({}).port, 8080);
    assert.equal(readConfig({ PORT: '0' }).port, 0);
    assert.equal(readConfig({ PORT: '65535' }).port, 65535);
    for (const bad of ['-1', '65536', '1.5', 'abc', '', ' 80']) assert.throws(() => readConfig({ PORT: bad }), /PORT/, `PORT=${JSON.stringify(bad)}`);
    assert.equal(readConfig({ TRUSTED_PROXY: '10' }).trustedProxy, 10);
    assert.equal(readConfig({ TRUSTED_PROXY: '11' }).trustedProxy, 11,
      'no upper bound on the hop count (config.js integerIn)');
    assert.throws(() => readConfig({ TRUSTED_PROXY: '-1' }), /TRUSTED_PROXY/);
    assert.equal(readConfig({}).host, undefined, 'without HOST the server listens on every interface');
    assert.equal(readConfig({ HOST: '127.0.0.1' }).host, '127.0.0.1');
    assert.equal(readConfig({ HOST: '::1' }).host, '::1');
    for (const bad of ['', ' ', 'a b', '\t']) assert.throws(() => readConfig({ HOST: bad }), /HOST/, `HOST=${JSON.stringify(bad)}`);
    // Control characters are refused too: HOST is echoed in the
    // listen-failure log line, where an escape sequence would
    // forge or repaint log lines.
    for (const bad of ['\u001b[31mevil', 'a\u0001b', 'a\u007fb']) {
      assert.throws(() => readConfig({ HOST: bad }), /HOST/, `HOST=${JSON.stringify(bad)}`);
    }
  });
});
