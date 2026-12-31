/*
 * N-01..N-03: classification of ignorable network errors.
 * Pure unit tests - no browser, no server.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isIgnorableNetworkError } from '../../../src/server/network-errors.js';

const withCode = (code, message = 'x') => Object.assign(new Error(message), { code });

describe('network error classification', () => {
  it('N-01: connection-ended codes are ignorable', () => {
    for (const code of ['ECONNRESET', 'EPIPE', 'ECONNABORTED', 'ETIMEDOUT', 'HPE_INVALID_EOF_STATE']) {
      assert.equal(isIgnorableNetworkError(withCode(code)), true, code);
    }
  });

  it('N-02: real bugs are NOT ignorable (no substring matching on messages)', () => {
    assert.equal(isIgnorableNetworkError(new TypeError("Cannot read properties of undefined (reading 'x')")), false);
    assert.equal(isIgnorableNetworkError(new Error('transaction aborted by the billing module')), false);
    assert.equal(isIgnorableNetworkError(new Error('the socket hang up handler is missing')), false);
    assert.equal(isIgnorableNetworkError(withCode('ENOENT')), false);
    assert.equal(isIgnorableNetworkError(withCode('ERR_STREAM_DESTROYED')), false);
    assert.equal(isIgnorableNetworkError(withCode('EADDRINUSE')), false);
  });

  it('N-03: odd inputs never throw and are not ignorable', () => {
    for (const value of [undefined, null, 0, '', 'aborted', 'ECONNRESET', 42, true, Symbol('s'), () => {}]) {
      assert.equal(isIgnorableNetworkError(value), false, String(typeof value));
    }
    const cyclic = new Error('wrapper');
    cyclic.cause = cyclic;
    // The classifier reads only the error's own code and never walks
    // the cause chain, so a self-referential cause is just an error
    // with no ignorable code of its own.
    assert.equal(isIgnorableNetworkError(cyclic), false, 'self-referential cause, no code of its own');
    assert.equal(isIgnorableNetworkError(Object.create(null)), false, 'object without a prototype');
  });
});
