/*
 * Helpers for specs that run a server in this process (the app
 * server from src/server, or a plain net/http server standing in
 * for an upstream) and talk to it over loopback: listening on an
 * ephemeral port, raw HTTP requests whose request-target and
 * encoding fetch would normalise or hide, raw socket exchanges,
 * and scratch public/ trees.
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/** Listens on 127.0.0.1, ephemeral port; resolves with the port. */
export async function listenLoopback(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

/*
 * One raw HTTP request with the exact request-target given: no
 * client-side normalisation of ".." or "%2e", and no transparent
 * decompression hiding the encoding. The body is the wire bytes.
 */
export function rawRequest(port, method, requestPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: requestPath, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        }));
      },
    );
    req.setTimeout(30000, () => req.destroy(new Error(`${method} ${requestPath} timed out`)));
    req.on('error', reject);
    req.end();
  });
}

export const rawGet = (port, requestPath, headers) =>
  rawRequest(port, 'GET', requestPath, headers);

/** rawGet with the body decoded as UTF-8 text. */
export async function rawGetText(port, requestPath) {
  const res = await rawGet(port, requestPath);
  return { ...res, body: res.body.toString('utf8') };
}

/*
 * One socket, one payload, everything that comes back until the
 * server closes it, as text.
 */
export function exchangeRaw(port, payload) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(payload));
    let data = '';
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('no answer')); }, 10000);
    socket.on('data', (chunk) => { data += chunk.toString(); });
    socket.once('close', () => { clearTimeout(timer); resolve(data); });
    socket.on('error', () => {});
  });
}

/*
 * A scratch public/ tree: one page plus the files given, removed
 * when the test ends. The removal is registered before anything
 * is written, so a failure partway through building or using the
 * tree still removes it: scratch trees left behind are tens of
 * megabytes a run. `put` adds or replaces a file afterwards.
 */
export function makeSite(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-site-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  };
  put('index.html', '<!doctype html><html><head><title>t</title></head><body></body></html>');
  for (const [rel, body] of Object.entries(files)) put(rel, body);
  return { dir, put };
}
