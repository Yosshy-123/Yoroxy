/*
 * S-01 / S-03: server routing regressions.
 * S-04: a proxied address navigated to without the service worker.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureServers } from '../../support/ensure-servers.mjs';
import { operatorFreeEnv } from '../../support/harness.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('server routes', () => {
  it('S-01: /proxy.html is not a route and answers a plain 404 JSON response', async () => {
    const { appBase } = await ensureServers();
    const res = await fetch(appBase + '/proxy.html', { redirect: 'manual' });
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'not found' });
  });

  it('S-03: static files resolve regardless of the process working directory', async () => {
    // PORT=0: the child picks an ephemeral port and reports it, so no
    // other process can take a port probed free here first. The bind
    // address is pinned to loopback and every ambient operator
    // variable is cleared (operatorFreeEnv) so the caller's
    // environment cannot change what the child believes.
    // parent-death.mjs + the held-open stdin pipe: if this test
    // process is killed outright, the child exits with it instead
    // of staying behind as an orphan listener (see harness.mjs).
    const child = spawn(process.execPath, [
      '--import', path.join(repoRoot, 'test/support/parent-death.mjs'),
      path.join(repoRoot, 'index.js'),
    ], {
      cwd: os.tmpdir(),
      env: operatorFreeEnv({ PORT: '0', HOST: '127.0.0.1' }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.on('error', () => {});
    let output = '';
    try {
      const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`server did not start; output:\n${output}`)), 15000);
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`server exited early (${code}); output:\n${output}`));
        });
        const onData = (buf) => {
          output += buf.toString();
          const m = /Server Listening on \S+:(\d+) \(/.exec(output);
          if (m) {
            clearTimeout(timer);
            resolve(Number(m[1]));
          }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
      });
      const res = await fetch(`http://127.0.0.1:${port}/container.html`);
      assert.equal(res.status, 200);
      assert.match(await res.text(), /<html/i);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((resolve) => child.once('exit', resolve));
        child.kill('SIGTERM');
        const stopped = await Promise.race([
          exited.then(() => true),
          new Promise((resolve) => setTimeout(() => resolve(false), 10000)),
        ]);
        if (!stopped) child.kill('SIGKILL');
      }
    }
  });

  it('S-04: a proxied address navigated to without the service worker redirects to the error page', async () => {
    const { appBase } = await ensureServers();
    // Raw http, not fetch: fetch refuses to send Sec-Fetch-*
    // headers (forbidden header names), and those are exactly
    // what a browser navigation is judged by here.
    const request = (path, { method = 'GET', headers = {} } = {}) =>
      new Promise((resolve, reject) => {
        const req = http.request(appBase + path, { method, headers }, (res) => {
          let text = '';
          res.on('data', (chunk) => { text += chunk; });
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
        });
        req.on('error', reject);
        req.end();
      });
    const navigate = (dest) => ({
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': dest,
    });
    // A document navigation (the tab frame, or a top-level visit)
    // is sent to the sw-failed error page, carrying the
    // destination only as its codec segment: the proxied
    // address's own query, which can hold form values in plain
    // form, is not carried.
    for (const dest of ['iframe', 'document']) {
      const res = await request(
        '/sj/ctrl/frame/~.abcDEF-123?secret=1',
        { headers: navigate(dest) });
      assert.equal(res.status, 303, dest);
      assert.equal(res.headers.location,
        '/internal/error.html?type=sw-failed&url=%7E.abcDEF-123', dest);
      assert.equal(res.headers['cache-control'], 'no-store', dest);
      assert.equal(res.text, '', dest);
    }
    // A submitted form is a navigation too, told apart so the
    // error page can say reloading does not resend it.
    const posted = await request('/sj/ctrl/frame/~.abcDEF-123', {
      method: 'POST',
      headers: navigate('iframe'),
    });
    assert.equal(posted.status, 303);
    assert.equal(posted.headers.location,
      '/internal/error.html?type=sw-failed&url=%7E.abcDEF-123&submitted=1');
    // A segment not in codec form names no destination the error
    // page may retry, so none is carried. Codec form is the
    // '~.' marker and the base64url alphabet: a segment that
    // merely starts with '~', or carries a dotted host name
    // after the marker, would put that plain name in the error
    // page's query as written, so it is not carried either.
    for (const segment of ['plain', '~abc', '~evil.example.com', '~.evil.example.com']) {
      const plain = await request(`/sj/ctrl/frame/${segment}`, {
        headers: navigate('iframe'),
      });
      assert.equal(plain.status, 303, segment);
      assert.equal(plain.headers.location,
        '/internal/error.html?type=sw-failed', segment);
    }
    // Anything that is not a document navigation keeps the plain
    // 404: a fetch (which would read the error page as its body),
    // a download (whose cancellation the 404 is), and a client
    // sending no fetch metadata at all.
    for (const headers of [
      { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
      { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'empty' },
      {},
    ]) {
      const res = await request('/sj/ctrl/frame/~.abcDEF-123', { headers });
      assert.equal(res.status, 404, JSON.stringify(headers));
      assert.deepEqual(JSON.parse(res.text), { error: 'not found' });
    }
    // Fetch metadata is a token list, judged as Sec-Fetch-Site
    // is: a proxy may re-case the value and Node joins a
    // repeated header into a comma list, so a re-cased or
    // repeated navigate/document pair is the same navigation.
    for (const headers of [
      { 'sec-fetch-mode': 'Navigate', 'sec-fetch-dest': 'Document' },
      { 'sec-fetch-mode': 'navigate, navigate', 'sec-fetch-dest': 'iframe, iframe' },
      { 'sec-fetch-mode': ['navigate', 'navigate'], 'sec-fetch-dest': ['document', 'document'] },
    ]) {
      const res = await request('/sj/ctrl/frame/~.abcDEF-123', { headers });
      assert.equal(res.status, 303, JSON.stringify(headers));
      assert.equal(res.headers.location,
        '/internal/error.html?type=sw-failed&url=%7E.abcDEF-123', JSON.stringify(headers));
    }
    // A list that also names a non-navigation - or an empty
    // element - is not a document navigation, however else it
    // reads: every element must name the navigation.
    for (const headers of [
      { 'sec-fetch-mode': 'navigate, cors', 'sec-fetch-dest': 'document' },
      { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document, empty' },
      { 'sec-fetch-mode': 'navigate,', 'sec-fetch-dest': 'document' },
    ]) {
      const res = await request('/sj/ctrl/frame/~.abcDEF-123', { headers });
      assert.equal(res.status, 404, JSON.stringify(headers));
      assert.deepEqual(JSON.parse(res.text), { error: 'not found' });
    }
    // An unknown path that is not a proxied address is a 404
    // whatever navigates to it.
    const other = await request('/other', { headers: navigate('iframe') });
    assert.equal(other.status, 404);
    assert.deepEqual(JSON.parse(other.text), { error: 'not found' });
  });
});
