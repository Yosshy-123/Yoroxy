/*
 * Network-boundary behaviour against a raw TCP upstream, so the
 * answers are byte-exact (a truncated body, a redirect with no
 * Location, a header past the transport's limit):
 *   NET-T3  an IPv6 literal destination opens (Host header intact);
 *           a body cut short of its Content-Length, and a chunked
 *           body with no terminating chunk, reject on read and land
 *           a navigation on the invalid-response error page; a
 *           redirect loop lands on the redirect-loop error page; a
 *           redirect status with no Location renders its body; a
 *           site's own 500 whose body begins with the controller's
 *           failure text stands as the site's answer; duplicate
 *           response headers combine and the policy headers
 *           (Set-Login, Origin-Agent-Cluster,
 *           Service-Worker-Allowed, Timing-Allow-Origin among
 *           them) are deleted; a blocked port and a refused
 *           connection are named as such on the error page; a
 *           cacheable response is fetched again (no HTTP cache)
 *           and a response header block past roughly 100 KiB fails
 *           (the transport's limit), both as README states
 *   NET-T4  a destination that accepts and then says nothing fails
 *           as a timeout instead of loading without bound
 *   NET-T5  a 304 answer settles a fetch, an XMLHttpRequest and an
 *           image load instead of hanging them, and a navigation
 *           to one stays on the page showing; a 3xx that is not a
 *           redirect the browser follows (300, 305, 306, a
 *           redirect status with no Location or an empty one)
 *           stands with its own status and body; a redirect hop
 *           keeps the Origin and Referer a browser sends; an
 *           only-if-cached fetch is refused without reaching the
 *           site, there being no HTTP cache to answer it; the
 *           revalidating cache modes write the Cache-Control (and
 *           Pragma) a browser writes when it goes to the network,
 *           a header the page set standing as written; a 101
 *           answer to a fetch fails at once and a navigation to
 *           one lands on the error page; a sendBeacon follows
 *           its 302 and 307 redirects to the sink, body and
 *           method as a browser sends them
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {
  activeFrame, tabsInfo, typeAddress, withShellTest,
} from '../support/shell.mjs';
import { assertStable, pollUntil } from '../support/stable.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function startUpstream() {
  const hits = [];
  const requests = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.on('data', (data) => {
      buffer += data;
      const headEnd = buffer.indexOf('\r\n\r\n');
      if (headEnd < 0) return;
      const head = buffer.slice(0, headEnd);
      const length = Number(
        /^content-length: (\d+)$/im.exec(head)?.[1] || 0);
      if (buffer.length < headEnd + 4 + length) return;
      const path = head.split(' ')[1];
      const host = /^host: (.*)$/im.exec(head)?.[1]?.trim() || '';
      requests.push({
        method: head.split(' ')[0],
        path,
        origin: /^origin: (.*)$/im.exec(head)?.[1]?.trim() || null,
        referer: /^referer: (.*)$/im.exec(head)?.[1]?.trim() || null,
        cacheControl:
          /^cache-control: (.*)$/im.exec(head)?.[1]?.trim() || null,
        pragma: /^pragma: (.*)$/im.exec(head)?.[1]?.trim() || null,
        body: buffer.slice(headEnd + 4, headEnd + 4 + length),
      });
      buffer = '';
      hits.push(path);
      const send = (text) => socket.end(text);
      const page = (title, body) =>
        `HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n` +
        `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
      if (path === '/ok') {
        send(page('OK', '<title>OK</title><body>hello-ok</body>'));
      } else if (path === '/host') {
        send(page('Host', `<title>Host</title><body>${host}</body>`));
      } else if (path === '/trunc') {
        send('HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n' +
          'Content-Length: 1000\r\n\r\n<title>Trunc</title><body>' +
          'x'.repeat(80));
      } else if (path === '/chunk-trunc') {
        send('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n' +
          'Transfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n');
      } else if (path === '/loop') {
        send('HTTP/1.1 302 Found\r\nLocation: /loop\r\n' +
          'Content-Length: 0\r\n\r\n');
      } else if (path === '/redir-noloc') {
        const body = '<title>NoLoc</title><body>noloc-body</body>';
        send('HTTP/1.1 302 Found\r\nContent-Type: text/html\r\n' +
          `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      } else if (path === '/site500') {
        const body = 'Internal Service Worker Error: ours';
        send('HTTP/1.1 500 Internal Server Error\r\n' +
          'Content-Type: text/plain\r\n' +
          `Content-Length: ${body.length}\r\n\r\n${body}`);
      } else if (path === '/dup') {
        send('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n' +
          'X-Dup: one\r\nX-Dup: two\r\n' +
          'Set-Login: logged-in\r\nOrigin-Agent-Cluster: ?1\r\n' +
          'Service-Worker-Allowed: /\r\n' +
          'Timing-Allow-Origin: *\r\n' +
          'Content-Length: 8\r\n\r\ndup-body');
      } else if (path === '/cache') {
        send('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n' +
          'Cache-Control: max-age=3600\r\nContent-Length: 10\r\n\r\ncache-body');
      } else if (path.startsWith('/bigheader')) {
        const size = Number(path.split('=')[1]);
        const body = '<title>Big</title>big-ok';
        send('HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n' +
          `X-Big: ${'a'.repeat(size)}\r\n` +
          `Content-Length: ${body.length}\r\n\r\n${body}`);
      } else if (path === '/probe-page') {
        const body = '<title>Probe</title><body>probe-page' +
          '<a id="to304" href="/s304">to304</a>' +
          '<a id="to302noloc" href="/noloc302page">to302noloc</a>' +
          '<script>' +
          'const out = {};' +
          'const race = (pr) => Promise.race([pr.then((v) => ({ ok: v }))' +
          '.catch((e) => ({ err: e.name })),' +
          'new Promise((r) => setTimeout(() => r({ timeout: 1 }), 4000))]);' +
          'const t = async (name, fn) => { out[name] = await race(' +
          'Promise.resolve().then(fn)); };' +
          '(async () => {' +
          'await t("fetch304", async () => {' +
          'const r = await fetch("/s304");' +
          'return [r.status, await r.text()]; });' +
          'await t("xhr304", () => new Promise((resolve) => {' +
          'const x = new XMLHttpRequest(); x.open("GET", "/s304");' +
          'x.onload = () => resolve(x.status);' +
          'x.onerror = () => resolve("error"); x.send(); }));' +
          'await t("img304", () => new Promise((resolve) => {' +
          'const i = new Image(); i.onload = () => resolve("load");' +
          'i.onerror = () => resolve("error"); i.src = "/s304"; }));' +
          'for (const code of [301, 302, 303, 307, 308]) {' +
          'await t("noloc" + code, async () => {' +
          'const r = await fetch("/noloc" + code,' +
          'code > 303 ? { method: "POST", body: "x" } : undefined);' +
          'return [r.status, r.redirected, await r.text()]; }); }' +
          'for (const code of [300, 305, 306]) {' +
          'await t("s" + code, async () => {' +
          'const r = await fetch("/s" + code);' +
          'return [r.status, await r.text()]; }); }' +
          'await t("emptyLoc", async () => {' +
          'const r = await fetch("/empty-loc");' +
          'return [r.status, await r.text()]; });' +
          'await t("manualNoLoc", async () => {' +
          'const r = await fetch("/noloc302", { redirect: "manual" });' +
          'return [r.status, r.type]; });' +
          'await t("redir307", async () => {' +
          'const r = await fetch("/r307",' +
          '{ method: "POST", body: "hello" });' +
          'return [r.status, await r.json()]; });' +
          'await t("redir302", async () => {' +
          'const r = await fetch("/r302");' +
          'return [r.status, await r.json()]; });' +
          'await t("onlyIfCached", async () => {' +
          'const r = await fetch("/cache",' +
          '{ cache: "only-if-cached", mode: "same-origin" });' +
          'return r.status; });' +
          'for (const mode of ["default", "no-store", "reload",' +
          '"no-cache", "force-cache"]) {' +
          'await t("cc_" + mode, async () => {' +
          'const r = await fetch("/echo-cc?m=" + mode,' +
          '{ cache: mode, mode: "same-origin" });' +
          'return await r.json(); }); }' +
          'await t("ccPostNoStore", async () => {' +
          'const r = await fetch("/echo-cc?m=post",' +
          '{ method: "POST", body: "x", cache: "no-store" });' +
          'return await r.json(); });' +
          'await t("ccHeaderStands", async () => {' +
          'const r = await fetch("/echo-cc?m=hdr",' +
          '{ headers: { "Cache-Control": "max-stale=5" },' +
          'cache: "no-store" });' +
          'return await r.json(); });' +
          'await t("fetch101", async () => {' +
          'const r = await fetch("/s101"); return r.status; });' +
          'out.beacon302 = navigator.sendBeacon("/b302", "data302");' +
          'out.beacon307 = navigator.sendBeacon("/b307", "data307");' +
          'window.__out = out; document.title = "ProbeDone";' +
          '})();' +
          '</' + 'script></body>';
        send(page('Probe', body));
      } else if (path === '/s304') {
        send('HTTP/1.1 304 Not Modified\r\nETag: "abc"\r\n' +
          'Cache-Control: max-age=60\r\nContent-Length: 0\r\n\r\n');
      } else if (/^\/noloc(301|302|303|307|308)$/.test(path)) {
        const code = path.slice(6);
        const body = 'body' + code;
        send(`HTTP/1.1 ${code} Redirect\r\n` +
          'Content-Type: text/plain\r\n' +
          `Content-Length: ${body.length}\r\n\r\n${body}`);
      } else if (path === '/noloc302page') {
        const body = '<title>NoLocPage</title><body>noloc-page</body>';
        send('HTTP/1.1 302 Found\r\nContent-Type: text/html\r\n' +
          `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      } else if (path === '/s300' || path === '/s306') {
        const code = path.slice(2);
        const body = 'body' + code;
        send(`HTTP/1.1 ${code} Other\r\n` +
          'Content-Type: text/plain\r\n' +
          `Content-Length: ${body.length}\r\n\r\n${body}`);
      } else if (path === '/s305') {
        send('HTTP/1.1 305 Use Proxy\r\nLocation: /echo\r\n' +
          'Content-Type: text/plain\r\nContent-Length: 7\r\n\r\nbody305');
      } else if (path === '/empty-loc') {
        send('HTTP/1.1 302 Found\r\nLocation:\r\n' +
          'Content-Type: text/plain\r\n' +
          'Content-Length: 9\r\n\r\nempty-loc');
      } else if (path === '/r307' || path === '/r302') {
        const code = path === '/r307' ? 307 : 302;
        send(`HTTP/1.1 ${code} Redirect\r\nLocation: /echo\r\n` +
          'Content-Length: 0\r\n\r\n');
      } else if (path === '/echo') {
        const seen = requests[requests.length - 1];
        const body = JSON.stringify({
          method: seen.method, origin: seen.origin,
          referer: seen.referer,
        });
        send('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n' +
          `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      } else if (path === '/s101') {
        socket.write('HTTP/1.1 101 Switching Protocols\r\n' +
          'Connection: Upgrade\r\nUpgrade: h2c\r\n\r\n');
        /* The connection stands switched; nothing more is sent. */
      } else if (path.startsWith('/echo-cc')) {
        const seen = requests[requests.length - 1];
        const body = JSON.stringify({
          cacheControl: seen.cacheControl, pragma: seen.pragma,
        });
        send('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n' +
          `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      } else if (path === '/b302' || path === '/b307') {
        send(`HTTP/1.1 ${path.slice(2)} Redirect\r\n` +
          'Location: /sink\r\nContent-Length: 0\r\n\r\n');
      } else if (path === '/sink') {
        send('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok');
      } else if (path === '/hang') {
        /* Accepts and never answers. */
      } else {
        send('HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\n\r\nnf');
      }
    });
    socket.on('error', () => {});
  });
  return new Promise((resolve) => {
    server.listen(0, '::', () =>
      resolve({ server, hits, requests, port: server.address().port }));
  });
}

/* Types the address and waits for the active tab to settle. */
async function navigate(page, url, timeoutMs = 20000) {
  await typeAddress(page, url);
  const started = Date.now();
  let tab;
  while (Date.now() - started < timeoutMs) {
    tab = (await tabsInfo(page)).find((t) => t.active);
    if (tab && !tab.loading && tab.title !== 'Loading…') break;
    await sleep(200);
  }
  await sleep(300);
  tab = (await tabsInfo(page)).find((t) => t.active);
  let frameText = '';
  try {
    const frame = await activeFrame(page);
    frameText = await frame.evaluate(
      () => document.body ? document.body.innerText : '');
  } catch { /* a frame mid-navigation has no readable body yet */ }
  return { tab, frameText };
}

describe('network boundary', () => {
  it('NET-T3: IPv6 literals, truncated bodies, redirect loops, header forms and named failures', async () => {
    const upstream = await startUpstream();
    const base = `http://127.0.0.1:${upstream.port}`;
    try {
      await withShellTest({ loadPath: '/p2' },
        async (page) => {
          /* An IPv6 literal opens, and the destination sees the
           * literal Host the page addressed. */
          let { tab, frameText } = await navigate(
            page, `http://[::1]:${upstream.port}/host`);
          assert.equal(tab.title, 'Host');
          assert.equal(frameText.trim(), `[::1]:${upstream.port}`);

          ({ tab } = await navigate(page, `${base}/ok`));
          assert.equal(tab.title, 'OK');
          const frame = await activeFrame(page);
          const fetchProbe = (url, options) => frame.evaluate(
            async ({ url, options }) => {
              try {
                const response = await fetch(url, options);
                const text = await response.text()
                  .catch((err) => 'TEXT-ERR:' + err.message);
                return {
                  status: response.status,
                  xdup: response.headers.get('x-dup'),
                  policy: ['set-login', 'origin-agent-cluster',
                    'service-worker-allowed', 'timing-allow-origin']
                    .map((name) => response.headers.get(name)),
                  text,
                };
              } catch (err) {
                return { error: err.name + ': ' + err.message };
              }
            }, { url, options });

          /* A truncated body rejects on read instead of resolving
           * with the prefix as the whole response. */
          let probe = await fetchProbe(`${base}/trunc`);
          assert.match(probe.text, /^TEXT-ERR:/, JSON.stringify(probe));
          probe = await fetchProbe(`${base}/chunk-trunc`);
          assert.match(probe.text, /^TEXT-ERR:/, JSON.stringify(probe));

          /* A redirect status with no Location resolves with its
           * body; a site's own 500 in the controller's failure
           * text stands; duplicate headers combine. */
          probe = await fetchProbe(`${base}/redir-noloc`);
          assert.equal(probe.status, 302, JSON.stringify(probe));
          assert.match(probe.text, /noloc-body/, JSON.stringify(probe));
          probe = await fetchProbe(`${base}/site500`);
          assert.equal(probe.status, 500);
          assert.equal(probe.text, 'Internal Service Worker Error: ours');
          probe = await fetchProbe(`${base}/dup`);
          assert.equal(probe.xdup, 'one, two');
          assert.deepEqual(probe.policy, [null, null, null, null],
            'the policy headers are deleted from the answer');

          /* No HTTP cache: a cacheable response is fetched again.
           * A header block past the transport's limit fails where
           * one inside it stands. */
          upstream.hits.length = 0;
          await fetchProbe(`${base}/cache`);
          await fetchProbe(`${base}/cache`);
          assert.equal(
            upstream.hits.filter((path) => path === '/cache').length, 2,
            'the second load re-fetches');
          probe = await fetchProbe(`${base}/bigheader?n=100000`);
          assert.equal(probe.status, 200, JSON.stringify(probe).slice(0, 120));
          probe = await fetchProbe(`${base}/bigheader?n=200000`);
          assert.ok(probe.error, JSON.stringify(probe).slice(0, 120));

          /* Navigations: a truncated body and a redirect loop land
           * on their error pages, not on partial content or the
           * browser's own error document. */
          ({ tab, frameText } = await navigate(page, `${base}/trunc`));
          assert.match(tab.url, /^yoroxy:\/\/error\?type=invalid-response/);
          assert.match(frameText, /couldn't read/);
          upstream.hits.length = 0;
          ({ tab, frameText } = await navigate(page, `${base}/loop`));
          assert.match(tab.url, /^yoroxy:\/\/error\?type=redirect-loop/);
          assert.match(frameText, /redirecting properly/);
          assert.ok(upstream.hits.length <= 20,
            `the chain stopped at ${upstream.hits.length} hops`);
          ({ tab, frameText } = await navigate(page, `${base}/redir-noloc`));
          assert.equal(tab.title, 'NoLoc');
          assert.match(frameText, /noloc-body/);
          ({ frameText } = await navigate(page, `${base}/site500`));
          assert.match(frameText, /Internal Service Worker Error: ours/);

          /* Failures the server distinguishes are named. */
          ({ tab, frameText } = await navigate(page, 'http://127.0.0.1:25/ok'));
          assert.match(tab.url, /^yoroxy:\/\/error\?type=blocked/);
          assert.match(frameText, /This address is blocked/);
          ({ tab, frameText } = await navigate(page, 'http://127.0.0.1:1/ok'));
          assert.match(tab.url, /^yoroxy:\/\/error\?type=refused/);
          assert.match(frameText, /was refused/);
        });
    } finally {
      upstream.server.close();
    }
  });

  it('NET-T4: a destination that never answers fails as a timeout', async () => {
    const upstream = await startUpstream();
    try {
      await withShellTest({ loadPath: '/p2' },
        async (page) => {
          const started = Date.now();
          const { tab, frameText } = await navigate(
            page, `http://127.0.0.1:${upstream.port}/hang`, 45000);
          assert.match(tab.url, /^yoroxy:\/\/error\?type=timeout/);
          assert.match(frameText, /took too long to respond/);
          assert.ok(Date.now() - started < 45000,
            'the load ended by the deadline, not the test wait');
        });
    } finally {
      upstream.server.close();
    }
  });
  it('NET-T5: 304 and non-redirect 3xx answers settle as a browser leaves them', async () => {
    const upstream = await startUpstream();
    const base = `http://127.0.0.1:${upstream.port}`;
    try {
      await withShellTest({ loadPath: '/p2' },
        async (page) => {
          await navigate(page, `${base}/probe-page`);
          const frame = await activeFrame(page);
          await frame.waitForFunction(
            () => document.title === 'ProbeDone',
            null, { timeout: 30000 });
          const out = await frame.evaluate(() => window.__out);
          assert.deepEqual(out.fetch304, { ok: [304, ''] });
          assert.deepEqual(out.xhr304, { ok: 304 });
          assert.deepEqual(out.img304, { ok: 'error' });
          for (const code of [301, 302, 303, 307, 308]) {
            assert.deepEqual(out['noloc' + code],
              { ok: [code, false, 'body' + code] },
              'noloc' + code);
          }
          for (const code of [300, 305, 306]) {
            assert.deepEqual(out['s' + code],
              { ok: [code, 'body' + code] }, 's' + code);
          }
          assert.deepEqual(out.emptyLoc, { ok: [302, 'empty-loc'] });
          assert.deepEqual(out.manualNoLoc,
            { ok: [0, 'opaqueredirect'] });
          /* A redirect hop keeps the Origin and Referer of the
           * page that started it, as a browser sends them. */
          assert.deepEqual(out.redir307, {
            ok: [200, {
              method: 'POST', origin: base,
              referer: `${base}/probe-page`,
            }],
          });
          assert.deepEqual(out.redir302, {
            ok: [200, {
              method: 'GET', origin: null,
              referer: `${base}/probe-page`,
            }],
          });
          /* only-if-cached is refused on the spot: no cache
           * answers it, and the site is not reached for it. */
          assert.deepEqual(out.onlyIfCached, { err: 'TypeError' });
          assert.equal(
            upstream.hits.filter((path) => path === '/cache').length, 0,
            'only-if-cached never reached the site');
          /* The revalidating cache modes reach the site carrying
           * the headers a browser writes when it goes to the
           * network; the modes that write none carry none, and a
           * Cache-Control the page set stands as written. */
          assert.deepEqual(out.cc_default,
            { ok: { cacheControl: null, pragma: null } });
          assert.deepEqual(out['cc_force-cache'],
            { ok: { cacheControl: null, pragma: null } });
          for (const mode of ['no-store', 'reload']) {
            assert.deepEqual(out['cc_' + mode], {
              ok: { cacheControl: 'no-cache', pragma: 'no-cache' },
            }, mode);
          }
          assert.deepEqual(out['cc_no-cache'],
            { ok: { cacheControl: 'max-age=0', pragma: null } });
          assert.deepEqual(out.ccPostNoStore,
            { ok: { cacheControl: 'no-cache', pragma: 'no-cache' } });
          assert.deepEqual(out.ccHeaderStands,
            { ok: { cacheControl: 'max-stale=5', pragma: 'no-cache' } });
          /* A 101 answer to a fetch that asked for no upgrade
           * fails at once instead of standing. */
          assert.deepEqual(out.fetch101, { err: 'TypeError' });
          assert.equal(out.beacon302, true);
          assert.equal(out.beacon307, true);
          /* The beacon redirect hops land after the page has
           * moved on - the 307 hop measurably later than the
           * first request - so they are waited for, not read
           * off the log at once. */
          const sinkDeadline = Date.now() + 10000;
          let sinks = [];
          while (Date.now() < sinkDeadline) {
            sinks = upstream.requests.filter((r) => r.path === '/sink');
            if (sinks.length >= 2) break;
            await sleep(100);
          }
          assert.deepEqual(
            sinks.map((r) => [r.method, r.body]).sort(),
            [['GET', ''], ['POST', 'data307']],
            'beacon 302 lands as a GET, 307 as the POST it was');

          /* A navigation answering 304 stays on the page
           * showing; one answering a redirect status with no
           * Location renders its body. */
          /* The tab title syncs from the document title on its
           * own schedule, so it can still read 'Probe' here
           * though the document has read 'ProbeDone' since the
           * probes finished; wait for the tab to show it, so
           * the stability check below judges the 304
           * navigation and not that sync landing inside its
           * window. */
          await pollUntil(
            async () => (await tabsInfo(page)).find((t) => t.active)?.title,
            (title) => title === 'ProbeDone',
            { timeoutMs: 10000, message: 'tab title reaches ProbeDone' });
          await frame.click('#to304');
          await assertStable(
            async () => (await tabsInfo(page)).find((t) => t.active)?.title,
            {
              windowMs: 1500,
              expected: 'ProbeDone',
              message: 'a 304 navigation stays on the page showing',
            });
          await frame.click('#to302noloc');
          await sleep(1500);
          let tab = (await tabsInfo(page)).find((t) => t.active);
          assert.equal(tab.title, 'NoLocPage');

          /* A navigation answering 101 lands on the error page
           * instead of loading without bound. */
          await typeAddress(page, `${base}/s101`);
          const navDeadline = Date.now() + 10000;
          tab = null;
          while (Date.now() < navDeadline) {
            tab = (await tabsInfo(page)).find((t) => t.active);
            if (tab && !tab.loading &&
                tab.url.startsWith('yoroxy://error')) break;
            await sleep(200);
          }
          assert.match(tab.url, /^yoroxy:\/\/error\?type=network/);
        });
    } finally {
      upstream.server.close();
    }
  });
});
