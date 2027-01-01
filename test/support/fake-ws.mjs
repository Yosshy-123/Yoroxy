/*
 * The in-process WebSocket stand-in the Wisp specs drive
 * ServerConnection and AsyncWebSocket with: an EventEmitter
 * carrying the ws surface they call (readyState with its OPEN
 * and CONNECTING values, send, close, terminate, ping, pong,
 * pause, resume), recording what a spec asserts on - sent
 * frames, close codes, terminations, pauses and resumes,
 * pings and pongs. Recording is unconditional; a spec reads
 * the fields its case is about and the rest stand unused.
 *
 * Two behaviours differ by case and stand as options:
 * closeHolds, where close() moves to CLOSING (readyState 2)
 * and no close event follows until terminate(), as a peer
 * that never answers the close frame stands; and
 * deferCallbacks, where send and pong callbacks are held in
 * callbacks / pongCallbacks for the spec to release by hand
 * instead of firing at once. A case needing another shape
 * (a send that throws, a flush that reports an error)
 * subclasses this and overrides that one method.
 */
import { EventEmitter } from 'node:events';

export class FakeWs extends EventEmitter {
  constructor({ closeHolds = false, deferCallbacks = false, ...unknownOptions } = {}) {
    // An option not read here is a typo, not a no-op: a mistyped
    // closeHolds would run the case against a socket that closes
    // at once instead of the held one it asked for.
    const unknown = Object.keys(unknownOptions);
    if (unknown.length > 0) {
      throw new Error(`unknown FakeWs option(s): ${unknown.join(', ')}`);
    }
    super();
    this.CONNECTING = 0;
    this.OPEN = 1;
    this.readyState = 1;
    this.sent = [];
    this.closeCodes = [];
    this.terminations = 0;
    this.pauses = 0;
    this.resumes = 0;
    this.callbacks = [];
    this.pings = 0;
    this.pongs = [];
    this.pongCallbacks = [];
    this.closeHolds = closeHolds;
    this.deferCallbacks = deferCallbacks;
  }

  send(data, cb) {
    this.sent.push(Buffer.from(data));
    if (this.deferCallbacks) this.callbacks.push(cb);
    else if (cb) cb();
  }

  close(code) {
    this.closeCodes.push(code);
    if (this.closeHolds) {
      this.readyState = 2;
      return;
    }
    this.readyState = 3;
    this.emit('close');
  }

  terminate() {
    this.terminations += 1;
    this.readyState = 3;
    this.emit('close');
  }

  ping() { this.pings += 1; }

  pong(data, mask, cb) {
    this.pongs.push([data, mask]);
    if (this.deferCallbacks) this.pongCallbacks.push(cb);
    else if (cb) cb();
  }

  pause() { this.pauses += 1; }

  resume() { this.resumes += 1; }
}
