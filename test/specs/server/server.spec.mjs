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
import { covers } from '../../support/traceability.mjs';
import { WISP, wispAttempt, wispFetch, closeWs } from '../../support/wisp-client.mjs';
import { createServer } from '../../../src/server/create-server.js';
import { readConfig } from '../../../src/server/config.js';
import { buildShellPages } from '../../../src/server/pages/page-registry.js';
import { createRateLimiter } from '../../../src/server/rate-limit.js';
import { clientIp, isLocalUser, isSameSiteRequest, isSecureRequest, requestOrigin } from '../../../src/server/request-guard.js';
import { buildCsp } from '../../../src/server/pages/csp.js';
import { normalizeIp } from '../../../src/server/ip-address.js';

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

/** Raw HTTP request with an exact request-target (fetch would normalise "/../"). */
function rawGet(port, target) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: target }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.setTimeout(30000, () => req.destroy(new Error(`GET ${target} timed out`)));
    req.on('error', reject);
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

  it('SRV-T1b: behind a trusted reverse proxy nobody may reach local addresses', async () => {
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

  it('SRV-T1d-switch: the test-only switch and local mode let everyone reach local addresses', async () => {
    covers('SRV-T1d-switch', ['SERVER-CREATE']);
    const target = await startTarget();
    const open = await start({ testOnly: { allowLocalTargets: true } });
    const local = await start({ local: true });
    try {
      const asStranger = { headers: { 'X-Forwarded-For': '203.0.113.9' }, host: 'proxy.example.com' };
      const res = await wispFetch(open.port, '127.0.0.1', target.port, asStranger);
      assert.match(res.body, /hello/, 'testOnly.allowLocalTargets');
      const localRes = await wispFetch(local.port, '127.0.0.1', target.port, asStranger);
      assert.match(localRes.body, /hello/, 'local mode (start:local)');
    } finally {
      await Promise.all([open.close(), local.close(), target.close()]);
    }
  });

  it('SRV-T1e: isLocalUser needs a loopback connection, a loopback Host and no sign of a reverse proxy', () => {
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

  it('SRV-T1c: the proxy endpoint is the /wisp/ upgrade only; plain HTTP and /bare/ are 404', async () => {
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

  it('SRV-T1d: error responses do not carry server-side stack traces or file paths', async () => {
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

  it('SRV-T3: local mode comes from the argument, never the environment', () => {
    covers('SRV-T3c', ['SERVER-CONFIG']);
    assert.equal(readConfig({}).local, false);
    assert.equal(readConfig({}).host, undefined, 'no HOST and not local: every interface');
    assert.deepEqual(
      (({ local, host }) => ({ local, host }))(readConfig({}, { local: true })),
      { local: true, host: '127.0.0.1' },
      'start:local binds loopback by default'
    );
    assert.equal(readConfig({ HOST: '::1' }, { local: true }).host, '::1', 'an explicit loopback HOST is honoured');
    for (const host of ['0.0.0.0', '192.168.1.5', 'example.com']) {
      assert.throws(() => readConfig({ HOST: host }, { local: true }), /loopback/, `local mode with HOST=${host} is refused`);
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
  it('SRV-T4: unknown paths are a JSON 404 and source files are not exposed', async () => {
    covers('SRV-T4', ['SERVER-ROUTES']);
    covers('S-01b', ['SERVER-UNKNOWN-ROUTE-404']);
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
    const app = await start({ testOnly: { rateLimit: { capacity: 5, refillPerSecond: 0.01 } } });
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

  it('SEC-T6l: local mode has no rate limit', async () => {
    covers('SEC-T6l', ['SECURITY-WISP-GUARD']);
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

  it('SEC-T6c: a refused upgrade does not spend a rate-limit token', async () => {
    covers('SEC-T6c', ['SECURITY-WISP-GUARD']);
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

  it('SEC-T6f: simultaneous connections per client are capped at 32', async () => {
    covers('SEC-T6f', ['SECURITY-WISP-GUARD']);
    const app = await start();
    const open = [];
    try {
      for (let i = 0; i < 32; i++) {
        const attempt = await wispAttempt(app.port);
        assert.equal(attempt.status, 101, `connection ${i + 1}`);
        open.push(attempt.ws);
      }
      assert.equal((await attemptStatus(app.port)).status, 429, 'the 33rd simultaneous connection');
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
      await Promise.all(open.map(closeWs));
      await app.close();
    }
  });

  it('SEC-T6d: X-Forwarded-For is believed only behind a trusted proxy', async () => {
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

  it('SEC-T6e: limiter and address helpers', () => {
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

    // The origin spelled into the page CSP: rebuilt from validated
    // parts, so a hostile Host header cannot inject policy text.
    const req = (headers, socket = {}) => ({ socket, headers });
    assert.equal(requestOrigin(req({ host: 'example.com:8080' })), 'http://example.com:8080');
    assert.equal(requestOrigin(req({ host: 'Example.COM.' })), 'http://example.com');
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
    assert.equal(requestOrigin(req({ host: '[0:0:0:0:0:0:0:1]' })), 'http://[::1]', 'IPv6 compressed');
    assert.equal(requestOrigin(req({ host: '[::ffff:127.0.0.1]' })), 'http://[::ffff:7f00:1]', 'IPv4-mapped tail in hex groups');
    assert.equal(requestOrigin(req({ host: 'm\u00fcnchen.de' })), 'http://xn--mnchen-3ya.de', 'IDN in punycode');
    const label63 = 'a'.repeat(63);
    assert.equal(requestOrigin(req({ host: `${label63}.example` })), `http://${label63}.example`, 'a 63-character label is allowed');
    const name253 = [label63, label63, label63, 'b'.repeat(61)].join('.');
    assert.equal(name253.length, 253);
    assert.equal(requestOrigin(req({ host: name253 })), `http://${name253}`, 'a 253-character name is allowed');
    for (const host of [
      '::1', 'example.com:80:90', '[1::2::3]', '[::ffff:999.1.1.1]', '[fe80::1%25eth0]',
      'a_b.example', 'example..com', '.example.com', '999.1.1.1', '%65xample.com',
      `${'a'.repeat(64)}.example`, `${name253}x`,
    ]) {
      assert.equal(requestOrigin(req({ host })), null, `unspellable host refused: ${JSON.stringify(host)}`);
    }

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
    }), 1), true, 'Origin compared against the trusted-segment host');
    assert.equal(isSameSiteRequest(proxied({
      origin: 'https://evil.example',
      'x-forwarded-host': 'evil.example, real.example',
    }), 1), false, 'the spoofed entry to the left is not the host');

    // buildCsp asserts the origin shape it interpolates.
    assert.match(buildCsp([], { selfOrigin: 'https://example.com:8443' }).header, /style-src 'self' https:\/\/example\.com:8443/);
    for (const selfOrigin of ['https://example.com; script-src *', 'example.com', 'https://exa mple.com', "'self'", 'https://example.com/path']) {
      assert.throws(() => buildCsp([], { selfOrigin }), TypeError, `unspellable selfOrigin refused: ${selfOrigin}`);
    }
  });
});
