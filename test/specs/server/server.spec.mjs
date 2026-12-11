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
import WebSocket from 'ws';
import { covers } from '../../support/traceability.mjs';
import { createServer } from '../../../src/server/create-server.js';
import { readConfig } from '../../../src/server/config.js';
import { buildShellPages } from '../../../src/server/pages/page-registry.js';
import { createRateLimiter } from '../../../src/server/rate-limit.js';
import { normalizeIp, clientIp, isLocalUser } from '../../../src/server/request-guard.js';

async function start({ trustedProxy, local = false, testOnly = {} } = {}) {
  // Rate limiting is off unless a test supplies its own limit.
  const app = createServer({ trustedProxy, local, testOnly: { disableRateLimit: !testOnly.rateLimit, ...testOnly } });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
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

/*
 * Wisp over a real WebSocket, speaking just enough of the protocol
 * (src/server/wisp/packet.js): a packet is a type byte, a little-endian
 * uint32 stream id, then the payload. CONNECT (0x01) carries the stream
 * type (TCP = 0x01), a little-endian uint16 port and the hostname; DATA
 * (0x02) carries raw bytes; CLOSE (0x04) carries one reason byte
 * (HostBlocked = 0x48). No Sec-WebSocket-Protocol header is sent, so the
 * server speaks Wisp v1: it opens with a CONTINUE (0x03) on stream 0 and
 * then accepts CONNECT packets.
 */
const WISP = { CONNECT: 0x01, DATA: 0x02, CONTINUE: 0x03, CLOSE: 0x04, TCP: 0x01, HOST_BLOCKED: 0x48 };

function wispPacket(type, streamId, payload) {
  const packet = Buffer.alloc(5 + payload.length);
  packet[0] = type;
  packet.writeUInt32LE(streamId, 1);
  payload.copy(packet, 5);
  return packet;
}

function connectPacket(streamId, hostname, port) {
  const host = Buffer.from(hostname);
  const payload = Buffer.alloc(3 + host.length);
  payload[0] = WISP.TCP;
  payload.writeUInt16LE(port, 1);
  host.copy(payload, 3);
  return wispPacket(WISP.CONNECT, streamId, payload);
}

/*
 * One WebSocket upgrade attempt to /wisp/ (or `path`) with exact control of
 * the Host header and of extra headers, as another machine's browser would
 * send it. Resolves { status: 101, ws } when the upgrade is accepted, or
 * { status, headers } with the refusal the gateway answered.
 */
function wispAttempt(port, { host = `127.0.0.1:${port}`, headers = {}, path = '/wisp/' } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { Host: host, ...headers } });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`Wisp upgrade to ${path} neither opened nor was refused`));
    }, 5000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve({ status: 101, ws });
    });
    ws.once('unexpected-response', (_req, res) => {
      clearTimeout(timer);
      res.resume();
      resolve({ status: res.statusCode, headers: res.headers });
    });
    ws.once('error', (err) => {
      // A refused upgrade also surfaces as an error after the response;
      // unexpected-response above has already settled those.
      clearTimeout(timer);
      reject(err);
    });
  });
}

function closeWs(ws) {
  return new Promise((resolve) => {
    if (ws.readyState === WebSocket.CLOSED) return resolve();
    ws.once('close', resolve);
    ws.close();
    setTimeout(() => {
      ws.terminate();
      resolve();
    }, 1000).unref();
  });
}

/*
 * Opens a Wisp connection and asks it for a TCP stream to
 * hostname:targetPort, then sends a plain HTTP request over the stream.
 * Resolves { body, closeReason }: body is what came back over the stream
 * (the target's HTTP response when the stream was allowed), closeReason
 * is the CLOSE reason byte when the stream was refused or ended.
 */
async function wispFetch(port, hostname, targetPort, options = {}) {
  const attempt = await wispAttempt(port, options);
  assert.equal(attempt.status, 101, 'the Wisp upgrade itself is accepted');
  const ws = attempt.ws;
  try {
    return await new Promise((resolve, reject) => {
      let body = '';
      const timer = setTimeout(() => reject(new Error(`Wisp stream to ${hostname}:${targetPort} never answered (body so far: ${JSON.stringify(body)})`)), 5000);
      const done = (closeReason) => {
        clearTimeout(timer);
        resolve({ body, closeReason });
      };
      ws.on('message', (data) => {
        const packet = Buffer.from(data);
        const type = packet[0];
        const streamId = packet.readUInt32LE(1);
        if (type === WISP.CONTINUE && streamId === 0) {
          // the server's opening CONTINUE; the CONNECT below is already sent
        } else if (type === WISP.DATA && streamId === 1) {
          body += packet.subarray(5).toString();
          if (body.includes('hello')) done(null);
        } else if (type === WISP.CLOSE && streamId === 1) {
          done(packet[5]);
        }
      });
      ws.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      // Sent without waiting for the opening CONTINUE (which can arrive
      // before a handler could be attached): the server queues packets
      // until its setup has finished.
      ws.send(connectPacket(1, hostname, targetPort));
      ws.send(wispPacket(WISP.DATA, 1, Buffer.from('GET / HTTP/1.1\r\nHost: target\r\nConnection: close\r\n\r\n')));
    });
  } finally {
    await closeWs(ws);
  }
}

