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
 * R-UNIT-10  ui-messages.js       container <-> interface message shapes
 * R-UNIT-11  settings store       opt-in lists and stored-grant rules
 * R-UNIT-12  settings store       theme, export / import validation
 * R-UNIT-13  url-utils.js         malformed and unknown-scheme input
 * R-UNIT-14  config.js            zoom levels and stepping
 * R-UNIT-15  ui-messages.js       find-in-page message shapes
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
      loading: true, loadState: 'loading', canGoBack: false, canGoForward: false, address: 'https://example.com/',
      bookmarked: false, permissionWaiting: 0,
      pinned: false, muted: false, audible: false, zoom: 100,
    });
    assert.equal(view({ zoom: 150 }).zoom, 150, 'a zoom level passes');
    for (const bad of [149, 0, -100, '150', null, undefined, NaN]) {
      assert.equal(view({ zoom: bad }).zoom, 100, `zoom ${String(bad)} is not a level`);
    }
    const flagged = view({ pinned: 1, muted: 'yes', audible: undefined });
    assert.deepEqual(
      [flagged.pinned, flagged.muted, flagged.audible],
      [true, true, false],
      'the pin and sound flags are coerced to booleans'
    );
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
    assert.deepEqual(sent[0], { type: 'ui:toast', id: 'toast-1', message: 'm1', actionLabel: 'Undo', timeout: 0, kind: 'info' });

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

    // onDismiss runs when the toast goes away without its action -
    // closed, evicted past the kept-actions cap, or cleared with the
    // interface - and never after the action ran.
    const dismissed = [];
    const acted = [];
    const confirm = (n) => toasts.toast({
      message: 'confirm ' + n,
      actionLabel: 'Open',
      onAction: () => acted.push(n),
      onDismiss: () => dismissed.push(n),
    });
    confirm(1);
    const firstId = sent.at(-1).id;
    toasts.onAction(firstId);
    toasts.onDismiss(firstId);
    assert.deepEqual(acted, [1]);
    assert.deepEqual(dismissed, [], 'no dismissal after the action');
    confirm(2);
    toasts.onDismiss(sent.at(-1).id);
    assert.deepEqual(dismissed, [2], 'a closed toast dismisses');
    for (let i = 3; i <= 11; i++) confirm(i);
    assert.ok(dismissed.includes(3), 'an evicted toast dismisses');
    toasts.clear();
    assert.ok(dismissed.includes(11), 'clearing dismisses what is left');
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
      assert.match(encoded, /^~\.[A-Za-z0-9_-]+$/, 'marker, nonce, and URL-safe alphabet only');
      assert.notEqual(enc(url), encoded, 'a random nonce: two encodings of one URL differ');
      assert.equal(dec(enc(url)), url, 'the second encoding round-trips too');
      assert.equal(dec(encoded), url, 'round-trip: ' + url.slice(0, 60));
      for (const word of ['youtube', 'blockedkeyword', 'example', 'http', '127.0.0.1']) {
        assert.ok(!encoded.includes(word), word + ' must not appear in ' + encoded);
      }
      // A plain base64 decode of the encoded form is not readable either.
      const plain = Buffer.from(encoded.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('latin1');
      assert.ok(!plain.includes('http') && !plain.includes('youtube'), 'no readable text under base64');
    }
    // Unicode outside percent-encoding (the codec is not URL-only input).
    assert.equal(dec(enc('https://\u4f8b\u3048.\u30c6\u30b9\u30c8/\u30d1\u30b9')), 'https://\u4f8b\u3048.\u30c6\u30b9\u30c8/\u30d1\u30b9');
    assert.equal(enc(''), '');
    assert.equal(dec(''), '');
    // The nonce-less form decodes as it always did.
    assert.equal(dec('~aIWymJzjkOesi515RikQLzsBLYnM6B7Cpyc'), 'https://example.com/legacy');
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
  it('R-UNIT-10: the interface protocol shapes suggestions, dismiss, and partial answers', () => {
    covers('R-UNIT-10', ['BROWSER-UNITS']);
    const Y = load('common/config.js', 'protocol/validators.js', 'protocol/ui-messages.js');
    const { validate } = Y.validators;
    const { FROM_UI, FROM_CONTAINER } = Y.uiMessages;
    const ok = (table, msg) => validate(table, msg) !== null;

    assert.equal(FROM_CONTAINER['ui:closeDrawer'], undefined, 'no closeDrawer message');
    assert.ok(ok(FROM_UI, { type: 'ui:addressInput', text: 'x'.repeat(512) }));
    assert.ok(!ok(FROM_UI, { type: 'ui:addressInput', text: 'x'.repeat(513) }), 'address input is capped');
    assert.ok(!ok(FROM_UI, { type: 'ui:addressInput', text: 'a', extra: 1 }));

    const item = { url: 'https://example.com/', title: 'Example', source: 'Bookmark' };
    assert.ok(ok(FROM_CONTAINER, { type: 'ui:suggestions', text: 'ex', items: Array(8).fill(item) }), 'eight suggestions');
    assert.ok(!ok(FROM_CONTAINER, { type: 'ui:suggestions', text: 'ex', items: Array(9).fill(item) }), 'nine is too many');
    assert.ok(!ok(FROM_CONTAINER, { type: 'ui:suggestions', text: 'ex', items: [{ ...item, source: 'Search' }] }), 'the source is named');
    assert.ok(!ok(FROM_CONTAINER, { type: 'ui:suggestions', text: 'ex', items: [{ ...item, url: 'u'.repeat(2049) }] }));
    assert.ok(!ok(FROM_CONTAINER, { type: 'ui:suggestions', text: 'ex', items: [{ ...item, title: 't'.repeat(201) }] }));

    const request = {
      type: 'ui:permissionRequest', id: 'perm-1',
      origin: 'https://frame.example', topOrigin: 'https://top.example',
      features: ['camera'], detail: null,
    };
    assert.ok(ok(FROM_CONTAINER, request), 'an embedded request names both origins');
    assert.ok(ok(FROM_CONTAINER, { ...request, topOrigin: null }), 'a top-level request names none');
    assert.ok(!ok(FROM_CONTAINER, { ...request, topOrigin: 'https://top.example/path' }), 'an origin, not a URL');
    const { topOrigin, ...withoutTop } = request;
    void topOrigin;
    assert.ok(!ok(FROM_CONTAINER, withoutTop), 'topOrigin is always sent');

    for (const decision of ['allow', 'always', 'block', 'dismiss']) {
      assert.ok(ok(FROM_UI, { type: 'ui:permissionDecision', id: 'perm-1', decision }), decision);
    }
    assert.ok(ok(FROM_UI, {
      type: 'ui:permissionDecision', id: 'perm-1', decision: 'allow',
      features: ['camera', 'gamepad'],
    }), 'a partial answer names the allowed subset');
    assert.ok(!ok(FROM_UI, {
      type: 'ui:permissionDecision', id: 'perm-1', decision: 'allow',
      features: ['camera', 'camera'],
    }), 'no feature twice');
    assert.ok(!ok(FROM_UI, {
      type: 'ui:permissionDecision', id: 'perm-1', decision: 'allow',
      features: ['web-share'],
    }), 'only confirmed features');
    assert.equal(Y.config.PERMISSION_FEATURES.length, 30, 'thirty confirmed features');

    for (const action of ['in', 'out', 'reset']) {
      assert.ok(ok(FROM_UI, { type: 'ui:zoom', action }), `ui:zoom ${action}`);
    }
    assert.ok(!ok(FROM_UI, { type: 'ui:zoom', action: '150' }), 'no level crosses');
    assert.ok(!ok(FROM_UI, { type: 'ui:zoom', action: 'in', id: 'tab-1' }),
      'zoom names no tab');
    for (const action of ['zoomIn', 'zoomOut', 'zoomReset']) {
      assert.ok(ok(FROM_CONTAINER, { type: 'ui:shortcut', action, index: null }), action);
      assert.ok(!ok(FROM_CONTAINER, { type: 'ui:shortcut', action, index: 1 }),
        `${action} carries no index`);
    }
    const tabView = {
      id: 'tab-1', url: 'https://example.com/', title: 'T', favicon: null,
      faviconId: null, loading: false, loadState: 'loaded',
      canGoBack: false, canGoForward: false,
      address: 'https://example.com/', bookmarked: false,
      permissionWaiting: 0, pinned: false, muted: false, audible: false,
      zoom: 125,
    };
    assert.ok(ok(FROM_CONTAINER,
      { type: 'ui:update', tab: tabView, activeId: 'tab-1' }), 'a zoom level');
    assert.ok(!ok(FROM_CONTAINER,
      { type: 'ui:update', tab: { ...tabView, zoom: 126 }, activeId: 'tab-1' }),
      'only a level');
  });

  it('R-UNIT-11: opt-in lists store nothing while off, and stored grants follow the http and auto rules', () => {
    covers('R-UNIT-11', ['BROWSER-UNITS']);
    const Y = load(
      'common/config.js',
      'common/origin-display.js',
      'common/settings/schema.js',
      'common/settings/persistence.js',
      'common/settings/engines.js',
      'common/settings/store.js',
    );
    const S = Y.settings;

    // Off by default: nothing is stored, and reads are empty.
    assert.deepEqual(plain(S.getFeatures()), { bookmarks: false, closedTabs: false, sessionRestore: false, downloads: false });
    assert.equal(S.toggleBookmark('https://example.com/', 'Example'), null);
    assert.equal(S.recordClosedTab('https://example.com/', 'Example'), false);
    assert.equal(S.saveSession([{ url: 'https://example.com/', title: 'Example' }], 0), false);
    assert.equal(S.recordDownload({ filename: 'a.txt', url: 'https://example.com/a.txt', source: 'https://example.com' }), null);
    assert.deepEqual(plain(S.getBookmarks()), []);
    assert.deepEqual(plain(S.getDownloads()), []);
    assert.equal(S.getSession(), null);

    S.setFeature('bookmarks', true);
    S.setFeature('closedTabs', true);
    S.setFeature('sessionRestore', true);
    S.setFeature('downloads', true);
    assert.equal(S.toggleBookmark('https://example.com/', 'Example'), 'added');
    assert.equal(S.toggleBookmark('https://user:secret@example.com/', 'Creds'), null, 'credentials are never stored');
    assert.equal(S.toggleBookmark('https://example.com/' + 'a'.repeat(9000), 'Long'), null, 'past the stored-URL cap');
    assert.equal(S.getBookmarks().length, 1);
    assert.equal(S.toggleBookmark('https://example.com/', 'Example'), 'removed');
    assert.equal(S.recordClosedTab('https://example.com/a', 'A'), true);
    assert.equal(S.getClosedTabs().length, 1);
    assert.equal(S.saveSession([{ url: 'https://example.com/', title: 'Example' }], 0), true);
    assert.equal(S.getSession().tabs.length, 1);
    assert.ok(S.recordDownload({ filename: 'a.txt', url: 'https://example.com/a.txt', source: 'https://example.com' }));
    assert.equal(S.recordDownload({ filename: 'b.txt', url: 'https://user:secret@example.com/b.txt', source: 'https://example.com' }), null, 'credentials are never stored');
    assert.ok(S.recordDownload({ filename: 'c.bin', url: null, source: 'https://example.com' }), 'page-generated downloads record no address');
    assert.equal(S.getDownloads().length, 2);
    assert.equal(S.getDownloads()[0].filename, 'c.bin', 'newest first');
    assert.equal(S.getDownloads()[0].url, null);

    // Turning a feature off deletes what it stored.
    S.setFeature('closedTabs', false);
    assert.deepEqual(plain(S.getClosedTabs()), []);
    S.setFeature('closedTabs', true);
    assert.deepEqual(plain(S.getClosedTabs()), [], 'the list does not come back');

    // Stored grants: https only, never for a feature allowed
    // without a prompt, with a 90-day expiry.
    assert.equal(S.grantPermissions('http://example.com', ['camera'], null), false, 'http is not stored');
    assert.equal(S.grantPermissions('https://example.com', ['screen-wake-lock'], null), false);
    assert.equal(S.grantPermissions('https://example.com', ['speaker-selection'], null), false);
    assert.equal(S.grantPermissions('https://example.com', ['persistent-storage'], null), false);
    assert.equal(S.grantPermissions('https://example.com', ['persistent-storage'], { fileSystemAccess: 'read' }), true);
    assert.equal(S.grantPermissions('https://example.com', ['encrypted-media'], null), true);
    assert.equal(S.grantPermissions('https://example.com', ['gamepad'], null), true);
    const grants = plain(S.getPermissions());
    assert.deepEqual(grants.map((g) => g.feature).sort(), ['encrypted-media', 'gamepad', 'persistent-storage']);
    for (const grant of grants) {
      const days = (grant.expiresAt - Date.now()) / 86400000;
      assert.ok(days > 89 && days <= 90, `grant expires in about 90 days (${days})`);
    }

    // A stored value carrying an http grant or an auto-feature
    // grant is read without them.
    const cleaned = plain(Y.settingsSchema.sanitize({
      permissions: [
        { origin: 'http://example.com', feature: 'camera' },
        { origin: 'https://example.com', feature: 'screen-wake-lock' },
        { origin: 'https://example.com', feature: 'persistent-storage' },
        { origin: 'https://example.com', feature: 'camera' },
      ],
    }));
    assert.deepEqual(cleaned.permissions, [{ origin: 'https://example.com', feature: 'camera' }]);
  });

  it('R-UNIT-12: theme defaults to system and export/import validate and exclude credentials', () => {
    covers('R-UNIT-12', ['BROWSER-UNITS']);
    const Y = load(
      'common/config.js',
      'common/origin-display.js',
      'common/settings/schema.js',
      'common/settings/persistence.js',
      'common/settings/engines.js',
      'common/settings/store.js',
    );
    const S = Y.settings;
    assert.equal(S.load().theme, 'system');
    assert.equal(S.setTheme('dark'), true);
    assert.equal(S.load().theme, 'dark');
    assert.equal(S.setTheme('purple'), false);
    assert.equal(Y.settingsSchema.sanitize({ theme: 'light' }).theme, 'light');
    assert.equal(Y.settingsSchema.sanitize({ theme: 'purple' }).theme, 'system');

    S.setFeature('bookmarks', true);
    S.toggleBookmark('https://example.com/', 'Example');
    const added = S.addEngine({ name: 'Secret', template: 'https://user:pw@example.com/?q=%s' });
    assert.equal(added.ok, true);
    const exported = plain(S.exportData());
    assert.equal(exported.format, 'yoroxy-export');
    assert.equal(exported.settings.theme, 'dark');
    assert.equal(exported.bookmarks.length, 1);
    assert.equal(exported.settings.search.customEngines.length, 0,
      'a credential-bearing engine is left out of an export');
    assert.equal(exported.excludedEngines, 1);
    // The in-memory snapshot keeps it, so Undo restores exactly.
    assert.equal(plain(S.snapshotData()).settings.search.customEngines.length, 1);

    const checked = S.validateImport(exported);
    assert.equal(checked.ok, true, JSON.stringify(checked.errors));
    assert.equal(checked.counts.bookmarks, 1);

    for (const bad of [
      null,
      { format: 'other', version: 1, settings: {} },
      { format: 'yoroxy-export', version: 2, settings: {} },
      { format: 'yoroxy-export', version: 1, settings: { theme: 'purple' } },
      {
        format: 'yoroxy-export', version: 1,
        settings: { features: { bookmarks: true } },
        bookmarks: [{ url: 'https://user:pw@example.com/', title: 'x' }],
      },
      {
        format: 'yoroxy-export', version: 1,
        settings: { features: { bookmarks: true } },
        bookmarks: [{ url: 'javascript:alert(1)', title: 'x' }],
      },
    ]) {
      assert.equal(S.validateImport(bad).ok, false, JSON.stringify(bad));
    }

    // A list for a feature the file leaves off is not restored.
    const offList = S.validateImport({
      format: 'yoroxy-export', version: 1,
      settings: { features: { bookmarks: false } },
      bookmarks: [{ url: 'https://example.com/', title: 'Example' }],
    });
    assert.equal(offList.ok, true);
    assert.equal(offList.counts.bookmarks, 0);
    assert.deepEqual(plain(offList.data.bookmarks), []);
  });

  it('R-UNIT-13: malformed https and unknown schemes are errors, never searches', () => {
    covers('R-UNIT-13', ['BROWSER-UNITS', 'URL-CREDENTIALS']);
    const Y = load(
      'common/config.js',
      'common/origin-display.js',
      'common/settings/schema.js',
      'common/settings/persistence.js',
      'common/settings/engines.js',
      'common/settings/store.js',
      'common/url-utils.js',
    );
    const settings = plain(Y.settingsSchema.defaults());
    const resolve = (input) => plain(Y.url.resolve(input, settings));
    for (const input of [
      'https://example.com:99999/',
      'https://[::1',
      'https://user:pw@example.com:99999/',
      'example.com:abc',
    ]) {
      const out = resolve(input);
      assert.equal(out.kind, 'error', input);
      assert.notEqual(out.via, 'search', input);
    }
    assert.deepEqual(resolve('foo://example.com/'),
      { kind: 'error', type: 'unsupported-scheme', scheme: 'foo' });
    assert.deepEqual(resolve('foo:bar'),
      { kind: 'error', type: 'unsupported-scheme', scheme: 'foo' });
    // Controls: host:port, search operators and phrases still work.
    assert.equal(resolve('localhost:8080/x').kind, 'web');
    assert.equal(resolve('nas:5000').kind, 'web');
    assert.equal(resolve('site:example.com').via, 'search');
    assert.equal(resolve('note: remember this').via, 'search');
    assert.equal(resolve('//example.com/x').url, 'https://example.com/x');
    assert.equal(resolve('https:example.com').url, 'https://example.com/');
  });


  it('R-UNIT-14: zoom levels are the Chrome steps and stepping holds at the ends', () => {
    covers('R-UNIT-14', ['BROWSER-UNITS', 'FR-TAB-19']);
    const Y = load('common/config.js');
    const levels = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175,
      200, 250, 300, 400, 500];
    assert.deepEqual(plain(Y.config.ZOOM_LEVELS), levels);
    assert.deepEqual(plain(Y.zoom.levels), levels);
    for (let i = 0; i < levels.length; i++) {
      assert.ok(Y.zoom.isLevel(levels[i]));
      assert.equal(Y.zoom.step(levels[i], 1),
        levels[Math.min(i + 1, levels.length - 1)], `up from ${levels[i]}`);
      assert.equal(Y.zoom.step(levels[i], -1),
        levels[Math.max(i - 1, 0)], `down from ${levels[i]}`);
      assert.equal(Y.zoom.step(levels[i], 0), levels[i], 'no direction, no step');
    }
    for (const bad of [0, 26, 149, 501, '150', null, undefined, NaN]) {
      assert.ok(!Y.zoom.isLevel(bad), String(bad));
      assert.equal(Y.zoom.step(bad, 1), 110, 'a non-level steps from 100');
      assert.equal(Y.zoom.step(bad, -1), 90);
    }
  });

  it('R-UNIT-15: find messages name no tab, bound the query and the count, and close carries nothing', () => {
    covers('R-UNIT-15', ['BROWSER-UNITS', 'FR-TAB-20']);
    const Y = load('common/config.js', 'protocol/validators.js',
      'protocol/ui-messages.js');
    const { validate } = Y.validators;
    const { FROM_UI, FROM_CONTAINER } = Y.uiMessages;
    const ok = (table, msg) => validate(table, msg) !== null;
    const maxQuery = Y.config.MAX_FIND_QUERY;
    const maxMatches = Y.config.MAX_FIND_MATCHES;
    assert.equal(maxQuery, 512);
    assert.equal(maxMatches, 1000);

    for (const action of ['open', 'next', 'prev']) {
      assert.ok(ok(FROM_UI,
        { type: 'ui:find', action, query: 'needle', preserve: false }), action);
      assert.ok(!ok(FROM_UI,
        { type: 'ui:find', action, query: 'needle', preserve: true }),
      `${action} does not preserve`);
    }
    assert.ok(ok(FROM_UI,
      { type: 'ui:find', action: 'search', query: 'x'.repeat(maxQuery), preserve: true }));
    assert.ok(!ok(FROM_UI,
      { type: 'ui:find', action: 'search', query: 'x'.repeat(maxQuery + 1), preserve: false }),
    'the query is capped');
    assert.ok(ok(FROM_UI,
      { type: 'ui:find', action: 'close', query: '', preserve: false }));
    assert.ok(!ok(FROM_UI,
      { type: 'ui:find', action: 'close', query: 'needle', preserve: false }),
    'close carries no query');
    assert.ok(!ok(FROM_UI,
      { type: 'ui:find', action: 'search', query: 'a', preserve: false, id: 'tab-1' }),
    'find names no tab: it acts on the active one');
    assert.ok(!ok(FROM_UI,
      { type: 'ui:find', action: 'highlight', query: 'a', preserve: false }));

    const result = {
      type: 'ui:findResult', id: 'tab-1', query: 'needle',
      current: 1, total: 6, capped: false, seeded: false,
    };
    assert.ok(ok(FROM_CONTAINER, result));
    assert.ok(ok(FROM_CONTAINER,
      { ...result, current: maxMatches, total: maxMatches, capped: true }),
    'the cap itself is a count');
    assert.ok(!ok(FROM_CONTAINER, { ...result, total: maxMatches + 1 }));
    assert.ok(!ok(FROM_CONTAINER, { ...result, current: 7 }),
      'the current match is within the total');
    assert.ok(!ok(FROM_CONTAINER, { ...result, current: 1, total: 0 }));
    assert.ok(ok(FROM_CONTAINER, { ...result, current: 0, total: 0 }),
      'no match is 0 of 0');
    assert.ok(!ok(FROM_CONTAINER, { ...result, query: 'x'.repeat(maxQuery + 1) }));
    assert.ok(!ok(FROM_CONTAINER, { ...result, id: 'tab-x' }));

    for (const action of ['find', 'findNext', 'findPrev']) {
      assert.ok(ok(FROM_CONTAINER,
        { type: 'ui:shortcut', action, index: null }), action);
      assert.ok(!ok(FROM_CONTAINER,
        { type: 'ui:shortcut', action, index: 1 }),
      `${action} carries no index`);
    }
  });
});
