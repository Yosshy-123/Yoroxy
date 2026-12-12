/*
 * Unit tests for browser scripts that are pure logic. No browser: each script
 * is evaluated in a bare vm context with a `window` object, as the page would.
 *
 * R-UNIT-01  text.js        truncate
 * R-UNIT-02  validators.js  message validation
 * R-UNIT-03  tab-view.js    the view of a tab given to the interface
 * R-UNIT-04  toast-registry.js
 * R-UNIT-05  settings/engines.js  ids of custom search engines
 * R-UNIT-08  url-utils.js         credential-shaped input never reaches search
 * R-UNIT-09  url-codec.js         proxied-URL codec round-trip and obfuscation
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { covers } from '../../support/traceability.mjs';

const JS = new URL('../../../public/assets/js/', import.meta.url);

/* Loads the scripts, in order, into one context; returns the Yoroxy namespace. */
function load(...files) {
  const win = { crypto: webcrypto, addEventListener: () => {} }; // what a page's window has
  const context = vm.createContext({
    window: win,
    console,
    URL,
    URLSearchParams,
    TextDecoder,
    performance,
    document: { baseURI: 'http://app.example/container.html' },
  });
  for (const f of files) vm.runInContext(fs.readFileSync(new URL(f, JS), 'utf8'), context, { filename: f });
  return win.Yoroxy;
}

/* Objects made inside the vm context have another Object.prototype: compare as data. */
const plain = (v) => JSON.parse(JSON.stringify(v));

