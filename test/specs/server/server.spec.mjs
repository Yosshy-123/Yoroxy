/*
 * Server unit/integration tests that need no browser. Each test builds its
 * own server with createServer() on an ephemeral port, so nothing here
 * depends on (or disturbs) the shared app server of the suite.
 *
 * SRV-T1 Wisp SSRF guard   SRV-T2 listen/close   SRV-T3 readConfig
 * SRV-T4 404s   SRV-T5 dropped connections   SRV-T6 page registry
 * SEC-T6 /wisp/ admission: rate limit, connection cap, Origin
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import WebSocket from 'ws';
import { assertStable, pollUntil } from '../../support/stable.mjs';
import { WISP, wispAttempt, wispFetch, closeWs } from '../../support/wisp-client.mjs';
import { exchangeRaw, listenLoopback, rawGetText as rawGet } from '../../support/in-process-server.mjs';
import { createServer } from '../../../src/server/create-server.js';
import { ServerStream } from '../../../src/server/wisp/server/connection.js';
import { createWispGateway } from '../../../src/server/wisp-gateway.js';
import { routeRequest } from '../../../src/server/wisp/server/http.js';
import { readConfig } from '../../../src/server/config.js';
import { resolveLimits } from '../../../src/server/limits.js';
import { buildShellPages } from '../../../src/server/pages/page-registry.js';
import { createRateLimiter } from '../../../src/server/rate-limit.js';
import { clientIp, forwardedChainStatus, hasInvalidHost, isLocalUser, isSameSiteRequest, isSecureRequest, requestOrigin } from '../../../src/server/request-guard.js';
import { buildCsp } from '../../../src/server/pages/csp.js';
import { normalizeIp, parseCidr } from '../../../src/server/ip-address.js';
import { metricsSnapshot, resetMetrics } from '../../../src/server/metrics.js';

async function start({ trustedProxy, local = false, allowedOrigins = null, testOnly = {} } = {}) {
  // Rate limiting is off unless a test supplies its own limit.
  const app = createServer({ trustedProxy, local, allowedOrigins, testOnly: { disableRateLimit: !testOnly.rateLimit, ...testOnly } });
  const port = await listenLoopback(app.server);
  return { ...app, port, base: `http://127.0.0.1:${port}` };
}

/** A loopback HTTP server that answers every request with "hello". */
async function startTarget() {
  const server = http.createServer((_req, res) => res.end('hello'));
  // No host: dual-stack, so "localhost" reaches it whether DNS answers
  // 127.0.0.1 or ::1 first.
  await new Promise((resolve) => server.listen(0, resolve));
  return { port: server.address().port, close: () => new Promise((resolve) => server.close(resolve)) };
}

