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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createServer } from '../../../src/server/create-server.js';
import { createRequestHandler } from '../../../src/server/static-routes.js';
import { appPages } from '../../support/pages.mjs';
import { listenLoopback, makeSite as makeScratchSite, rawGetText as rawGet } from '../../support/in-process-server.mjs';

const realPublic = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../public');

async function listen(publicDir) {
  const app = createServer({ publicDir, testOnly: { disableRateLimit: true } });
  return { port: await listenLoopback(app.server), close: app.close };
}

/* The scratch tree: served files beside ones that must stay secret. */
const makeSite = (t) => makeScratchSite(t, {
  'secret.txt': 'TOP-SECRET',
  '.env': 'TOP-SECRET',
  'private/data.json': 'TOP-SECRET',
  'assets/dist/a.js': 'var a = 1;',
  'assets/js/a.js': 'TOP-SECRET',
  'assets/css/a.css': 'TOP-SECRET',
  'assets/.hidden': 'TOP-SECRET',
  'scramjet/b.js': 'var b = 2;',
  'scramjet/sw.js': 'var sw = 3;',
  'other/c.js': 'TOP-SECRET',
});

describe('static files', () => {
  it('R-SEC-01: only /assets/dist and /scramjet are served; nothing else under public/, whatever its name', async (t) => {
    const site = makeSite(t);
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

  it('R-SEC-01: the server refuses to start when assets/ or scramjet/ holds an HTML file', (t) => {
    for (const where of ['assets/x.html', 'scramjet/y.html', 'assets/deep/z.HTML']) {
      const site = makeSite(t);
      site.put(where, '<!doctype html><html><head></head><body></body></html>');
      assert.throws(() => createServer({ publicDir: site.dir }), /not allowed under assets\/ or scramjet\//, where);
    }
  });

  it('R-SEC-01c: a symlink inside a served directory fails start-up instead of publishing its target', async (t) => {
    // A symlinked file, a symlinked directory, and a served
    // directory that is itself a symlink: each would publish a
    // tree outside the allow-list under a served URL, so each is
    // a start-up error naming the symlink, never silently
    // skipped or followed.
    {
      const site = makeSite(t);
      fs.symlinkSync(path.join(site.dir, 'secret.txt'), path.join(site.dir, 'assets/dist/link.js'));
      assert.throws(() => createServer({ publicDir: site.dir }), /is a symlink/, 'symlinked file');
    }
    {
      const site = makeSite(t);
      fs.symlinkSync(path.join(site.dir, 'private'), path.join(site.dir, 'scramjet/linked'));
      assert.throws(() => createServer({ publicDir: site.dir }), /is a symlink/, 'symlinked directory');
    }
    {
      const site = makeSite(t);
      fs.rmSync(path.join(site.dir, 'scramjet'), { recursive: true });
      fs.symlinkSync(path.join(site.dir, 'private'), path.join(site.dir, 'scramjet'));
      assert.throws(() => createServer({ publicDir: site.dir }), /is a symlink/, 'served directory itself');
    }
    // A dot entry is skipped before the symlink check, as on
    // the page side: a dot symlink is never served, so it
    // publishes nothing and is not a start-up error.
    {
      const site = makeSite(t);
      fs.symlinkSync(path.join(site.dir, 'secret.txt'), path.join(site.dir, 'assets/dist/.hidden.js'));
      const app = await listen(site.dir);
      try {
        assert.equal((await rawGet(app.port, '/assets/dist/.hidden.js')).status, 404);
        assert.equal((await rawGet(app.port, '/assets/dist/a.js')).status, 200);
      } finally {
        await app.close();
      }
    }
    // The parent component is the symlink: assets/ points
    // outside public/, so assets/dist is a real directory in
    // the wrong tree and no entry inside it is a link to catch.
    // Through createServer the page listing names assets itself
    // first; the static side's own judgement - the served
    // directory resolving outside public/ - is pinned through
    // the handler directly, where it is the guard.
    {
      const site = makeSite(t);
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-outside-'));
      t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
      fs.mkdirSync(path.join(outside, 'dist'));
      fs.writeFileSync(path.join(outside, 'dist', 'evil.js'), 'TOP-SECRET');
      fs.rmSync(path.join(site.dir, 'assets'), { recursive: true });
      fs.symlinkSync(outside, path.join(site.dir, 'assets'));
      assert.throws(() => createServer({ publicDir: site.dir }), /assets is a symlink/,
        'served directory reached through a symlinked parent');
      assert.throws(
        () => createRequestHandler({
          publicDir: site.dir,
          pages: { pages: new Map(), routes: new Map() },
        }),
        /resolves outside the public directory/,
        'the static side judges the resolution itself',
      );
    }
    // The public directory itself may be a symlink: where the
    // tree lives is the operator's choice, and the served
    // directories still resolve inside it.
    {
      const site = makeSite(t);
      const link = `${site.dir}-link`;
      t.after(() => fs.rmSync(link, { force: true }));
      fs.symlinkSync(site.dir, link);
      const app = await listen(link);
      try {
        assert.equal((await rawGet(app.port, '/assets/dist/a.js')).status, 200);
        assert.equal((await rawGet(app.port, '/scramjet/b.js')).status, 200);
      } finally {
        await app.close();
      }
    }
    // A missing served directory is still just empty (fixture
    // trees): start-up succeeds and the routes are absent.
    {
      const site = makeSite(t);
      fs.rmSync(path.join(site.dir, 'assets'), { recursive: true });
      fs.rmSync(path.join(site.dir, 'scramjet'), { recursive: true });
      const app = await listen(site.dir);
      try {
        assert.equal((await rawGet(app.port, '/assets/dist/a.js')).status, 404);
        assert.equal((await rawGet(app.port, '/scramjet/b.js')).status, 404);
      } finally {
        await app.close();
      }
    }
  });

  it('R-SEC-01d: a special file the start-up reads fails it by name instead of hanging it', (t) => {
    // A FIFO in a served directory: reading it for the preload
    // would block forever with no writer, and skipping it would
    // leave a route missing with nothing naming why. The same
    // start-up error a symlink gets, in either served directory.
    for (const where of ['assets/dist/fifo.js', 'scramjet/fifo.js']) {
      const site = makeSite(t);
      execFileSync('mkfifo', [path.join(site.dir, where)]);
      assert.throws(() => createServer({ publicDir: site.dir }),
        /not a regular file or directory/, where);
    }
    // A FIFO in a wasm module's place, judged by the wasm loader
    // itself (it runs before the served-tree listing): named,
    // not read. The pages stub is enough - the loader throws
    // before any page is routed.
    {
      const site = makeSite(t);
      execFileSync('mkfifo', [path.join(site.dir, 'scramjet/scramjet.wasm')]);
      assert.throws(
        () => createRequestHandler({
          publicDir: site.dir,
          pages: { pages: new Map(), routes: new Map() },
        }),
        /scramjet\/scramjet\.wasm is not a regular file/,
        'FIFO wasm module',
      );
    }
    // A FIFO script a page references from a dot directory, which
    // the page listing skips whole: the script read itself names
    // it instead of blocking on it.
    {
      const site = makeSite(t);
      fs.mkdirSync(path.join(site.dir, '.hidden'));
      execFileSync('mkfifo', [path.join(site.dir, '.hidden/a.js')]);
      site.put('index.html',
        '<!doctype html><html><head><title>t</title></head>' +
        '<body><script src="/.hidden/a.js"></script></body></html>');
      assert.throws(() => createServer({ publicDir: site.dir }),
        /script "\/\.hidden\/a\.js" is not a regular file/, 'FIFO script');
    }
    // A symlinked page directory fails start-up too, rather than
    // silently taking the internal pages under it out of the
    // route table: the page side and the static side judge a
    // symlink the same way.
    {
      const site = makeSite(t);
      site.put('real-internal/newtab.html',
        '<!doctype html><html><head><title>t</title></head><body></body></html>');
      fs.symlinkSync(path.join(site.dir, 'real-internal'), path.join(site.dir, 'internal'));
      assert.throws(() => createServer({ publicDir: site.dir }),
        /internal is a symlink; symlinks under public\/ are not allowed/, 'symlinked page directory');
    }
  });

  it('R-SEC-02: no page allows inline styles; the <meta> policy is the header policy minus frame-ancestors', async () => {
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
      // The walked pages are exactly the page registry's: an HTML
      // file under assets/ or scramjet/ (which the registry excludes
      // and the server refuses) or a page either walk misses fails
      // here instead of silently shrinking the CSP coverage.
      assert.deepEqual(
        [...pages].sort(),
        appPages().map((page) => page.urlPath).sort(),
        'the walked HTML pages are exactly the registered pages'
      );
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