describe('browser units', () => {
  it('R-UNIT-01: truncate cuts at the limit and never splits a surrogate pair', () => {
    covers('R-UNIT-01', ['BROWSER-UNITS']);
    const { truncate } = load('common/text.js').text;
    assert.equal(truncate('', 5), '');
    assert.equal(truncate(null, 5), '');
    assert.equal(truncate(undefined, 5), '');
    assert.equal(truncate(12345, 3), '123');
    assert.equal(truncate('abcd', 0), '');
    assert.equal(truncate('abcd', -1), '');
    assert.equal(truncate('abcd', 4), 'abcd', 'exactly the limit');
    assert.equal(truncate('abcd', 3), 'abc', 'one over the limit');
    assert.equal(truncate('a😀', 3), 'a😀', 'the pair fits');
    assert.equal(truncate('a😀', 2), 'a', 'the limit falls inside the pair: drop the whole pair');
    assert.equal(truncate('😀😀', 1), '');
    for (let max = 0; max <= 12; max++) {
      const out = truncate('x😀y😀z😀😀😀', max);
      assert.ok(out.length <= max, `length ${out.length} <= ${max}`);
      const last = out.charCodeAt(out.length - 1);
      assert.ok(!(last >= 0xd800 && last <= 0xdbff), 'no lone high surrogate at the end');
    }
  });

  it('R-UNIT-02: validate accepts exactly the declared shape and returns a clean copy', () => {
    covers('R-UNIT-02', ['BROWSER-UNITS']);
    const { validate, V, isPlainObject } = load('protocol/validators.js').validators;
    const table = {
      'm:a': { n: V.int(0, 10), s: V.str(3), flag: V.bool, pick: V.oneOf(['x', 'y']), maybe: V.nullable(V.str(2)) },
      'm:list': { items: V.list(V.int(0, 1), 2) },
      'm:none': {},
    };
    const good = { type: 'm:a', n: 10, s: 'abc', flag: false, pick: 'y', maybe: null };
    const copy = validate(table, good);
    assert.deepEqual(plain(copy), good);
    assert.notEqual(copy, good, 'a copy, not the received object');

    const bad = (patch) => validate(table, { ...good, ...patch });
    assert.equal(bad({ n: 11 }), null, 'int above the limit');
    assert.equal(bad({ n: -1 }), null, 'int below the limit');
    assert.equal(bad({ n: 1.5 }), null, 'not an integer');
    assert.equal(bad({ n: NaN }), null);
    assert.equal(bad({ n: Infinity }), null);
    assert.equal(bad({ n: '1' }), null, 'wrong type');
    assert.equal(bad({ s: 'abcd' }), null, 'string one over the limit');
    assert.equal(bad({ pick: 'z' }), null);
    assert.equal(bad({ maybe: 'abc' }), null);
    assert.equal(bad({ extra: 1 }), null, 'extra field');
    const { n, ...missing } = good;
    assert.equal(validate(table, missing), null, 'missing field');
    void n;

    assert.equal(validate(table, { type: 'nope' }), null, 'unknown type');
    for (const type of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      assert.equal(validate(table, { type }), null, `type ${type} is not inherited into the table`);
    }
    assert.equal(validate(table, JSON.parse('{"type":"m:none","__proto__":{"x":1}}')), null, 'an own "__proto__" key counts as an extra field');
    assert.deepEqual(plain(validate(table, { type: 'm:none' })), { type: 'm:none' });
    for (const notAnObject of [null, undefined, 'm:none', 7, [], [{ type: 'm:none' }], new Date(), new Map()]) {
      assert.equal(validate(table, notAnObject), null, String(notAnObject));
    }
    assert.equal(validate(table, Object.assign(Object.create({ inherited: 1 }), { type: 'm:none' })), null, 'not a plain object');
    assert.ok(isPlainObject(Object.create(null)));

    assert.ok(validate(table, { type: 'm:list', items: [1, 0] }), 'list at its limit');
    assert.equal(validate(table, { type: 'm:list', items: [1, 0, 1] }), null, 'list one over the limit');
    assert.equal(validate(table, { type: 'm:list', items: [1, 2] }), null, 'a bad item');
    assert.equal(validate(table, { type: 'm:list', items: 'ab' }), null, 'not an array');
  });

  it('R-UNIT-03: viewOf cuts every string, keeps only sane data: icons, and coerces flags', () => {
    covers('R-UNIT-03', ['BROWSER-UNITS']);
    const Y = load('common/config.js', 'common/text.js', 'container/tab-view.js');
    const C = Y.config;
    const base = { id: 'tab-1', url: 'https://example.com/', title: 'T', favicon: null, loading: 1, canGoBack: 0, canGoForward: undefined, kind: 'web' };
    const view = (patch) => plain(Y.tabView.viewOf({ ...base, ...patch }));

    assert.deepEqual(view({}), {
      id: 'tab-1', url: 'https://example.com/', title: 'T', favicon: null, faviconId: null,
      loading: true, canGoBack: false, canGoForward: false, address: 'https://example.com/',
    });
    assert.equal(view({ title: 'x'.repeat(C.MAX_TAB_TITLE + 100) }).title.length, C.MAX_TAB_TITLE);
    assert.equal(view({ title: 'x'.repeat(C.MAX_TAB_TITLE) }).title.length, C.MAX_TAB_TITLE);
    const long = view({ url: 'u'.repeat(C.MAX_BRIDGE_URL + 5) });
    assert.equal(long.url.length, C.MAX_BRIDGE_URL);
    assert.equal(long.address.length, C.MAX_BRIDGE_URL);
    assert.equal(view({ kind: 'internal', internalName: 'newtab', url: 'https://x/internal/newtab.html' }).address, '');
    assert.equal(view({ kind: 'internal', internalName: 'settings', url: 'https://x/s' }).address, 'https://x/s');

    const prefix = 'data:image/png;base64,';
    const atLimit = prefix + 'A'.repeat(C.MAX_FAVICON_DATA_URL - prefix.length);
    assert.equal(view({ favicon: atLimit }).favicon, atLimit, 'an icon exactly at the limit');
    assert.equal(view({ favicon: atLimit + 'A' }).favicon, null, 'one character over');
    for (const bad of ['javascript:alert(1)', 'http://x/i.png', 'blob:http://x/1', 'data:text/html,<b>', 42, {}]) {
      assert.equal(view({ favicon: bad }).favicon, null, String(bad));
    }
    assert.ok(view({ favicon: 'DATA:IMAGE/png;base64,AAAA' }).favicon, 'the scheme is case-insensitive');
  });

  it('R-UNIT-04: toast actions run once, only the latest eight are kept, dismissed ones are dropped', () => {
    covers('R-UNIT-04', ['BROWSER-UNITS']);
    const Y = load('common/config.js', 'common/text.js', 'container/toast-registry.js');
    const sent = [];
    const toasts = Y.toastRegistry.create((m) => sent.push(plain(m)));
    const ran = [];
    for (let i = 1; i <= 9; i++) toasts.toast({ message: 'm' + i, actionLabel: 'Undo', onAction: () => ran.push(i) });
    assert.equal(sent.length, 9);
    assert.deepEqual(sent[0], { type: 'ui:toast', id: 'toast-1', message: 'm1', actionLabel: 'Undo', timeout: 0 });

    toasts.onAction('toast-1');
    assert.deepEqual(ran, [], 'the oldest of nine was dropped');
    toasts.onAction('toast-2');
    toasts.onAction('toast-2');
    assert.deepEqual(ran, [2], 'an action runs once');
    toasts.onDismiss('toast-3');
    toasts.onAction('toast-3');
    assert.deepEqual(ran, [2], 'a dismissed toast has no action');
    toasts.onAction('toast-nope');
    toasts.onAction('constructor');
    toasts.onAction('toast-9');
    assert.deepEqual(ran, [2, 9]);

    toasts.toast({ message: 'x'.repeat(500), actionLabel: 'y'.repeat(100), timeout: 3000 });
    const last = sent.at(-1);
    assert.equal(last.message.length, 300);
    assert.equal(last.actionLabel.length, 60);
    assert.equal(last.timeout, 3000);
    toasts.toast({ message: 'plain' });
    assert.equal(sent.at(-1).actionLabel, null);
  });

  it('R-UNIT-05: custom engine ids have the documented form and do not repeat', () => {
    covers('R-UNIT-05', ['BROWSER-UNITS']);
    const seen = new Set();
    for (let round = 0; round < 50; round++) {
      const Y = load('common/config.js', 'common/settings/schema.js', 'common/settings/engines.js');
      let state = plain(Y.settingsSchema.defaults());
      const engines = Y.settingsEngines.create({
        load: () => JSON.parse(JSON.stringify(state)),
        save: (s) => { state = JSON.parse(JSON.stringify(s)); },
      });
      const ids = new Set();
      for (let i = 0; i < Y.config.MAX_CUSTOM_ENGINES; i++) {
        const res = engines.addEngine({ name: `Engine ${i}`, template: `https://e${i}.example.com/?q=%s` });
        assert.ok(res.ok, JSON.stringify(res));
        assert.match(res.engine.id, /^custom-[a-z0-9]{8}$/);
        assert.ok(!ids.has(res.engine.id), 'unique within one list');
        ids.add(res.engine.id);
        seen.add(res.engine.id);
      }
      assert.equal(engines.addEngine({ name: 'One too many', template: 'https://x.example.com/?q=%s' }).ok, false, 'the limit still holds');
    }
    assert.equal(seen.size, 1000, 'no repeats across 1000 generated ids');
  });

  it('R-UNIT-08: credential-shaped input with whitespace and handler schemes never reach search', () => {
    covers('R-UNIT-08', ['BROWSER-UNITS', 'URL-CREDENTIALS']);
    const Y = load(
      'common/config.js',
      'common/settings/schema.js',
      'common/settings/persistence.js',
      'common/settings/engines.js',
      'common/settings/store.js',
      'common/url-utils.js',
    );
    const settings = plain(Y.settingsSchema.defaults());
    const resolve = (input) => plain(Y.url.resolve(input, settings));

    // A password in the first token, whatever follows it: the whole
    // input is the credentials error, never a search carrying it.
    for (const input of [
      'alice:s3cret@example.com some words',
      'alice:s3cret@example.com\tsome',
      'alice:s3cret@example.com\nsome',
      'https://alice:s3cret@example.com/path words',
      'alice:s3cret@',
    ]) {
      assert.deepEqual(resolve(input), { kind: 'error', type: 'credentials' }, JSON.stringify(input));
    }

    // Handler and socket schemes name an address, not search words:
    // searching for them would hand the address to the search engine.
    for (const [input, scheme] of [
      ['mailto:alice@example.com', 'mailto'],
      ['tel:+81-90-0000-0000', 'tel'],
      ['ws://example.com/socket', 'ws'],
    ]) {
      assert.deepEqual(
        resolve(input),
        { kind: 'error', type: 'unsupported-scheme', scheme },
        JSON.stringify(input),
      );
    }

    // Controls: phrases without a password stay searches.
    for (const input of ['email: foo@example.com', 'git@github.com:user/repo', 'example.com hello']) {
      const out = resolve(input);
      assert.equal(out.kind, 'web', JSON.stringify(input));
      assert.equal(out.via, 'search', JSON.stringify(input));
    }
  });

  it('R-UNIT-09: the proxied-URL codec round-trips and leaves no readable text', () => {
    covers('R-UNIT-09', ['BROWSER-UNITS', 'PROXY-URL-OBFUSCATION']);
    const { encode, decode } = load('common/url-codec.js').urlCodec;
    // The controller serialises both functions into other realms, so the
    // serialised forms alone must work, with no closure to lean on.
    const enc = eval('(' + encode.toString() + ')');
    const dec = eval('(' + decode.toString() + ')');
    for (const url of [
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42',
      'https://example.com/' + 'a'.repeat(5000),
      'http://127.0.0.1:8080/blockedkeyword?next=/login',
      'https://xn--r8jz45g.example/%E3%83%91%E3%82%B9?q=%E3%82%AD%E3%83%BC',
      'http://a',
      'https://ab',
    ]) {
      const encoded = enc(url);
      assert.match(encoded, /^~[A-Za-z0-9_-]+$/, 'marker plus URL-safe alphabet only');
      assert.equal(dec(encoded), url, 'round-trip: ' + url.slice(0, 60));
      for (const word of ['youtube', 'blockedkeyword', 'example', 'http', '127.0.0.1']) {
        assert.ok(!encoded.includes(word), word + ' must not appear in ' + encoded);
      }
      // A plain base64 decode of the encoded form is not readable either.
      const plain = Buffer.from(encoded.slice(1).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('latin1');
      assert.ok(!plain.includes('http') && !plain.includes('youtube'), 'no readable text under base64');
    }
    // Unicode outside percent-encoding (the codec is not URL-only input).
    assert.equal(dec(enc('https://\u4f8b\u3048.\u30c6\u30b9\u30c8/\u30d1\u30b9')), 'https://\u4f8b\u3048.\u30c6\u30b9\u30c8/\u30d1\u30b9');
    assert.equal(enc(''), '');
    assert.equal(dec(''), '');
    // A lone surrogate becomes U+FFFD in both forms.
    assert.equal(dec(enc('https://example.com/\ud800')), 'https://example.com/\ufffd');
    assert.equal(enc('\ud800'), '%EF%BF%BD');
    // Fragments (anything that is not an http(s) URL) keep their
    // serialised form, so the browser still scrolls to them and
    // reports them as location.hash: percent-escapes already in the
    // fragment are not encoded a second time, and a raw character
    // that cannot appear in a serialised fragment is escaped once.
    assert.equal(enc('section'), 'section');
    assert.equal(dec('section'), 'section');
    assert.equal(enc('a%20b&c'), 'a%20b&c', 'already encoded: kept, not double-encoded');
    assert.equal(dec('a%20b&c'), 'a%20b&c');
    assert.equal(enc('a b&c'), 'a%20b&c');
    assert.equal(dec(enc('a b&c')), 'a%20b&c', 'decoding gives the serialised fragment');
    assert.equal(enc('%E3%81%82'), '%E3%81%82');
    assert.equal(enc('\u3042'), '%E3%81%82');
    assert.equal(dec(enc('\u3042')), '%E3%81%82');
    assert.equal(enc('/route?x=1&y=2'), '/route?x=1&y=2', 'hash-routing text is kept');
    assert.equal(enc('%zz'), '%zz', 'a stray percent is fragment text');
    assert.equal(dec('%zz'), '%zz');
    // A fragment starting with '~' is escaped clear of the marker and
    // round-trips, instead of being read as an encoded URL.
    for (const frag of ['~abc', '~AA', '~']) {
      assert.equal(enc(frag), '%7E' + frag.slice(1), 'leading ~ escaped: ' + frag);
      assert.equal(dec(enc(frag)), frag, 'round-trip: ' + frag);
    }
    assert.equal(enc('a~b'), 'a~b', 'only a leading ~ is escaped');
    for (const bad of ['~a', '~ab=c', '~ab c', '~____']) {
      assert.throws(() => dec(bad), URIError, 'malformed input throws: ' + bad);
    }
    // Non-zero padding bits: encode writes them as zero, so flipping
    // the last character's low bit makes a form encode never produced.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const short = enc('http://a');
    const flipped = short.slice(0, -1) +
      alphabet[alphabet.indexOf(short.at(-1)) ^ 1];
    assert.throws(() => dec(flipped), URIError, 'non-zero padding bits throw');

    // The shell side (url-utils.js): a proxied path decodes only to an
    // http(s) URL, within the length cap, and a proxied form that does
    // not decode is marked undecodable rather than read as this app's
    // own URL - the distinction permission attribution relies on.
    const Y = load('common/config.js', 'common/url-codec.js', 'common/url-utils.js');
    const prefix = '/sj/ctrl/frame/';
    for (const real of [
      'https://example.com/p#~AA',
      'https://example.com/p#~abc',
      'https://example.com/p#a%20b',
      'https://example.com/p#%E3%81%82',
    ]) {
      const proxied = Y.url.proxyPath(prefix, real);
      const parsed = new URL(proxied, 'http://app.example/');
      assert.equal(
        Y.url.decodeProxyPath(parsed.pathname, parsed.search, parsed.hash),
        real,
        'proxied round-trip: ' + real
      );
      assert.deepEqual(
        plain(Y.url.fromLocation(parsed.href)),
        { kind: 'web', url: real },
        'fromLocation: ' + real
      );
      // The origin a permission request is attributed to is decoded
      // from the proxied path: the site's, never this app's.
      assert.equal(
        new URL(Y.url.decodeProxyPath(parsed.pathname, '', '')).origin,
        'https://example.com'
      );
    }
    assert.ok(Y.url.proxyPath(prefix, 'https://example.com/p#~AA').endsWith('#%7EAA'));
    // Fragment position: a literal leading '~' in the hash (a page
    // script assigning location.hash writes it unencoded) is fragment
    // text, not the encoded-URL marker.
    const tildePath = new URL(
      Y.url.proxyPath(prefix, 'https://example.com/p'), 'http://app.example/');
    assert.equal(
      Y.url.decodeProxyPath(tildePath.pathname, '', '#~AA'),
      'https://example.com/p#~AA'
    );
    assert.ok(Y.url.proxyPath(prefix, 'https://example.com/p#a b').endsWith('#a%20b'));
    for (const badPath of [
      prefix + '~ab=c', // malformed encoded form
      prefix + 'section', // decodes to a fragment, not an http(s) URL
      prefix + '~AA', // decodes to text that is not an http(s) URL
      prefix + '~' + 'A'.repeat(70000), // past the length cap
    ]) {
      assert.equal(Y.url.decodeProxyPath(badPath, '', ''), null, 'null: ' + badPath.slice(0, 40));
      const loc = Y.url.fromLocation('http://app.example' + badPath);
      assert.equal(loc.kind, 'web');
      assert.equal(loc.undecodable, true, 'marked undecodable: ' + badPath.slice(0, 40));
      assert.equal(loc.url, 'http://app.example' + badPath);
    }
    const goodPath = new URL(Y.url.proxyPath(prefix, 'https://example.com/p'), 'http://app.example/');
    assert.equal(
      Y.url.decodeProxyPath(goodPath.pathname, '', '#' + 'a'.repeat(70000)),
      null,
      'an over-long fragment is not decoded'
    );
    // Another origin serving a proxied shape is just a web page.
    const foreign = Y.url.fromLocation('https://other.example' + prefix + '~ab=c');
    assert.equal(foreign.undecodable, undefined);
  });
});