describe('server: createServer', () => {
  it('SRV-T1: the person on this machine may reach local addresses, anyone else is refused', async () => {
    const target = await startTarget();
    const app = await start();
    const { port } = app;
    try {
      for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`, `[::1]:${port}`]) {
        const res = await wispFetch(port, '127.0.0.1', target.port, { host });
        assert.match(res.body, /hello/, `Host ${host}: a loopback client using a loopback name reaches the target`);
      }
      // A hostname that resolves to loopback is just as reachable for them.
      const byName = await wispFetch(port, 'localhost', target.port);
      assert.match(byName.body, /hello/, 'localhost as the destination');
      const refusedCases = {
        'a reverse proxy added X-Forwarded-For': { headers: { 'X-Forwarded-For': '203.0.113.9' } },
        'a reverse proxy added Forwarded': { headers: { Forwarded: 'for=203.0.113.9' } },
        'a reverse proxy added X-Real-IP': { headers: { 'X-Real-IP': '203.0.113.9' } },
        'a reverse proxy added X-Forwarded-Host': { headers: { 'X-Forwarded-Host': 'proxy.example.com' } },
        'the Host is the public name, not a loopback one': { host: 'proxy.example.com' },
        'the Host only starts like a loopback one': { host: `localhost.example.com:${port}` },
      };
      for (const [why, options] of Object.entries(refusedCases)) {
        const res = await wispFetch(port, '127.0.0.1', target.port, options);
        assert.equal(res.closeReason, WISP.HOST_BLOCKED, why);
        assert.doesNotMatch(res.body, /hello/, why);
      }
      // Private destinations are refused the same way, without connecting.
      const priv = await wispFetch(port, '10.0.0.1', 80, { host: 'proxy.example.com' });
      assert.equal(priv.closeReason, WISP.HOST_BLOCKED, 'a private destination');
      const byNameRefused = await wispFetch(port, 'localhost', target.port, { host: 'proxy.example.com' });
      assert.equal(byNameRefused.closeReason, WISP.HOST_BLOCKED, 'a name resolving to loopback');
    } finally {
      await Promise.all([app.close(), target.close()]);
    }
  });

  it('SRV-T1b: behind a trusted reverse proxy nobody may reach local addresses', async () => {
    const target = await startTarget();
    const app = await start({ trustedProxy: 1 });
    try {
      const res = await wispFetch(app.port, '127.0.0.1', target.port, { headers: { 'X-Forwarded-For': '127.0.0.1' } });
      assert.equal(res.closeReason, WISP.HOST_BLOCKED);
      assert.doesNotMatch(res.body, /hello/);
      const direct = await wispFetch(app.port, '127.0.0.1', target.port);
      assert.equal(direct.closeReason, WISP.HOST_BLOCKED, 'even a request that looks local: TRUSTED_PROXY says a proxy is in front');
    } finally {
      await Promise.all([app.close(), target.close()]);
    }
  });

  it('SRV-T1d-switch: the test-only switch lets everyone reach local addresses; local mode only the local user', async () => {
    const target = await startTarget();
    const open = await start({ testOnly: { allowLocalTargets: true } });
    // ALLOWED_ORIGINS names the stranger's origin on purpose: in
    // local mode it must not admit anyone past the local gate.
    const local = await start({ local: true, allowedOrigins: ['http://proxy.example.com'] });
    try {
      const asStranger = { headers: { 'X-Forwarded-For': '203.0.113.9' }, host: 'proxy.example.com' };
      const res = await wispFetch(open.port, '127.0.0.1', target.port, asStranger);
      assert.match(res.body, /hello/, 'testOnly.allowLocalTargets lets everyone in');

      // Local mode: the local user reaches local addresses...
      const localRes = await wispFetch(local.port, '127.0.0.1', target.port);
      assert.match(localRes.body, /hello/, 'local mode, local user');
      // ...but a rebound name (loopback connection, foreign Host,
      // same-site Origin for that name) is refused the upgrade
      // outright, allowed origin or not, as is a request carrying
      // forwarding headers under a loopback Host.
      for (const [why, options] of Object.entries({
        'rebound Host with its own Origin': {
          host: 'proxy.example.com',
          headers: { Origin: 'http://proxy.example.com' },
        },
        'forwarding headers under a loopback Host': {
          headers: { 'X-Forwarded-For': '203.0.113.9' },
        },
        'stranger as before': asStranger,
      })) {
        const attempt = await wispAttempt(local.port, options);
        assert.equal(attempt.status, 403, `local mode upgrade: ${why}`);
        if (attempt.ws) await closeWs(attempt.ws);
      }
      // The plain-HTTP routes are gated the same way: the shell
      // and assets are not served to a rebound name either.
      const pageAs = (headers) => new Promise((resolve, reject) => {
        const req = http.get(
          { host: '127.0.0.1', port: local.port, path: '/container.html', headers },
          (res2) => { res2.resume(); res2.on('end', () => resolve(res2.statusCode)); },
        );
        req.on('error', reject);
      });
      assert.equal(await pageAs({ Host: `127.0.0.1:${local.port}` }), 200, 'local static, local user');
      assert.equal(await pageAs({ Host: 'proxy.example.com' }), 403, 'local static, rebound Host');
      assert.equal(
        await pageAs({ Host: `127.0.0.1:${local.port}`, 'X-Forwarded-For': '203.0.113.9' }),
        403,
        'local static, forwarding headers',
      );
    } finally {
      await Promise.all([open.close(), local.close(), target.close()]);
    }
  });

  it('SRV-T1e: isLocalUser needs a loopback connection, a loopback Host and no sign of a reverse proxy', () => {
    const req = (address, host, headers = {}) => ({ socket: { remoteAddress: address }, headers: { ...(host === undefined ? {} : { host }), ...headers } });
    for (const address of ['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1', '::FFFF:127.0.0.1']) {
      assert.equal(isLocalUser(req(address, 'localhost:8080')), true, address);
    }
    for (const address of ['192.168.1.5', '10.0.0.1', '8.8.8.8', '::ffff:10.0.0.1', '2001:db8::1', 'fe80::1', '', undefined]) {
      assert.equal(isLocalUser(req(address, 'localhost:8080')), false, `address ${address}`);
    }
    for (const host of ['localhost', 'localhost:8080', 'LocalHost:80', '127.0.0.1', '127.0.0.1:3000', '127.5.6.7:1', '[::1]', '[::1]:8080']) {
      assert.equal(isLocalUser(req('127.0.0.1', host)), true, `host ${host}`);
    }
    for (const host of [undefined, '', 'example.com', 'localhost.example.com', '127.0.0.1.example.com', 'xlocalhost', 'localhost:abc', 'localhost:8080@evil.com', 'evil.com#localhost', '192.168.1.5:8080', '[::2]:8080']) {
      assert.equal(isLocalUser(req('127.0.0.1', host)), false, `host ${host}`);
    }
    for (const header of ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'forwarded', 'x-real-ip', 'via']) {
      assert.equal(isLocalUser(req('127.0.0.1', 'localhost:8080', { [header]: 'x' })), false, header);
    }
    assert.equal(isLocalUser(req('127.0.0.1', 'localhost:8080'), 1), false, 'TRUSTED_PROXY=1');
    assert.equal(isLocalUser({ headers: { host: 'localhost' } }), false, 'no socket');
  });

  it('SRV-T1c: the proxy endpoint is the /wisp/ upgrade only; plain HTTP and /bare/ are 404', async () => {
    const app = await start();
    try {
      for (const p of ['/wisp/', '/wisp', '/bare/', '/bare/v3/']) {
        const res = await rawGet(app.port, p);
        assert.equal(res.status, 404, `plain HTTP ${p}`);
        assert.deepEqual(JSON.parse(res.body), { error: 'not found' }, p);
      }
      // An upgrade anywhere but /wisp/ is refused with an
      // explicit 404 (and counted as an upgrade refusal), not
      // opened and not silently dropped.
      for (const path of ['/bare/', '/bare/v3/', '/wisp', '/container.html']) {
        assert.equal((await wispAttempt(app.port, { path })).status, 404, `upgrade ${path} must not open`);
      }
      const ok = await wispAttempt(app.port);
      assert.equal(ok.status, 101, 'the /wisp/ upgrade opens');
      await closeWs(ok.ws);
    } finally {
      await app.close();
    }
  });

  it('SRV-T1d: error responses do not carry server-side stack traces or file paths', async () => {
    const app = await start();
    try {
      const bodies = [];
      for (const p of ['/wisp/', '/bare/', '/bare/v3/', '/nope', '/src/server/create-server.js']) {
        bodies.push((await rawGet(app.port, p)).body);
      }
      for (const body of bodies) {
        assert.doesNotMatch(body, /"stack"/);
        assert.doesNotMatch(body, /node_modules|\.js:\d+|\bat [A-Za-z.<]/, 'no stack frames');
        assert.ok(!body.includes(process.cwd()), 'no local path');
        assert.equal(JSON.parse(body).error, 'not found', 'a short error message only');
      }
      // A refused Wisp stream answers with the reason byte and nothing else:
      // no message, no stack, no path crosses the wire.
      const refused = await wispFetch(app.port, '127.0.0.1', 9, { host: 'proxy.example.com' });
      assert.equal(refused.closeReason, WISP.HOST_BLOCKED);
      assert.equal(refused.body, '');
    } finally {
      await app.close();
    }
  });

  it('SRV-T2: repeated listen/close leaves no listener or timer behind', async () => {
    const count = (type) => process.getActiveResourcesInfo().filter((t) => t === type).length;
    const before = { tcp: count('TCPServerWrap'), timeout: count('Timeout') };
    let port = 0;
    for (let i = 0; i < 8; i++) {
      const app = createServer({ testOnly: { rateLimit: { capacity: 5, refillPerSecond: 1 } } });
      await new Promise((resolve) => app.server.listen(port, '127.0.0.1', resolve));
      port = app.server.address().port; // the same port must be reusable each round
      assert.equal((await fetch(`http://127.0.0.1:${port}/container.html`)).status, 200);
      await app.close();
      assert.equal(app.server.listening, false);
    }
    // A resource the rounds created may still be draining when the
    // last close resolves; the counts must settle back, so poll for
    // that instead of sampling once.
    const settleDeadline = Date.now() + 5000;
    while (
      (count('TCPServerWrap') !== before.tcp || count('Timeout') > before.timeout) &&
      Date.now() < settleDeadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(count('TCPServerWrap'), before.tcp, 'no listening socket may remain');
    assert.ok(count('Timeout') <= before.timeout, 'no timer may remain');
  });

  it('SRV-T2b: close before listen completes cancels the listen; a closed server never serves', async () => {
    // listen() has been called but has not completed when close()
    // runs: the pending bind must not complete afterwards and
    // start serving static files from a closed server.
    const app = createServer({ testOnly: { disableRateLimit: true } });
    app.server.listen(0, '127.0.0.1');
    await app.close();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(app.server.listening, false, 'the pending listen was cancelled');
    assert.equal(app.server.address(), null);
    assert.throws(() => app.server.listen(0, '127.0.0.1'), /closed/, 'listen after close is refused');

    // Close without ever listening, then listen: same refusal.
    const never = createServer({ testOnly: { disableRateLimit: true } });
    await never.close();
    assert.throws(() => never.server.listen(0, '127.0.0.1'), /closed/);
  });

  it('SRV-T2b2: shutdown lets an unflushed download finish and closes Wisp with 1001', async (t) => {
    // A body far larger than the loopback buffers, so a client
    // that stops reading leaves most of it buffered on the
    // server socket (writableLength > 0) with the response
    // already finished: exactly the socket a plain idle sweep
    // would destroy mid-download.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-shutdown-'));
    // t.after, not the finally below: the tree is built and
    // the server started before that try, and a close() that
    // throws must not skip the removal of a 32 MiB body.
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'index.html'),
      '<!doctype html><html><head><title>t</title></head><body></body></html>');
    fs.mkdirSync(path.join(dir, 'assets/dist'), { recursive: true });
    const body = Buffer.alloc(32 * 1024 * 1024, 'x');
    fs.writeFileSync(path.join(dir, 'assets/dist/big.js'), body);
    const app = createServer({ publicDir: dir, testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const socket = net.connect(port, '127.0.0.1');
    socket.on('error', () => {});
    try {
      await new Promise((resolve) => socket.once('connect', resolve));
      // No data listener yet: the socket stays paused, the slow
      // client. Give the server time to fill its buffers.
      socket.write(`GET /assets/dist/big.js HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
      await new Promise((resolve) => setTimeout(resolve, 500));

      // A live Wisp connection on the same server: shutdown must
      // close it gracefully (1001), not destroy it.
      const attempt = await wispAttempt(port);
      assert.equal(attempt.status, 101);
      const wsClosed = new Promise((resolve) => attempt.ws.once('close', (code) => resolve(code)));

      // A refused upgrade on the same server (a foreign Origin),
      // sent just before shutdown and never read by this client.
      // Written in the connect callback with close() following
      // in the same turn, it reaches the server unparsed: the
      // first idle sweep ends its socket as if it were idle,
      // and only reading again after that FIN reveals the
      // upgrade, which the ending guard then refuses by
      // destroying the socket (counted a 503 upgrade refusal,
      // nothing written - the FIN is already sent). A sweep
      // that paused and ended it without reading again would
      // observe neither the upgrade nor the peer's FIN, and
      // close() would wait out the whole ending deadline
      // (15 s) for it - with nothing else holding the process
      // open, past the point where the event loop empties.
      // The elapsed bound below is what pins that shut: the
      // download is what close() waits for, and it finishes
      // in well under the bound once read.
      resetMetrics();
      const refused = net.connect(port, '127.0.0.1');
      refused.on('error', () => {});
      await new Promise((resolve) => refused.once('connect', () => {
        refused.write(
          `GET /wisp/ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://evil.example\r\n` +
          'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
        );
        resolve();
      }));
      const refusedClosed = new Promise((resolve) => refused.once('close', resolve));

      let closeResolved = false;
      const closeStartedAt = Date.now();
      const closing = app.close().then(() => { closeResolved = true; });
      // Several idle sweeps run while the download is unflushed;
      // none may cut it, and close() must still be waiting.
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(closeResolved, false, 'close waits for the unflushed download');
      assert.equal(await wsClosed, 1001, 'the Wisp connection is closed with 1001 going away');

      const received = await new Promise((resolve, reject) => {
        const chunks = [];
        const timer = setTimeout(() => reject(new Error('download never completed after shutdown began')), 15000);
        socket.on('data', (chunk) => chunks.push(chunk));
        socket.once('end', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
        socket.once('error', (err) => { clearTimeout(timer); reject(err); });
      });
      const split = received.indexOf('\r\n\r\n');
      const head = received.subarray(0, split).toString();
      assert.match(head, /^HTTP\/1\.1 200 /);
      const length = Number(/content-length: (\d+)/i.exec(head)[1]);
      assert.equal(length, body.length);
      assert.deepEqual(received.subarray(split + 4), body, 'every byte of the download arrives');
      await closing;
      assert.equal(closeResolved, true, 'close completes once the download has flushed');
      assert.ok(Date.now() - closeStartedAt < 5000,
        'close resolves in seconds, not at the 15 s ending deadline of the unparsed upgrade socket');
      assert.equal(metricsSnapshot().wisp_upgrade_rejected_503, 1,
        'the upgrade parsed after the shutdown FIN is refused by destroying its socket');
      assert.equal(metricsSnapshot().http_socket_refused_drain, undefined,
        'the upgrade socket was admitted before close, not dropped at connect');
      refused.resume();
      let refusedTimer = null;
      await Promise.race([
        refusedClosed,
        new Promise((resolve, reject) => {
          refusedTimer = setTimeout(
            () => reject(new Error('the refused upgrade socket outlived shutdown')), 5000);
        }),
      ]).finally(() => clearTimeout(refusedTimer));
      refused.destroy();
    } finally {
      socket.destroy();
      await app.close();
    }
  });

  it('SRV-T2b2b: shutdown ends a kernel-flushed download with FIN instead of destroying it unread', async (t) => {
    // A body small enough to flush whole into the kernel
    // buffers while the client is not reading: the response
    // has finished and nothing is buffered on the server
    // socket (writableLength 0), so the socket reads idle -
    // but the reader has not read the bytes yet, and a
    // destroy at shutdown can reset the connection over
    // them. The sweep ends the socket (FIN behind the unread
    // bytes); with nothing unread inbound, close() does not
    // wait for this peer - the kernel still delivers every
    // byte ahead of the FIN - so a peer that never closes
    // its side cannot hold shutdown either.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-shutdown-flushed-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'index.html'),
      '<!doctype html><html><head><title>t</title></head><body></body></html>');
    fs.mkdirSync(path.join(dir, 'assets/dist'), { recursive: true });
    const body = Buffer.alloc(512 * 1024, 'x');
    fs.writeFileSync(path.join(dir, 'assets/dist/big.js'), body);

    const slowDownload = async (app) => {
      const port = await listenLoopback(app.server);
      // The flushed state this test stands on, observed rather
      // than slept towards: the response has finished and the
      // server socket holds nothing unflushed
      // (writableLength 0), while this reader sits paused on
      // its first chunk. A fixed sleep only presumed the
      // kernel had taken the whole body by then.
      let serverSocket = null;
      let responseFinished = false;
      app.server.once('connection', (socket) => { serverSocket = socket; });
      app.server.once('request', (_req, res) => {
        res.once('finish', () => { responseFinished = true; });
      });
      const socket = net.connect(port, '127.0.0.1');
      socket.on('error', () => {});
      const chunks = [];
      let paused = false;
      socket.on('data', (chunk) => {
        chunks.push(chunk);
        if (!paused) { paused = true; socket.pause(); }
      });
      await new Promise((resolve) => socket.once('connect', resolve));
      socket.write(`GET /assets/dist/big.js HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
      await pollUntil(
        () => ({
          finished: responseFinished,
          writableLength: serverSocket?.writableLength ?? null,
          paused,
        }),
        (v) => v.finished && v.writableLength === 0 && v.paused,
        { timeoutMs: 10000, message: 'the response finishes and flushes into the kernel while the reader sits paused' },
      );
      return { socket, chunks };
    };

    const app = createServer({
      publicDir: dir,
      testOnly: { disableRateLimit: true, headerDeadlineMs: 5000 },
    });
    const { socket, chunks } = await slowDownload(app);
    try {
      let closeResolved = false;
      const closing = app.close().then(() => { closeResolved = true; });
      // Completion itself, raced against a deadline, not a
      // fixed sleep after which resolution is presumed.
      let closeTimer = null;
      await Promise.race([
        closing,
        new Promise((resolve, reject) => {
          closeTimer = setTimeout(
            () => reject(new Error(
              'close waited for an idle peer holding its side open')), 10000);
        }),
      ]).finally(() => clearTimeout(closeTimer));
      assert.equal(closeResolved, true,
        'close does not wait for an idle peer holding its side open');
      const received = await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('the flushed download never completed after shutdown began')),
          10000,
        );
        socket.once('end', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
        socket.once('error', (err) => { clearTimeout(timer); reject(err); });
        socket.resume();
      });
      const split = received.indexOf('\r\n\r\n');
      assert.match(received.subarray(0, split).toString(), /^HTTP\/1\.1 200 /);
      assert.deepEqual(received.subarray(split + 4), body,
        'every byte arrives, then FIN');
      await closing;
      assert.equal(closeResolved, true, 'close completed without the reader closing');
    } finally {
      socket.destroy();
      await app.close();
    }

    // A reader that never resumes does not hold close()
    // either: shutdown completes while it still holds the
    // socket.
    const stuck = createServer({
      publicDir: dir,
      testOnly: { disableRateLimit: true, headerDeadlineMs: 400 },
    });
    const stuckDownload = await slowDownload(stuck);
    try {
      await Promise.race([
        stuck.close(),
        new Promise((resolve, reject) => setTimeout(
          () => reject(new Error('close held past the ending deadline')), 10000)),
      ]);
    } finally {
      stuckDownload.socket.destroy();
      await stuck.close();
    }
  });

  it('SRV-T2b2c: work parsed after a shutdown FIN is refused by kind, and a discarded plain request keeps its download', async (t) => {
    // Every socket below is admitted and idle when close()
    // begins, with its next request written in the same turn
    // close() is called, so the first idle sweep ends each
    // socket as idle before any of that work is parsed. The
    // sweep reads again once each FIN has flushed, and what
    // that reading reveals is refused by kind: an upgrade, a
    // CONNECT and a malformed request are destroyed with
    // nothing written (the FIN is already sent), while plain
    // requests - an ordinary one with a body and one
    // pipelined behind it on the download socket, and an
    // Expect one - are read and discarded unanswered, so
    // the download already flushed into the kernel on that
    // socket is not reset away over their unread bytes. The
    // Wisp client's socket is paused so the gateway's
    // graceful close cannot finish first and let the drain
    // judgement destroy these idle endings before the
    // reading reveals the work; its grace period bounds
    // that wait.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-shutdown-ending-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'index.html'),
      '<!doctype html><html><head><title>t</title></head><body></body></html>');
    fs.mkdirSync(path.join(dir, 'assets/dist'), { recursive: true });
    const body = Buffer.alloc(512 * 1024, 'x');
    fs.writeFileSync(path.join(dir, 'assets/dist/big.js'), body);
    const app = createServer({
      publicDir: dir,
      testOnly: { disableRateLimit: true, headerDeadlineMs: 10000 },
    });
    const port = await listenLoopback(app.server);
    const host = `127.0.0.1:${port}`;
    const download = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true });
    download.on('error', () => {});
    const downloadChunks = [];
    let downloadPaused = false;
    download.on('data', (chunk) => {
      downloadChunks.push(chunk);
      if (!downloadPaused) { downloadPaused = true; download.pause(); }
    });
    const extras = [];
    const extra = (options = {}) => {
      const socket = net.connect({ port, host: '127.0.0.1', ...options });
      socket.on('error', () => {});
      extras.push(socket);
      return socket;
    };
    // The malformed request below logs its parse error
    // (error-handlers.js); that log is not this test's subject.
    const originalWarn = console.warn;
    console.warn = () => {};
    let attempt = null;
    try {
      await new Promise((resolve) => download.once('connect', resolve));
      download.write(`GET /assets/dist/big.js HTTP/1.1\r\nHost: ${host}\r\n\r\n`);
      // Time for the response to finish and flush into the
      // kernel while this reader sits paused, as in SRV-T2b2b.
      await new Promise((resolve) => setTimeout(resolve, 500));

      attempt = await wispAttempt(port);
      assert.equal(attempt.status, 101);
      attempt.ws._socket.pause();

      const upgrade = extra();
      const connect = extra();
      const expect = extra({ allowHalfOpen: true });
      const malformed = extra();
      const expectChunks = [];
      expect.on('data', (chunk) => expectChunks.push(chunk));
      const expectEnded = new Promise((resolve) => expect.once('end', resolve));
      // Every extra socket admitted server-side (the Wisp
      // socket is gateway-tracked and counts in neither
      // plain-HTTP gauge), so the sweep below judges them
      // all as idle sockets, not as drain-time connects.
      await pollUntil(
        () => app.gauges().http_sockets_current,
        (v) => v === 5,
        { timeoutMs: 10000, message: 'every socket is admitted before close' },
      );

      resetMetrics();
      download.write(
        `POST /two HTTP/1.1\r\nHost: ${host}\r\nContent-Length: 5\r\n\r\nhello` +
        `GET /three HTTP/1.1\r\nHost: ${host}\r\n\r\n`,
      );
      upgrade.write(
        `GET /wisp/ HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\n` +
        'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
      );
      connect.write(`CONNECT example.com:443 HTTP/1.1\r\nHost: ${host}\r\n\r\n`);
      expect.write(
        `POST /two HTTP/1.1\r\nHost: ${host}\r\nExpect: 100-continue\r\n` +
        'Content-Length: 5\r\n\r\nhello',
      );
      malformed.write('GARBAGE\r\n\r\n');
      const closeStartedAt = Date.now();
      const closing = app.close();

      // Each kind counted as its refusal: the three plain
      // requests and the CONNECT as drain refusals with no
      // answer (the CONNECT under its own counter as well),
      // the upgrade as a 503 refusal, the malformed request
      // as a client error.
      await pollUntil(
        () => metricsSnapshot(),
        (v) => v.http_drain_refused === 4 &&
          v.wisp_upgrade_rejected_503 === 1 &&
          v.http_connect_refused === 1 &&
          v.http_client_error === 1,
        { timeoutMs: 10000, message: 'every kind of work after the FIN is refused and counted' },
      );

      // The download arrives whole, then FIN, with no second
      // response behind it for either discarded request.
      const received = await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('the download never completed after shutdown began')),
          10000,
        );
        download.once('end', () => { clearTimeout(timer); resolve(Buffer.concat(downloadChunks)); });
        download.once('error', (err) => { clearTimeout(timer); reject(err); });
        download.resume();
      });
      const split = received.indexOf('\r\n\r\n');
      assert.match(received.subarray(0, split).toString(), /^HTTP\/1\.1 200 /);
      assert.deepEqual(received.subarray(split + 4), body,
        'every byte of the download arrives, and nothing answers the discarded requests');
      download.end();

      // The Expect request is discarded the same way: FIN
      // with no 100 and no final response.
      let expectTimer = null;
      await Promise.race([
        expectEnded,
        new Promise((resolve, reject) => {
          expectTimer = setTimeout(
            () => reject(new Error('the Expect socket never saw FIN')), 10000);
        }),
      ]).finally(() => clearTimeout(expectTimer));
      assert.equal(Buffer.concat(expectChunks).length, 0,
        'nothing is written for the discarded Expect request');
      expect.end();

      for (const socket of [upgrade, connect, malformed]) socket.resume();
      attempt.ws._socket.resume();
      let closingTimer = null;
      await Promise.race([
        closing,
        new Promise((resolve, reject) => {
          closingTimer = setTimeout(
            () => reject(new Error('close held past the ending guards')), 10000);
        }),
      ]).finally(() => clearTimeout(closingTimer));
      assert.ok(Date.now() - closeStartedAt < 5000,
        'close resolves in seconds once the peers close, not at the ending deadline');
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.http_response_2xx, undefined,
        'a discarded plain request finishes no response');
      assert.equal(snapshot.http_response_5xx, undefined,
        'and is answered no 503 either: the FIN was already sent');
      assert.equal(snapshot.http_socket_refused_drain, undefined,
        'no socket was dropped at connect');
    } finally {
      console.warn = originalWarn;
      download.destroy();
      for (const socket of extras) socket.destroy();
      if (attempt?.ws) attempt.ws.terminate();
      await app.close();
    }
  });

  it('SRV-T2b2d: shutdown does not wait for a peer that never sent a request and never closes', async () => {
    // The unsent counterpart of SRV-T2b2b's idle keep-alive
    // socket: this connection presented no request at all
    // (a browser preconnect, a pooled proxy backend socket),
    // so nothing is in flight and nothing is unread, and
    // README's shutdown paragraph promises the drain does
    // not wait for such a peer after the server's FIN. The
    // ending deadline is set far past the bound below, so a
    // close() that waited for the peer - or for that
    // deadline to destroy the socket - fails here instead
    // of passing slowly; in the real process that wait is
    // the lifecycle's 5-second forced exit, exit 1, over a
    // socket that owed nothing.
    const app = createServer({
      testOnly: { disableRateLimit: true, headerDeadlineMs: 10000 },
    });
    const port = await listenLoopback(app.server);
    const socket = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true });
    socket.on('error', () => {});
    try {
      await new Promise((resolve) => socket.once('connect', resolve));
      // Admitted server-side before close, so the sweep
      // judges it as an idle socket, not a drain-time connect.
      await pollUntil(
        () => app.gauges().http_sockets_current,
        (v) => v === 1,
        { timeoutMs: 10000, message: 'the unsent socket is admitted before close' },
      );
      const finSeen = new Promise((resolve) => socket.once('end', resolve));
      socket.resume();
      const closeStartedAt = Date.now();
      let closingTimer = null;
      await Promise.race([
        app.close(),
        new Promise((resolve, reject) => {
          closingTimer = setTimeout(
            () => reject(new Error('close held by an unsent idle socket')), 5000);
        }),
      ]).finally(() => clearTimeout(closingTimer));
      assert.ok(Date.now() - closeStartedAt < 5000,
        'close resolves without the peer closing, not at the ending deadline');
      // The peer was sent FIN, not left hanging, and its
      // socket budget count is released with the close.
      let finTimer = null;
      await Promise.race([
        finSeen,
        new Promise((resolve, reject) => {
          finTimer = setTimeout(
            () => reject(new Error('the unsent socket never saw FIN')), 5000);
        }),
      ]).finally(() => clearTimeout(finTimer));
      await pollUntil(
        () => app.gauges().http_sockets_current,
        (v) => v === 0,
        { timeoutMs: 5000, message: 'the unsent socket count is released' },
      );
    } finally {
      socket.destroy();
      await app.close();
    }
  });

  it('SRV-T2b2e: one Wisp closer throwing at shutdown stops neither the rest nor the HTTP close', async () => {
    // The graceful closer is the connection's shutdown, which
    // sends the 1001 through the ws library; staged here as a
    // throw from that send, once. Before the per-socket catch,
    // the throw aborted the gateway's close sweep - the other
    // connection never got its 1001 - rejected the gateway
    // close, and left the HTTP server listening with an
    // unhandled rejection beside it.
    const app = await start();
    const attempts = [];
    const originalClose = WebSocket.prototype.close;
    try {
      for (let i = 0; i < 2; i++) {
        const attempt = await wispAttempt(app.port);
        assert.equal(attempt.status, 101);
        attempts.push(attempt.ws);
      }
      const codes = attempts.map((ws) => new Promise((resolve) => ws.once('close', resolve)));
      let thrown = false;
      WebSocket.prototype.close = function (code, reason) {
        if (code === 1001 && !thrown) {
          thrown = true;
          throw new Error('injected closer failure');
        }
        return originalClose.call(this, code, reason);
      };
      const closeStartedAt = Date.now();
      await app.close();
      assert.equal(thrown, true, 'the staged closer failure happened');
      assert.equal(app.server.listening, false, 'the HTTP server closed despite the closer failure');
      assert.ok(Date.now() - closeStartedAt < 5000,
        'close resolves at the gateway grace, not at a deadline past it');
      const settled = await Promise.all(codes);
      assert.ok(settled.includes(1001),
        `the other connection still got its graceful 1001 (got ${settled})`);
    } finally {
      WebSocket.prototype.close = originalClose;
      for (const ws of attempts) ws.terminate();
      await app.close();
    }
  });

  it('SRV-T2b3: a half-closed client still gets its first compressed response; an idle half-close ends at once', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-halfclose-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'index.html'),
      '<!doctype html><html><head><title>t</title></head><body></body></html>');
    fs.mkdirSync(path.join(dir, 'assets/dist'), { recursive: true });
    const body = Buffer.from('var x = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";\n'.repeat(4000));
    fs.writeFileSync(path.join(dir, 'assets/dist/big.js'), body);
    const app = createServer({ publicDir: dir, testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const exchange = (request, halfCloseAtOnce) => new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write(request);
        if (halfCloseAtOnce) socket.end(); // FIN right behind the headers
      });
      const chunks = [];
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('the server never ended its side'));
      }, 10000);
      socket.on('data', (chunk) => {
        chunks.push(chunk);
        if (halfCloseAtOnce) return;
        // Idle case: once the whole response is in, half-close
        // and wait for the server's FIN instead of the
        // keep-alive timeout.
        const received = Buffer.concat(chunks);
        const split = received.indexOf('\r\n\r\n');
        if (split === -1) return;
        const length = Number(/content-length: (\d+)/i.exec(received.subarray(0, split).toString())[1]);
        if (received.length - (split + 4) >= length) socket.end();
      });
      socket.once('end', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
      socket.once('error', (err) => { clearTimeout(timer); reject(err); });
    });
    try {
      // The first brotli variant is still building when the FIN
      // arrives; the response must still be written, in full.
      const compressed = await exchange(
        `GET /assets/dist/big.js HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAccept-Encoding: br\r\n\r\n`,
        true,
      );
      const split = compressed.indexOf('\r\n\r\n');
      const head = compressed.subarray(0, split).toString();
      assert.match(head, /^HTTP\/1\.1 200 /);
      assert.match(head, /content-encoding: br/i);
      const length = Number(/content-length: (\d+)/i.exec(head)[1]);
      assert.equal(compressed.length - (split + 4), length, 'the whole compressed body arrives');
      assert.deepEqual(zlib.brotliDecompressSync(compressed.subarray(split + 4)), body);

      const idle = await exchange(
        `GET /assets/dist/big.js HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`,
        false,
      );
      assert.match(idle.subarray(0, idle.indexOf('\r\n\r\n')).toString(), /^HTTP\/1\.1 200 /);
    } finally {
      await app.close();
    }
  });

  it('SRV-T2c: the incomplete-request deadline covers pipelined partial headers and unfinished bodies, not idle keep-alive', async () => {
    const app = await start({ testOnly: { headerDeadlineMs: 400 } });
    const host = `127.0.0.1:${app.port}`;
    // One raw socket per case, all at once. Each case is a live
    // state the assertions below wait on by condition (the
    // sockets that must close, the answers that must arrive)
    // and then hold stable (the sockets that must not close),
    // never a snapshot taken after a fixed sleep: under load a
    // sleep can end before the deadline fires or after an
    // answer the snapshot then misreads as final.
    const runCase = (payload) => {
      const socket = net.connect(app.port, '127.0.0.1', () => socket.write(payload));
      const state = { socket, data: '', closed: false };
      socket.on('data', (d) => { state.data += d.toString(); });
      socket.on('close', () => { state.closed = true; });
      socket.on('error', () => {});
      return state;
    };
    const statuses = (c) =>
      [...c.data.matchAll(/HTTP\/1\.1 (\d+)/g)].map((m) => m[1]).join(',');
    try {
      const [pipelined, body, idle, complete, chunked, leading, leadingPipelined] = [
        // A partial second header pipelined in the same chunk as
        // the first request: no later data event arms anything.
        runCase(`GET /container.html HTTP/1.1\r\nHost: ${host}\r\n\r\nGET /container.html HTTP/1.1\r\nHost: x\r\n`),
        // Headers complete and answered (405), body unfinished.
        runCase(`POST /container.html HTTP/1.1\r\nHost: ${host}\r\nContent-Length: 10\r\n\r\nabc`),
        // A complete request, then idle keep-alive: no deadline.
        runCase(`GET /container.html HTTP/1.1\r\nHost: ${host}\r\n\r\n`),
        // Two complete pipelined requests: both are answered and
        // the socket stays open.
        runCase(`GET /container.html HTTP/1.1\r\nHost: ${host}\r\n\r\nGET /nope HTTP/1.1\r\nHost: ${host}\r\n\r\n`),
        // A chunked body whose final chunk also carries a
        // complete pipelined request: the body answer says
        // Connection: close (no route reads a body), so the
        // pipelined request behind the unread body is not
        // answered and the socket closes with the one answer;
        // the client retries it on a new connection, as it was
        // told to (create-server.js).
        runCase(
          `POST /container.html HTTP/1.1\r\nHost: ${host}\r\nTransfer-Encoding: chunked\r\n\r\n` +
          `3\r\nabc\r\n0\r\n\r\nGET /nope HTTP/1.1\r\nHost: ${host}\r\n\r\n`,
        ),
        // Empty lines before the request line, which Node's
        // parser ignores: accounted as a header block of
        // their own, the real block would stand as a further
        // request Node never emits and the idle socket would
        // close at the deadline below.
        runCase(`\r\n\r\n\nGET /container.html HTTP/1.1\r\nHost: ${host}\r\n\r\n`),
        // The same ahead of a pipelined second request.
        runCase(
          `GET /container.html HTTP/1.1\r\nHost: ${host}\r\n\r\n` +
          `\n\r\nGET /nope HTTP/1.1\r\nHost: ${host}\r\n\r\n`,
        ),
      ];
      await pollUntil(
        () => ({
          pipelined: [statuses(pipelined), pipelined.closed],
          body: [statuses(body), body.closed],
          idle: statuses(idle),
          complete: statuses(complete),
          chunked: [statuses(chunked), chunked.closed],
          leading: statuses(leading),
          leadingPipelined: statuses(leadingPipelined),
        }),
        (v) => v.pipelined[0] === '200' && v.pipelined[1] &&
          v.body[0] === '405' && v.body[1] &&
          v.idle === '200' && v.complete === '200,404' &&
          v.chunked[0] === '405' && v.chunked[1] &&
          v.leading === '200' && v.leadingPipelined === '200,404',
        { timeoutMs: 10000, message: 'every case is answered and the incomplete ones close at the deadline' },
      );
      // The deadline has demonstrably fired (the three sockets
      // above closed at it); the two complete cases must stay
      // open through another full deadline window, read
      // throughout rather than once at its end.
      await assertStable(
        () => [idle.closed, complete.closed, leading.closed,
          leadingPipelined.closed], {
          windowMs: 500,
          expected: [false, false, false, false],
          message: 'idle keep-alive, complete pipelining and ignored leading empty lines are not closed at the deadline',
        });
      // Two chunked requests pipelined in one chunk: the first
      // answer already says Connection: close, so the socket
      // closes with it and no later request is answered on it -
      // the close is the promise, kept at once rather than at
      // the deadline.
      const afterChunked = runCase(
        `POST /container.html HTTP/1.1\r\nHost: ${host}\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n` +
        `POST /container.html HTTP/1.1\r\nHost: ${host}\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n`,
      );
      await pollUntil(
        () => [statuses(afterChunked), afterChunked.closed],
        (v) => v[0] === '405' && v[1],
        { timeoutMs: 10000, message: 'the chunked pair closes with the first answer' },
      );
      assert.match(afterChunked.data, /\r\nConnection: close\r\n/i,
        'the body answer says the connection closes');
      afterChunked.socket.destroy();
      // The idle socket still serves after the deadline window.
      const idleBefore = idle.data.length;
      idle.socket.write(`GET /nope HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
      await pollUntil(
        () => idle.data.slice(idleBefore),
        (v) => /HTTP\/1\.1 404/.test(v),
        { timeoutMs: 10000, message: 'the idle socket serves a later request' },
      );
      // A small pipelined remainder behind a large accounted
      // header: consuming the header leaves a tail far smaller
      // than its chunk's backing buffer, which the accounting
      // copies into its own buffer rather than pinning the
      // backing (create-server.js consumeBuffered). The copy
      // must keep the remainder byte-exact: completing it
      // answers the second request.
      const padded = runCase(
        `GET /container.html HTTP/1.1\r\nHost: ${host}\r\nX-Pad: ${'a'.repeat(8000)}\r\n\r\n` +
        `GET /nope HTTP/1.1\r\nHost: ${host}\r\n`,
      );
      await pollUntil(
        () => statuses(padded),
        (v) => v === '200',
        { timeoutMs: 10000, message: 'the padded header is answered' },
      );
      padded.socket.write('\r\n');
      await pollUntil(
        () => statuses(padded),
        (v) => v === '200,404',
        { timeoutMs: 10000, message: 'the copied remainder completes as the second request' },
      );
      padded.socket.destroy();
      for (const c of [pipelined, body, idle, complete, chunked, leading, leadingPipelined]) c.socket.destroy();

      // A header just under the 16 KiB cap whose final bytes
      // arrive a byte at a time: the accounting retains the
      // chunks as they arrive and resumes its blank-line search
      // in the last bytes seen (create-server.js), so the drip
      // is answered, the blank line split across the final
      // bytes is found, and nothing is left accounted against
      // the socket - it stays open past the deadline window and
      // serves a second request, like the idle keep-alive
      // above. Only the tail drips: the bulk goes in one write,
      // so the case costs a handful of turns instead of one per
      // byte of padding, and the byte-wise tail is exactly the
      // part whose chunk boundaries the search must survive.
      // Each tail byte waits a turn so it arrives as its own
      // chunk as far as the loopback allows; the deadline is
      // long enough for the drip itself and short enough to
      // wait out after it.
      const dripApp = await start({ testOnly: { headerDeadlineMs: 2500 } });
      try {
        const socket = net.connect(dripApp.port, '127.0.0.1');
        const state = { data: '', closed: false };
        socket.on('data', (d) => { state.data += d.toString(); });
        socket.on('close', () => { state.closed = true; });
        socket.on('error', () => {});
        await new Promise((resolve) => socket.once('connect', resolve));
        socket.setNoDelay(true);
        const request =
          `GET /nope HTTP/1.1\r\nHost: 127.0.0.1:${dripApp.port}\r\n` +
          `X-Pad: ${'a'.repeat(16300)}\r\n\r\n`;
        socket.write(request.slice(0, -32));
        for (const byte of request.slice(-32)) {
          socket.write(byte);
          await new Promise((turn) => setImmediate(turn));
        }
        await pollUntil(
          () => state.data,
          (v) => /HTTP\/1\.1 404/.test(v) && v.includes('\r\n\r\n'),
          { timeoutMs: 10000, message: 'the byte-at-a-time tail of the 16 KiB header is answered' },
        );
        // Past the 2500 ms deadline, read throughout: accounted
        // bytes left behind would arm it and close the socket
        // inside this window.
        await assertStable(() => state.closed, {
          windowMs: 2700,
          expected: false,
          message: 'no accounted bytes are left to arm the deadline after the drip',
        });
        state.data = '';
        socket.write(`GET /nope HTTP/1.1\r\nHost: 127.0.0.1:${dripApp.port}\r\nConnection: close\r\n\r\n`);
        await pollUntil(
          () => state.data,
          (v) => /HTTP\/1\.1 404/.test(v) && v.includes('\r\n\r\n'),
          { timeoutMs: 10000, message: 'the drip socket serves a later request' },
        );
        socket.destroy();
      } finally {
        await dripApp.close();
      }

      // Leading empty lines split across chunks, a lone
      // trailing "\r" included: each piece is accounted as
      // it completes, the request behind them is answered,
      // and the socket then stands idle past the deadline
      // and serves a further request, with no header
      // deadline counted for it.
      resetMetrics();
      const split = runCase('');
      for (const piece of ['\r', '\n\r', '\n\n']) {
        split.socket.write(piece);
        await new Promise((turn) => setImmediate(turn));
      }
      split.socket.write(
        `GET /container.html HTTP/1.1\r\nHost: ${host}\r\n\r\n`);
      await pollUntil(
        () => statuses(split),
        (v) => v === '200',
        { timeoutMs: 10000, message: 'the request behind split leading empty lines is answered' },
      );
      await assertStable(() => split.closed, {
        windowMs: 500,
        expected: false,
        message: 'split leading empty lines leave nothing to arm the deadline',
      });
      assert.equal(metricsSnapshot().http_header_deadline, undefined,
        'ignored leading empty lines count no header deadline');
      split.socket.write(
        `GET /nope HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
      await pollUntil(
        () => statuses(split),
        (v) => v === '200,404',
        { timeoutMs: 10000, message: 'the split socket serves a later request' },
      );
      split.socket.destroy();
      resetMetrics();

      // Shutdown over a socket whose only accounted bytes
      // were ignored leading empty lines: it is idle, so
      // the sweep ends it at once instead of close()
      // waiting out the ending deadline (set far past the
      // bound below, as in SRV-T2b2d).
      const shutdownApp = await start(
        { testOnly: { headerDeadlineMs: 10000 } });
      try {
        const socket = net.connect(
          { port: shutdownApp.port, host: '127.0.0.1', allowHalfOpen: true });
        socket.on('error', () => {});
        let data = '';
        socket.on('data', (d) => { data += d.toString(); });
        await new Promise((resolve) => socket.once('connect', resolve));
        socket.write(
          `\r\n\r\nGET /container.html HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${shutdownApp.port}\r\n\r\n`);
        await pollUntil(
          () => data,
          (v) => /HTTP\/1\.1 200/.test(v) && v.includes('\r\n\r\n'),
          { timeoutMs: 10000, message: 'the shutdown case is answered first' },
        );
        const closeStartedAt = Date.now();
        let closingTimer = null;
        await Promise.race([
          shutdownApp.close(),
          new Promise((resolve, reject) => {
            closingTimer = setTimeout(
              () => reject(new Error(
                'close held by ignored leading empty lines')), 5000);
          }),
        ]).finally(() => clearTimeout(closingTimer));
        assert.ok(Date.now() - closeStartedAt < 5000,
          'close does not wait out the deadline over an idle socket');
        socket.destroy();
      } finally {
        await shutdownApp.close();
      }
    } finally {
      await app.close();
    }
  });
});

describe('server: Wisp stream drain ending', () => {
  it('SEC-T6i2b: an upstream error during the EOF drain replaces Voluntary with NetworkError', async () => {
    // The race behind SEC-T6i2: the destination half-closes
    // cleanly while client DATA is still queued for it, so
    // the voluntary close is pending behind the drain, and
    // then resets while that tail is still being written.
    // The announcement must be NetworkError, not the
    // Voluntary the clean EOF earned: the error is visible
    // on the attempt when the drain finishes
    // (finish_drain_if_done re-judging it). A
    // stream the client itself closed in the same window
    // still gets no announcement at all. The gated send
    // makes the ordering exact, as in BP-T5.
    const NETWORK_ERROR = 0x03; // close_reasons.NetworkError (packet.js)
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const runDrain = async ({ clientCloses = false } = {}) => {
      const events = [];
      const conn = {
        adjust_queued_bytes: () => {},
        charge_discarded_bytes: () => {},
        count_discarded_bytes: () => {},
        over_byte_budget: () => false,
        stream_budget: null,
        last_activity: 0,
        ws: { drop_unwanted_waiters: () => {} },
        close_stream: async (stream, reason, sendPacket) => {
          events.push(`close:${reason}:${sendPacket}`);
        },
      };
      let releaseSend = null;
      const socket = {
        current_attempt: { errored: false },
        recv: async () => null, // upstream EOF at once
        send: (data) => new Promise((resolve) => {
          releaseSend = () => { events.push(`sent:${data[0]}`); resolve(true); };
        }),
        end: () => { events.push('fin'); },
        close: () => { events.push('destroy'); },
      };
      const stream = new ServerStream(conn, 1, 'example.com', socket);
      stream.opened = true;
      for (const byte of [0x61, 0x62, 0x63]) stream.put_data(Buffer.alloc(1024, byte));
      const wsTask = stream.ws_to_tcp();
      const tcpTask = stream.tcp_to_ws();
      await sleep(20);
      assert.deepEqual(events, [], 'nothing is announced while DATA is still queued');
      if (clientCloses) stream.client_close();
      socket.current_attempt.errored = true;
      for (let i = 0; i < 3; i++) {
        releaseSend();
        await sleep(20);
      }
      await Promise.all([wsTask, tcpTask]);
      return events;
    };
    assert.deepEqual(
      await runDrain(),
      ['sent:97', 'sent:98', 'sent:99', 'fin', `close:${NETWORK_ERROR}:true`],
      'queued DATA drains, then FIN, then NetworkError',
    );
    assert.deepEqual(
      await runDrain({ clientCloses: true }),
      ['sent:97', 'sent:98', 'sent:99', 'fin', 'close:null:false'],
      'a client-closed stream gets no announcement, error or not',
    );
  });

  it('SEC-T6i2d: a WebSocket send failure ends the stream as NetworkError, not a clean EOF', async () => {
    // The upstream delivers a chunk and the frame cannot be
    // handed to the client at all - the WebSocket is gone or
    // closing, neither this stream's close nor the client's.
    // That must not fall through to the clean-EOF judgement:
    // no Voluntary pending behind a drain, and the DATA still
    // queued for the destination is discarded with the stream
    // instead of draining to it for a client that is no
    // longer there.
    const NETWORK_ERROR = 0x03; // close_reasons.NetworkError (packet.js)
    const events = [];
    const conn = {
      adjust_queued_bytes: () => {},
      charge_discarded_bytes: () => {},
      count_discarded_bytes: () => {},
      over_byte_budget: () => false,
      stream_budget: null,
      last_activity: 0,
      ws: {
        drop_unwanted_waiters: () => {},
        send: async () => false,
      },
      close_stream: async (stream, reason, sendPacket) => {
        events.push(`close:${reason}:${sendPacket}`);
        stream.close_buffers();
      },
    };
    let recvCalls = 0;
    const socket = {
      current_attempt: { errored: false },
      recv: async () => {
        recvCalls += 1;
        return recvCalls === 1 ? Buffer.from('upstream bytes') : null;
      },
      send: async (data) => { events.push(`sent:${data[0]}`); return true; },
      end: () => { events.push('fin'); },
      close: () => { events.push('destroy'); },
    };
    const stream = new ServerStream(conn, 1, 'example.com', socket);
    stream.opened = true;
    stream.put_data(Buffer.alloc(1024, 0x61));
    await stream.tcp_to_ws();
    assert.deepEqual(events, [`close:${NETWORK_ERROR}:true`, 'destroy'],
      'NetworkError at once, queued DATA discarded, no drain and no FIN');
    assert.equal(stream.pending_close_reason, null, 'no Voluntary was left pending');
    assert.equal(stream.draining, false, 'the stream did not enter the EOF drain');
  });

  it('SEC-T6i2c: a stream task internal error announces NetworkError', async () => {
    // The tcp_to_ws task throws instead of ending: the stream
    // must not simply vanish - the client is told NetworkError,
    // once, as for an upstream reset.
    const events = [];
    const conn = {
      conn_id: 'test',
      adjust_queued_bytes: () => {},
      charge_discarded_bytes: () => {},
      count_discarded_bytes: () => {},
      over_byte_budget: () => false,
      stream_budget: null,
      last_activity: 0,
      ws: { drop_unwanted_waiters: () => {} },
      close_stream: async (stream, reason, sendPacket) => {
        events.push(`close:${reason}:${sendPacket}`);
        stream.close_buffers();
      },
    };
    const socket = {
      current_attempt: { errored: false },
      connect: async () => {},
      recv: async () => { throw new Error('task blew up'); },
      send: async () => true,
      end: () => {},
      close: () => {},
    };
    const stream = new ServerStream(conn, 1, 'example.com', socket);
    await stream.setup(['192.0.2.1']);
    const deadline = Date.now() + 5000;
    while (events.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(events, ['close:3:true'], 'one NetworkError CLOSE for the failed task');
  });
});

describe('server: pipeline bound and gateway prewarm', () => {
  it('SRV-T2d: a pipelined flood is bounded per socket; the cap answers, counts its drops and closes', async () => {
    // Thousands of pipelined requests for a body the client is
    // not reading: Node emits pipelined requests as it parses,
    // so without a bound the server holds a response for every
    // one. Pausing the socket while responses are in flight
    // and resuming as they finish is not available with the
    // deadline accounting's data listener on it (the resume
    // crashes inside Node, create-server.js), so the bound is
    // the per-socket request cap: only that many requests are
    // ever emitted on the socket and they are all answered.
    // Excess already in the chunk being parsed when the cap is
    // reached is dropped by Node, which queues its own bare
    // 503 for each - no security headers, no response object -
    // and those drops are counted; later chunks are never
    // parsed (the socket is paused at the cap, never resumed).
    // Once the admitted responses finish the socket is ended:
    // the client that reads it closes, instead of the socket
    // lingering to the incomplete-request deadline (shortened
    // here) and being counted as one. The admitted bodies all
    // arrive: ending the socket must not reset away response
    // bytes the client has not read yet. The body is a large
    // asset so the admitted responses together do not fit the
    // socket buffers while the client is paused below: with a
    // small body every admitted response finishes and the
    // ending's deadline destroy resets the connection over
    // the unread excess before the client resumes, and the
    // bodies are lost to that reset instead of arriving.
    const app = await start({ testOnly: { headerDeadlineMs: 300 } });
    const total = 3000;
    let emitted = 0;
    app.server.on('request', () => { emitted += 1; });
    const flood = (allowHalfOpen = false) => {
      const socket = net.connect({ port: app.port, host: '127.0.0.1', allowHalfOpen });
      socket.on('error', () => {});
      const seen = { heads: 0, bare503: 0, sawConnectionClose: false, ended: false, closed: false };
      let tail = '';
      socket.on('data', (chunk) => {
        const text = tail + chunk.toString('latin1');
        // The tail is re-scanned so a head split across chunks
        // is counted once it completes; subtract the heads
        // already counted inside the tail itself, or they count
        // twice.
        for (const [status, key] of [[200, 'heads'], [503, 'bare503']]) {
          const pattern = new RegExp(`HTTP/1\\.1 ${status} `, 'g');
          seen[key] += (text.match(pattern) || []).length
            - (tail.match(pattern) || []).length;
        }
        if (/\r\nConnection: close\r\n/i.test(text)) seen.sawConnectionClose = true;
        tail = text.slice(-64);
      });
      socket.once('end', () => { seen.ended = true; });
      socket.once('close', () => { seen.closed = true; });
      return { socket, seen };
    };
    const { socket, seen } = flood();
    let heldSocket = null;
    try {
      resetMetrics();
      await new Promise((resolve) => socket.once('connect', resolve));
      socket.write(
        `GET /assets/dist/container.js HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\n\r\n`.repeat(total),
      );
      socket.pause();
      await new Promise((resolve) => setTimeout(resolve, 800));
      assert.ok(emitted <= 32,
        `only the per-socket cap was emitted while the client was not reading (emitted ${emitted} of ${total})`);
      socket.resume();
      // Every count together, by condition: heads catching up
      // with a still-growing emitted count is not the end
      // state, the Connection: close head can arrive after the
      // last counted head is seen, and the server closing the
      // socket is part of the end state, not something the
      // test does to it - so none is read as final until all
      // hold at once.
      await pollUntil(
        () => ({ emitted, ...seen }),
        (v) => v.emitted === 32 && v.heads === 32 && v.sawConnectionClose && v.closed,
        {
          timeoutMs: 30000,
          pollMs: 100,
          message: 'the cap answers every emitted request and the server closes the connection',
        },
      );
      let snapshot = metricsSnapshot();
      assert.ok(snapshot.http_requests_dropped_cap > 0,
        'the excess Node parsed in the capped chunk is counted as dropped');
      assert.ok(snapshot.http_requests_dropped_cap < total - 32,
        'later chunks were never parsed into drops (the socket paused at the cap)');
      assert.ok(seen.bare503 >= 1,
        'Node\'s bare 503 for a dropped request reaches the client');
      assert.ok(seen.bare503 <= snapshot.http_requests_dropped_cap,
        'no more bare 503s arrive than requests were dropped');
      assert.equal(snapshot.http_response_5xx, undefined,
        'a bare 503 is no finished response and counts in no response class');
      assert.equal(snapshot.http_response_2xx, 32, 'every admitted response finished');
      // Past the shortened deadline: the ending was the cap,
      // not an incomplete request, and is not counted as one.
      await new Promise((resolve) => setTimeout(resolve, 500));
      snapshot = metricsSnapshot();
      assert.equal(snapshot.http_header_deadline, undefined,
        'a capped socket is not counted as a header deadline');
      const droppedAfterFlood = snapshot.http_requests_dropped_cap;

      // Exactly the cap, from a client that then holds its
      // side open past the FIN: no excess is parsed, no bare
      // 503 is answered, every admitted body arrives, and the
      // server destroys the held socket once the ending has
      // flushed and the deadline has passed instead of
      // holding its budget counts without bound.
      emitted = 0;
      const held = flood(true);
      heldSocket = held.socket;
      await new Promise((resolve) => heldSocket.once('connect', resolve));
      heldSocket.write(
        `GET /assets/dist/container.js HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\n\r\n`.repeat(32),
      );
      // The FIN is what the client sees; its own socket stays
      // open because it holds its side, so the server
      // destroying its side is observed in the server's
      // connection count falling to none, not in a client
      // close that only the client could cause.
      await pollUntil(
        () => ({ emitted, ...held.seen }),
        (v) => v.emitted === 32 && v.heads === 32 && v.sawConnectionClose && v.ended,
        {
          timeoutMs: 30000,
          pollMs: 100,
          message: 'exactly the cap is answered and ended by the server',
        },
      );
      await pollUntil(
        () => new Promise((resolve) => {
          app.server.getConnections((_err, n) => resolve(n));
        }),
        (n) => n === 0,
        {
          timeoutMs: 10000,
          pollMs: 50,
          message: 'a held cap-ended socket is destroyed by the server',
        },
      );
      assert.equal(held.seen.bare503, 0, 'exactly the cap answers no bare 503');
      snapshot = metricsSnapshot();
      assert.equal(snapshot.http_requests_dropped_cap, droppedAfterFlood,
        'exactly the cap drops nothing');
      assert.equal(snapshot.http_header_deadline, undefined,
        'destroying the held socket is not a header deadline either');
    } finally {
      resetMetrics();
      socket.destroy();
      heldSocket?.destroy();
      await app.close();
    }
  });

  it('SRV-T2d2: dropped excess past the per-socket cap spends the refusal bucket; past it the socket is destroyed', async () => {
    // Each complete request Node drops past the cap queues its
    // bare 503 and spends a refusal-bucket token, as every
    // other answered refusal that never reaches admission
    // does. Inside the bucket the socket ends as SRV-T2d
    // states, every admitted response delivered. Past the
    // bucket the socket is destroyed instead of answering 429
    // (the bare 503 is Node's): later chunks are never parsed,
    // so the drops counted are only the rest of the chunk
    // already being parsed, and admitted responses still in
    // flight ahead of the excess can be cut - the cost falls
    // on a socket pipelining past the cap, which a sequential
    // keep-alive client never does. The bucket the drops spent
    // is the shared one: a later answered refusal meets it
    // empty and answers 429, while a well-formed sequential
    // request neither spends nor meets it and is served.
    const app = await start({
      testOnly: {
        rateLimit: { capacity: 300, refillPerSecond: 60 },
        refusalRateLimit: { capacity: 2, refillPerSecond: 0.01 },
      },
    });
    const pipeline = () => {
      const socket = net.connect({ port: app.port, host: '127.0.0.1' });
      socket.on('error', () => {});
      const seen = { text: '', closed: false };
      socket.on('data', (chunk) => { seen.text += chunk.toString('latin1'); });
      socket.once('close', () => { seen.closed = true; });
      return { socket, seen };
    };
    const heads = (seen, status) =>
      (seen.text.match(new RegExp(`HTTP/1\\.1 ${status} `, 'g')) || []).length;
    let first = null;
    let flood = null;
    try {
      resetMetrics();
      // Two drops, exactly the bucket: no destroy, every
      // admitted response arrives, and the socket closes.
      first = pipeline();
      await new Promise((resolve) => first.socket.once('connect', resolve));
      first.socket.write(
        `GET /assets/dist/shell-ui.css HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\n\r\n`.repeat(34),
      );
      await pollUntil(
        () => ({ heads: heads(first.seen, 200), closed: first.seen.closed }),
        (v) => v.heads === 32 && v.closed,
        {
          timeoutMs: 30000,
          pollMs: 100,
          message: 'drops inside the refusal bucket do not cut admitted responses',
        },
      );
      let snapshot = metricsSnapshot();
      assert.equal(snapshot.http_requests_dropped_cap, 2,
        'both excess requests were dropped and counted');
      assert.equal(snapshot.http_refusal_rate_refused, undefined,
        'a dropped request is not counted as a refusal-bucket 429');

      // The bucket is empty: a pipelined flood is destroyed at
      // its first drop past it. The rest of the chunk already
      // being parsed is still parsed and counted, later chunks
      // never are, so the drops land far below the excess sent.
      const total = 3000;
      flood = pipeline();
      await new Promise((resolve) => flood.socket.once('connect', resolve));
      flood.socket.write(
        `GET /assets/dist/shell-ui.css HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\n\r\n`.repeat(total),
      );
      await pollUntil(
        () => flood.seen.closed,
        (closed) => closed,
        {
          timeoutMs: 30000,
          pollMs: 100,
          message: 'the flood socket is destroyed past the refusal bucket',
        },
      );
      // Drops in the chunk being parsed arrive with that parse;
      // give any straggler a moment, then read the final count.
      await new Promise((resolve) => setTimeout(resolve, 300));
      snapshot = metricsSnapshot();
      assert.ok(snapshot.http_requests_dropped_cap > 2,
        'the flood excess was dropped and counted');
      assert.ok(snapshot.http_requests_dropped_cap < 2 + (total - 32),
        `later chunks were never parsed into drops (dropped ${snapshot.http_requests_dropped_cap} of ${total - 32} excess)`);
      assert.equal(snapshot.http_refusal_rate_refused, undefined,
        'destroying past the bucket is not a refusal-bucket 429 either');

      // A well-formed sequential request is served with the
      // bucket empty, and the next answered refusal meets the
      // bucket the drops spent and answers 429 instead of its
      // own status.
      assert.match(
        await exchangeRaw(app.port,
          `GET /container.html HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\nConnection: close\r\n\r\n`),
        /^HTTP\/1\.1 200 /,
        'a sequential well-formed request is served with the refusal bucket empty',
      );
      const masked = await exchangeRaw(app.port,
        `GET /wisp/ HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\n` +
        'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
        'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: not-a-key\r\n\r\n');
      assert.match(masked, /^HTTP\/1\.1 429 /,
        'the drops spent the shared refusal bucket, so a later refusal answers 429');
      assert.match(masked, /\r\nRetry-After: \d+\r\n/, 'with Retry-After');
    } finally {
      resetMetrics();
      first?.socket.destroy();
      flood?.socket.destroy();
      await app.close();
    }
  });

  it('SRV-T2e: after the prewarm window with no upgrade, no gateway import failure is counted and the first upgrade is accepted', async () => {
    // The gateway import is meant to run at the idle prewarm
    // after listen, so a failure surfaces in the log and the
    // counter at start-up, before the first upgrade - not
    // instead of that upgrade's own count and log if it shares
    // or retries the failed import; the two are not exclusive.
    // That timing itself is not observable here - a first
    // upgrade loading the gateway on demand would look the
    // same, and
    // no production hook exists to tell them apart - so what
    // is pinned is the observable half: after the prewarm
    // window with no upgrade at all, no import failure is
    // counted and the first upgrade is accepted as usual.
    const app = await start();
    try {
      resetMetrics();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.equal(metricsSnapshot().wisp_gateway_import_failed, undefined,
        'the prewarm import did not fail');
      const attempt = await wispAttempt(app.port);
      assert.equal(attempt.status, 101, 'the first upgrade after prewarm is accepted');
      if (attempt.ws) await closeWs(attempt.ws);
    } finally {
      resetMetrics();
      await app.close();
    }
  });

  it('SRV-T2f: an upgrade or malformed request pipelined behind an in-flight response writes nothing and closes', async (t) => {
    // The first request asks for a compressed variant that is
    // not built yet, so its response is still being built when
    // Node parses the pipelined second request in the same
    // chunk. An upgrade handed over then would write its 101
    // (and WebSocket frames) before that response; a refused
    // upgrade or a clientError would write a bare status the
    // client reads as the first request's answer, and the
    // first response would be lost or arrive after it. All
    // three are instead refused by destroying the socket with
    // nothing written - the first response is cut off with the
    // connection, never silently replaced or interleaved - and
    // the client retries on a new connection. The socket caps
    // are 1, so the retry being served at all proves the
    // destroyed socket's budget was released at its close: a
    // leaked count would make the retry upgrade-only and its
    // plain request a 503. The incomplete-request deadline is
    // shortened to 1 s so the malformed case can wait it out:
    // the cut-off response's finish must not re-arm it on the
    // destroyed socket and count an http_header_deadline.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-pipelined-upgrade-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'index.html'),
      '<!doctype html><html><head><title>t</title></head><body></body></html>');
    fs.mkdirSync(path.join(dir, 'assets/dist'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'assets/dist/big.js'),
      Buffer.from('var x = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";\n'.repeat(4000)));
    const upgrade = (port, extra = '') =>
      `GET /wisp/ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${extra}` +
      'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
      'Sec-WebSocket-Version: 13\r\n' +
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n';
    const cases = [
      ['an acceptable upgrade', (port) => upgrade(port),
        { wisp_upgrade_rejected_503: 1 }],
      ['an upgrade the gateway would refuse', (port) => upgrade(port, 'Origin: https://evil.example\r\n'),
        { wisp_upgrade_rejected_503: 1 }],
      ['a malformed request', () => 'BAD / HTTP/1.1\r\nHost: x\r\n\r\n',
        { http_client_error: 1 }, true],
    ];
    const originalWarn = console.warn;
    console.warn = () => {}; // the clientError case logs its parse error
    try {
      for (const [label, second, counted, waitOutDeadline] of cases) {
        // A fresh server per case: the variant must be unbuilt
        // when the pipelined pair arrives.
        const app = createServer({
          publicDir: dir,
          limits: resolveLimits('standard', {
            maxHttpConnections: 1,
            maxHttpConnectionsPerClient: 1,
            maxWispConnectionsTotal: 1,
            maxWispConnectionsPerClient: 1,
          }),
          testOnly: { disableRateLimit: true, headerDeadlineMs: 1000 },
        });
        const port = await listenLoopback(app.server);
        try {
          resetMetrics();
          const received = await new Promise((resolve, reject) => {
            const socket = net.connect(port, '127.0.0.1', () => {
              socket.write(
                `GET /assets/dist/big.js HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n` +
                `Accept-Encoding: br\r\n\r\n${second(port)}`,
              );
            });
            let data = '';
            const timer = setTimeout(() => {
              socket.destroy();
              reject(new Error(`${label}: the server never closed the socket`));
            }, 10000);
            socket.on('data', (chunk) => { data += chunk.toString('latin1'); });
            socket.on('error', () => {});
            socket.once('close', () => { clearTimeout(timer); resolve(data); });
          });
          assert.equal(received, '',
            `${label}: no 101, refusal or clientError status overtakes the in-flight response`);
          if (waitOutDeadline) {
            await new Promise((resolve) => setTimeout(resolve, 1400));
          }
          const snapshot = metricsSnapshot();
          assert.equal(snapshot.http_header_deadline, undefined,
            `${label}: no incomplete-request deadline is counted for the destroyed socket`);
          for (const [name, value] of Object.entries(counted)) {
            assert.equal(snapshot[name], value, `${label}: counted as ${name}`);
          }
          assert.equal(snapshot.wisp_upgrade_accepted, undefined,
            `${label}: the upgrade is not accepted behind the response`);
          assert.equal(snapshot.http_response_2xx, undefined,
            `${label}: the cut-off response is not counted as finished`);
          // The retry the refusal asks for works: the same
          // asset on a new connection, and an upgrade on its
          // own connection, both succeed. With the caps at 1
          // the asset's 200 is the budget-release proof (above);
          // it is polled briefly because the server's close -
          // the release - can land a moment after the client's.
          let retryStatus = 0;
          const retryDeadline = Date.now() + 5000;
          while (Date.now() < retryDeadline) {
            retryStatus = (await rawGet(port, '/assets/dist/big.js')).status;
            if (retryStatus === 200) break;
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
          assert.equal(retryStatus, 200,
            `${label}: the asset is served on a new connection, so the destroyed socket's budget was released`);
          const attempt = await wispAttempt(port);
          assert.equal(attempt.status, 101, `${label}: an upgrade alone is accepted`);
          if (attempt.ws) await closeWs(attempt.ws);
        } finally {
          resetMetrics();
          await app.close();
        }
      }
    } finally {
      console.warn = originalWarn;
    }
  });
});

