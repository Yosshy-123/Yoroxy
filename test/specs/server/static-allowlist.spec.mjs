/*
 * R-SEC-01  Static files come from /assets/dist and /scramjet only (plus
 *           /sw.js); the asset sources under assets/js and assets/css
 *           are not served.
 * R-SEC-02  No page needs 'unsafe-inline' styles, and none carries inline
 *           style markup; the <meta> policy is the header policy without
 *           frame-ancestors (which a <meta> policy cannot carry).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { covers } from '../../support/traceability.mjs';
import { createServer } from '../../../src/server/create-server.js';

const realPublic = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../public');

async function listen(publicDir) {
  const app = createServer({ publicDir, testOnly: { disableRateLimit: true } });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  return { port: app.server.address().port, close: app.close };
}

/* Raw request line: no client-side normalisation of ".." or "%2e". */
function rawGet(port, requestPath) {
  return new Promise((resolve, reject) => {
    const req = http
      .get({ host: '127.0.0.1', port, path: requestPath }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
    req.setTimeout(30000, () => req.destroy(new Error(`GET ${requestPath} timed out`)));
    req.on('error', reject);
  });
}

function makeSite() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-static-'));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  put('index.html', '<!doctype html><html><head><title>t</title></head><body></body></html>');
  put('secret.txt', 'TOP-SECRET');
  put('.env', 'TOP-SECRET');
  put('private/data.json', 'TOP-SECRET');
  put('assets/dist/a.js', 'var a = 1;');
  put('assets/js/a.js', 'TOP-SECRET');
  put('assets/css/a.css', 'TOP-SECRET');
  put('assets/.hidden', 'TOP-SECRET');
  put('scramjet/b.js', 'var b = 2;');
  put('scramjet/sw.js', 'var sw = 3;');
  put('other/c.js', 'TOP-SECRET');
  return { dir, put };
}

describe('static files', () => {
  it('R-SEC-01: only /assets/dist and /scramjet are served; nothing else under public/, whatever its name', async () => {
    covers('R-SEC-01', ['STATIC-ALLOWLIST']);
    const site = makeSite();
    const app = await listen(site.dir);
    try {
      for (const p of ['/secret.txt', '/.env', '/private/data.json', '/assets/.hidden', '/assets/', '/assets/js/a.js', '/assets/css/a.css', '/scramjet/', '/other/c.js', '/wisp/', '/bare/']) {
        const res = await rawGet(app.port, p);
        assert.equal(res.status, 404, `${p} must be 404`);
        assert.ok(!res.body.includes('TOP-SECRET'), p);
      }
      for (const p of ['/assets/../secret.txt', '/scramjet/../secret.txt', '/%2e%2e/secret.txt', '/assets/%2e%2e/secret.txt', '/assets/..%2fsecret.txt', '/assets/%2e%2e%2fsecret.txt']) {
        const res = await rawGet(app.port, p);
        assert.notEqual(res.status, 200, `${p} must not be served`);
        assert.ok(!res.body.includes('TOP-SECRET'), p);
      }
      const a = await rawGet(app.port, '/assets/dist/a.js');
      assert.equal(a.status, 200);
      assert.equal(a.body, 'var a = 1;');
      assert.equal((await rawGet(app.port, '/scramjet/b.js')).status, 200);
      // The service worker entry is also served at the root, with the header
      // that allows its root scope.
      const sw = await rawGet(app.port, '/sw.js');
      assert.equal(sw.status, 200);
      assert.equal(sw.body, 'var sw = 3;');
      assert.equal(sw.headers['service-worker-allowed'], '/');
      assert.match(sw.headers['cache-control'], /no-cache/);
    } finally {
      await app.close();
    }
  });

  it('R-SEC-01: the server refuses to start when assets/ or scramjet/ holds an HTML file', () => {
    covers('R-SEC-01b', ['STATIC-ALLOWLIST']);
    for (const where of ['assets/x.html', 'scramjet/y.html', 'assets/deep/z.HTML']) {
      const site = makeSite();
      site.put(where, '<!doctype html><html><head></head><body></body></html>');
      assert.throws(() => createServer({ publicDir: site.dir }), /not allowed under assets\/ or scramjet\//, where);
    }
  });

  it('R-SEC-02: no page allows inline styles; the <meta> policy is the header policy minus frame-ancestors', async () => {
    covers('R-SEC-02', ['CSP-STYLE-POLICY']);
    const app = await listen(realPublic);
    try {
      const pages = [];
      const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          if (e.isDirectory()) walk(path.join(dir, e.name));
          else if (e.name.endsWith('.html')) pages.push('/' + path.relative(realPublic, path.join(dir, e.name)).split(path.sep).join('/'));
        }
      };
      walk(realPublic);
      assert.ok(pages.length >= 6);
      for (const p of pages) {
        const res = await rawGet(app.port, p);
        assert.equal(res.status, 200, p);
        const header = res.headers['content-security-policy'];
        const meta = res.body.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
        assert.match(header, /(?:^|; )frame-ancestors ('self' https?:\/\/[^\s;]+|'none')(?:;|$)/, `${p}: the header policy restricts who may frame the page`);
        assert.doesNotMatch(meta, /frame-ancestors/, `${p}: frame-ancestors is ignored in a <meta> policy, so it is not repeated there`);
        const headerWithoutFrameAncestors = header
          .split(';')
          .map((d) => d.trim())
          .filter((d) => !d.startsWith('frame-ancestors'))
          .join('; ');
        assert.equal(meta, headerWithoutFrameAncestors, `${p}: apart from frame-ancestors, header and meta policy are the same`);
        assert.doesNotMatch(header, /unsafe-inline/, p);
        assert.match(header, /style-src 'self' https?:\/\/[^\s;]+(?:;|$)/, p);
        assert.doesNotMatch(res.body, /<style\b|\sstyle\s*=/i, `${p}: no inline style markup`);
      }
    } finally {
      await app.close();
    }
  });
});
