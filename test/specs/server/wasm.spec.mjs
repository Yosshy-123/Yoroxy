/*
 * The WebAssembly modules (Scramjet's and libcurl's) are stored under
 * public/scramjet/ and served at /scramjet/<name>.wasm. These tests
 * pin the delivery of both: status, content type, the wasm magic
 * bytes, the checksum of the module against the vendored record,
 * compressed delivery, and the start-up behaviour for a corrupt or
 * missing module.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../../src/server/create-server.js';
import { listenLoopback, rawGet } from '../../support/in-process-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const checksums = JSON.parse(fs.readFileSync(path.join(root, 'vendor/scramjet/checksums.json'), 'utf8'));

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** The module as recorded in the vendored checksum record. */
function recordedWasm(name) {
  const body = fs.readFileSync(path.join(root, `public/scramjet/${name}.wasm`));
  assert.equal(
    sha256(body),
    checksums.files[`public/scramjet/${name}.wasm`],
    `the stored ${name}.wasm matches vendor/scramjet/checksums.json`
  );
  return body;
}

async function listen() {
  const app = createServer({ testOnly: { disableRateLimit: true } });
  return { port: await listenLoopback(app.server), close: app.close };
}

describe('server: wasm delivery', () => {
  it('WASM-T1: /scramjet/scramjet.wasm and /scramjet/libcurl.wasm serve the recorded modules', async () => {
    const app = await listen();
    try {
      for (const name of ['scramjet', 'libcurl']) {
        const res = await rawGet(app.port, `/scramjet/${name}.wasm`);
        assert.equal(res.status, 200, name);
        assert.equal(res.headers['content-type'], 'application/wasm', name);
        assert.deepEqual([...res.body.subarray(0, 4)], [0x00, 0x61, 0x73, 0x6d], `${name}: the \\0asm magic bytes`);
        assert.equal(sha256(res.body), sha256(recordedWasm(name)), `${name}: the served bytes are the recorded module`);
      }
    } finally {
      await app.close();
    }
  });

  it('WASM-T2: gzip and brotli delivery decode to the recorded module', async () => {
    const expected = recordedWasm('scramjet');
    const app = await listen();
    try {
      const cases = [
        ['gzip', (buf) => zlib.gunzipSync(buf)],
        ['br', (buf) => zlib.brotliDecompressSync(buf)],
      ];
      for (const [encoding, decode] of cases) {
        const res = await rawGet(app.port, '/scramjet/scramjet.wasm', { 'Accept-Encoding': encoding });
        assert.equal(res.status, 200, encoding);
        assert.equal(res.headers['content-type'], 'application/wasm', encoding);
        assert.equal(res.headers['content-encoding'], encoding, `Accept-Encoding: ${encoding} is honoured`);
        assert.ok(res.body.length < expected.length, `${encoding}: the wire body is actually compressed`);
        assert.equal(sha256(decode(res.body)), sha256(expected), `${encoding}: decodes to the recorded module`);
      }
      // No Accept-Encoding, no compression.
      const identity = await rawGet(app.port, '/scramjet/scramjet.wasm', { 'Accept-Encoding': 'identity' });
      assert.equal(identity.headers['content-encoding'], undefined);
      assert.equal(sha256(identity.body), sha256(expected));
      // The libcurl module takes the same compressed path.
      const libcurl = recordedWasm('libcurl');
      const br = await rawGet(app.port, '/scramjet/libcurl.wasm', { 'Accept-Encoding': 'br' });
      assert.equal(br.headers['content-encoding'], 'br');
      assert.ok(br.body.length < libcurl.length, 'libcurl: the wire body is actually compressed');
      assert.equal(sha256(zlib.brotliDecompressSync(br.body)), sha256(libcurl), 'libcurl: decodes to the recorded module');
    } finally {
      await app.close();
    }
  });

  it('WASM-T3: a corrupt module fails start-up; a missing module is a 404', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-wasm-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><title>t</title></head><body></body></html>');
    fs.mkdirSync(path.join(dir, 'scramjet'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scramjet/scramjet.wasm'), 'not a wasm module');
    assert.throws(
      () => createServer({ publicDir: dir, testOnly: { disableRateLimit: true } }),
      /scramjet\/scramjet\.wasm is not a WebAssembly module/
    );
    // The magic bytes alone do not pass: a truncated module with a
    // valid header fails validation at start-up too.
    fs.writeFileSync(
      path.join(dir, 'scramjet/scramjet.wasm'),
      Buffer.concat([Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), Buffer.from('truncated')])
    );
    assert.throws(
      () => createServer({ publicDir: dir, testOnly: { disableRateLimit: true } }),
      /scramjet\/scramjet\.wasm is not a WebAssembly module/
    );
    fs.rmSync(path.join(dir, 'scramjet/scramjet.wasm'));
    const app = createServer({ publicDir: dir, testOnly: { disableRateLimit: true } });
    await listenLoopback(app.server);
    try {
      const res = await rawGet(app.server.address().port, '/scramjet/scramjet.wasm');
      assert.equal(res.status, 404);
    } finally {
      await app.close();
    }
  });

  it('WASM-T3b: a wasm path that exists but cannot be read fails start-up; only absence is a 404', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-wasm-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><title>t</title></head><body></body></html>');
    // A directory where the module belongs: present, not a
    // regular file, and not the fixture-absence case. Named at
    // start-up, as a FIFO there is, instead of read.
    fs.mkdirSync(path.join(dir, 'scramjet/scramjet.wasm'), { recursive: true });
    assert.throws(
      () => createServer({ publicDir: dir, testOnly: { disableRateLimit: true } }),
      /scramjet\/scramjet\.wasm is not a regular file/,
      'a directory at the module path is a start-up error, not a silent 404'
    );
    // A file where the scramjet directory belongs.
    fs.rmSync(path.join(dir, 'scramjet'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scramjet'), 'not a directory');
    assert.throws(
      () => createServer({ publicDir: dir, testOnly: { disableRateLimit: true } }),
      (err) => err.code === 'ENOTDIR',
      'ENOTDIR is a start-up error, not a silent 404'
    );
  });
});