describe('server: configuration', () => {
  it('SRV-T3: PORT is validated', () => {
    for (const bad of ['', 'abc', '-1', '65536', '80.5', ' 8080', '8080 ', '0x50', '1e3']) {
      assert.throws(() => readConfig({ PORT: bad }), /PORT/, JSON.stringify(bad));
    }
    assert.equal(readConfig({ PORT: '8080' }).port, 8080);
    assert.equal(readConfig({ PORT: '0' }).port, 0);
    assert.equal(readConfig({ PORT: '65535' }).port, 65535);
    assert.equal(readConfig({}).port, 8080, 'unset means the default');
  });

  it('SRV-T3: TRUSTED_PROXY is validated', () => {
    assert.equal(readConfig({}).trustedProxy, 0);
    assert.equal(readConfig({ TRUSTED_PROXY: '1' }).trustedProxy, 1);
    // No upper bound: a hop count past every chain a header
    // can carry is never believed, which the chain judgement
    // already spells, so it is not a start-up error.
    assert.equal(readConfig({ TRUSTED_PROXY: '11' }).trustedProxy, 11);
    for (const bad of ['', 'yes', '-1', '1.5']) {
      assert.throws(() => readConfig({ TRUSTED_PROXY: bad }), /TRUSTED_PROXY/, JSON.stringify(bad));
    }
  });

  it('SRV-T3: local mode comes from the argument, never the environment', () => {
    assert.equal(readConfig({}).local, false);
    assert.equal(readConfig({}).host, undefined, 'no HOST and not local: every interface');
    assert.deepEqual(
      (({ local, host }) => ({ local, host }))(readConfig({}, { local: true })),
      { local: true, host: '127.0.0.1' },
      'start:local binds loopback by default'
    );
    assert.equal(readConfig({ HOST: '::1' }, { local: true }).host, '::1', 'an explicit loopback HOST is honoured');
    assert.equal(readConfig({ HOST: '[::1]' }, { local: true }).host, '::1', 'bracketed IP literal is unwrapped for listen()');
    // Brackets wrap either family, and an IPv6 zone id is kept
    // for listen() so a link-local address can name its
    // interface; unbracketed, the zone is the resolver's.
    assert.equal(readConfig({ HOST: '[127.0.0.1]' }, { local: true }).host, '127.0.0.1', 'bracketed IPv4 is unwrapped too');
    assert.equal(readConfig({ HOST: '[fe80::1%eth0]' }).host, 'fe80::1%eth0', 'a bracketed zone id is kept');
    assert.equal(readConfig({ HOST: 'fe80::1%eth0' }).host, 'fe80::1%eth0', 'an unbracketed zone id is kept');
    assert.equal(readConfig({ HOST: '[::1%lo]' }, { local: true }).host, '::1%lo', 'a zone on loopback stays loopback');
    for (const host of ['0.0.0.0', '192.168.1.5', 'example.com', '[fe80::1%eth0]']) {
      assert.throws(() => readConfig({ HOST: host }, { local: true }), /loopback/, `local mode with HOST=${host} is refused`);
    }
    // Brackets hold an IP literal or nothing: '[]' must not become
    // an empty host that binds every interface by accident, and
    // double brackets or an empty or repeated zone are not an
    // IP literal either, however the identity helper strips
    // them (config.js).
    for (const host of ['[]', '[localhost]', '[::1', '::1]', '[[::1]]', '[fe80::1%]', '[fe80::1%eth0%eth0]', '[127.0.0.1%lo]']) {
      assert.throws(() => readConfig({ HOST: host }), /HOST/, `HOST=${host} is refused`);
      assert.throws(() => readConfig({ HOST: host }, { local: true }), /HOST/, `local HOST=${host} is refused`);
    }
    // A LOCAL variable in the environment is ignored entirely: it neither
    // enables local mode nor changes the listen address.
    for (const value of ['1', '0', '', 'true', 'yes']) {
      const config = readConfig({ LOCAL: value });
      assert.equal(config.local, false, `LOCAL=${JSON.stringify(value)} does not enable local mode`);
      assert.equal(config.host, undefined, `LOCAL=${JSON.stringify(value)} does not change HOST`);
    }
  });
});