/** Raw HTTP request with an exact request-target (fetch would normalise "/../"). */
function rawGet(port, target) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: target }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    }).on('error', reject);
  });
}

describe('server: createServer', () => {
  it('SRV-T1: the person on this machine may reach local addresses, anyone else is refused', async () => {
    covers('SRV-T1', ['SERVER-CREATE']);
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

  it('SRV-T1: behind a trusted reverse proxy nobody may reach local addresses', async () => {
    covers('SRV-T1b', ['SERVER-CREATE']);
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

  it('SRV-T1: the test-only switch and local mode let everyone reach local addresses', async () => {
    covers('SRV-T1d-switch', ['SERVER-CREATE']);
    const target = await startTarget();
    const open = await start({ testOnly: { allowLocalTargets: true } });
    const local = await start({ local: true });
    try {
      const asStranger = { headers: { 'X-Forwarded-For': '203.0.113.9' }, host: 'proxy.example.com' };
      const res = await wispFetch(open.port, '127.0.0.1', target.port, asStranger);
      assert.match(res.body, /hello/, 'testOnly.allowLocalTargets');
      const localRes = await wispFetch(local.port, '127.0.0.1', target.port, asStranger);
      assert.match(localRes.body, /hello/, 'local mode (LOCAL=1 / start:local)');
    } finally {
      await Promise.all([open.close(), local.close(), target.close()]);
    }
  });

  it('SRV-T1: isLocalUser needs a loopback connection, a loopback Host and no sign of a reverse proxy', () => {
    covers('SRV-T1e', ['SERVER-CREATE']);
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
    for (const header of ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'forwarded', 'x-real-ip']) {
      assert.equal(isLocalUser(req('127.0.0.1', 'localhost:8080', { [header]: 'x' })), false, header);
    }
    assert.equal(isLocalUser(req('127.0.0.1', 'localhost:8080'), 1), false, 'TRUSTED_PROXY=1');
    assert.equal(isLocalUser({ headers: { host: 'localhost' } }), false, 'no socket');
  });

  it('SRV-T1: the proxy endpoint is the /wisp/ upgrade only; plain HTTP and /bare/ are 404', async () => {
    covers('SRV-T1c', ['SERVER-CREATE']);
    const app = await start();
    try {
      for (const p of ['/wisp/', '/wisp', '/bare/', '/bare/v3/']) {
        const res = await rawGet(app.port, p);
        assert.equal(res.status, 404, `plain HTTP ${p}`);
        assert.deepEqual(JSON.parse(res.body), { error: 'not found' }, p);
      }
      // An upgrade anywhere but /wisp/ is refused (the socket is destroyed,
      // so the attempt fails instead of opening).
      for (const path of ['/bare/', '/bare/v3/', '/wisp', '/container.html']) {
        await assert.rejects(wispAttempt(app.port, { path }), undefined, `upgrade ${path} must not open`);
      }
      const ok = await wispAttempt(app.port);
      assert.equal(ok.status, 101, 'the /wisp/ upgrade opens');
      await closeWs(ok.ws);
    } finally {
      await app.close();
    }
  });

  it('SRV-T1: error responses do not carry server-side stack traces or file paths', async () => {
    covers('SRV-T1d', ['SERVER-CREATE']);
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
    covers('SRV-T2', ['SERVER-CREATE']);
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
    assert.equal(count('TCPServerWrap'), before.tcp, 'no listening socket may remain');
    assert.ok(count('Timeout') <= before.timeout, 'no timer may remain');
  });
});

describe('server: configuration', () => {
  it('SRV-T3: PORT is validated', () => {
    covers('SRV-T3', ['SERVER-CONFIG']);
    for (const bad of ['', 'abc', '-1', '65536', '80.5', ' 8080', '8080 ', '0x50', '1e3']) {
      assert.throws(() => readConfig({ PORT: bad }), /PORT/, JSON.stringify(bad));
    }
    assert.equal(readConfig({ PORT: '8080' }).port, 8080);
    assert.equal(readConfig({ PORT: '0' }).port, 0);
    assert.equal(readConfig({ PORT: '65535' }).port, 65535);
    assert.equal(readConfig({}).port, 8080, 'unset means the default');
  });

  it('SRV-T3: TRUSTED_PROXY is validated', () => {
    covers('SRV-T3b', ['SERVER-CONFIG']);
    assert.equal(readConfig({}).trustedProxy, 0);
    assert.equal(readConfig({ TRUSTED_PROXY: '1' }).trustedProxy, 1);
    for (const bad of ['', 'yes', '-1', '11', '1.5']) {
      assert.throws(() => readConfig({ TRUSTED_PROXY: bad }), /TRUSTED_PROXY/, JSON.stringify(bad));
    }
  });

  it('SRV-T3: LOCAL=1 is local mode and defaults HOST to loopback; anything else is off', () => {
    covers('SRV-T3c', ['SERVER-CONFIG']);
    assert.equal(readConfig({}).local, false);
    assert.equal(readConfig({}).host, undefined, 'no HOST and not local: every interface');
    assert.deepEqual(
      (({ local, host }) => ({ local, host }))(readConfig({ LOCAL: '1' })),
      { local: true, host: '127.0.0.1' },
      'start:local binds loopback unless HOST says otherwise'
    );
    assert.equal(readConfig({ LOCAL: '1', HOST: '0.0.0.0' }).host, '0.0.0.0', 'an explicit HOST wins');
    for (const off of ['0', '', 'true', 'yes']) {
      assert.equal(readConfig({ LOCAL: off }).local, false, `LOCAL=${JSON.stringify(off)} is off`);
      assert.equal(readConfig({ LOCAL: off }).host, undefined);
    }
  });
});

describe('server: routing', () => {
  it('SRV-T4: unknown paths are a JSON 404 and source files are not exposed', async () => {
    covers('SRV-T4', ['SERVER-ROUTES']);
    covers('S-01', ['SERVER-NO-LEGACY-ROUTE']);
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
    covers('SRV-T4b', ['SERVER-ROUTES']);
    const app = await start();
    try {
      for (const p of ['/container.html', '/CONTAINER.HTML', '/internal/newtab.html', '/']) {
        const res = await rawGet(app.port, p);
        assert.equal(res.status, 200, p);
        assert.ok(res.headers['content-security-policy'], `${p} must carry the CSP`);
      }
      for (const p of ['/contain%65r.html', '/internal/newtab%2ehtml', '/internal/missing.html']) {
        assert.equal((await rawGet(app.port, p)).status, 404, p);
      }
      assert.equal((await rawGet(app.port, '/assets/js/common/config.js')).status, 200);
    } finally {
      await app.close();
    }
  });

  it('SRV-T5: dropped connections do not stop the server', async () => {
    covers('SRV-T5', ['SERVER-NETWORK-ERRORS']);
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
  function pagesFrom(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-assets-'));
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), content);
    }
    return dir;
  }
  const page = (body, head = '') => `<!doctype html><html><head><title>t</title>${head}</head><body>${body}</body></html>`;

  it('SRV-T6: a normal page gets integrity, a hash-only CSP and the meta copy', () => {
    covers('SRV-T6', ['SERVER-SHELL-ASSETS']);
    const dir = pagesFrom({ 'index.html': page('<script src="/a.js"></script><script src="b.js" defer></script>'), 'a.js': 'var a=1;', 'b.js': 'var b=2;' });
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

  it('SRV-T6: anything that could not run under the CSP stops the start-up', () => {
    covers('SRV-T6b', ['SERVER-SHELL-ASSETS']);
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
      const dir = pagesFrom({ 'index.html': html, 'a.js': 'x', '../secret.js': 'x' });
      assert.throws(() => buildShellPages({ publicDir: dir }), pattern, label);
    }
  });

  it('SRV-T6: the real pages build', () => {
    covers('SRV-T6c', ['SERVER-SHELL-ASSETS']);
    const { pages } = buildShellPages({ publicDir: new URL('../../../public', import.meta.url).pathname });
    assert.ok(pages.size >= 5);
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
    covers('SEC-T6', ['SECURITY-WISP-GUARD']);
    const app = await start({ testOnly: { rateLimit: { capacity: 5, refillPerSecond: 0.5 } } });
    try {
      const statuses = [];
      for (let i = 0; i < 8; i++) statuses.push((await attemptStatus(app.port)).status);
      assert.deepEqual(statuses, [101, 101, 101, 101, 101, 429, 429, 429]);
      const limited = await attemptStatus(app.port);
      assert.equal(limited.status, 429);
      assert.ok(Number(limited.headers['retry-after']) >= 1, 'Retry-After is sent');
      assert.equal((await fetch(`${app.base}/container.html`)).status, 200, 'pages are not rate limited');
      assert.equal((await rawGet(app.port, '/wisp/')).status, 404, 'plain HTTP /wisp/ is not the proxy endpoint');
    } finally {
      await app.close();
    }
  });

  it('SEC-T6: local mode has no rate limit', async () => {
    covers('SEC-T6', ['SECURITY-WISP-GUARD']);
    const app = await start({ local: true, testOnly: { rateLimit: { capacity: 1, refillPerSecond: 0.01 } } });
    try {
      for (let i = 0; i < 3; i++) {
        assert.equal((await attemptStatus(app.port)).status, 101, `connection ${i + 1}`);
      }
    } finally {
      await app.close();
    }
  });

  it('SEC-T6: another site\'s Origin gets 403; the same site and no Origin are served', async () => {
    covers('SEC-T6b', ['SECURITY-WISP-GUARD']);
    const app = await start();
    try {
      const status = async (headers) => (await attemptStatus(app.port, { headers })).status;
      assert.equal(await status({ Origin: 'https://evil.example' }), 403);
      assert.equal(await status({ Origin: 'null' }), 403);
      assert.equal(await status({ Origin: `http://127.0.0.1:${app.port + 1}` }), 403, 'same host, other port');
      assert.equal(await status({ 'Sec-Fetch-Site': 'cross-site' }), 403);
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

  it('SEC-T6: a refused upgrade does not spend a rate-limit token', async () => {
    covers('SEC-T6c', ['SECURITY-WISP-GUARD']);
    const app = await start({ testOnly: { rateLimit: { capacity: 2, refillPerSecond: 0.1 } } });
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

  it('SEC-T6: simultaneous connections per client are capped at 8', async () => {
    covers('SEC-T6f', ['SECURITY-WISP-GUARD']);
    const app = await start();
    const open = [];
    try {
      for (let i = 0; i < 8; i++) {
        const attempt = await wispAttempt(app.port);
        assert.equal(attempt.status, 101, `connection ${i + 1}`);
        open.push(attempt.ws);
      }
      assert.equal((await attemptStatus(app.port)).status, 429, 'the ninth simultaneous connection');
      // Closing one frees its slot (the server notices asynchronously).
      await closeWs(open.pop());
      const deadline = Date.now() + 5000;
      let status = 429;
      while (Date.now() < deadline && status === 429) {
        const attempt = await wispAttempt(app.port);
        status = attempt.status;
        if (attempt.ws) open.push(attempt.ws);
        else await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(status, 101, 'a slot freed by closing can be reused');
    } finally {
      await Promise.all(open.map(closeWs));
      await app.close();
    }
  });

  it('SEC-T6: X-Forwarded-For is believed only behind a trusted proxy', async () => {
    covers('SEC-T6d', ['SECURITY-WISP-GUARD']);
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

  it('SEC-T6: limiter and address helpers', () => {
    covers('SEC-T6e', ['SECURITY-WISP-GUARD']);
    let now = 0;
    const limiter = createRateLimiter({ capacity: 2, refillPerSecond: 1, now: () => now, sweepIntervalMs: 1e9 });
    assert.deepEqual([limiter.take('a'), limiter.take('a'), limiter.take('a'), limiter.take('b')], [true, true, false, true]);
    now = 1000;
    assert.equal(limiter.take('a'), true, 'one token per second comes back');
    assert.equal(limiter.take('a'), false);
    limiter.dispose();
    assert.throws(() => createRateLimiter({ capacity: 0, refillPerSecond: 1 }));

    assert.equal(normalizeIp('::ffff:192.0.2.1'), '192.0.2.1');
    assert.equal(normalizeIp('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), normalizeIp('2001:db8:1:2::1'), 'one /64 is one client');
    assert.notEqual(normalizeIp('2001:db8:1:3::1'), normalizeIp('2001:db8:1:2::1'));
    assert.equal(clientIp({ socket: { remoteAddress: '10.0.0.1' }, headers: { 'x-forwarded-for': '9.9.9.9' } }, 0), '10.0.0.1');
    assert.equal(clientIp({ socket: { remoteAddress: '10.0.0.1' }, headers: { 'x-forwarded-for': '9.9.9.9' } }, 2), '10.0.0.1', 'chain shorter than the trusted hops');
  });
});
