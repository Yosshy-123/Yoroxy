/*
 * A minimal Wisp client for the server tests: just enough of the protocol
 * (src/server/wisp/packet.js) to open streams and observe refusals.
 * A packet is a type byte, a little-endian uint32 stream id, then the
 * payload. CONNECT (0x01) carries the stream type (TCP = 0x01, UDP = 0x02),
 * a little-endian uint16 port and the hostname; DATA (0x02) carries raw
 * bytes; CLOSE (0x04) carries one reason byte (HostBlocked = 0x48,
 * ConnThrottled = 0x49). No Sec-WebSocket-Protocol header is sent, so the
 * server speaks Wisp v1: it opens with a CONTINUE (0x03) on stream 0 and
 * then accepts CONNECT packets.
 */
import assert from 'node:assert/strict';
import WebSocket from 'ws';

export const WISP = { CONNECT: 0x01, DATA: 0x02, CONTINUE: 0x03, CLOSE: 0x04, TCP: 0x01, UDP: 0x02, HOST_BLOCKED: 0x48, CONN_THROTTLED: 0x49 };

export function wispPacket(type, streamId, payload) {
  const packet = Buffer.alloc(5 + payload.length);
  packet[0] = type;
  packet.writeUInt32LE(streamId, 1);
  payload.copy(packet, 5);
  return packet;
}

export function connectPacket(streamId, hostname, port, streamType = WISP.TCP) {
  const host = Buffer.from(hostname);
  const payload = Buffer.alloc(3 + host.length);
  payload[0] = streamType;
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
export function wispAttempt(port, { host = `127.0.0.1:${port}`, headers = {}, path = '/wisp/', ...unknownOptions } = {}) {
  // An option not read here is a typo, not a no-op: a mistyped
  // host/headers/path would silently attempt the default upgrade
  // and a refusal test would pass (or fail) for the wrong reason.
  const unknown = Object.keys(unknownOptions);
  if (unknown.length > 0) {
    throw new Error(`unknown wispAttempt option(s): ${unknown.join(', ')}`);
  }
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

/*
 * Collects every packet a Wisp connection receives, for tests that drive
 * several streams on one connection and assert on the packet sequence.
 * waitFor(predicate) resolves with the first matching packet (already
 * received or yet to come) and rejects on timeout or connection close.
 */
export class PacketCollector {
  constructor(ws) {
    this.ws = ws;
    this.packets = [];
    this.waiters = [];
    this.closed = false;
    ws.on('message', (data) => {
      const packet = Buffer.from(data);
      // A packet shorter than the 5-byte header is recorded as
      // malformed for the test to assert on, not thrown inside
      // this handler, where it would crash the worker instead of
      // failing the test that received it.
      const parsed = packet.length < 5
        ? { type: packet[0] ?? null, streamId: null, payload: packet, closeReason: null, malformed: true }
        : {
            type: packet[0],
            streamId: packet.readUInt32LE(1),
            payload: packet.subarray(5),
            closeReason: packet[0] === WISP.CLOSE ? (packet[5] ?? null) : null,
          };
      this.packets.push(parsed);
      this.waiters = this.waiters.filter((waiter) => {
        if (!waiter.predicate(parsed)) return true;
        clearTimeout(waiter.timer);
        waiter.resolve(parsed);
        return false;
      });
    });
    ws.once('close', () => {
      this.closed = true;
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error('the Wisp connection closed while waiting for a packet'));
      }
    });
  }

  waitFor(predicate, timeoutMs = 10000) {
    const found = this.packets.find(predicate);
    if (found) return Promise.resolve(found);
    if (this.closed) return Promise.reject(new Error('the Wisp connection is already closed'));
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index !== -1) {
          this.waiters.splice(index, 1);
          reject(new Error('timed out waiting for a Wisp packet'));
        }
      }, timeoutMs);
      waiter.timer.unref();
      this.waiters.push(waiter);
    });
  }
}

export function closeWs(ws) {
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
export async function wispFetch(port, hostname, targetPort, options = {}) {
  const attempt = await wispAttempt(port, options);
  assert.equal(attempt.status, 101, 'the Wisp upgrade itself is accepted');
  const ws = attempt.ws;
  try {
    return await new Promise((resolve, reject) => {
      // DATA payloads are collected as bytes and decoded once, at
      // the end: a multi-byte UTF-8 character split across packets
      // would decode to replacement characters packet by packet.
      const chunks = [];
      const bodySoFar = () => Buffer.concat(chunks).toString('utf8');
      const timer = setTimeout(() => reject(new Error(`Wisp stream to ${hostname}:${targetPort} never answered (body so far: ${JSON.stringify(bodySoFar())})`)), 5000);
      const done = (closeReason) => {
        clearTimeout(timer);
        resolve({ body: bodySoFar(), closeReason });
      };
      ws.on('message', (data) => {
        const packet = Buffer.from(data);
        if (packet.length < 5) {
          clearTimeout(timer);
          reject(new Error(`malformed Wisp packet of ${packet.length} bytes from the server`));
          return;
        }
        const type = packet[0];
        const streamId = packet.readUInt32LE(1);
        if (type === WISP.CONTINUE && streamId === 0) {
          // the server's opening CONTINUE; the CONNECT below is already sent
        } else if (type === WISP.DATA && streamId === 1) {
          chunks.push(packet.subarray(5));
          if (Buffer.concat(chunks).includes('hello')) done(null);
        } else if (type === WISP.CLOSE && streamId === 1) {
          done(packet[5] ?? null);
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