describe('server: routing', () => {
  it('SRV-T4 / S-01b: unknown paths are a JSON 404 and source files are not exposed', async () => {
    const app = await start();
    try {
      for (const p of ['/nope', '/proxy.html', '/package.json', '/index.js', '/src/server/create-server.js', '/../index.js', '/%2e%2e/index.js', '/%2e%2e%2fpackage.json', '/..%2findex.js', '/internal/%2e%2e/%2e%2e/index.js']) {
        const res = await rawGet(app.port, p);
        assert.equal(res.status, 404, p);
        assert.deepEqual(JSON.parse(res.body), { error: 'not found' }, p);
      }
    } finally {
      await app.close();
    }
  });

  it('SRV-T4: pages are only served with their CSP (no raw .html through the static handler)', async () => {
    const app = await start();
    try {
      for (const p of ['/container.html', '/internal/newtab.html', '/']) {
        const res = await rawGet(app.port, p);
        assert.equal(res.status, 200, p);
        assert.ok(res.headers['content-security-policy'], `${p} must carry the CSP`);
      }
      for (const p of ['/CONTAINER.HTML', '/contain%65r.html', '/internal/newtab%2ehtml', '/internal/missing.html']) {
        assert.equal((await rawGet(app.port, p)).status, 404, p);
      }
      assert.equal((await rawGet(app.port, '/assets/dist/container.js')).status, 200);
      // The asset sources are not served; pages load the bundles.
      assert.equal((await rawGet(app.port, '/assets/js/common/config.js')).status, 404);
      assert.equal((await rawGet(app.port, '/assets/css/shell.css')).status, 404);
    } finally {
      await app.close();
    }
  });

  it('SRV-T5: dropped connections do not stop the server', async () => {
    const app = await start();
    const failures = [];
    const onUncaught = (err) => failures.push(err);
    process.on('uncaughtException', onUncaught);
    try {
      const drop = (payload, { upgrade = false } = {}) =>
        new Promise((resolve) => {
          const socket = net.connect(app.port, '127.0.0.1', () => {
            socket.write(payload);
            setTimeout(() => {
              socket.destroy();
              resolve();
            }, 50);
          });
          socket.on('error', () => {});
          void upgrade;
        });

      await drop('GET /container.html HTTP/1.1\r\nHost: x\r\n'); // headers never finished
      await drop('GET /container.html HTTP/1.1\r\nHost: x\r\n\r\n'); // closed before reading the answer
      await drop('POST /wisp/ HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\nabc'); // body cut short
      await drop('GET /wisp/ HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'); // bad upgrade (no key)
      await drop('garbage\r\n\r\n'); // malformed request

      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal((await fetch(`${app.base}/container.html`)).status, 200, 'still serving');
      assert.deepEqual(failures, [], 'nothing may escape as an uncaught exception');
    } finally {
      process.off('uncaughtException', onUncaught);
      await app.close();
    }
  });
});

