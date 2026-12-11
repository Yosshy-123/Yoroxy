/*
 * The Express app: the shell and internal pages (with their CSP) and the
 * static assets.
 *
 *   - HTML pages are served from memory (pages/page-registry.js builds them)
 *     so that no page can be delivered without its Content-Security-Policy;
 *   - static files are served from exactly two directories, /assets and
 *     /scramjet. Nothing else under public/ is reachable, whatever its
 *     extension: an allow-list of directories rather than a deny-list of
 *     file types.
 *   - /sw.js serves the service worker script (public/scramjet/sw.js) at
 *     the root, because the worker must control the root scope.
 *
 * Express serves nothing of its own accord beyond this: Wisp (/wisp/) is a
 * WebSocket upgrade handled in create-server.js, and there is no CORS
 * middleware on purpose - every page that loads these assets is on this
 * same origin.
 */
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { notFound, expressErrorHandler } from './error-handlers.js';
import { securityHeaders } from './security-headers.js';

const STATIC_OPTIONS = Object.freeze({ index: false, redirect: false, dotfiles: 'ignore' });

/**
 * @param {{ publicDir: string, pages: { pages: Map, routes: Map } }} deps
 *   `pages` is the result of buildShellPages().
 */
export function createApp({ publicDir, pages }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);

  for (const [urlPath, rel] of pages.routes) {
    const page = pages.pages.get(rel);
    app.get(urlPath, (_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Content-Security-Policy', page.csp);
      res.send(page.html);
    });
  }

  app.use('/assets', express.static(path.join(publicDir, 'assets'), STATIC_OPTIONS));

  /* The Scramjet wasm is stored base64-encoded (scramjet.wasm.b64) and
   * decoded here, so the repository contains text files only. */
  let wasmBody = null;
  app.get('/scramjet/scramjet.wasm', (_req, res) => {
    if (!wasmBody) {
      try {
        wasmBody = Buffer.from(
          fs.readFileSync(path.join(publicDir, 'scramjet', 'scramjet.wasm.b64'), 'utf8'),
          'base64'
        );
      } catch (err) {
        res.status(404).json({ error: 'not found' });
        return;
      }
    }
    res.setHeader('Content-Type', 'application/wasm');
    res.send(wasmBody);
  });

  app.use('/scramjet', express.static(path.join(publicDir, 'scramjet'), STATIC_OPTIONS));

  /*
   * The service worker script at the root path. Read per request (it is
   * small and no-cache) so a missing file answers 404 instead of stopping
   * the server from starting. Service-Worker-Allowed states the root
   * scope explicitly; Cache-Control keeps worker updates prompt.
   */
  app.get('/sw.js', (_req, res) => {
    fs.readFile(path.join(publicDir, 'scramjet', 'sw.js'), (err, body) => {
      if (err) {
        res.status(404).json({ error: 'not found' });
        return;
      }
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.setHeader('Service-Worker-Allowed', '/');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(body);
    });
  });

  app.use(notFound);
  app.use(expressErrorHandler);
  return app;
}