describe('server: page registry', () => {
  function pagesFrom(t, files) {
    // The public tree sits one level inside the scratch root,
    // so a fixture file named '../secret.js' - the outside-
    // public case below - lands in the scratch root and is
    // removed with it, instead of being written to a fixed
    // name in the shared temp directory itself.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-assets-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const dir = path.join(root, 'public');
    fs.mkdirSync(dir);
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), content);
    }
    return dir;
  }
  const page = (body, head = '') => `<!doctype html><html><head><title>t</title>${head}</head><body>${body}</body></html>`;

  it('SRV-T6: a normal page gets integrity, a hash-only CSP and the meta copy', (t) => {
    const dir = pagesFrom(t, { 'index.html': page('<script src="/a.js"></script><script src="b.js" defer></script>'), 'a.js': 'var a=1;', 'b.js': 'var b=2;' });
    const { pages, routes } = buildShellPages({ publicDir: dir });
    const p = pages.get('index.html');
    assert.equal([...p.html.matchAll(/ integrity="sha256-/g)].length, 2);
    assert.match(p.html, /<script src="b\.js" defer integrity="sha256-[^"]+"><\/script>/);
    assert.match(p.html, /<head><meta http-equiv="Content-Security-Policy" content="[^"]*script-src 'sha256-/);
    assert.equal(p.hashes.length, 2);
    assert.ok(routes.has('/') && routes.has('/index.html'));
    assert.doesNotMatch(p.html, /data-yoroxy-test/);
    assert.match(buildShellPages({ publicDir: dir, exposeTestHooks: true }).pages.get('index.html').html, /<html data-yoroxy-test="1">/);
  });

  it('SRV-T6: anything that could not run under the CSP stops the start-up', (t) => {
    const bad = {
      'inline script': [page('<script>alert(1)</script>'), /inline <script>/],
      'event handler': [page('<button onclick="go()">x</button>'), /event-handler/],
      'javascript: url': [page('<a href="javascript:void 0">x</a>'), /javascript: URL/],
      'missing script': [page('<script src="/missing.js"></script>'), /cannot read script/],
      'external script': [page('<script src="https://cdn.example/x.js"></script>'), /external script/],
      'outside public': [page('<script src="/../secret.js"></script>'), /outside public|cannot read/],
      'own integrity': [page('<script src="/a.js" integrity="sha256-x"></script>'), /already has an integrity/],
    };
    for (const [label, [html, pattern]] of Object.entries(bad)) {
      const dir = pagesFrom(t, { 'index.html': html, 'a.js': 'x', '../secret.js': 'x' });
      assert.throws(() => buildShellPages({ publicDir: dir }), pattern, label);
    }
  });

  it('SRV-T6d: the page check judges the markup a browser reads, not regex spellings', (t) => {
    // Spellings a regex over the raw text misread: a ">" inside a
    // quoted value ending the tag before the handler, a solidus
    // where whitespace was expected, character references and a
    // literal tab spelling the javascript: scheme the URL parser
    // still reads, and a script with no end tag at all.
    const bad = {
      'quoted > before handler': [page('<button title=">" onclick="go()">x</button>'), /event-handler/],
      'solidus before handler': [page('<button/onclick="go()">x</button>'), /event-handler/],
      'quoted > before javascript:': [page('<a title=">" href="javascript:alert(1)">x</a>'), /javascript: URL/],
      'numeric reference scheme': [page('<a href="&#106;avascript:alert(1)">x</a>'), /javascript: URL/],
      'hex reference colon': [page('<a href="javascript&#x3a;alert(1)">x</a>'), /javascript: URL/],
      'named tab in scheme': [page('<a href="java&Tab;script:alert(1)">x</a>'), /javascript: URL/],
      'literal tab in scheme': [page('<a href="java\tscript:alert(1)">x</a>'), /javascript: URL/],
      'unclosed script': [page('<script src="/a.js">'), /unclosed <script/],
      'script in svg title': [page('<svg><title><script src="/missing.js"></script></title></svg>'), /cannot read script/],
    };
    for (const [label, [html, pattern]] of Object.entries(bad)) {
      const dir = pagesFrom(t, { 'index.html': html, 'a.js': 'x' });
      assert.throws(() => buildShellPages({ publicDir: dir }), pattern, label);
    }
    // Text is not markup: a script, handler or javascript: URL
    // spelled inside a comment, a textarea or a title is left
    // alone - no integrity, no hash, no refusal for a file that
    // does not exist.
    {
      const dir = pagesFrom(t, {
        'index.html': page(
          '<!-- <button onclick="go()"><a href="javascript:alert(1)"><script src="/missing.js"></script> -->' +
          '<textarea><script src="/missing.js"></script></textarea>' +
          '<script src="/a.js"></script>',
          '<title><script src="/missing.js"></script></title>',
        ),
        'a.js': 'var a=1;',
      });
      const built = buildShellPages({ publicDir: dir }).pages.get('index.html');
      assert.equal([...built.html.matchAll(/ integrity="sha256-/g)].length, 1,
        'only the live script gets integrity');
      assert.equal(built.hashes.length, 1);
    }
    // A <head> inside a comment is not the document's head: the
    // meta policy lands in the real head (the injected document
    // has no header to fall back on), and a page whose only head
    // is commented out has no head to carry it.
    {
      const dir = pagesFrom(t, {
        'index.html': '<!-- <head> --><html><head><title>t</title></head><body></body></html>',
      });
      const built = buildShellPages({ publicDir: dir }).pages.get('index.html');
      assert.match(built.html, /^<!-- <head> --><html><head><meta http-equiv="Content-Security-Policy"/,
        'the meta policy is in the real head, not the comment');
    }
    {
      const dir = pagesFrom(t, {
        'index.html': '<!-- <head> --><html><body></body></html>',
      });
      assert.throws(() => buildShellPages({ publicDir: dir }), /index\.html: page has no <head>/);
    }
    // The same for a <head> spelled in raw text: a <style> before
    // the real head does not take the meta element.
    {
      const dir = pagesFrom(t, {
        'index.html': '<html><style><head></style><head><title>t</title></head><body></body></html>',
      });
      const built = buildShellPages({ publicDir: dir }).pages.get('index.html');
      assert.match(built.html, /<\/style><head><meta http-equiv="Content-Security-Policy"/,
        'the meta policy is in the real head, not the style text');
    }
  });

  it('SRV-T6e: a symlink or special file under public/ fails start-up by name', (t) => {
    // A symlinked directory is not silently dropped (taking every
    // page under it with it), and neither is a symlinked file of
    // any kind, page or not.
    {
      const dir = pagesFrom(t, {
        'index.html': page(''),
        'real-internal/newtab.html': page(''),
      });
      fs.symlinkSync(path.join(dir, 'real-internal'), path.join(dir, 'internal'));
      assert.throws(() => buildShellPages({ publicDir: dir }),
        /internal is a symlink; symlinks under public\/ are not allowed/, 'symlinked page directory');
    }
    for (const [label, link] of [['symlinked page', 'linked.html'], ['symlinked script', 'linked.js']]) {
      const dir = pagesFrom(t, { 'index.html': page(''), 'a.js': 'x' });
      fs.symlinkSync(path.join(dir, 'a.js'), path.join(dir, link));
      assert.throws(() => buildShellPages({ publicDir: dir }),
        new RegExp(`${link.replace('.', '\\.')} is a symlink; symlinks under public/`), label);
    }
    // A FIFO where a page belongs is named at start-up, not read
    // (which would block forever with no writer) and not skipped.
    {
      const dir = pagesFrom(t, { 'index.html': page('') });
      execFileSync('mkfifo', [path.join(dir, 'fifo.html')]);
      assert.throws(() => buildShellPages({ publicDir: dir }),
        /fifo\.html: not a regular file or directory/, 'FIFO page');
    }
    // Dot entries are the one skip, as on the static side: a dot
    // symlink and a FIFO in a dot directory publish nothing.
    {
      const dir = pagesFrom(t, { 'index.html': page(''), 'a.js': 'x' });
      fs.symlinkSync(path.join(dir, 'a.js'), path.join(dir, '.hidden.js'));
      fs.mkdirSync(path.join(dir, '.hidden'));
      execFileSync('mkfifo', [path.join(dir, '.hidden', 'fifo.js')]);
      assert.ok(buildShellPages({ publicDir: dir }).pages.has('index.html'));
    }
  });

  it('SRV-T6: the real pages build', () => {
    const publicDir = new URL('../../../public', import.meta.url).pathname;
    const { pages } = buildShellPages({ publicDir });
    const walk = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(`${dir}/${e.name}`, `${prefix}${e.name}/`)
        : e.name.endsWith('.html') ? [`${prefix}${e.name}`] : []);
    assert.deepEqual([...pages.keys()].sort(), walk(publicDir).sort());
    for (const [rel, p] of pages) assert.ok(p.hashes.length > 0, rel);
  });
});

describe('server: /wisp/ guard', () => {
  /* One admission attempt: opens and immediately closes, returns the status. */
  async function attemptStatus(port, options) {
    const attempt = await wispAttempt(port, options);
    if (attempt.ws) await closeWs(attempt.ws);
    return attempt;
  }

  it('SEC-T6: connections beyond the limit get 429, the server carries on', async () => {
    const app = await start({ testOnly: { rateLimit: { capacity: 5, refillPerSecond: 0.01 } } });
    try {
      resetMetrics();
      const statuses = [];
      for (let i = 0; i < 8; i++) statuses.push((await attemptStatus(app.port)).status);
      assert.deepEqual(statuses, [101, 101, 101, 101, 101, 429, 429, 429]);
      const limited = await attemptStatus(app.port);
      assert.equal(limited.status, 429);
      assert.ok(Number(limited.headers['retry-after']) >= 1, 'Retry-After is sent');
      assert.equal((await fetch(`${app.base}/container.html`)).status, 200, 'pages are not rate limited');
      assert.equal((await rawGet(app.port, '/wisp/')).status, 404, 'plain HTTP /wisp/ is not the proxy endpoint');
      // The 429s are counted by reason alongside the total:
      // these are the connection rate, not the simultaneous cap.
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.wisp_upgrade_rejected_429, 4, 'every 429 in the total');
      assert.equal(snapshot.wisp_upgrade_rejected_429_rate, 4, 'each counted as rate');
      assert.equal(snapshot.wisp_upgrade_rejected_429_cap, undefined, 'none counted as cap');
    } finally {
      resetMetrics();
      await app.close();
    }
  });

  it('SEC-T6l: local mode has no rate limit', async () => {
    const app = await start({ local: true, testOnly: { rateLimit: { capacity: 1, refillPerSecond: 0.01 } } });
    try {
      for (let i = 0; i < 3; i++) {
        assert.equal((await attemptStatus(app.port)).status, 101, `connection ${i + 1}`);
      }
    } finally {
      await app.close();
    }
  });

  it('SEC-T6b: another site\'s Origin gets 403; the same site and no Origin are served', async () => {
    const app = await start();
    try {
      const status = async (headers) => (await attemptStatus(app.port, { headers })).status;
      assert.equal(await status({ Origin: 'https://evil.example' }), 403);
      assert.equal(await status({ Origin: 'null' }), 403);
      assert.equal(await status({ Origin: `http://127.0.0.1:${app.port + 1}` }), 403, 'same host, other port');
      assert.equal(await status({ 'Sec-Fetch-Site': 'cross-site' }), 403);
      // The field says cross-site however it is cased, and a
      // repeated header reaches the guard as the comma list
      // Node joins it into: either element saying it refuses.
      assert.equal(await status({ 'Sec-Fetch-Site': 'Cross-Site' }), 403, 'case does not hide cross-site');
      assert.equal(await status({ 'Sec-Fetch-Site': 'cross-site, same-origin' }), 403, 'a joined list still says cross-site');
      assert.equal(await status({ 'Sec-Fetch-Site': 'same-origin, cross-site' }), 403);
      // An Origin is a serialized origin, nothing longer: a
      // path (even a lone slash), a query or userinfo names a
      // URL that merely mentions this host, not this site.
      assert.equal(await status({ Origin: `${app.base}/` }), 403, 'a lone slash is not a serialized origin');
      assert.equal(await status({ Origin: `${app.base}/foo` }), 403, 'a path is not a serialized origin');
      assert.equal(await status({ Origin: `${app.base}/?x=1` }), 403, 'a query is not a serialized origin');
      assert.equal(await status({ Origin: `http://user:pass@127.0.0.1:${app.port}` }), 403, 'userinfo is not part of an origin');
      assert.equal(await status({ Origin: app.base }), 101);
      assert.equal(await status({ 'Sec-Fetch-Site': 'same-origin' }), 101);
      assert.equal(await status({}), 101);

      // A cross-site preflight is never granted CORS: plain HTTP is not the
      // proxy endpoint at all, and no Access-Control-Allow-Origin is sent.
      const preflight = await fetch(`${app.base}/wisp/`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'GET' } });
      assert.equal(preflight.status, 404);
      assert.equal(preflight.headers.get('access-control-allow-origin'), null);
    } finally {
      await app.close();
    }
  });

  it('SEC-T6b2: 403 and 503 refusals are counted by reason alongside their totals', async () => {
    resetMetrics();
    const local = await start({ local: true });
    const app = await start();
    const capped = createServer({
      limits: resolveLimits('standard', { maxWispConnectionsTotal: 1 }),
      testOnly: { disableRateLimit: true },
    });
    const cappedPort = await listenLoopback(capped.server);
    let held = null;
    try {
      // The local gate and the origin check are unlike 403s.
      assert.equal((await attemptStatus(local.port, { host: 'proxy.example.com' })).status, 403);
      assert.equal((await attemptStatus(app.port, { headers: { Origin: 'https://evil.example' } })).status, 403);
      // The total connection cap is a 503 of its own kind.
      const first = await wispAttempt(cappedPort);
      assert.equal(first.status, 101);
      held = first.ws;
      assert.equal((await attemptStatus(cappedPort)).status, 503, 'past the total cap');
      // And shutdown closing the gateway is the other.
      const gateway = createWispGateway({ limiter: null });
      await gateway.close();
      const refused = {
        readable: true,
        writable: true,
        destroyed: false,
        end(_data, done) { done(); },
        destroy() { this.destroyed = true; },
      };
      assert.equal(gateway.handleUpgrade(
        {
          url: '/wisp/',
          method: 'GET',
          headers: {
            host: '127.0.0.1',
            connection: 'Upgrade',
            upgrade: 'websocket',
            'sec-websocket-version': '13',
            'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
          },
          socket: { remoteAddress: '127.0.0.1' },
        },
        refused,
        Buffer.alloc(0),
      ), 'rejected');
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.wisp_upgrade_rejected_403, 2, 'every 403 in the total');
      assert.equal(snapshot.wisp_upgrade_rejected_403_local, 1, 'one from the local gate');
      assert.equal(snapshot.wisp_upgrade_rejected_403_origin, 1, 'one from the origin check');
      assert.equal(snapshot.wisp_upgrade_rejected_503, 2, 'every 503 in the total');
      assert.equal(snapshot.wisp_upgrade_rejected_503_total, 1, 'one from the total cap');
      assert.equal(snapshot.wisp_upgrade_rejected_503_closed, 1, 'one from shutdown');
    } finally {
      resetMetrics();
      if (held) await closeWs(held);
      await Promise.all([local.close(), app.close(), capped.close()]);
    }
  });

  it('SEC-T6c: a refused upgrade does not spend a rate-limit token', async () => {
    const app = await start({ testOnly: { rateLimit: { capacity: 2, refillPerSecond: 0.01 } } });
    try {
      assert.equal((await attemptStatus(app.port, { headers: { Origin: 'https://evil.example' } })).status, 403);
      // The refusal above did not use a token: two connections still open,
      // the third is limited.
      assert.equal((await attemptStatus(app.port)).status, 101);
      assert.equal((await attemptStatus(app.port)).status, 101);
      assert.equal((await attemptStatus(app.port)).status, 429);
    } finally {
      await app.close();
    }
  });

  it('SEC-T6c2: a non-GET upgrade is a gateway 405, spends no token and is not counted accepted', async () => {
    const app = await start({ testOnly: { rateLimit: { capacity: 1, refillPerSecond: 0.01 } } });
    try {
      resetMetrics();
      const response = await new Promise((resolve, reject) => {
        const socket = net.connect(app.port, '127.0.0.1', () => {
          socket.write(
            `POST /wisp/ HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\n` +
            'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
            'Sec-WebSocket-Version: 13\r\n' +
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
            'Content-Length: 0\r\n\r\n',
          );
        });
        let data = '';
        socket.on('data', (d) => { data += d.toString(); });
        socket.on('error', reject);
        socket.once('close', () => resolve(data));
        setTimeout(() => { socket.destroy(); resolve(data); }, 3000);
      });
      assert.match(response, /^HTTP\/1\.1 405 /, 'the gateway answers the 405 itself');
      assert.match(response, /\r\nAllow: GET\r\n/, 'Allow names the one method');
      assert.match(response, /\r\nX-Content-Type-Options: nosniff\r\n/, 'security headers ride along, not a bare ws 405');
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.wisp_upgrade_accepted, undefined, 'not counted as accepted');
      assert.equal(snapshot.wisp_upgrade_rejected_405, 1, 'counted as a 405 refusal');
      // The single rate-limit token is still there for a real upgrade.
      assert.equal((await attemptStatus(app.port)).status, 101, 'the refusal spent no token');
    } finally {
      resetMetrics();
      await app.close();
    }
  });

  it('SEC-T6c3: a malformed Sec-WebSocket-Protocol is a gateway 400, spends no token and is not counted accepted', async () => {
    const app = await start({ testOnly: { rateLimit: { capacity: 1, refillPerSecond: 0.01 } } });
    const rawUpgrade = (protocol, upgrade = 'websocket') => new Promise((resolve, reject) => {
      const socket = net.connect(app.port, '127.0.0.1', () => {
        socket.write(
          `GET /wisp/ HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\n` +
          `Connection: Upgrade\r\nUpgrade: ${upgrade}\r\n` +
          'Sec-WebSocket-Version: 13\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
          (protocol === null ? '' : `Sec-WebSocket-Protocol: ${protocol}\r\n`) +
          '\r\n',
        );
      });
      let data = '';
      socket.on('data', (d) => {
        data += d.toString();
        if (data.includes('\r\n\r\n')) {
          socket.destroy();
          resolve(data);
        }
      });
      socket.on('error', reject);
      socket.once('close', () => resolve(data));
      setTimeout(() => { socket.destroy(); resolve(data); }, 3000);
    });
    try {
      resetMetrics();
      // A repeated token is malformed for the ws stack's parser
      // too, so it is refused here with the rest.
      const malformed = ['foo bar', 'foo,,bar', ',foo', 'foo;', 'foo/bar', '', 'wisp, wisp'];
      for (const protocol of malformed) {
        const response = await rawUpgrade(protocol);
        assert.match(response, /^HTTP\/1\.1 400 /, `protocol ${JSON.stringify(protocol)} is refused`);
        assert.match(response, /\r\nX-Content-Type-Options: nosniff\r\n/,
          'security headers ride along, not a bare ws 400');
        assert.ok(!response.includes('Invalid Sec-WebSocket-Protocol'),
          'the ws stack never sees the malformed handshake');
      }
      // Upgrade must name websocket exactly, as the ws stack
      // compares it: a list naming another protocol beside it
      // is refused here, not after admission by the ws stack.
      const listed = await rawUpgrade(null, 'websocket, h2c');
      assert.match(listed, /^HTTP\/1\.1 400 /, 'Upgrade: websocket, h2c is refused');
      assert.match(listed, /\r\nX-Content-Type-Options: nosniff\r\n/,
        'security headers ride along, not a bare ws 400');
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.wisp_upgrade_accepted, undefined, 'none counted as accepted');
      assert.equal(snapshot.wisp_upgrade_rejected_400, malformed.length + 1, 'each counted as a 400 refusal');
      // A well-formed token list is admitted (any value selects
      // the v2 handshake) and spends the single token, which the
      // malformed attempts left untouched.
      const admitted = await rawUpgrade('wisp, other');
      assert.match(admitted, /^HTTP\/1\.1 101 /, 'a token list is a valid handshake');
      assert.match(admitted, /\r\nsec-websocket-protocol: wisp\r\n/i, 'the first token is selected');
      assert.equal((await attemptStatus(app.port)).status, 429, 'the valid upgrade spent the token');
      // Case alone may vary in the Upgrade value: this attempt
      // passes the handshake check and is refused by the spent
      // rate limit, not as a malformed handshake.
      const cased = await rawUpgrade(null, 'WebSocket');
      assert.match(cased, /^HTTP\/1\.1 429 /, 'Upgrade: WebSocket is a valid handshake');
      // Both 429s above are the spent rate, counted by reason
      // alongside the total; the cap counter stays untouched.
      const rateSnapshot = metricsSnapshot();
      assert.equal(rateSnapshot.wisp_upgrade_rejected_429, 2, 'every 429 in the total');
      assert.equal(rateSnapshot.wisp_upgrade_rejected_429_rate, 2, 'each counted as rate');
      assert.equal(rateSnapshot.wisp_upgrade_rejected_429_cap, undefined, 'none counted as cap');
      // Version negotiation is the one 426: a presented
      // Sec-WebSocket-Version that is not 13, answered with
      // the Upgrade and Sec-WebSocket-Version headers naming
      // what to retry with. A missing version is malformed
      // (400), and so is an HTTP/1.0 handshake at any version -
      // RFC 6455 requires HTTP/1.1 or later, and a 426 there
      // would invite a retry refused on the same terms. None
      // of these spends the (already spent) rate token: the
      // handshake is judged before the limiter.
      const rawHandshake = (httpVersion, version) => new Promise((resolve, reject) => {
        const socket = net.connect(app.port, '127.0.0.1', () => {
          socket.write(
            `GET /wisp/ HTTP/${httpVersion}\r\nHost: 127.0.0.1:${app.port}\r\n` +
            'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
            (version === null ? '' : `Sec-WebSocket-Version: ${version}\r\n`) +
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
          );
        });
        let data = '';
        socket.on('data', (d) => { data += d.toString(); });
        socket.on('error', reject);
        socket.once('close', () => resolve(data));
        setTimeout(() => { socket.destroy(); resolve(data); }, 3000);
      });
      const unsupported = await rawHandshake('1.1', '8');
      assert.match(unsupported, /^HTTP\/1\.1 426 /, 'a presented unsupported version is a 426');
      assert.match(unsupported, /\r\nConnection: upgrade, close\r\n/,
        '426 names upgrade in Connection beside close');
      assert.match(unsupported, /\r\nUpgrade: websocket\r\n/, '426 names the upgrade');
      assert.match(unsupported, /\r\nSec-WebSocket-Version: 13\r\n/, '426 names the supported version');
      assert.match(await rawHandshake('1.1', null), /^HTTP\/1\.1 400 /,
        'a missing version is malformed, not a negotiation');
      assert.match(await rawHandshake('1.1', ''), /^HTTP\/1\.1 400 /,
        'an empty version presents no version, not a negotiation');
      assert.match(await rawHandshake('1.0', '13'), /^HTTP\/1\.1 400 /,
        'an HTTP/1.0 handshake is refused');
      assert.match(await rawHandshake('1.0', '8'), /^HTTP\/1\.1 400 /,
        'an HTTP/1.0 handshake is a 400 even at an unsupported version');
      const versionSnapshot = metricsSnapshot();
      assert.equal(versionSnapshot.wisp_upgrade_rejected_426, 1, 'the 426 counted as a refusal');
      assert.equal(versionSnapshot.wisp_upgrade_rejected_400, malformed.length + 1 + 4,
        'the missing-version and HTTP/1.0 handshakes counted as 400 refusals');
    } finally {
      resetMetrics();
      await app.close();
    }
  });

  it('SEC-T6c8: an internal error registering a Wisp connection closes 1011, not a normal closure', async () => {
    // Staged directly on routeRequest: through the gateway no
    // client input makes registration throw. The throw is this
    // server's own failure after the 101, so the client is told
    // 1011 internal error, not the normal closure a finished
    // connection gets (a failed handshake's 1002 is SEC-T6t's).
    const server = http.createServer((_req, res) => res.end());
    server.on('upgrade', (req, socket, head) => routeRequest(req, socket, head, {
      onConnection: () => { throw new Error('synthetic registration failure'); },
    }));
    const port = await listenLoopback(server);
    try {
      const code = await new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/wisp/`);
        const timer = setTimeout(() => {
          ws.terminate();
          reject(new Error('the failed registration never closed the connection'));
        }, 5000);
        ws.once('close', (closeCode) => { clearTimeout(timer); resolve(closeCode); });
        ws.once('error', () => {});
      });
      assert.equal(code, 1011, 'an internal registration error closes 1011');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('SEC-T6c4: a malformed upgrade is refused as what it is, whatever the gateway state', async () => {
    // Method and handshake malformedness are judged before
    // shutdown, the local gate, the origin check and the caps:
    // the same malformed upgrade is the same refusal cross-site,
    // in local mode and past a full cap, and the forwarded-chain
    // diagnostic does not run for it.
    const rawUpgrade = (port, { method = 'GET', host = `127.0.0.1:${port}`, headers = {} } = {}) =>
      new Promise((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1', () => {
          socket.write(
            `${method} /wisp/ HTTP/1.1\r\nHost: ${host}\r\n` +
            'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
            'Sec-WebSocket-Version: 13\r\n' +
            'Sec-WebSocket-Key: not-a-key\r\n' +
            Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join('') +
            '\r\n',
          );
        });
        let data = '';
        socket.on('data', (d) => { data += d.toString(); });
        socket.on('error', reject);
        socket.once('close', () => resolve(Number(/^HTTP\/1\.1 (\d{3}) /.exec(data)?.[1])));
        setTimeout(() => { socket.destroy(); resolve(Number(/^HTTP\/1\.1 (\d{3}) /.exec(data)?.[1])); }, 3000);
      });
    const app = await start();
    const local = await start({ local: true });
    const proxied = await start({ trustedProxy: 1 });
    const capped = createServer({
      limits: resolveLimits('standard', { maxWispConnectionsTotal: 1 }),
      testOnly: { disableRateLimit: true },
    });
    const cappedPort = await listenLoopback(capped.server);
    let held = null;
    try {
      resetMetrics();
      assert.equal(await rawUpgrade(app.port, { headers: { Origin: 'https://evil.example' } }), 400,
        'cross-site and malformed is the malformed 400, not the origin 403');
      assert.equal(await rawUpgrade(app.port, { method: 'POST', headers: { Origin: 'https://evil.example' } }), 405,
        'a non-GET malformed upgrade is the method 405');
      assert.equal(await rawUpgrade(local.port, { host: 'proxy.example.com' }), 400,
        'a rebound name with a malformed handshake is the 400, not the local gate 403');
      const first = await wispAttempt(cappedPort);
      assert.equal(first.status, 101);
      held = first.ws;
      assert.equal(await rawUpgrade(cappedPort), 400,
        'past the total cap and malformed is the 400, not the cap 503');
      assert.equal((await attemptStatus(cappedPort)).status, 503,
        'a well-formed upgrade past the cap is still the cap 503');
      // The forwarded-chain diagnostic runs only for a
      // well-formed upgrade: the malformed one above the
      // gateway never reaches it.
      const chain = { 'X-Forwarded-For': '203.0.113.9', 'X-Forwarded-Host': `127.0.0.1:${proxied.port}` };
      assert.equal(await rawUpgrade(proxied.port, { headers: chain }), 400);
      assert.equal(metricsSnapshot().forwarded_chain_x_forwarded_proto_missing, undefined,
        'no chain diagnostic for a malformed upgrade');
      assert.equal((await attemptStatus(proxied.port, { headers: chain })).status, 101);
      assert.equal(metricsSnapshot().forwarded_chain_x_forwarded_proto_missing, 1,
        'the well-formed upgrade is diagnosed');
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.wisp_upgrade_rejected_403_origin, undefined, 'no origin refusal was counted');
      assert.equal(snapshot.wisp_upgrade_rejected_403_local, undefined, 'no local refusal was counted');
    } finally {
      resetMetrics();
      if (held) await closeWs(held);
      await Promise.all([app.close(), local.close(), proxied.close(), capped.close()]);
    }
  });

  it('SEC-T6c5: answered upgrade refusals spend a refusal bucket keyed by the socket address', async () => {
    // Two refusal tokens: malformed upgrades claiming a
    // different forwarded identity each time still drain the
    // one bucket their socket address owns, the third refusal
    // answers 429 instead of its own status, and a well-formed
    // upgrade is accepted with the bucket empty - accepted
    // traffic neither spends nor meets it. A cap refusal spends
    // the same bucket.
    const rawMalformed = (port, forwardedFor) => new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write(
          `GET /wisp/ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n` +
          'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
          'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: not-a-key\r\n' +
          `X-Forwarded-For: ${forwardedFor}\r\n` +
          `X-Forwarded-Host: 127.0.0.1:${port}\r\nX-Forwarded-Proto: http\r\n\r\n`,
        );
      });
      let data = '';
      socket.on('data', (d) => { data += d.toString(); });
      socket.on('error', reject);
      socket.once('close', () => resolve(data));
      setTimeout(() => { socket.destroy(); resolve(data); }, 3000);
    });
    const app = await start({
      trustedProxy: 1,
      testOnly: {
        rateLimit: { capacity: 300, refillPerSecond: 60 },
        refusalRateLimit: { capacity: 2, refillPerSecond: 0.01 },
      },
    });
    const capped = createServer({
      limits: resolveLimits('standard', { maxWispConnectionsTotal: 1 }),
      testOnly: {
        rateLimit: { capacity: 300, refillPerSecond: 60 },
        refusalRateLimit: { capacity: 1, refillPerSecond: 0.01 },
      },
    });
    const cappedPort = await listenLoopback(capped.server);
    let held = null;
    try {
      resetMetrics();
      assert.match(await rawMalformed(app.port, '203.0.113.1'), /^HTTP\/1\.1 400 /);
      assert.match(await rawMalformed(app.port, '203.0.113.2'), /^HTTP\/1\.1 400 /,
        'a different claimed identity does not mint a fresh bucket');
      const third = await rawMalformed(app.port, '203.0.113.3');
      assert.match(third, /^HTTP\/1\.1 429 /, 'past the refusal bucket the answer is 429');
      assert.match(third, /\r\nRetry-After: \d+\r\n/, 'with Retry-After');
      const chain = (forwardedFor) => ({
        'X-Forwarded-For': forwardedFor,
        'X-Forwarded-Host': `127.0.0.1:${app.port}`,
        'X-Forwarded-Proto': 'http',
      });
      assert.equal((await attemptStatus(app.port, { headers: chain('203.0.113.4') })).status, 101,
        'a well-formed upgrade is accepted with the refusal bucket empty');
      assert.equal((await attemptStatus(app.port, {
        headers: { ...chain('203.0.113.5'), Origin: 'https://evil.example' },
      })).status, 429, 'a cross-site refusal past the bucket answers 429, not 403');
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.wisp_upgrade_rejected_400, 2, 'the two answered malformed refusals');
      assert.equal(snapshot.wisp_upgrade_rejected_429, 2, 'both bucket refusals in the 429 total');
      assert.equal(snapshot.wisp_upgrade_rejected_429_refusal_rate, 2, 'counted as the refusal bucket');
      assert.equal(snapshot.wisp_upgrade_rejected_403, undefined, 'the masked 403 is not counted');

      const first = await wispAttempt(cappedPort);
      assert.equal(first.status, 101);
      held = first.ws;
      assert.equal((await attemptStatus(cappedPort)).status, 503, 'the cap refusal spends the one token');
      assert.equal((await attemptStatus(cappedPort)).status, 429,
        'the next cap refusal answers the bucket 429');
    } finally {
      resetMetrics();
      if (held) await closeWs(held);
      await Promise.all([app.close(), capped.close()]);
    }
  });

  it('SEC-T6c6: clientError and upgrade-only refusals spend the same refusal bucket', async () => {
    // Three refusal tokens, spent by three refusal shapes
    // that never reach admission - a malformed request the
    // parser refuses, a plain request on an upgrade-only
    // socket, a CONNECT on one - and past the bucket each
    // shape answers 429 with Retry-After instead of its own
    // status, as an upgrade refusal past the same bucket does.
    // A masked upgrade-only refusal counts as the bucket
    // cause, not as the refusal it masks; a masked malformed
    // request counts as both. Well-formed traffic neither
    // spends nor meets the bucket.
    const app = createServer({
      limits: resolveLimits('standard', { maxHttpConnections: 1, maxHttpConnectionsPerClient: 1 }),
      testOnly: { refusalRateLimit: { capacity: 3, refillPerSecond: 0.01 } },
    });
    const port = await listenLoopback(app.server);
    // The one counted HTTP socket; every later socket is
    // upgrade-only until it closes.
    const serverTookHeld = new Promise((resolve) => app.server.once('connection', resolve));
    const held = net.connect(port, '127.0.0.1');
    held.on('error', () => {});
    const originalWarn = console.warn;
    console.warn = () => {}; // the malformed requests log their parse error
    try {
      resetMetrics();
      await serverTookHeld;
      const malformed = () => exchangeRaw(port, 'FOO /container.html HTTP/1.1\r\nHost: x\r\n\r\n');
      const plain = () => exchangeRaw(port,
        'GET /container.html HTTP/1.1\r\nHost: a.example\r\nConnection: close\r\n\r\n');
      const connect = () => exchangeRaw(port,
        'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n');
      assert.match(await malformed(), /^HTTP\/1\.1 400 /, 'the malformed request spends a token');
      assert.match(await plain(), /^HTTP\/1\.1 503 /, 'the upgrade-only plain refusal spends one');
      assert.match(await connect(), /^HTTP\/1\.1 503 /, 'the upgrade-only CONNECT refusal spends one');
      const maskedMalformed = await malformed();
      assert.match(maskedMalformed, /^HTTP\/1\.1 429 /, 'past the bucket the malformed request answers 429');
      assert.match(maskedMalformed, /\r\nRetry-After: \d+\r\n/, 'with Retry-After');
      const maskedPlain = await plain();
      assert.match(maskedPlain, /^HTTP\/1\.1 429 /, 'past the bucket the plain refusal answers 429');
      assert.match(maskedPlain, /\r\nRetry-After: \d+\r\n/, 'with Retry-After');
      assert.match(maskedPlain, /\r\nConnection: close\r\n/, 'and the connection still closes');
      assert.match(maskedPlain, /\{"error":"too many requests"\}/, 'in the ordinary error shape');
      const maskedConnect = await connect();
      assert.match(maskedConnect, /^HTTP\/1\.1 429 /, 'past the bucket the CONNECT refusal answers 429');
      assert.match(maskedConnect, /\r\nRetry-After: \d+\r\n/, 'with Retry-After');
      // The same bucket the upgrade refusals spend: alternating
      // shapes does not multiply the rate.
      const maskedUpgrade = await exchangeRaw(port,
        `GET /wisp/ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n` +
        'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
        'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: not-a-key\r\n\r\n');
      assert.match(maskedUpgrade, /^HTTP\/1\.1 429 /, 'an upgrade refusal past the bucket answers 429');
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.http_client_error, 2, 'both malformed requests counted as client errors');
      assert.equal(snapshot.http_connection_refused_total, 2,
        'only the answered upgrade-only 503s counted as such');
      assert.equal(snapshot.http_refusal_rate_refused, 3, 'the three masked refusals counted as the bucket cause');
      assert.equal(snapshot.http_connect_refused, 2, 'both CONNECTs counted as CONNECT refusals');
      assert.equal(snapshot.wisp_upgrade_rejected_429_refusal_rate, 1,
        'the masked upgrade refusal counted under its own cause');
      // Well-formed traffic is not refused by the empty bucket:
      // once the counted socket closes, a plain request is served.
      held.destroy();
      await pollUntil(() => app.gauges().http_sockets_current, (n) => n === 0,
        { message: 'the held socket count is released' });
      assert.equal((await fetch(`http://127.0.0.1:${port}/container.html`)).status, 200,
        'a well-formed request is served with the refusal bucket empty');
    } finally {
      console.warn = originalWarn;
      resetMetrics();
      held.destroy();
      await app.close();
    }
  });

  it('SEC-T6c7: the shutdown upgrade 503 spends no refusal token', async () => {
    // One refusal token. Two well-formed upgrades whose headers
    // complete only after shutdown began both meet the drain
    // refusal: like the plain and CONNECT drain 503s it spends
    // nothing, so the second still answers 503, not the bucket
    // 429 a charged refusal past the one token would answer.
    const app = await start({
      testOnly: {
        rateLimit: { capacity: 300, refillPerSecond: 60 },
        refusalRateLimit: { capacity: 1, refillPerSecond: 0.01 },
      },
    });
    const sockets = [];
    try {
      // Load the gateway first, so the refusals below are the
      // gateway's own closed refusal.
      const warm = await wispAttempt(app.port);
      assert.equal(warm.status, 101);
      await closeWs(warm.ws);
      resetMetrics();
      const partials = [];
      for (let i = 0; i < 2; i++) {
        const socket = net.connect(app.port, '127.0.0.1');
        socket.on('error', () => {});
        sockets.push(socket);
        let received = '';
        socket.on('data', (chunk) => { received += chunk.toString('latin1'); });
        const serverSawPartial = new Promise((resolve) => {
          app.server.once('connection', (serverSocket) => serverSocket.once('data', resolve));
        });
        await new Promise((resolve) => socket.once('connect', resolve));
        socket.write(
          `GET /wisp/ HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\n` +
          'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
          'Sec-WebSocket-Version: 13\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n',
        );
        await serverSawPartial;
        partials.push({ socket, received: () => received });
      }
      const closing = app.close();
      for (const { socket } of partials) socket.write('\r\n');
      await closing;
      for (const { received } of partials) {
        assert.match(received(), /^HTTP\/1\.1 503 /,
          'each shutdown upgrade refusal answers its own 503');
      }
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.wisp_upgrade_rejected_503_closed, 2,
        'both counted as the shutdown refusal');
      assert.equal(snapshot.wisp_upgrade_rejected_429_refusal_rate, undefined,
        'neither masked by the refusal bucket');
    } finally {
      resetMetrics();
      for (const socket of sockets) socket.destroy();
      await app.close();
    }
  });

  it('SEC-T6f: simultaneous connections per client are capped at 32', async () => {
    const app = await start();
    const open = [];
    try {
      resetMetrics();
      for (let i = 0; i < 32; i++) {
        const attempt = await wispAttempt(app.port);
        assert.equal(attempt.status, 101, `connection ${i + 1}`);
        open.push(attempt.ws);
      }
      assert.equal((await attemptStatus(app.port)).status, 429, 'the 33rd simultaneous connection');
      // Counted by reason alongside the total: this 429 is the
      // simultaneous cap, not the connection rate (which is off
      // here in any case).
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.wisp_upgrade_rejected_429, 1, 'the 429 in the total');
      assert.equal(snapshot.wisp_upgrade_rejected_429_cap, 1, 'counted as cap');
      assert.equal(snapshot.wisp_upgrade_rejected_429_rate, undefined, 'not counted as rate');
      // Closing one frees its slot (the server notices asynchronously).
      await closeWs(open.pop());
      const deadline = Date.now() + 15000;
      let status = 429;
      while (Date.now() < deadline && status === 429) {
        const attempt = await wispAttempt(app.port);
        status = attempt.status;
        if (attempt.ws) open.push(attempt.ws);
        else await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(status, 101, 'a slot freed by closing can be reused');
    } finally {
      resetMetrics();
      await Promise.all(open.map(closeWs));
      await app.close();
    }
  });

  it('SEC-T6f3: equal small per-client and total caps admit the configured number', async () => {
    // The per-client cap steps down as the aggregate fills
    // (limits.js effectiveCap), but a per-client cap at
    // the total waives the per-client restriction: with both
    // caps at 4 one client holds 4, not the 2 the step-down
    // alone would leave it. Below the total the step-down
    // still binds: caps 4/8 stop one client at 4 (the
    // aggregate half full) with a cap 429, not the total 503.
    for (const [perClient, total, admitted, refusal] of [[4, 4, 4, 503], [4, 8, 4, 429]]) {
      const limits = resolveLimits('standard', {
        maxWispConnectionsPerClient: perClient,
        maxWispConnectionsTotal: total,
      });
      const app = createServer({ limits, testOnly: { disableRateLimit: true } });
      const port = await listenLoopback(app.server);
      const open = [];
      try {
        for (let i = 0; i < admitted; i++) {
          const attempt = await wispAttempt(port);
          assert.equal(attempt.status, 101,
            `caps ${perClient}/${total}: connection ${i + 1} of ${admitted}`);
          open.push(attempt.ws);
        }
        assert.equal((await attemptStatus(port)).status, refusal,
          `caps ${perClient}/${total}: the next connection is refused ${refusal}`);
      } finally {
        await Promise.all(open.map(closeWs));
        await app.close();
      }
    }
  });

  it('SEC-T6f2: HTTP and Wisp socket caps are separate budgets, not one inside the other', async () => {
    // Node's maxConnections counts upgraded sockets too, so it is
    // the sum of the three disjoint socket categories: counted
    // HTTP sockets, upgrade-only sockets (bounded by the Wisp
    // total cap) and accepted Wisp sockets (that cap again); and an
    // upgraded socket leaves the per-client HTTP count, so a
    // client holding its Wisp connections still has its HTTP
    // allowance (and closing the Wisp socket does not free an
    // HTTP slot a second time).
    const limits = resolveLimits('standard', {
      maxHttpConnections: 2,
      maxHttpConnectionsPerClient: 1,
      maxWispConnectionsPerClient: 3,
      maxWispConnectionsTotal: 3,
    });
    const app = createServer({ limits, testOnly: { disableRateLimit: true } });
    assert.equal(app.server.maxConnections, 8, 'the socket ceiling is HTTP + upgrade-only + Wisp');
    const port = await listenLoopback(app.server);
    let held = null;
    let ws = null;
    try {
      const attempt = await wispAttempt(port);
      assert.equal(attempt.status, 101);
      ws = attempt.ws;
      // The first plain-HTTP socket, held open keep-alive: it is
      // answered even though the Wisp socket is held, so the Wisp
      // socket does not spend the one HTTP slot. (A rawGet first
      // would pool its keep-alive socket in the http agent and
      // hold the slot itself.)
      const holdDeadline = Date.now() + 5000;
      let heldResponse = '';
      while (Date.now() < holdDeadline && !heldResponse.startsWith('HTTP/1.1 200 ')) {
        held = net.connect(port, '127.0.0.1');
        heldResponse = await new Promise((resolve) => {
          let data = '';
          held.on('data', (chunk) => {
            data += chunk.toString();
            if (data.includes('\r\n\r\n')) resolve(data);
          });
          held.once('error', () => resolve(data));
          held.once('close', () => resolve(data));
          held.once('connect', () => held.write(
            `GET /container.html HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\n\r\n`,
          ));
        });
        if (!heldResponse.startsWith('HTTP/1.1 200 ')) {
          held.destroy();
          held = null;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
      assert.match(heldResponse, /^HTTP\/1\.1 200 /);
      // Past the per-client HTTP cap the socket is upgrade-only:
      // a plain request on it is an explicit 503, not a served
      // page and not a silent drop.
      assert.equal((await rawGet(port, '/container.html')).status, 503,
        'a second HTTP socket past the per-client cap is refused plain requests');
      await closeWs(ws);
      ws = null;
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal((await rawGet(port, '/container.html')).status, 503,
        'closing the Wisp socket does not free the held HTTP slot again');
      held.destroy();
      held = null;
      const deadline = Date.now() + 5000;
      let status = null;
      while (Date.now() < deadline && status !== 200) {
        status = await rawGet(port, '/container.html').then((res) => res.status, () => null);
        if (status !== 200) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(status, 200, 'the HTTP slot is reusable once the held socket closes');
    } finally {
      if (ws) await closeWs(ws);
      if (held) held.destroy();
      await app.close();
    }
  });

  it('SEC-T6f8: HTTP sockets filling their caps first cannot starve Wisp (per-client and total)', async () => {
    // The other order from the separation test above: plain
    // sockets held first, up to the per-client cap in one server
    // and the total cap in the other. A further plain request is
    // a 503 on its upgrade-only socket, but the upgrade itself
    // is admitted from the Wisp budget, and accepting it does
    // not free or consume an HTTP slot.
    for (const [why, overrides] of [
      ['per-client cap', { maxHttpConnections: 10, maxHttpConnectionsPerClient: 1 }],
      ['total cap', { maxHttpConnections: 1, maxHttpConnectionsPerClient: 10 }],
    ]) {
      const limits = resolveLimits('standard', {
        ...overrides,
        maxWispConnectionsPerClient: 3,
        maxWispConnectionsTotal: 3,
      });
      const app = createServer({ limits, testOnly: { disableRateLimit: true } });
      const port = await listenLoopback(app.server);
      let held = null;
      let ws = null;
      try {
        held = net.connect(port, '127.0.0.1');
        held.on('error', () => {});
        const heldResponse = await new Promise((resolve) => {
          let data = '';
          held.on('data', (chunk) => {
            data += chunk.toString();
            if (data.includes('\r\n\r\n')) resolve(data);
          });
          held.once('connect', () => held.write(
            `GET /container.html HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\n\r\n`,
          ));
        });
        assert.match(heldResponse, /^HTTP\/1\.1 200 /, `${why}: the held plain socket is served`);
        const refused = await rawGet(port, '/container.html');
        assert.equal(refused.status, 503, `${why}: a plain request past the cap is a 503`);
        assert.equal(refused.headers.connection, 'close',
          `${why}: the upgrade-only 503 says the connection closes`);
        const attempt = await wispAttempt(port);
        assert.equal(attempt.status, 101, `${why}: the upgrade is still admitted`);
        ws = attempt.ws;
        assert.equal((await rawGet(port, '/container.html')).status, 503,
          `${why}: accepting the upgrade frees no HTTP slot`);
        held.destroy();
        held = null;
        const deadline = Date.now() + 5000;
        let status = null;
        while (Date.now() < deadline && status !== 200) {
          status = await rawGet(port, '/container.html').then((res) => res.status, () => null);
          if (status !== 200) await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(status, 200, `${why}: the HTTP slot is reusable once the held socket closes, Wisp still open`);
      } finally {
        if (ws) await closeWs(ws);
        if (held) held.destroy();
        await app.close();
      }
    }
  });

  it('SEC-T6f4: an upgrade-only socket that never upgrades is disconnected after the grace period', async () => {
    const limits = resolveLimits('standard', {
      maxHttpConnections: 10,
      maxHttpConnectionsPerClient: 1,
      maxWispConnectionsPerClient: 3,
      maxWispConnectionsTotal: 3,
    });
    const app = createServer({
      limits,
      testOnly: { disableRateLimit: true, headerDeadlineMs: 300 },
    });
    const port = await listenLoopback(app.server);
    let held = null;
    let idle = null;
    try {
      resetMetrics();
      held = net.connect(port, '127.0.0.1');
      held.on('error', () => {});
      await new Promise((resolve) => {
        held.once('connect', () => held.write(
          `GET /container.html HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\n\r\n`,
        ));
        held.once('data', () => resolve());
      });
      // Past the per-client cap and silent: upgrade-only, and
      // disconnected when the grace period runs out instead of
      // holding a ceiling slot indefinitely.
      idle = net.connect(port, '127.0.0.1');
      idle.on('error', () => {});
      const outcome = await Promise.race([
        new Promise((resolve) => idle.once('close', () => resolve('closed'))),
        new Promise((resolve) => setTimeout(() => resolve('still open'), 5000)),
      ]);
      assert.equal(outcome, 'closed', 'the silent upgrade-only socket is disconnected');
      assert.equal(metricsSnapshot().http_upgrade_only_timeout, 1);
      assert.equal(held.destroyed, false, 'the counted plain socket is not on the grace clock');
    } finally {
      resetMetrics();
      if (idle) idle.destroy();
      if (held) held.destroy();
      await app.close();
    }
  });

  it('SEC-T6f5: upgrade-only sockets are bounded by the Wisp caps they wait to enter', async () => {
    // Past the per-client HTTP cap, idle sockets are admitted
    // upgrade-only - but only as many as could be accepted as
    // Wisp connections for this client at once. The next one is
    // refused at connect, so one client cannot fill the
    // combined ceiling with sockets that never upgrade.
    const limits = resolveLimits('standard', {
      maxHttpConnections: 10,
      maxHttpConnectionsPerClient: 1,
      maxWispConnectionsPerClient: 2,
      maxWispConnectionsTotal: 3,
    });
    const app = createServer({ limits, testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const sockets = [];
    const openSocket = () => {
      const socket = net.connect(port, '127.0.0.1');
      socket.on('error', () => {});
      sockets.push(socket);
      return socket;
    };
    try {
      const held = openSocket();
      await new Promise((resolve) => {
        held.once('connect', () => held.write(
          `GET /container.html HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\n\r\n`,
        ));
        held.once('data', () => resolve());
      });
      const idle1 = openSocket();
      const idle2 = openSocket();
      await Promise.all([idle1, idle2].map((socket) =>
        new Promise((resolve) => socket.once('connect', resolve))));
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(idle1.destroyed, false, 'first upgrade-only socket waits');
      assert.equal(idle2.destroyed, false, 'second upgrade-only socket waits');
      resetMetrics();
      const excess = openSocket();
      const outcome = await Promise.race([
        new Promise((resolve) => excess.once('close', () => resolve('closed'))),
        new Promise((resolve) => setTimeout(() => resolve('still open'), 5000)),
      ]);
      assert.equal(outcome, 'closed', 'past the Wisp per-client cap, refused at connect');
      // Destroyed at connect with no response: counted as a
      // refused socket, apart from the plain request on an
      // upgrade-only socket answered 503
      // (http_connection_refused_*).
      assert.equal(metricsSnapshot().http_socket_refused_per_client, 1);
      assert.equal(metricsSnapshot().http_connection_refused_per_client, undefined);
      // Closing one waiting socket frees its place for a real
      // upgrade.
      idle1.destroy();
      await new Promise((resolve) => setTimeout(resolve, 100));
      const attempt = await wispAttempt(port);
      assert.equal(attempt.status, 101, 'a real upgrade still gets in');
      await closeWs(attempt.ws);
    } finally {
      resetMetrics();
      for (const socket of sockets) socket.destroy();
      await app.close();
    }
  });

  it('SEC-T6f12: the upgrade-only per-client bound steps down with the Wisp total', async () => {
    // The waiting bound is the per-client Wisp cap the socket
    // is waiting to enter, stepped down at the Wisp total's
    // current fill (limits.js effectiveCap), not the whole
    // cap at every fill: caps 8/10 with five Wisp connections
    // held leave a waiting bound of 4, so a client already
    // holding six waiting sockets - taken while the total was
    // empty, and kept, not evicted, as the bound stepped down
    // past them - cannot take a seventh. When the total
    // drains back below half, the whole cap is the bound
    // again and a further waiting socket is admitted.
    const limits = resolveLimits('standard', {
      maxHttpConnections: 10,
      maxHttpConnectionsPerClient: 1,
      maxWispConnectionsPerClient: 8,
      maxWispConnectionsTotal: 10,
    });
    const app = createServer({ limits, testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const sockets = [];
    const openSocket = () => {
      const socket = net.connect(port, '127.0.0.1');
      socket.on('error', () => {});
      sockets.push(socket);
      return socket;
    };
    const open = [];
    try {
      const held = openSocket();
      await new Promise((resolve) => {
        held.once('connect', () => held.write(
          `GET /container.html HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\n\r\n`,
        ));
        held.once('data', () => resolve());
      });
      const waiting = [];
      for (let i = 0; i < 6; i++) waiting.push(openSocket());
      await Promise.all(waiting.map((socket) =>
        new Promise((resolve) => socket.once('connect', resolve))));
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(app.gauges().http_upgrade_only_sockets_current, 6,
        'six waiting sockets under the whole cap while the Wisp total is empty');
      for (let i = 0; i < 5; i++) {
        const attempt = await wispAttempt(port);
        assert.equal(attempt.status, 101, `Wisp connection ${i + 1} of 5`);
        open.push(attempt.ws);
      }
      assert.equal(app.gauges().wisp_connections_current, 5);
      assert.ok(waiting.every((socket) => !socket.destroyed),
        'waiting sockets past the stepped bound keep their places');
      resetMetrics();
      const excess = openSocket();
      const outcome = await Promise.race([
        new Promise((resolve) => excess.once('close', () => resolve('closed'))),
        new Promise((resolve) => setTimeout(() => resolve('still open'), 5000)),
      ]);
      assert.equal(outcome, 'closed',
        'past the stepped waiting bound, refused at connect');
      assert.equal(metricsSnapshot().http_socket_refused_per_client, 1);
      assert.equal(app.gauges().http_upgrade_only_sockets_current, 6,
        'the refused socket took no waiting place');
      await closeWs(open.pop());
      const deadline = Date.now() + 5000;
      while (app.gauges().wisp_connections_current !== 4) {
        assert.ok(Date.now() < deadline, 'the closed Wisp connection never left the total');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const admitted = openSocket();
      await new Promise((resolve) => admitted.once('connect', resolve));
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(admitted.destroyed, false,
        'below half full the whole cap bounds waiting again');
      assert.equal(app.gauges().http_upgrade_only_sockets_current, 7);
    } finally {
      resetMetrics();
      for (const socket of sockets) socket.destroy();
      await Promise.all(open.map(closeWs));
      await app.close();
    }
  });

  it('SEC-T6f13: the forwarded upgrade-only bound steps down with the Wisp total', async () => {
    // Behind a trusted proxy the waiting place is taken at
    // assignment (assignForwardedClient), and the bound there
    // is the same stepped cap as at connect (SEC-T6f12): caps
    // 8/10 with nine Wisp connections held - one of them the
    // target client's - leave a bound of 1, where the whole
    // cap would leave 8. A waiting place behind a proxy is
    // held only while its refusal flushes (SEC-T6f10), so the
    // bound is staged with partial upgrades completing
    // together (SEC-T6f11): the first takes the one place and
    // meets the gateway's cap 429, and the rest, completing
    // while that refusal is still flushing, are past the
    // stepped bound at assignment and answer its 503 instead
    // of reaching the gateway. Under the whole cap every one
    // of them would reach the gateway and answer 429.
    const limits = resolveLimits('standard', {
      maxHttpConnections: 10,
      maxHttpConnectionsPerClient: 1,
      maxWispConnectionsPerClient: 8,
      maxWispConnectionsTotal: 10,
    });
    const app = createServer({ trustedProxy: 1, limits, testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const held = [];
    const open = [];
    try {
      for (let i = 1; i <= 9; i++) {
        const attempt = await wispAttempt(port, {
          headers: {
            'X-Forwarded-For': `203.0.113.${i}`,
            'X-Forwarded-Host': `127.0.0.1:${port}`,
            'X-Forwarded-Proto': 'http',
          },
        });
        assert.equal(attempt.status, 101, `Wisp connection for client ${i}`);
        open.push(attempt.ws);
      }
      assert.equal(app.gauges().wisp_connections_current, 9);
      // The target client's one counted HTTP socket, held
      // open, so its upgrades move to upgrade-only at
      // assignment.
      const plain = net.connect(port, '127.0.0.1');
      plain.on('error', () => {});
      held.push(plain);
      await new Promise((resolve, reject) => {
        let data = '';
        plain.on('data', (chunk) => {
          data += chunk.toString();
          if (data.includes('\r\n\r\n')) resolve();
        });
        plain.once('error', reject);
        plain.once('connect', () => plain.write(
          'GET /container.html HTTP/1.1\r\n' +
          `Host: 127.0.0.1:${port}\r\n` +
          'X-Forwarded-For: 203.0.113.1\r\n' +
          `X-Forwarded-Host: 127.0.0.1:${port}\r\n` +
          'X-Forwarded-Proto: http\r\n' +
          'Connection: keep-alive\r\n\r\n',
        ));
      });
      const partials = [];
      for (let i = 0; i < 8; i++) {
        const socket = net.connect(port, '127.0.0.1');
        socket.on('error', () => {});
        held.push(socket);
        let received = '';
        socket.on('data', (chunk) => { received += chunk.toString('latin1'); });
        const done = new Promise((resolve) => socket.once('close', resolve));
        const serverSawPartial = new Promise((resolve) => {
          app.server.once('connection', (serverSocket) =>
            serverSocket.once('data', resolve));
        });
        await new Promise((resolve) => socket.once('connect', resolve));
        socket.write(
          `GET /wisp/ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n` +
          'X-Forwarded-For: 203.0.113.1\r\n' +
          `X-Forwarded-Host: 127.0.0.1:${port}\r\n` +
          'X-Forwarded-Proto: http\r\n' +
          'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
          'Sec-WebSocket-Version: 13\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n',
        );
        await serverSawPartial;
        partials.push({ socket, received: () => received, done });
      }
      resetMetrics();
      for (const { socket } of partials) socket.write('\r\n');
      await Promise.all(partials.map(({ done }) => done));
      const statuses = partials.map(({ received }) =>
        Number(received().split(' ')[1]));
      assert.ok(statuses.every((status) => status === 429 || status === 503),
        `every partial upgrade answers the cap or the bound, got ${statuses}`);
      assert.ok(statuses.includes(429),
        'the first takes the one waiting place and meets the gateway cap');
      assert.ok(statuses.includes(503),
        'the rest are past the stepped bound at assignment');
      assert.ok(metricsSnapshot().wisp_upgrade_rejected_503_per_client >= 1,
        'counted as the per-client bound that refused them');
    } finally {
      resetMetrics();
      for (const socket of held) socket.destroy();
      await Promise.all(open.map(closeWs));
      await app.close();
    }
  });

  it('SEC-T6f14: the per-client HTTP cap steps down as the HTTP total fills', async () => {
    // The plain-HTTP per-client cap is judged by the same
    // stepped cap as every per-client budget (limits.js
    // effectiveCap), at connect and at forwarded-client
    // assignment alike: caps 4/2, B taking both its sockets
    // while the total is under half and A one after, leave
    // three held and a bound of 1, so A's second socket is
    // upgrade-only and answers 503 where the whole cap
    // would have admitted it and left the last place to A
    // instead of a new client C. At
    // connect, caps 8/6 admit one client four sockets and
    // refuse the fifth at half full (bound 3), where the
    // whole cap would have admitted six; once the total
    // drains below half the whole cap admits again.
    const plain = (port, held, forwardedFor = null) => new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1');
      socket.on('error', reject);
      let data = '';
      socket.on('data', (chunk) => {
        data += chunk.toString();
        if (!data.includes('\r\n\r\n')) return;
        held.push(socket);
        resolve(Number(data.split(' ')[1]));
      });
      socket.once('connect', () => socket.write(
        'GET /container.html HTTP/1.1\r\n' +
        `Host: 127.0.0.1:${port}\r\n` +
        (forwardedFor ? `X-Forwarded-For: ${forwardedFor}\r\n` : '') +
        'Connection: keep-alive\r\n\r\n',
      ));
    });
    const forwarded = createServer({
      trustedProxy: 1,
      limits: resolveLimits('standard', {
        maxHttpConnections: 4,
        maxHttpConnectionsPerClient: 2,
      }),
      testOnly: { disableRateLimit: true },
    });
    const forwardedPort = await listenLoopback(forwarded.server);
    const heldForwarded = [];
    try {
      resetMetrics();
      assert.equal(await plain(forwardedPort, heldForwarded, '203.0.113.2'), 200, 'B first');
      assert.equal(await plain(forwardedPort, heldForwarded, '203.0.113.2'), 200, 'B second');
      assert.equal(await plain(forwardedPort, heldForwarded, '203.0.113.1'), 200, 'A first');
      assert.equal(await plain(forwardedPort, heldForwarded, '203.0.113.1'), 503,
        'A second is past the stepped bound at three quarters full');
      assert.equal(metricsSnapshot().http_connection_refused_per_client, 1,
        'counted under the same per-client reason');
      assert.equal(await plain(forwardedPort, heldForwarded, '203.0.113.3'), 200,
        'the last place goes to a new client, not to A');
    } finally {
      resetMetrics();
      for (const socket of heldForwarded) socket.destroy();
      await forwarded.close();
    }
    const direct = createServer({
      limits: resolveLimits('standard', {
        maxHttpConnections: 8,
        maxHttpConnectionsPerClient: 6,
      }),
      testOnly: { disableRateLimit: true },
    });
    const directPort = await listenLoopback(direct.server);
    const heldDirect = [];
    try {
      for (let i = 0; i < 4; i++) {
        assert.equal(await plain(directPort, heldDirect), 200, `held socket ${i + 1}`);
      }
      resetMetrics();
      assert.equal(await plain(directPort, heldDirect), 503,
        'the fifth is past the stepped bound at half full');
      assert.equal(metricsSnapshot().http_connection_refused_per_client, 1);
      heldDirect.splice(0, 2).forEach((socket) => socket.destroy());
      const deadline = Date.now() + 5000;
      while (direct.gauges().http_sockets_current !== 2) {
        assert.ok(Date.now() < deadline, 'the closed sockets never left the total');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(await plain(directPort, heldDirect), 200,
        'below half full the whole cap admits again');
    } finally {
      resetMetrics();
      for (const socket of heldDirect) socket.destroy();
      await direct.close();
    }
  });

  it('SEC-T6f9: behind a trusted proxy the per-client HTTP cap applies at the first request', async () => {
    // Every visitor arrives from the proxy's address, so the
    // per-client cap cannot be judged at connect: the socket
    // takes its forwarded client at its first request and the
    // cap is applied retroactively, and again when a pooled
    // backend connection later names a different client.
    // Before this, key=null at
    // connect meant one forwarded client could hold plain
    // sockets up to the total cap and no per-client bound
    // applied at all.
    const limits = resolveLimits('standard', {
      maxHttpConnections: 10,
      maxHttpConnectionsPerClient: 1,
      maxWispConnectionsPerClient: 2,
      maxWispConnectionsTotal: 3,
    });
    const app = createServer({ trustedProxy: 1, limits, testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const held = [];
    const plain = (forwardedFor, { keepAlive = false } = {}) => new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1');
      socket.on('error', reject);
      let data = '';
      socket.on('data', (chunk) => {
        data += chunk.toString();
        if (!data.includes('\r\n\r\n')) return;
        const status = Number(data.split(' ')[1]);
        if (keepAlive) {
          held.push(socket);
          resolve({ status, socket, head: data });
        } else {
          socket.destroy();
          resolve({ status, head: data });
        }
      });
      socket.once('connect', () => socket.write(
        'GET /container.html HTTP/1.1\r\n' +
        `Host: 127.0.0.1:${port}\r\n` +
        `X-Forwarded-For: ${forwardedFor}\r\n` +
        `Connection: ${keepAlive ? 'keep-alive' : 'close'}\r\n\r\n`,
      ));
    });
    let ws = null;
    try {
      resetMetrics();
      // The first forwarded client takes its one HTTP socket.
      const first = await plain('203.0.113.1', { keepAlive: true });
      assert.equal(first.status, 200);
      // A second plain socket for the same forwarded client is
      // past its cap at its first request: the same explicit
      // 503 an over-cap socket meets without a proxy, counted
      // as the per-client refusal.
      const excess = await plain('203.0.113.1');
      assert.equal(excess.status, 503, 'a second HTTP socket for one forwarded client is refused');
      assert.equal(metricsSnapshot().http_connection_refused_per_client, 1);
      // Another forwarded client is not in the first one's
      // bucket, although both arrive from the proxy's address.
      const other = await plain('203.0.113.2', { keepAlive: true });
      assert.equal(other.status, 200, 'a different forwarded client has its own allowance');
      // Past the HTTP cap is upgrade-only, not refused
      // outright: the same forwarded client's upgrade is
      // admitted from the Wisp budget.
      const attempt = await wispAttempt(port, { headers: { 'X-Forwarded-For': '203.0.113.1' } });
      assert.equal(attempt.status, 101, 'the upgrade is admitted past the per-client HTTP cap');
      ws = attempt.ws;
      // A CONNECT past the cap meets the upgrade-only refusal
      // on that entry too, not admission.
      const connect = await new Promise((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1');
        let data = '';
        socket.on('data', (chunk) => { data += chunk.toString(); });
        socket.on('error', () => {});
        socket.once('close', () => resolve(data));
        socket.once('connect', () => socket.write(
          'CONNECT example.com:443 HTTP/1.1\r\n' +
          `Host: 127.0.0.1:${port}\r\n` +
          'X-Forwarded-For: 203.0.113.1\r\n\r\n',
        ));
        setTimeout(() => { socket.destroy(); reject(new Error('CONNECT not answered')); }, 5000).unref();
      });
      assert.match(connect, /^HTTP\/1\.1 503 /, 'a CONNECT past the forwarded cap is refused');
      assert.equal(metricsSnapshot().http_connection_refused_per_client, 2);
      // A later request on the held socket naming the second
      // client - a proxy pooling backend connections across
      // clients - is judged under that client, whose allowance
      // is full: the socket moves to upgrade-only and the plain
      // request meets the same counted 503, instead of being
      // served under the first client's allowance.
      const pooled = await new Promise((resolve, reject) => {
        let data = '';
        const onData = (chunk) => {
          data += chunk.toString();
          if (!data.includes('\r\n\r\n')) return;
          first.socket.removeListener('data', onData);
          resolve(Number(data.split(' ')[1]));
        };
        first.socket.on('data', onData);
        first.socket.once('error', reject);
        first.socket.write(
          'GET /container.html HTTP/1.1\r\n' +
          `Host: 127.0.0.1:${port}\r\n` +
          'X-Forwarded-For: 203.0.113.2\r\n' +
          'Connection: keep-alive\r\n\r\n',
        );
      });
      assert.equal(pooled, 503, 'the pooled socket is judged under the client it now names');
      assert.equal(metricsSnapshot().http_connection_refused_per_client, 3);
      // Releasing everything returns both socket categories to
      // zero: the retroactive counts are released with their
      // sockets, not leaked into the next client's allowance.
      await closeWs(ws);
      ws = null;
      for (const socket of held) socket.destroy();
      held.length = 0;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline &&
          (app.gauges().http_sockets_current !== 0 ||
           app.gauges().http_upgrade_only_sockets_current !== 0)) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(app.gauges().http_sockets_current, 0);
      assert.equal(app.gauges().http_upgrade_only_sockets_current, 0);
      const again = await plain('203.0.113.1');
      assert.equal(again.status, 200, 'the forwarded allowance is reusable once sockets close');
    } finally {
      resetMetrics();
      if (ws) await closeWs(ws);
      for (const socket of held) socket.destroy();
      await app.close();
    }
  });

  it('SEC-T6f15: a pooled backend socket moves its per-client place to the client it now names', async () => {
    // Behind a trusted proxy a presentation naming a different
    // forwarded client than the socket stands under - a proxy
    // pooling backend connections across clients - moves the
    // socket's per-client place to the new client under the
    // same cap (SEC-T6f9 stages the move past a full cap):
    // with room under the new client the request is served,
    // the new client's allowance is the one the socket then
    // holds, and the old client's is freed, in both directions.
    const limits = resolveLimits('standard', {
      maxHttpConnections: 10,
      maxHttpConnectionsPerClient: 1,
      maxWispConnectionsPerClient: 2,
      maxWispConnectionsTotal: 3,
    });
    const app = createServer({ trustedProxy: 1, limits, testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const held = [];
    // HEAD, so a response is its headers alone and the next
    // request on a held socket reads no body left from the last.
    const requestOn = (socket, forwardedFor) => new Promise((resolve, reject) => {
      let data = '';
      const onData = (chunk) => {
        data += chunk.toString();
        if (!data.includes('\r\n\r\n')) return;
        socket.removeListener('data', onData);
        resolve(Number(data.split(' ')[1]));
      };
      socket.on('data', onData);
      socket.once('error', reject);
      socket.write(
        'HEAD /container.html HTTP/1.1\r\n' +
        `Host: 127.0.0.1:${port}\r\n` +
        `X-Forwarded-For: ${forwardedFor}\r\n` +
        'Connection: keep-alive\r\n\r\n',
      );
    });
    const plain = async (forwardedFor, { keepAlive = false } = {}) => {
      const socket = net.connect(port, '127.0.0.1');
      await new Promise((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', reject);
      });
      const status = await requestOn(socket, forwardedFor);
      if (keepAlive) held.push(socket);
      else socket.destroy();
      return { status, socket };
    };
    try {
      resetMetrics();
      const first = await plain('203.0.113.1', { keepAlive: true });
      assert.equal(first.status, 200);
      // The pooled socket now names the second client, who has
      // room: served, and the socket holds that client's one
      // place, so a second socket for them is past the cap.
      assert.equal(await requestOn(first.socket, '203.0.113.2'), 200,
        'the pooled socket is served under the client it now names');
      assert.equal((await plain('203.0.113.2')).status, 503,
        'the moved place is the new client\'s allowance');
      assert.equal(metricsSnapshot().http_connection_refused_per_client, 1);
      // Naming the first client again moves the place back:
      // that client's allowance is held by this socket again,
      // and the second client's is freed for a socket of its own.
      assert.equal(await requestOn(first.socket, '203.0.113.1'), 200,
        'the place moves back with the identity');
      assert.equal((await plain('203.0.113.1')).status, 503,
        'the first client\'s allowance is held again');
      assert.equal(metricsSnapshot().http_connection_refused_per_client, 2);
      assert.equal((await plain('203.0.113.2', { keepAlive: true })).status, 200,
        'the second client\'s allowance was freed by the move back');
      // No count is leaked by either move: the two held sockets
      // are the whole counted total, and releasing them returns
      // both categories to zero.
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline &&
          (app.gauges().http_sockets_current !== 2 ||
           app.gauges().http_upgrade_only_sockets_current !== 0)) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(app.gauges().http_sockets_current, 2);
      assert.equal(app.gauges().http_upgrade_only_sockets_current, 0);
      for (const socket of held) socket.destroy();
      held.length = 0;
      while (Date.now() < deadline && app.gauges().http_sockets_current !== 0) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(app.gauges().http_sockets_current, 0);
    } finally {
      resetMetrics();
      for (const socket of held) socket.destroy();
      await app.close();
    }
  });

  it('SEC-T6f11: shutdown and origin are judged before the forwarded socket budget', async () => {
    // Behind a trusted proxy, assigning the forwarded client
    // can refuse an upgrade past the upgrade-only bound. That
    // budget refusal must not mask the judgements the gateway
    // makes ahead of its caps: a cross-site upgrade is the
    // origin 403, and a well-formed upgrade while draining is
    // the shutdown 503 that spends no refusal token - not the
    // budget's 503, which would spend one and could answer
    // 429 past the bucket. The bound is staged with two
    // partial upgrades completing together (SEC-T6f10): the
    // first takes the client's one upgrade-only place and
    // holds it while its refusal flushes, so the second is
    // past the bound at assignment.
    const limits = resolveLimits('standard', {
      maxHttpConnections: 10,
      maxHttpConnectionsPerClient: 1,
      maxWispConnectionsPerClient: 1,
      maxWispConnectionsTotal: 3,
    });
    // The forwarded client's one counted HTTP socket, held
    // open, so its upgrades move to upgrade-only at assignment.
    const fillHttpPlace = async (port, held) => {
      const plain = net.connect(port, '127.0.0.1');
      plain.on('error', () => {});
      held.push(plain);
      await new Promise((resolve, reject) => {
        let data = '';
        plain.on('data', (chunk) => {
          data += chunk.toString();
          if (data.includes('\r\n\r\n')) resolve();
        });
        plain.once('error', reject);
        plain.once('connect', () => plain.write(
          'GET /container.html HTTP/1.1\r\n' +
          `Host: 127.0.0.1:${port}\r\n` +
          'X-Forwarded-For: 203.0.113.1\r\n' +
          'Connection: keep-alive\r\n\r\n',
        ));
      });
    };
    const partialUpgrades = async (app, port, held, extraHeaders = '') => {
      const partials = [];
      for (let i = 0; i < 2; i++) {
        const socket = net.connect(port, '127.0.0.1');
        socket.on('error', () => {});
        held.push(socket);
        let received = '';
        socket.on('data', (chunk) => { received += chunk.toString('latin1'); });
        const done = new Promise((resolve) => socket.once('close', resolve));
        const serverSawPartial = new Promise((resolve) => {
          app.server.once('connection', (serverSocket) => serverSocket.once('data', resolve));
        });
        await new Promise((resolve) => socket.once('connect', resolve));
        socket.write(
          `GET /wisp/ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n` +
          'X-Forwarded-For: 203.0.113.1\r\n' +
          extraHeaders +
          'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
          'Sec-WebSocket-Version: 13\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n',
        );
        await serverSawPartial;
        partials.push({ socket, received: () => received, done });
      }
      return partials;
    };

    const originApp = createServer({ trustedProxy: 1, limits, testOnly: { disableRateLimit: true } });
    const originPort = await listenLoopback(originApp.server);
    const originHeld = [];
    try {
      await fillHttpPlace(originPort, originHeld);
      const partials = await partialUpgrades(
        originApp, originPort, originHeld, 'Origin: https://evil.example\r\n',
      );
      resetMetrics();
      for (const { socket } of partials) socket.write('\r\n');
      await Promise.all(partials.map(({ done }) => done));
      for (const { received } of partials) {
        assert.match(received(), /^HTTP\/1\.1 403 /,
          'each cross-site upgrade answers the origin 403');
      }
      assert.equal(metricsSnapshot().wisp_upgrade_rejected_403_origin, 2);
      assert.equal(metricsSnapshot().wisp_upgrade_rejected_503_per_client, undefined,
        'the socket budget did not refuse either first');
    } finally {
      resetMetrics();
      for (const socket of originHeld) socket.destroy();
      await originApp.close();
    }

    // One refusal token: two upgrades completing only after
    // shutdown began both answer the shutdown 503, so neither
    // spent it (SEC-T6c7), although the second is past the
    // socket budget above.
    const drainApp = createServer({
      trustedProxy: 1,
      limits,
      testOnly: {
        rateLimit: { capacity: 300, refillPerSecond: 60 },
        refusalRateLimit: { capacity: 1, refillPerSecond: 0.01 },
      },
    });
    const drainPort = await listenLoopback(drainApp.server);
    const drainHeld = [];
    try {
      await fillHttpPlace(drainPort, drainHeld);
      const partials = await partialUpgrades(drainApp, drainPort, drainHeld);
      resetMetrics();
      const closing = drainApp.close();
      for (const { socket } of partials) socket.write('\r\n');
      await closing;
      for (const { received } of partials) {
        assert.match(received(), /^HTTP\/1\.1 503 /,
          'each shutdown upgrade refusal answers its own 503');
      }
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.wisp_upgrade_rejected_503_closed, 2,
        'both counted as the shutdown refusal, not the socket budget');
      assert.equal(snapshot.wisp_upgrade_rejected_503_per_client, undefined);
      assert.equal(snapshot.wisp_upgrade_rejected_429_refusal_rate, undefined,
        'neither masked by the refusal bucket');
    } finally {
      resetMetrics();
      for (const socket of drainHeld) socket.destroy();
      await drainApp.close();
    }
  });

  it('SEC-T6f10: a socket refused at connect is counted under the upgrade-only bound that refused it', async () => {
    // The socket is past the per-client HTTP cap, which is
    // what makes it upgrade-only; the bound that refuses it
    // at connect is the upgrade-only total, already held by
    // the first waiting socket. The refusal is counted under
    // that bound, not the HTTP cap. (The forwarded-client
    // assignment behind a trusted proxy names its refusing
    // bound the same way; its window - a place held only
    // while a refusal flushes - cannot be staged open.)
    const limits = resolveLimits('standard', {
      maxHttpConnections: 10,
      maxHttpConnectionsPerClient: 1,
      maxWispConnectionsPerClient: 10,
      maxWispConnectionsTotal: 1,
    });
    const app = createServer({ limits, testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const sockets = [];
    const openSocket = () => {
      const socket = net.connect(port, '127.0.0.1');
      socket.on('error', () => {});
      sockets.push(socket);
      return socket;
    };
    try {
      const held = openSocket();
      await new Promise((resolve) => {
        held.once('connect', () => held.write(
          `GET /container.html HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\n\r\n`,
        ));
        held.once('data', () => resolve());
      });
      // Past the per-client HTTP cap, admitted upgrade-only:
      // it holds the one upgrade-only place in total.
      const waiting = openSocket();
      await new Promise((resolve) => waiting.once('connect', resolve));
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(waiting.destroyed, false, 'the first upgrade-only socket waits');
      assert.equal(app.gauges().http_upgrade_only_sockets_current, 1);
      resetMetrics();
      const excess = openSocket();
      const outcome = await Promise.race([
        new Promise((resolve) => excess.once('close', () => resolve('closed'))),
        new Promise((resolve) => setTimeout(() => resolve('still open'), 5000)),
      ]);
      assert.equal(outcome, 'closed', 'past the upgrade-only total, refused at connect');
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.http_socket_refused_total, 1,
        'counted under the total bound that refused it');
      assert.equal(snapshot.http_socket_refused_per_client, undefined,
        'not under the per-client HTTP cap that made it upgrade-only');
    } finally {
      resetMetrics();
      for (const socket of sockets) socket.destroy();
      await app.close();
    }
  });

  it('SEC-T6f6: upgrade refusals at the boundary are counted and end the socket at once', async () => {
    const app = await start();
    const raw = (request) => new Promise((resolve, reject) => {
      const socket = net.connect(app.port, '127.0.0.1', () => socket.write(request));
      let data = '';
      const timer = setTimeout(() => { socket.destroy(); resolve(data); }, 5000);
      socket.on('data', (chunk) => {
        data += chunk.toString();
        // An admitted upgrade stays open; its headers are enough.
        if (data.startsWith('HTTP/1.1 101 ') && data.includes('\r\n\r\n')) {
          clearTimeout(timer);
          socket.destroy();
          resolve(data);
        }
      });
      socket.on('error', reject);
      socket.once('close', () => { clearTimeout(timer); resolve(data); });
    });
    const handshake = (target, hostLines) =>
      `GET ${target} HTTP/1.1\r\n${hostLines}` +
      'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
      'Sec-WebSocket-Version: 13\r\n' +
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n';
    try {
      resetMetrics();
      const host = `Host: 127.0.0.1:${app.port}\r\n`;
      assert.match(await raw(handshake('/wisp/', `${host}host: other.example\r\n`)),
        /^HTTP\/1\.1 400 /, 'duplicate Host');
      assert.match(await raw(handshake('/wisp/', '')),
        /^HTTP\/1\.1 400 /, 'missing Host');
      assert.match(await raw(handshake('http://user@evil.example/wisp/', host)),
        /^HTTP\/1\.1 400 /, 'malformed absolute-form authority');
      assert.match(await raw(handshake('/other/', host)),
        /^HTTP\/1\.1 404 /, 'an upgrade to a non-Wisp path');
      assert.match(await raw(handshake(`http://127.0.0.1:${app.port}/other/`, host)),
        /^HTTP\/1\.1 404 /, 'an absolute-form upgrade to a non-Wisp path');
      const snapshot = metricsSnapshot();
      assert.equal(snapshot.wisp_upgrade_rejected_400, 3, 'boundary 400s are counted');
      assert.equal(snapshot.wisp_upgrade_rejected_404, 2, 'boundary 404s are counted');
      assert.equal(snapshot.wisp_upgrade_accepted, undefined, 'none counted as accepted');
      // A well-formed absolute-form upgrade is admitted, its
      // authority the host (here the Host header disagrees and
      // is ignored, Origin matching the authority).
      const admitted = await raw(
        `GET http://127.0.0.1:${app.port}/wisp/ HTTP/1.1\r\nHost: evil.example\r\n` +
        `Origin: http://127.0.0.1:${app.port}\r\n` +
        'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
        'Sec-WebSocket-Version: 13\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
      );
      assert.match(admitted, /^HTTP\/1\.1 101 /, 'absolute-form upgrade admitted on its authority');
      assert.equal(metricsSnapshot().wisp_upgrade_accepted, 1);
      // A socket that disconnected before handover (either side
      // ended, as while waiting for the gateway import) is
      // destroyed by the gateway with nothing counted - not
      // accepted, not refused. Driven at the gateway so the
      // ended side is exact, not a race with the FIN.
      const gateway = createWispGateway({ limiter: null });
      try {
        for (const sides of [{ readable: false, writable: true }, { readable: true, writable: false }]) {
          const dead = {
            ...sides,
            destroyed: false,
            destroy() { this.destroyed = true; },
          };
          const outcome = gateway.handleUpgrade(
            { url: '/wisp/', method: 'GET', headers: { host: `127.0.0.1:${app.port}` }, socket: { remoteAddress: '127.0.0.1' } },
            dead,
            Buffer.alloc(0),
          );
          assert.equal(outcome, 'rejected', JSON.stringify(sides));
          assert.equal(dead.destroyed, true, 'the disconnected socket is destroyed');
        }
        const after = metricsSnapshot();
        assert.equal(after.wisp_upgrade_accepted, 1, 'a disconnected upgrade is not counted accepted');
        assert.equal(after.wisp_upgrade_rejected_400, 3, 'nor counted refused');
        assert.equal(after.wisp_upgrade_rejected_404, 2, 'nor counted refused');
      } finally {
        await gateway.close();
      }
    } finally {
      resetMetrics();
      await app.close();
    }
  });

  it('SEC-T6f7: a socket past the combined ceiling is dropped by Node and counted', async () => {
    // Ceiling 3 = 1 counted HTTP + 1 upgrade-only + 1 Wisp.
    // Filling all three categories leaves the next socket to
    // Node's maxConnections drop, before the connection handler
    // sees it: counted as such, not as a handler refusal.
    const limits = resolveLimits('standard', {
      maxHttpConnections: 1,
      maxHttpConnectionsPerClient: 1,
      maxWispConnectionsPerClient: 1,
      maxWispConnectionsTotal: 1,
    });
    const app = createServer({ limits, testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const sockets = [];
    const openSocket = () => {
      const socket = net.connect(port, '127.0.0.1');
      socket.on('error', () => {});
      sockets.push(socket);
      return socket;
    };
    let ws = null;
    try {
      const held = openSocket();
      await new Promise((resolve) => {
        held.once('connect', () => held.write(
          `GET /container.html HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\n\r\n`,
        ));
        held.once('data', () => resolve());
      });
      const attempt = await wispAttempt(port);
      assert.equal(attempt.status, 101);
      ws = attempt.ws;
      const idle = openSocket();
      await new Promise((resolve) => idle.once('connect', resolve));
      resetMetrics();
      const excess = openSocket();
      const outcome = await Promise.race([
        new Promise((resolve) => excess.once('close', () => resolve('closed'))),
        new Promise((resolve) => setTimeout(() => resolve('still open'), 5000)),
      ]);
      assert.equal(outcome, 'closed', 'past the ceiling, dropped at connect');
      assert.equal(metricsSnapshot().http_socket_dropped_ceiling, 1,
        'the ceiling drop is counted');
      assert.equal(metricsSnapshot().http_socket_refused_total, undefined,
        'and not counted as a handler refusal');
    } finally {
      resetMetrics();
      if (ws) await closeWs(ws);
      for (const socket of sockets) socket.destroy();
      await app.close();
    }
  });

  it('SEC-T6d: X-Forwarded-For is believed only behind a trusted proxy', async () => {
    const direct = await start({ testOnly: { rateLimit: { capacity: 2, refillPerSecond: 0.01 } } });
    const proxied = await start({ testOnly: { rateLimit: { capacity: 2, refillPerSecond: 0.01 } }, trustedProxy: 1 });
    try {
      const run = async (app, forwardedFor) => {
        const out = [];
        for (let i = 0; i < 3; i++) out.push((await attemptStatus(app.port, { headers: forwardedFor(i) })).status);
        return out;
      };
      // Spoofing a different address per connection must not evade the limit when no proxy is trusted.
      assert.deepEqual(await run(direct, (i) => ({ 'X-Forwarded-For': `10.0.0.${i}` })), [101, 101, 429]);
      // Behind one trusted proxy, the entry it appended identifies the client; spoofed extras to the left are ignored.
      assert.deepEqual(await run(proxied, (i) => ({ 'X-Forwarded-For': `1.1.1.${i}, 203.0.113.7` })), [101, 101, 429]);
      assert.deepEqual(await run(proxied, (i) => ({ 'X-Forwarded-For': `203.0.113.${50 + i}` })), [101, 101, 101]);
    } finally {
      await Promise.all([direct.close(), proxied.close()]);
    }
  });

  it('SEC-T6e: limiter and address helpers', () => {
    let now = 0;
    const limiter = createRateLimiter({ capacity: 2, refillPerSecond: 1, now: () => now, sweepIntervalMs: 1e9 });
    assert.deepEqual([limiter.take('a'), limiter.take('a'), limiter.take('a'), limiter.take('b')], [true, true, false, true]);
    now = 1000;
    assert.equal(limiter.take('a'), true, 'one token per second comes back');
    assert.equal(limiter.take('a'), false);
    limiter.dispose();
    assert.throws(() => createRateLimiter({ capacity: 0, refillPerSecond: 1 }));

    // Overflow debt survives the table pressure that created it:
    // with room for one bucket, drained 'a' cannot be evicted, so
    // unknown keys share the overflow bucket and drain it. A
    // second later 'a' has refilled enough to evict - the table
    // could make room - but unknown keys keep sharing the
    // overflow bucket until it refills to full, instead of the
    // shared debt vanishing with the pressure. Only then does an
    // unknown key get a bucket of its own.
    let t = 0;
    const pressured = createRateLimiter({
      capacity: 2, refillPerSecond: 1, now: () => t, sweepIntervalMs: 1e9, maxClients: 1,
    });
    assert.deepEqual(
      [pressured.take('a'), pressured.take('a'), pressured.take('b'), pressured.take('c'), pressured.take('d')],
      [true, true, true, true, false],
      'unknown keys share and drain the overflow bucket under pressure',
    );
    t = 1000;
    assert.equal(pressured.take('e'), true, 'the refilled overflow token is shared, not a fresh bucket');
    assert.equal(pressured.take('f'), false, 'and the shared debt is not erased by the eased pressure');
    assert.equal(pressured.retryAfterSeconds('f'), 1, 'Retry-After reads the shared bucket');
    t = 3000;
    assert.deepEqual(
      [pressured.take('g'), pressured.take('g'), pressured.take('g')],
      [true, true, false],
      'once the overflow bucket is full again, an unknown key gets its own',
    );
    pressured.dispose();

    assert.equal(normalizeIp('::ffff:192.0.2.1'), '192.0.2.1');
    assert.equal(normalizeIp('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), normalizeIp('2001:db8:1:2::1'), 'one /64 is one client');
    assert.notEqual(normalizeIp('2001:db8:1:3::1'), normalizeIp('2001:db8:1:2::1'));
    assert.equal(clientIp({ socket: { remoteAddress: '10.0.0.1' }, headers: { 'x-forwarded-for': '9.9.9.9' } }, 0), '10.0.0.1');
    assert.equal(clientIp({ socket: { remoteAddress: '10.0.0.1' }, headers: { 'x-forwarded-for': '9.9.9.9' } }, 2), '10.0.0.1', 'chain shorter than the trusted hops');

    // The origin spelled into the page CSP: rebuilt from validated
    // parts, so a hostile Host header cannot inject policy text.
    const req = (headers, socket = {}) => ({ socket, headers });
    assert.equal(requestOrigin(req({ host: 'example.com:8080' })), 'http://example.com:8080');
    assert.equal(requestOrigin(req({ host: 'Example.COM.' })), 'http://example.com.', 'a name trailing dot is a distinct origin, kept');
    assert.equal(requestOrigin(req({ host: '[2001:db8::1]:8443' }, { encrypted: true })), 'https://[2001:db8::1]:8443');
    assert.equal(requestOrigin(req({ host: 'internal:3000', 'x-forwarded-host': 'proxy.example', 'x-forwarded-proto': 'https' }), 1), 'https://proxy.example');
    assert.equal(requestOrigin(req({ host: 'internal:3000', 'x-forwarded-host': 'proxy.example', 'x-forwarded-proto': 'https' }), 0), 'http://internal:3000', 'forwarded headers ignored without a trusted proxy');
    for (const host of ['evil.example; script-src *', 'a b.example', 'user@evil.example', 'evil.example:99999', 'evil.example:0', '-bad-.example', '']) {
      assert.equal(requestOrigin(req({ host })), null, `unspellable host refused: ${JSON.stringify(host)}`);
    }

    // Normalization: the spelled origin is the one a browser would
    // carry, whatever spelling the header used.
    assert.equal(requestOrigin(req({ host: 'example.com:80' })), 'http://example.com', 'default port dropped');
    assert.equal(requestOrigin(req({ host: 'example.com:443' }, { encrypted: true })), 'https://example.com', 'default https port dropped');
    assert.equal(requestOrigin(req({ host: 'example.com:443' })), 'http://example.com:443', 'a non-default port stays');
    assert.equal(requestOrigin(req({ host: '0x7f.1' })), 'http://127.0.0.1', 'hex IPv4 normalized');
    assert.equal(requestOrigin(req({ host: '0177.0.0.01:8080' })), 'http://127.0.0.1:8080', 'octal IPv4 normalized');
    assert.equal(requestOrigin(req({ host: '127.1' })), 'http://127.0.0.1', 'short IPv4 normalized');
    assert.equal(requestOrigin(req({ host: '127.0.0.1.' })), 'http://127.0.0.1', 'an IPv4 trailing dot is not part of the origin');
    assert.equal(requestOrigin(req({ host: '[0:0:0:0:0:0:0:1]' })), 'http://[::1]', 'IPv6 compressed');
    assert.equal(requestOrigin(req({ host: '[::ffff:127.0.0.1]' })), 'http://[::ffff:7f00:1]', 'IPv4-mapped tail in hex groups');
    assert.equal(requestOrigin(req({ host: 'm\u00fcnchen.de' })), 'http://xn--mnchen-3ya.de', 'IDN in punycode');
    const label63 = 'a'.repeat(63);
    assert.equal(requestOrigin(req({ host: `${label63}.example` })), `http://${label63}.example`, 'a 63-character label is allowed');
    const name253 = [label63, label63, label63, 'b'.repeat(61)].join('.');
    assert.equal(name253.length, 253);
    assert.equal(requestOrigin(req({ host: name253 })), `http://${name253}`, 'a 253-character name is allowed');
    assert.equal(requestOrigin(req({ host: `${name253}.` })), `http://${name253}.`, 'a 253-character name with a trailing dot is allowed');
    for (const host of [
      '::1', 'example.com:80:90', '[1::2::3]', '[::ffff:999.1.1.1]', '[fe80::1%25eth0]',
      'a_b.example', 'example..com', '.example.com', '999.1.1.1', '%65xample.com',
      `${'a'.repeat(64)}.example`, `${name253}x`,
    ]) {
      assert.equal(requestOrigin(req({ host })), null, `unspellable host refused: ${JSON.stringify(host)}`);
    }

    // A Host that cannot be a host at all is invalid, refused
    // 400 by the callers (hasInvalidHost): an empty hostname,
    // brackets that do not wrap the whole host, and '\', '?'
    // or '#', which the URL parser would cut the host at -
    // 'example.com\evil.com' was served 200 with the CSP
    // naming the truncated http://example.com origin. A
    // trusted X-Forwarded-Host is judged by the same split:
    // it spells no origin and matches no Origin, though the
    // request itself is refused only for its own Host header.
    for (const host of [
      '[]', ':8080', '[example.com]', '[127.0.0.1]', '[example.com', 'example.com]',
      'example.com\\evil.com', 'example.com#evil.com', 'example.com?evil.com',
    ]) {
      assert.equal(hasInvalidHost(req({ host })), true,
        `malformed Host is invalid: ${JSON.stringify(host)}`);
      assert.equal(requestOrigin(req({ host })), null,
        `malformed Host spells no origin: ${JSON.stringify(host)}`);
      assert.equal(
        requestOrigin(req({ host: 'internal:3000', 'x-forwarded-host': host }), 1), null,
        `malformed forwarded host spells no origin: ${JSON.stringify(host)}`);
      assert.equal(isSameSiteRequest(req({
        host: 'internal:3000', origin: 'http://example.com', 'x-forwarded-host': host,
      }), 1), false, `malformed forwarded host matches no Origin: ${JSON.stringify(host)}`);
    }
    // The routable spellings a browser would not put in an
    // origin stay routable: not invalid, simply origin-less.
    for (const host of ['a_b.example', '%65xample.com', '[::1]:8080']) {
      assert.equal(hasInvalidHost(req({ host })), false,
        `routable Host is not invalid: ${JSON.stringify(host)}`);
    }
    assert.equal(requestOrigin(req({ host: 'a_b.example' })), null,
      'an underscore host spells no origin');
    assert.equal(requestOrigin(req({ host: '%65xample.com' })), null,
      'a percent host spells no origin');

    // The hop count applies to X-Forwarded-Host / -Proto exactly as
    // to X-Forwarded-For: the rightmost trustedProxy entries are the
    // trusted segment, its leftmost entry is adopted, and a shorter
    // chain is not believed at all.
    const proxied = (headers) => req({ host: 'internal:3000', ...headers });
    assert.equal(
      requestOrigin(proxied({ 'x-forwarded-host': 'evil.example, real.example', 'x-forwarded-proto': 'https, http' }), 1),
      'http://real.example',
      'one trusted hop: the entry the proxy appended, not the spoofed one to its left',
    );
    assert.equal(
      requestOrigin(proxied({ 'x-forwarded-host': 'evil.example, real.example, inner.example', 'x-forwarded-proto': 'https, https, http' }), 2),
      'https://real.example',
      'two trusted hops: the leftmost of the trusted segment',
    );
    assert.equal(
      requestOrigin(proxied({ 'x-forwarded-host': 'only.example', 'x-forwarded-proto': 'https' }), 2),
      'http://internal:3000',
      'a chain shorter than the hop count is not believed (fail-closed)',
    );
    assert.equal(
      requestOrigin(proxied({ 'x-forwarded-host': 'a.example,,b.example', 'x-forwarded-proto': 'https' }), 1),
      'https://internal:3000',
      'an empty chain entry is not something an appending proxy produces',
    );
    assert.equal(isSecureRequest(proxied({ 'x-forwarded-proto': 'https, http' }), 1), false, 'HSTS follows the trusted segment, not the leftmost claim');
    assert.equal(isSecureRequest(proxied({ 'x-forwarded-proto': 'https' }), 2), false, 'a short proto chain does not earn HSTS');
    assert.equal(isSecureRequest(proxied({ 'x-forwarded-proto': 'https' }), 1), true);
    assert.equal(
      clientIp({ socket: { remoteAddress: '10.0.0.1' }, headers: { 'x-forwarded-for': '9.9.9.9,,8.8.8.8' } }, 1),
      '10.0.0.1',
      'an empty X-Forwarded-For entry voids the chain the same way',
    );
    // The same-site check reads the host through the same hop count.
    assert.equal(isSameSiteRequest(proxied({
      origin: 'https://real.example',
      'x-forwarded-host': 'evil.example, real.example',
      'x-forwarded-proto': 'https',
    }), 1), true, 'Origin compared against the trusted-segment host');
    assert.equal(isSameSiteRequest(proxied({
      origin: 'https://evil.example',
      'x-forwarded-host': 'evil.example, real.example',
      'x-forwarded-proto': 'https',
    }), 1), false, 'the spoofed entry to the left is not the host');
    // The scheme is compared against the request scheme - the
    // socket's, or the trusted X-Forwarded-Proto segment's - so
    // an http page on the same host does not reach the https
    // site, nor an https Origin a plain socket no trusted proxy
    // vouches for; a configured TLS-terminating proxy (the
    // https proto above) still matches over its plain socket.
    assert.equal(isSameSiteRequest(proxied({
      origin: 'http://real.example',
      'x-forwarded-host': 'real.example',
      'x-forwarded-proto': 'https',
    }), 1), false, 'an http Origin does not reach the https site');
    assert.equal(isSameSiteRequest(req({
      host: 'example.com', origin: 'https://example.com',
    })), false, 'an https Origin over a plain socket is another site');
    assert.equal(isSameSiteRequest(req({
      host: 'example.com', origin: 'https://example.com',
    }, { encrypted: true })), true, 'an https Origin on a TLS socket matches');
    assert.equal(isSameSiteRequest(req({
      host: 'example.com', origin: 'http://example.com',
    }, { encrypted: true })), false, 'an http Origin on a TLS socket is another site');
    // A Unicode IDN Host is the same site as the punycode Origin a
    // browser spells, directly and through a trusted forwarded
    // host: the expected host is normalized as requestOrigin
    // normalizes it, not compared raw against the URL parser's
    // spelling. The spellings domainToASCII does not read (an
    // IPv6 literal) and the routable underscore name keep
    // matching as they did.
    assert.equal(isSameSiteRequest(req({
      host: '例え.テスト', origin: 'http://xn--r8jz45g.xn--zckzah',
    })), true, 'Unicode IDN Host matches its punycode Origin');
    assert.equal(isSameSiteRequest(proxied({
      origin: 'https://xn--r8jz45g.xn--zckzah',
      'x-forwarded-host': '例え.テスト',
      'x-forwarded-proto': 'https',
    }), 1), true, 'Unicode IDN forwarded host matches its punycode Origin');
    assert.equal(isSameSiteRequest(req({
      host: '例え.テスト', origin: 'http://xn--mnchen-3ya.de',
    })), false, 'a different IDN is still another site');
    assert.equal(isSameSiteRequest(req({
      host: '[::1]:8080', origin: 'http://[::1]:8080',
    })), true, 'an IPv6 Host still matches');
    assert.equal(isSameSiteRequest(req({
      host: 'a_b.example', origin: 'http://a_b.example',
    })), true, 'an underscore Host still matches');
    // A percent-spelled Origin host is malformed, not
    // normalized into the site it decodes to: no browser
    // spells an Origin that way, and a percent Host spells
    // no origin above either. The canonical spellings the
    // parser normalization is left to - a loose IPv4 form
    // here - still match.
    assert.equal(isSameSiteRequest(req({
      host: 'example.com', origin: 'https://%65xample.com',
    })), false, 'a percent-spelled Origin host is refused');
    assert.equal(isSameSiteRequest(req({
      host: '127.0.0.1', origin: 'http://127%2e0%2e0%2e1',
    })), false, 'a percent-spelled Origin address is refused');
    assert.equal(isSameSiteRequest(req({
      host: '127.0.0.1', origin: 'http://0x7f.1',
    })), true, 'a loose IPv4 Origin still matches its address');
    // The requested host is judged the same way: a percent in
    // it - a percent spelling in a name, which domainToASCII
    // would decode, or a zone id in an IPv6 literal, which the
    // address normalization would drop - matches no Origin,
    // directly or through a trusted forwarded host, where the
    // canonical spellings above still match. Without an
    // Origin there is nothing to match and the request is
    // allowed as any other.
    assert.equal(isSameSiteRequest(req({
      host: 'exam%70le.com', origin: 'https://example.com',
    })), false, 'a percent-spelled Host matches no Origin');
    assert.equal(isSameSiteRequest(req({
      host: '[fe80::1%eth0]', origin: 'http://[fe80::1]',
    })), false, 'a zone-id Host matches no Origin');
    assert.equal(isSameSiteRequest(req({
      host: '[fe80::1%25eth0]', origin: 'http://[fe80::1]',
    })), false, 'an encoded zone-id Host matches no Origin');
    assert.equal(isSameSiteRequest(proxied({
      origin: 'https://example.com',
      'x-forwarded-host': 'exam%70le.com',
    }), 1), false, 'a percent-spelled forwarded host matches no Origin');
    assert.equal(isSameSiteRequest(req({
      host: 'exam%70le.com',
    })), true, 'a percent-spelled Host without Origin is allowed');
    // A name over 253 characters spells no origin above and
    // matches none here, however exactly the Origin repeats it;
    // the 253-character name itself still matches, trailing dot
    // and five-digit port included - the longest serialized
    // origin a browser spells. An Origin longer than that is
    // refused before the parse, even spelled with characters
    // IDNA mapping would erase into a listed name.
    assert.equal(isSameSiteRequest(req({
      host: name253, origin: `http://${name253}`,
    })), true, 'a 253-character Host matches its Origin');
    assert.equal(isSameSiteRequest(req({
      host: `${name253}x`, origin: `http://${name253}x`,
    })), false, 'a 254-character Host matches no Origin');
    assert.equal(isSameSiteRequest(req({
      host: `${name253}.:65535`, origin: `https://${name253}.:65535`,
    }, { encrypted: true })), true, 'the longest serialized origin still matches');
    assert.equal(isSameSiteRequest(req({
      host: 'example.com', origin: `http://${'\u00ad'.repeat(300)}example.com`,
    })), false, 'an over-long Origin is refused, mapping or not');

    // buildCsp spells the explicit origin next to 'self'.
    assert.match(buildCsp([], { selfOrigin: 'https://example.com:8443' }).header, /style-src 'self' https:\/\/example\.com:8443/);
  });

  it('SEC-T6e2: the forwarded-chain diagnostic judges each chain and names its own fallback', async () => {
    const req = (headers) => ({ socket: { remoteAddress: '10.0.0.1' }, headers });
    const complete = {
      'x-forwarded-for': '203.0.113.7, 198.51.100.2',
      'x-forwarded-host': 'real.example, inner.example',
      'x-forwarded-proto': 'https, http',
    };
    const chains = (headers, hops, sources = null) =>
      forwardedChainStatus(req(headers), hops, sources).map((issue) => `${issue.chain}:${issue.status}`);
    assert.deepEqual(chains(complete, 2), [], 'all three chains match the hop count');
    assert.deepEqual(chains({ ...complete, 'x-forwarded-host': 'inner.example' }, 2),
      ['x-forwarded-host:short'], 'a short host chain is its own issue, identity untouched');
    assert.deepEqual(chains({ ...complete, 'x-forwarded-proto': 'https' }, 2),
      ['x-forwarded-proto:short'], 'and so is a short proto chain');
    const noHost = { ...complete };
    delete noHost['x-forwarded-host'];
    const hostIssue = forwardedChainStatus(req(noHost), 2);
    assert.deepEqual(hostIssue.map((issue) => `${issue.chain}:${issue.status}`),
      ['x-forwarded-host:missing'], 'no host chain at all');
    assert.match(hostIssue[0].fallback, /requested host falls back/,
      'the host fallback is named, not client identity');
    assert.doesNotMatch(hostIssue[0].fallback, /client identity/);
    const noProto = { ...complete };
    delete noProto['x-forwarded-proto'];
    assert.deepEqual(chains(noProto, 2), ['x-forwarded-proto:missing'], 'no proto chain at all');
    assert.deepEqual(chains({ ...complete, 'x-forwarded-host': 'real.example,,inner.example' }, 2),
      ['x-forwarded-host:short'], 'an empty host entry voids its chain');
    assert.deepEqual(chains({ ...complete, 'x-forwarded-for': 'not-an-ip, 198.51.100.2' }, 2),
      ['x-forwarded-for:invalid-entry'], 'the trusted for entry is still judged as an address');
    assert.deepEqual(chains({ ...complete, 'x-forwarded-host': 'not a host, inner.example' }, 2),
      ['x-forwarded-host:invalid-entry'], 'the trusted host entry is judged as a host');
    assert.deepEqual(chains({ ...complete, 'x-forwarded-proto': 'gopher, http' }, 2),
      ['x-forwarded-proto:invalid-entry'], 'the trusted proto entry is judged as a scheme');
    assert.deepEqual(chains({ ...complete, 'x-forwarded-proto': 'HTTPS, http' }, 2),
      [], 'the scheme is read lowercased, so either case is believed');
    assert.deepEqual(chains({ ...complete, 'x-forwarded-host': 'exam%70le.com, inner.example' }, 2),
      [], 'a percent-spelled host is a host, though it spells no origin');
    assert.deepEqual(chains({}, 2),
      ['x-forwarded-for:missing', 'x-forwarded-host:missing', 'x-forwarded-proto:missing'],
      'every missing chain is named, not just the first');
    assert.deepEqual(chains(complete, 0),
      ['x-forwarded-for:unconfigured', 'x-forwarded-host:unconfigured', 'x-forwarded-proto:unconfigured'],
      'chains arriving with no hop count configured');
    assert.deepEqual(chains({ 'x-real-ip': '203.0.113.7' }, 0), ['x-real-ip:unconfigured'],
      'a header that is never read is named as itself');
    assert.deepEqual(chains({ via: '1.1 proxy.example' }, 0), ['via:unconfigured'],
      'Via alone also says a proxy is likely in front');
    assert.deepEqual(chains({}, 0), []);
    assert.deepEqual(chains(complete, 2, [parseCidr('192.0.2.0/24')]), ['source:untrusted-source'],
      'an untrusted source voids every chain at once');

    // The advice is per status: each mismatch has a different
    // fix, and the generic line this replaced sent half of
    // them the wrong way.
    const adviceOf = (headers, hops, sources = null) =>
      forwardedChainStatus(req(headers), hops, sources)[0].advice;
    assert.match(adviceOf({ 'x-forwarded-for': '203.0.113.7' }, 0),
      /set TRUSTED_PROXY to the number of proxies/,
      'unconfigured: set the hop count if a proxy is really there');
    assert.match(adviceOf({ 'x-real-ip': '203.0.113.7' }, 0),
      /x-real-ip is never read.*append X-Forwarded-For, X-Forwarded-Host and X-Forwarded-Proto/s,
      'a never-read header does not become read by setting the hop count');
    assert.match(hostIssue[0].advice,
      /append X-Forwarded-Host.*cannot reach this server directly/s,
      'missing: the proxy appends it, or the client bypassed the proxy');
    assert.match(adviceOf({ ...complete, 'x-forwarded-host': 'inner.example' }, 2),
      /appends its own X-Forwarded-Host entry.*does not exceed/s,
      'short: every proxy appends, and the count is not too high');
    assert.match(adviceOf(complete, 2, [parseCidr('192.0.2.0/24')]),
      /TRUSTED_PROXY_SOURCES names the reverse proxies' own address ranges/,
      'untrusted-source: fix the source ranges, not the chains');
    assert.match(adviceOf({ ...complete, 'x-forwarded-for': 'not-an-ip, 198.51.100.2' }, 2),
      /append the client IP address itself/,
      'invalid-entry: the trusted entry must be an address');
    assert.match(adviceOf({ ...complete, 'x-forwarded-host': 'not a host, inner.example' }, 2),
      /append the requested host itself to X-Forwarded-Host/,
      'invalid-entry host: append the requested host');
    assert.match(adviceOf({ ...complete, 'x-forwarded-proto': 'gopher, http' }, 2),
      /append the scheme it terminated to X-Forwarded-Proto, http or https/,
      'invalid-entry proto: append http or https');

    // The gateway log says the same, per chain: a missing host
    // chain must not be reported as an identity fallback.
    const app = await start({ trustedProxy: 1 });
    const logged = [];
    const originalWarn = console.warn;
    console.warn = (...args) => logged.push(args.map(String).join(' '));
    try {
      resetMetrics();
      const attempt = await wispAttempt(app.port, {
        headers: { 'X-Forwarded-For': '203.0.113.7' },
      });
      assert.equal(attempt.status, 101);
      await closeWs(attempt.ws);
    } finally {
      console.warn = originalWarn;
      await app.close();
    }
    const output = logged.join('\n');
    assert.match(output, /x-forwarded-host.*missing.*requested host falls back/);
    assert.match(output, /x-forwarded-proto.*missing.*scheme falls back/);
    assert.match(output, /append X-Forwarded-Host/,
      'the log carries the advice for the status, not a generic line');
    assert.doesNotMatch(output, /client identity falls back/,
      'identity was believed and is not reported as falling back');
    const snapshot = metricsSnapshot();
    assert.equal(snapshot.forwarded_chain_x_forwarded_host_missing, 1);
    assert.equal(snapshot.forwarded_chain_x_forwarded_proto_missing, 1);
    assert.equal(snapshot.forwarded_chain_x_forwarded_for_missing, undefined);
    resetMetrics();
  });
});
