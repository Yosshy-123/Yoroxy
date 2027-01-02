/*
 * Unit tests for browser scripts that are pure logic. No browser: each script
 * is evaluated in a bare vm context with a `window` object, as the page would.
 * Scripts run under their real paths as vm filenames, so a failure
 * names the real file.
 * Each test's name carries its R-UNIT id and subject.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const JS = new URL('../../../public/assets/js/', import.meta.url);

/* The settings stack in load order, for the units that judge
 * the store whole; a unit loading a subset names its files. */
const SETTINGS_FILES = [
  'common/config.js', 'common/permission-detail.js',
  'common/text.js', 'common/settings/schema.js',
  'common/settings/persistence.js',
  'common/settings/engines.js', 'common/stored-address.js',
  'common/settings/store.js',
];

/* The proxy bridge and everything it stands on, in load
 * order, for the units that drive it in a bare realm. */
const BRIDGE_PROXY_FILES = [
  'common/config.js', 'common/permission-detail.js',
  'common/text.js', 'common/url-codec.js', 'common/stored-address.js', 'common/url-utils.js',
  'common/settings/schema.js', 'common/settings/persistence.js',
  'common/settings/engines.js', 'common/settings/store.js',
  'protocol/validators.js', 'protocol/ui-messages.js',
  'container/postmessage-guard.js', 'container/window-handle.js',
  'container/bridge-proxy.js',
];

/* A bare page realm for one unit: the globals a page stands on,
 * with `extra` adding or replacing the globals the unit judges
 * through. Scripts run under their real paths as vm filenames, so
 * a failure names the real file. */
function pageRealm(win, extra = {}) {
  return vm.createContext({
    window: win,
    console,
    URL,
    URLSearchParams,
    TextDecoder,
    performance,
    document: { baseURI: 'http://app.example/container.html' },
    ...extra,
  });
}

function runScripts(context, files) {
  for (const f of files) {
    vm.runInContext(fs.readFileSync(new URL(f, JS), 'utf8'), context,
      { filename: fileURLToPath(new URL(f, JS)) });
  }
}

/* Loads the scripts, in order, into one context; returns the Yoroxy namespace. */
function load(...files) {
  const win = { crypto: webcrypto, addEventListener: () => {} }; // what a page's window has
  const context = pageRealm(win);
  runScripts(context, files);
  return win.Yoroxy;
}

/* Like load(), with a localStorage the test controls (quota failures
 * included), for the persistence generation checks. */
function loadWithStorage(storage, ...files) {
  const win = { crypto: webcrypto, addEventListener: () => {}, localStorage: storage };
  win.top = win;
  const context = pageRealm(win);
  runScripts(context, files);
  return win.Yoroxy;
}

/* Objects made inside the vm context have another Object.prototype: compare as data. */
const plain = (v) => JSON.parse(JSON.stringify(v));

/* The vendored Scramjet bundle in a bare realm, as a page realm
 * stands: returns its $scramjet and the sandbox it stands on
 * (a test may still set the realm's opener). `extra` adds
 * sandbox globals a
 * test judges through (a counting WebAssembly). Each call is a
 * fresh realm, so no test's vendor state reaches another. */
function loadVendor(extra = {}) {
  const sandbox = {
    console, URL, URLSearchParams, TextEncoder, TextDecoder,
    crypto: webcrypto, performance, Blob, atob, btoa, Headers,
    WebSocket, EventTarget, MessageChannel, ReadableStream,
    Request, Response, fetch, navigator,
    setTimeout, clearTimeout,
    location: { href: 'about:blank' }, opener: null,
    ...extra,
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.parent = sandbox;
  vm.runInContext(fs.readFileSync(
    new URL('../../../public/scramjet/scramjet.js', import.meta.url),
    'utf8'), vm.createContext(sandbox), { filename: 'scramjet.js' });
  return { SJ: sandbox.$scramjet, sandbox };
}

/* The rewrite context and meta the vendor entry points take,
 * with the page codec as the interface. */
function vendorContext(SJ, encode, decode) {
  return {
    context: {
      prefix: new URL('http://app.example/sj/ctrl/frame/'),
      config: SJ.defaultConfig,
      interface: {
        codecEncode: encode, codecDecode: decode,
        getInjectScripts: () => [],
      },
      hooks: { rewriter: { html: SJ.Tap.create() } },
    },
    meta: {
      origin: new URL('https://example.com/dir/page'),
      base: new URL('https://example.com/dir/page'),
      topFrameName: 'top', parentFrameName: 'parent',
    },
  };
}

describe('browser units', () => {
  it('R-UNIT-01: truncate cuts at the limit and never splits a grapheme cluster', () => {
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
    /* A grapheme cluster goes whole or not at all: a ZWJ family,
     * a flag and a letter with its combining mark are never cut
     * into a different character. */
    const family = '👨‍👩‍👧‍👦';
    assert.equal(truncate('x' + family + 'y', 1 + family.length),
      'x' + family, 'the family fits whole');
    assert.equal(truncate('x' + family + 'y', family.length), 'x',
      'a limit inside the family drops the whole family');
    assert.equal(truncate('🇯🇵x', 3), '',
      'a limit inside the flag drops the whole flag');
    assert.equal(truncate('e\u0301x', 1), '',
      'a limit before the combining mark drops the letter with it');
    assert.equal(truncate('e\u0301x', 2), 'e\u0301');
    /* A long text is judged by its head alone, and a cluster
     * straddling the cut still goes whole. */
    assert.equal(truncate('a'.repeat(100000), 255).length, 255);
    assert.equal(
      truncate('x'.repeat(254) + family + 'y'.repeat(1000), 255),
      'x'.repeat(254), 'a cluster straddling the head cut goes whole');
    assert.equal(
      truncate('x'.repeat(250) + family + 'y'.repeat(1000),
        250 + family.length),
      'x'.repeat(250) + family, 'a long text keeps a fitting cluster');
    for (let max = 0; max <= 12; max++) {
      const out = truncate('x😀y😀z😀😀😀', max);
      assert.ok(out.length <= max, `length ${out.length} <= ${max}`);
      const last = out.charCodeAt(out.length - 1);
      assert.ok(!(last >= 0xd800 && last <= 0xdbff), 'no lone high surrogate at the end');
    }
  });

  it('R-UNIT-02: validate accepts exactly the declared shape and returns a clean copy', () => {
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
    const Y = load('common/config.js', 'common/text.js', 'common/url-codec.js',
      'common/stored-address.js', 'common/url-utils.js', 'container/tab-view.js');
    const C = Y.config;
    const base = { id: 'tab-1', url: 'https://example.com/', title: 'T', favicon: null, loadState: 'loading', canGoBack: 0, canGoForward: undefined, kind: 'web' };
    const view = (patch) => plain(Y.tabView.viewOf({ ...base, ...patch }));

    assert.deepEqual(view({}), {
      id: 'tab-1', url: 'https://example.com/', title: 'T', favicon: null, faviconId: null,
      loadState: 'loading', canGoBack: false, canGoForward: false, address: 'https://example.com/',
      bookmarked: false, permissionWaiting: 0,
      pinned: false, muted: false, audible: false, audibleUnknown: false, zoom: 100,
      truncated: false,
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
    // The real path: a web address past the cap stands on the tab
    // capped at exactly the cap, with the cut named beside it
    // (tab-navigation.js / tab-sync-poller.js). The view marks
    // that form, and only that form: a whole address of exactly
    // the cap's length crosses unmarked.
    const capped = 'https://example.com/' +
      'u'.repeat(C.MAX_BRIDGE_URL - 'https://example.com/'.length);
    assert.equal(capped.length, C.MAX_BRIDGE_URL);
    const marked = view({ url: capped, urlTruncated: true });
    assert.equal(marked.url.length, C.MAX_BRIDGE_URL);
    assert.equal(marked.address.length, C.MAX_BRIDGE_URL);
    assert.ok(marked.url.endsWith('\u2026'), 'the capped form is marked');
    assert.equal(marked.truncated, true);
    const whole = view({ url: capped });
    assert.equal(whole.url, capped, 'exactly at the cap, whole, unmarked');
    assert.equal(whole.truncated, false);
    // A password stripped from a capped address leaves the shown
    // form shorter than the cap; the mark still stands.
    const withPassword = view({
      url: 'https://user:secret@example.com/' +
        'u'.repeat(C.MAX_BRIDGE_URL),
      urlTruncated: true,
    });
    assert.ok(!withPassword.address.includes('secret'));
    assert.ok(withPassword.address.endsWith('\u2026'));
    assert.equal(withPassword.truncated, true);
    // An address still over the cap (an internal page's) is cut
    // and marked the same way.
    const long = view({ url: 'yoroxy://settings?x=' + 'u'.repeat(C.MAX_BRIDGE_URL + 5) });
    assert.equal(long.url.length, C.MAX_BRIDGE_URL);
    assert.ok(long.url.endsWith('\u2026'));
    assert.equal(long.truncated, true);
    assert.equal(view({ internalName: 'error', loadState: 'loaded' }).loadState,
      'failed', 'an error page reads as failed');
    assert.equal(view({ internalName: 'error', loadState: 'loading' }).loadState,
      'loading', 'a load in flight reads as loading, error page or not');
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
    const Y = load('common/config.js', 'common/text.js', 'container/toast-registry.js');
    const sent = [];
    const toasts = Y.toastRegistry.create((m) => sent.push(plain(m)));
    const ran = [];
    for (let i = 1; i <= 9; i++) toasts.toast({ message: 'm' + i, actionLabel: 'Undo', onAction: () => ran.push(i) });
    assert.equal(sent.length, 10, 'nine toasts and the dismissal of the evicted one');
    assert.deepEqual(sent[0], { type: 'ui:toast', id: 'toast-1', message: 'm1', actionLabel: 'Undo', timeout: null, kind: 'info' });
    assert.equal(sent[8].id, 'toast-9');
    assert.deepEqual(sent[9], { type: 'ui:toastDismiss', id: 'toast-1' },
      'the evicted toast is taken down, after the new toast went out');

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
    // Dedupe identity carries the kind: the same words as a
    // warning and as an error are two showings, and a repeat
    // of either is dropped against its own kind alone.
    const kindBefore = sent.length;
    toasts.toast({ message: 'kinded', kind: 'warning' });
    toasts.toast({ message: 'kinded', kind: 'error' });
    toasts.toast({ message: 'kinded', kind: 'warning' });
    toasts.toast({ message: 'kinded' });
    assert.equal(sent.length, kindBefore + 3,
      'each kind shows once; the warning repeat is dropped');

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

    // Dedupe identity is the whole caller key: two keys agreeing on
    // their first 512 chars and differing after are two events.
    const before = sent.length;
    const head = 'k'.repeat(600);
    toasts.toast({ message: 'same', dedupeKey: head + 'a' });
    toasts.toast({ message: 'same', dedupeKey: head + 'b' });
    toasts.toast({ message: 'same', dedupeKey: head + 'a' });
    assert.equal(sent.length, before + 2, 'the differing tail shows; the repeat is dropped');

    // One fixed caller key carrying different words is a
    // different showing: the message stands in the identity
    // beside the key, so a refusal naming another origin is
    // not dropped as a repetition of the first, while the
    // same words under the same key still are. dismissKey
    // names the caller key alone and takes the latest
    // showing under it down, whatever words it carried.
    const wordedBefore = sent.length;
    toasts.toast({
      message: 'refused for alpha.example', kind: 'warning',
      dedupeKey: 'queue-full',
    });
    toasts.toast({
      message: 'refused for beta.example', kind: 'warning',
      dedupeKey: 'queue-full',
    });
    assert.equal(toasts.toast({
      message: 'refused for alpha.example', kind: 'warning',
      dedupeKey: 'queue-full',
    }), null, 'the same words under the same key are dropped');
    assert.equal(sent.length, wordedBefore + 2,
      'different words under one key both show');

    // The identity's parts cannot spell one another: a
    // caller key or message carrying a newline - the old
    // separator - is a different showing from the one its
    // parts would join into, not its repetition.
    const joinedBefore = sent.length;
    toasts.toast({ message: 'm\ninfo\nn', dedupeKey: 'k' });
    toasts.toast({ message: 'n', dedupeKey: 'k\ninfo\nm' });
    assert.equal(sent.length, joinedBefore + 2,
      'separator-carrying parts do not collide');
    assert.equal(toasts.dismissKey('queue-full'), true,
      'dismissKey takes the latest showing under the key down');
    assert.equal(sent.at(-1).type, 'ui:toastDismiss');

    // The caller learns the toast's id, or that nothing was
    // shown, and whether its action is still held - a
    // confirmation names its toast to withdraw it, and a held
    // toast whose action is gone must not be shown late.
    const heldId = toasts.toast({
      message: 'confirm held', actionLabel: 'Open',
      onAction: () => {}, onDismiss: () => dismissed.push('held'),
    });
    assert.equal(heldId, sent.at(-1).id);
    assert.equal(toasts.isPending(heldId), true);
    toasts.onDismiss(heldId);
    assert.equal(toasts.isPending(heldId), false,
      'dismissed: no action held any more');
    assert.ok(dismissed.includes('held'));
    assert.equal(toasts.toast({ message: 'same', dedupeKey: head + 'a' }),
      null, 'dropped as a repetition: nothing shown, no id');
    assert.equal(toasts.toast({ message: 42 }), null);

    // Eviction under re-entry: the evicted toast's dismissal
    // raises a toast of its own, which evicts the next oldest.
    // Every dismissal follows the toast it dismisses, and the
    // evicted toast's dedupe window ends with it.
    const sent2 = [];
    const toasts2 = Y.toastRegistry.create((m) => sent2.push(plain(m)));
    toasts2.toast({
      message: 'first', actionLabel: 'Undo', dedupeKey: 'evict-key',
      onAction: () => {},
      onDismiss: () => toasts2.toast({
        message: 'reentrant', actionLabel: 'Undo', onAction: () => {},
      }),
    });
    for (let i = 2; i <= 9; i++) {
      toasts2.toast({ message: 'm' + i, actionLabel: 'Undo', onAction: () => {} });
    }
    assert.deepEqual(sent2.slice(-4).map((m) => m.type + ' ' + m.id), [
      'ui:toast toast-9',
      'ui:toastDismiss toast-1',
      'ui:toast toast-10',
      'ui:toastDismiss toast-2',
    ], 'dismissals follow their toasts, re-entry included');
    assert.notEqual(toasts2.toast({ message: 'again', dedupeKey: 'evict-key' }),
      null, 'an evicted toast no longer dedupes its event');
  });

  it('R-UNIT-05: custom engine ids have the documented form and do not repeat', () => {
    const seen = new Set();
    for (let round = 0; round < 50; round++) {
      const Y = load('common/config.js', 'common/permission-detail.js',
        'common/settings/schema.js', 'common/settings/engines.js');
      let state = plain(Y.settingsSchema.defaults());
      const engines = Y.settingsEngines.create({
        load: () => JSON.parse(JSON.stringify(state)),
        save: (s) => { state = JSON.parse(JSON.stringify(s)); return { settings: s, persisted: true }; },
        standingPersisted: () => true,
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
    const Y = load(
      'common/config.js',
      'common/text.js',
      'common/settings/schema.js',
      'common/settings/persistence.js',
      'common/settings/engines.js', 'common/stored-address.js',
      'common/settings/store.js',
      'common/url-utils.js',
    );
    const settings = plain(Y.settingsSchema.defaults());
    const resolve = (input) => plain(Y.url.resolve(input, settings));

    // A password in the first token, whatever follows it: the whole
    // input is the credentials error, never a search carrying it.
    for (const input of [
      'some words alice:s3cret@example.com',
      'words\talice:s3cret@example.com more',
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

    // A credential token split by a tab or newline inside it
    // (a paste across a line wrap) is the address the URL
    // parser joins it into, never a search carrying the
    // password fragments; in a phrase it is the credentials
    // error. A tab that separated a complete credential token
    // from other words stays a separator, so the credentials
    // are never sent to a joined host nobody named.
    for (const input of [
      'alice:s3\tcret@example.com',
      'alice:s3\ncret@example.com',
      'alice:s3\r\ncret@example.com',
      'alice:\ts3cret@example.com',
      'alice:s3cret\t@example.com',
      'https://alice:s3\tcret@example.com/',
      '//alice:s3\tcret@example.com/',
    ]) {
      assert.deepEqual(resolve(input),
        { kind: 'web', url: 'https://alice:s3cret@example.com/', via: input.startsWith('alice') ? 'host' : 'url' },
        JSON.stringify(input));
    }
    for (const input of [
      'words alice:s3\tcret@example.com',
      'alice:s3\tcret@example.com words',
      'alice:s3cret@example.com\tsome',
      'words\talice:s3cret@example.com',
      'alice:s3\tcret@ho_st',
    ]) {
      assert.deepEqual(resolve(input), { kind: 'error', type: 'credentials' }, JSON.stringify(input));
    }
    // A search phrase keeps its tab; only an address-shaped
    // joined form is read as an address.
    for (const input of ['hello\tworld', 'what\tis this']) {
      const out = resolve(input);
      assert.equal(out.via, 'search', JSON.stringify(input));
      assert.ok(out.url.includes('%09'), JSON.stringify(input));
    }
    assert.deepEqual(resolve('exam\tple.com'),
      { kind: 'web', url: 'https://example.com/', via: 'host' });

    // hasCredentials is a guard: what it cannot parse it does
    // not wave through.
    assert.equal(Y.url.hasCredentials('https://alice:s3cret@example.com/'), true);
    assert.equal(Y.url.hasCredentials('https://example.com/'), false);
    assert.equal(Y.url.hasCredentials('https://alice:s3cret@'), true,
      'unparseable: fail closed, as stripCredentials refuses it');

    // Controls: phrases without a password stay searches.
    for (const input of ['email: foo@example.com', 'git@github.com:user/repo', 'example.com hello']) {
      const out = resolve(input);
      assert.equal(out.kind, 'web', JSON.stringify(input));
      assert.equal(out.via, 'search', JSON.stringify(input));
    }

    // The shell's own scheme without slashes names the same page;
    // an unknown one is not-found, never another app's scheme.
    assert.deepEqual(resolve('yoroxy:settings'),
      { kind: 'internal', name: 'settings', search: '', hash: '' });
    assert.deepEqual(resolve('yoroxy:foo'),
      { kind: 'error', type: 'not-found', name: 'foo' });

    // An explicit http(s) address carrying a space is malformed,
    // not a search; a bare host followed by words is a phrase.
    assert.deepEqual(resolve('https://example.com/a b'),
      { kind: 'error', type: 'invalid-address' });
    for (const input of ['example.com/path with space', 'user@example.com']) {
      const out = resolve(input);
      assert.equal(out.kind, 'web', JSON.stringify(input));
      assert.equal(out.via, 'search', JSON.stringify(input));
    }

    // A host the URL parser reads is read as that host in every
    // spelling of it, with a port or without: the short, octal
    // and hex IPv4 forms and a domain written with an IDN dot
    // are addresses, not searches, and loopback in any spelling
    // opens over http. A single numeric label has no dot and
    // stays a search, as a bare name and a time do.
    for (const [input, url] of [
      ['127.1', 'http://127.0.0.1/'],
      ['127.1:8080', 'http://127.0.0.1:8080/'],
      ['0x7f.1', 'http://127.0.0.1/'],
      ['0177.0.0.1', 'http://127.0.0.1/'],
      ['127。0。0。1', 'http://127.0.0.1/'],
      ['192.168.1', 'https://192.168.0.1/'],
      ['evil。example', 'https://evil.example/'],
      ['evil．example:8080', 'https://evil.example:8080/'],
      ['evil｡example/path', 'https://evil.example/path'],
      ['sub。localhost', 'http://sub.localhost/'],
      ['[0:0:0:0:0:0:0:1]', 'http://[::1]/'],
      ['//127.1/x', 'http://127.0.0.1/x'],
      ['alice:s3cret@127.1', 'http://alice:s3cret@127.0.0.1/'],
      ['alice:s3cret@evil。example',
        'https://alice:s3cret@evil.example/'],
    ]) {
      assert.deepEqual(resolve(input),
        { kind: 'web', url, via: input.startsWith('//') ? 'url' : 'host' },
        JSON.stringify(input));
    }
    for (const input of ['127.1:99999', 'evil。example:99999']) {
      assert.deepEqual(resolve(input),
        { kind: 'error', type: 'invalid-address' },
        JSON.stringify(input) + ': a host shape with a bad port ' +
        'is not a search either');
    }
    for (const input of ['2130706433', '2130706433:8080', '12:30',
      '256.1', '999.999.999.999']) {
      const out = resolve(input);
      assert.equal(out.via, 'search', JSON.stringify(input));
    }
  });

  it('R-UNIT-09: the proxied-URL codec round-trips and leaves no readable text', () => {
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
    // Bulk encodings of one URL (the nonce pool refills as it is
    // consumed): every form differs and every form round-trips.
    const bulk = new Set();
    for (let i = 0; i < 3000; i++) {
      const encoded = enc('https://example.com/bulk');
      bulk.add(encoded);
      if (i % 500 === 0) {
        assert.equal(dec(encoded), 'https://example.com/bulk');
      }
    }
    assert.equal(bulk.size, 3000, 'no nonce is reused across refills');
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
    // Injective at the marker: a fragment that already looks like
    // the escaped form is escaped one level further, so '~abc' and
    // '%7Eabc' do not encode to the same text.
    assert.equal(enc('%7Eabc'), '%257Eabc');
    assert.equal(enc('%257Eabc'), '%25257Eabc');
    assert.equal(enc('%25257Eabc'), '%2525257Eabc');
    for (const frag of ['~abc', '%7Eabc', '%257Eabc', '%25257Eabc', '%25abc', '%7eabc']) {
      assert.equal(dec(enc(frag)), frag, 'fragment round-trip: ' + frag);
    }
    assert.notEqual(enc('~abc'), enc('%7Eabc'));
    for (const bad of ['~a', '~ab=c', '~ab c', '~____']) {
      assert.throws(() => dec(bad), URIError, 'malformed input throws: ' + bad);
    }
    // Malformed UTF-8 keeps the decoder's error as the cause.
    assert.throws(() => dec('~____'),
      (err) => err instanceof URIError && err.cause instanceof TypeError,
      'the URIError carries the decoder error as its cause');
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
    const Y = load('common/config.js', 'common/url-codec.js', 'common/stored-address.js', 'common/url-utils.js');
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
    // This shell's own proxied address, pasted into the address
    // bar, resolves to the page it names; the same shape on
    // another origin is that site's address as written.
    const ownProxied = new URL(
      Y.url.proxyPath(prefix, 'https://example.com/p?q=1'),
      'http://app.example/');
    assert.deepEqual(plain(Y.url.resolve(ownProxied.href, null)),
      { kind: 'web', url: 'https://example.com/p?q=1', via: 'url' });
    const foreignProxied = 'https://other.example' + ownProxied.pathname;
    assert.deepEqual(plain(Y.url.resolve(foreignProxied, null)),
      { kind: 'web', url: foreignProxied, via: 'url' });
    assert.ok(Y.url.proxyPath(prefix, 'https://example.com/p#~AA').endsWith('#%7EAA'));
    // The same injectivity through a proxied path: a real fragment
    // '%7Eabc' is not the escaped form of '~abc'.
    for (const real of [
      'https://example.com/p#%7Eabc',
      'https://example.com/p#%257Eabc',
    ]) {
      const proxied = Y.url.proxyPath(prefix, real);
      const parsed = new URL(proxied, 'http://app.example/');
      assert.equal(
        Y.url.decodeProxyPath(parsed.pathname, parsed.search, parsed.hash),
        real,
        'proxied fragment round-trip: ' + real
      );
    }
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
    const Y = load('common/config.js', 'common/permission-detail.js',
      'protocol/validators.js', 'protocol/ui-messages.js');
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
      assert.ok(ok(FROM_UI, {
        type: 'ui:permissionDecision', id: 'perm-1', decision,
        features: decision === 'allow' || decision === 'always'
          ? ['camera'] : [],
      }), decision);
      assert.ok(!ok(FROM_UI, {
        type: 'ui:permissionDecision', id: 'perm-1', decision,
      }), `${decision} always names its features`);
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
    for (const decision of ['allow', 'always']) {
      assert.ok(!ok(FROM_UI, {
        type: 'ui:permissionDecision', id: 'perm-1', decision,
        features: [],
      }), `${decision} names a feature it allows`);
    }
    for (const decision of ['block', 'dismiss']) {
      assert.ok(!ok(FROM_UI, {
        type: 'ui:permissionDecision', id: 'perm-1', decision,
        features: ['camera'],
      }), `${decision} allows no feature`);
    }
    assert.ok(ok(FROM_UI, {
      type: 'ui:permissionFocusReturn', id: 'perm-1',
    }), 'a focus return names its prompt');
    assert.ok(!ok(FROM_UI, {
      type: 'ui:permissionFocusReturn', id: 'tab-1',
    }), 'a focus return names a permission id');
    assert.ok(!ok(FROM_UI, {
      type: 'ui:permissionFocusReturn', id: 'perm-1', extra: 1,
    }), 'a focus return carries nothing else');

    for (const action of ['in', 'out', 'reset']) {
      assert.ok(ok(FROM_UI, { type: 'ui:zoom', action }), `ui:zoom ${action}`);
    }
    assert.ok(!ok(FROM_UI, { type: 'ui:zoom', action: '150' }), 'no level crosses');
    assert.ok(!ok(FROM_UI, { type: 'ui:zoom', action: 'in', id: 'tab-1' }),
      'zoom names no tab');
    for (const action of ['zoomIn', 'zoomOut', 'zoomReset', 'toastAction']) {
      assert.ok(ok(FROM_CONTAINER, { type: 'ui:shortcut', action, index: null }), action);
      assert.ok(!ok(FROM_CONTAINER, { type: 'ui:shortcut', action, index: 1 }),
        `${action} carries no index`);
    }
    const tabView = {
      id: 'tab-1', url: 'https://example.com/', title: 'T', favicon: null,
      faviconId: null, loadState: 'loaded',
      canGoBack: false, canGoForward: false,
      address: 'https://example.com/', bookmarked: false,
      permissionWaiting: 0, pinned: false, muted: false, audible: false,
      audibleUnknown: false, zoom: 125, truncated: false,
    };
    assert.ok(ok(FROM_CONTAINER,
      { type: 'ui:update', tab: tabView, activeId: 'tab-1' }), 'a zoom level');
    assert.ok(!ok(FROM_CONTAINER,
      { type: 'ui:update', tab: { ...tabView, zoom: 126 }, activeId: 'tab-1' }),
      'only a level');
    assert.ok(!ok(FROM_CONTAINER,
      { type: 'ui:update', tab: { ...tabView, loading: false }, activeId: 'tab-1' }),
      'loadState alone says whether the tab is loading');

    // The bookmarks bar: an action names a bookmark by its
    // address or a folder by its id, and only the actions
    // that state new values carry them.
    const barUrl = 'https://example.com/';
    const barBase = { type: 'ui:bookmark', url: '', title: '',
      address: '', id: '', parent: '', index: -1 };
    for (const action of ['open', 'openNew', 'delete']) {
      assert.ok(ok(FROM_UI, {
        ...barBase, action, url: barUrl,
      }), `ui:bookmark ${action}`);
      assert.ok(!ok(FROM_UI, {
        ...barBase, action, url: barUrl, title: 'Named',
      }), `${action} carries no title`);
      assert.ok(!ok(FROM_UI, {
        ...barBase, action, url: barUrl,
        address: 'https://other.example/',
      }), `${action} carries no address`);
    }
    assert.ok(ok(FROM_UI, {
      ...barBase, action: 'edit', url: barUrl,
      title: 'Renamed', address: 'https://other.example/',
      parent: 'folder1',
    }), 'ui:bookmark edit into a folder');
    assert.ok(ok(FROM_UI, {
      ...barBase, action: 'edit', url: barUrl,
      title: '', address: barUrl, parent: ':keep',
    }), 'an edit may clear the title and keep its folder');
    assert.ok(ok(FROM_UI, {
      ...barBase, action: 'edit', url: barUrl,
      title: '', address: barUrl, parent: 'keep',
    }), 'a folder id spelled keep is a folder, not the keep mark');
    assert.ok(!ok(FROM_UI, {
      ...barBase, action: 'edit', url: barUrl,
      title: 'Renamed', address: '',
    }), 'an edit names its address');
    assert.ok(ok(FROM_UI, {
      ...barBase, action: 'move', url: barUrl,
      parent: 'folder1', index: 0,
    }), 'a bookmark moves into a folder');
    assert.ok(ok(FROM_UI, {
      ...barBase, action: 'move', id: 'folder1', index: 2,
    }), 'a folder reorders');
    assert.ok(!ok(FROM_UI, {
      ...barBase, action: 'move', url: barUrl, id: 'folder1',
    }), 'a move names one node');
    assert.ok(ok(FROM_UI, {
      ...barBase, action: 'addFolder', id: 'folder1',
      title: 'Dev',
    }), 'a folder is added by id');
    assert.ok(ok(FROM_UI, {
      ...barBase, action: 'deleteFolder', id: 'folder1',
    }), 'a folder is deleted by id');
    assert.ok(ok(FROM_UI, {
      ...barBase, action: 'addCurrent', parent: 'folder1',
    }), 'the current page is added into a folder');
    assert.ok(!ok(FROM_UI, {
      ...barBase, action: 'explode', url: barUrl,
    }), 'only the stated actions');
    assert.ok(!ok(FROM_UI, {
      ...barBase, action: 'open',
      url: 'u'.repeat(Y.config.MAX_STORED_URL + 1),
    }), 'the named address is capped');
    assert.ok(!ok(FROM_UI, {
      ...barBase, action: 'edit', url: barUrl,
      title: 't'.repeat(Y.config.MAX_STORED_TITLE + 1),
      address: barUrl,
    }), 'the edit title is capped');
    assert.ok(!ok(FROM_UI, {
      ...barBase, action: 'edit', url: barUrl, title: '',
      address: 'u'.repeat(Y.config.MAX_STORED_URL + 1),
    }), 'the edit address is capped');
    assert.ok(!ok(FROM_UI, {
      ...barBase, action: 'open', url: barUrl, extra: 1,
    }), 'a bar action carries nothing else');

    // The list the bar shows: at most the stored cap of
    // address-and-title pairs, nothing beside them.
    const barItem = { kind: 'bookmark', id: '', url: barUrl,
      title: 'Example', parent: '' };
    assert.ok(ok(FROM_CONTAINER, {
      type: 'ui:bookmarks', blocked: '',
      items: Array(Y.config.MAX_BOOKMARKS).fill(barItem),
    }), 'a full bookmark list');
    assert.ok(!ok(FROM_CONTAINER, {
      type: 'ui:bookmarks', blocked: '',
      items: Array(Y.config.MAX_BOOKMARKS + 1).fill(barItem),
    }), 'one past the bookmark cap');
    assert.ok(!ok(FROM_CONTAINER, {
      type: 'ui:bookmarks', blocked: '',
      items: [{ ...barItem, at: 1 }],
    }), 'a bar item names no time');
    assert.ok(!ok(FROM_CONTAINER, {
      type: 'ui:bookmarks', blocked: '',
      items: [{ ...barItem,
        title: 't'.repeat(Y.config.MAX_STORED_TITLE + 1) }],
    }), 'a bar title is capped');
    assert.ok(ok(FROM_CONTAINER, {
      type: 'ui:bookmarks', items: [barItem],
      blocked: 'Saved data could not be read whole.',
    }), 'the bar list names why it cannot change');
    assert.ok(!ok(FROM_CONTAINER, {
      type: 'ui:bookmarks', items: [barItem],
      blocked: 'b'.repeat(Y.config.MAX_TOAST_MESSAGE + 1),
    }), 'the blocked wording is capped');

    // The edit answer: landed names the address it stands
    // under and no refusal; refused names the refusal and no
    // address. The two never mix.
    assert.ok(ok(FROM_CONTAINER, {
      type: 'ui:bookmarkEditResult', url: barUrl, ok: true,
      address: 'https://other.example/', message: '',
    }), 'a landed edit');
    assert.ok(ok(FROM_CONTAINER, {
      type: 'ui:bookmarkEditResult', url: barUrl, ok: false,
      address: '', message: 'That bookmark is no longer saved.',
    }), 'a refused edit');
    assert.ok(!ok(FROM_CONTAINER, {
      type: 'ui:bookmarkEditResult', url: barUrl, ok: true,
      address: '', message: '',
    }), 'a landed edit names its address');
    assert.ok(!ok(FROM_CONTAINER, {
      type: 'ui:bookmarkEditResult', url: barUrl, ok: false,
      address: barUrl, message: 'No.',
    }), 'a refused edit names no address');
    assert.ok(!ok(FROM_CONTAINER, {
      type: 'ui:bookmarkEditResult', url: barUrl, ok: false,
      address: '', message: '',
    }), 'a refused edit names its refusal');
    assert.ok(!ok(FROM_CONTAINER, {
      type: 'ui:bookmarkEditResult', url: barUrl, ok: false,
      address: '',
      message: 'm'.repeat(Y.config.MAX_TOAST_MESSAGE + 1),
    }), 'the refusal is capped');

    // A toast's kind is one of the three the interface labels;
    // a success or loading kind does not cross.
    const toastMsg = {
      type: 'ui:toast', id: 'toast-1', message: 'Done',
      actionLabel: null, timeout: null,
    };
    for (const kind of ['info', 'warning', 'error']) {
      assert.ok(ok(FROM_CONTAINER, { ...toastMsg, kind }), `toast ${kind}`);
    }
    for (const kind of ['success', 'loading']) {
      assert.ok(!ok(FROM_CONTAINER, { ...toastMsg, kind }),
        `no ${kind} toast`);
    }
  });

  it('R-UNIT-11: saved lists are always kept, session restore is on by default, and stored grants follow the http and auto rules', () => {
    const Y = load(...SETTINGS_FILES);
    const S = Y.settings;

    // Session restore is the one switch, on by default; the
    // other lists have no switch and record from the start.
    assert.deepEqual(plain(S.load().features), { sessionRestore: true });
    assert.equal(S.load().maxTabs, undefined,
      'the tab cap is fixed, not a setting');
    assert.deepEqual(plain(S.getBookmarks()), []);
    assert.deepEqual(plain(S.getDownloads()), []);
    assert.equal(S.getSession(), null);
    // A stored choice stands as stated: an explicit off is
    // respected, an unstated switch takes the default, and
    // keys for settings that no longer exist are dropped.
    const schema = Y.settingsSchema;
    assert.equal(schema.sanitize(
      { features: { sessionRestore: false } }).features.sessionRestore,
      false, 'a saved off is not turned back on');
    assert.equal(schema.sanitize({}).features.sessionRestore, true);
    assert.equal(schema.sanitize(
      { features: { sessionRestore: 'yes' } }).features.sessionRestore,
      true, 'a non-boolean states no choice');
    const legacy = plain(schema.sanitize({
      maxTabs: 5,
      features: { bookmarks: false, closedTabs: false,
        downloads: false, sessionRestore: false },
    }));
    assert.equal(legacy.maxTabs, undefined);
    assert.deepEqual(legacy.features, { sessionRestore: false },
      'switches for lists that have none do not survive a read');

    assert.ok(S.addBookmark('https://example.com/', 'Example', null));
    assert.equal(S.addBookmark('https://user:secret@example.com/', 'Creds', null), null,
      'credentials are never stored');
    assert.equal(S.addBookmark('https://example.com/' + 'a'.repeat(9000), 'Long', null), null, 'past the stored-URL cap');
    assert.equal(S.getBookmarks().length, 1);
    assert.equal(S.removeBookmark('https://example.com/'), true);
    assert.equal(S.recordClosedTab('https://example.com/a', 'A'), true);
    assert.equal(S.getClosedTabs().length, 1);
    assert.equal(S.saveSession([{ url: 'https://example.com/', title: 'Example' }], 0), true);
    assert.equal(S.getSession().tabs.length, 1);
    assert.ok(S.recordDownload({ filename: 'a.txt', url: 'https://example.com/a.txt', source: 'https://example.com' }));
    assert.ok(S.recordDownload({ filename: 'b.txt', url: 'https://user:secret@example.com/b.txt', source: 'https://example.com' }),
      'a download from a credential address still stands in the list');
    assert.ok(S.recordDownload({ filename: 'c.bin', url: null, source: 'https://example.com' }), 'page-generated downloads record no address');
    assert.equal(S.getDownloads().length, 3);
    assert.equal(S.getDownloads()[0].filename, 'c.bin', 'newest first');
    assert.equal(S.getDownloads()[0].url, null);
    assert.equal(S.getDownloads()[1].filename, 'b.txt');
    assert.equal(S.getDownloads()[1].url, null,
      'credentials are never stored: the entry keeps no address');

    // Turning session restore off deletes the saved session,
    // and nothing is stored while it is off; the other lists
    // stand through it.
    assert.equal(S.setSessionRestore(false), true);
    assert.equal(S.getSession(), null);
    assert.equal(S.saveSession(
      [{ url: 'https://example.com/', title: 'Example' }], 0), false);
    assert.equal(S.getClosedTabs().length, 1);
    assert.equal(S.setSessionRestore(true), true);
    assert.equal(S.getSession(), null, 'the session does not come back');

    // Stored grants: https only, never for a feature allowed
    // without a prompt, with a 90-day expiry.
    assert.equal(S.grantPermissions('http://example.com', ['camera'], null), null, 'http is not stored');
    assert.equal(S.grantPermissions('https://example.com', ['screen-wake-lock'], null), null);
    assert.equal(S.grantPermissions('https://example.com', ['speaker-selection'], null), null);
    assert.equal(S.grantPermissions('https://example.com', ['persistent-storage'], null), null);
    assert.equal(S.grantPermissions('https://example.com', ['persistent-storage'], { fileSystemAccess: 'read' }), 'granted');
    assert.equal(S.grantPermissions('https://example.com', ['encrypted-media'], null), 'granted');
    assert.equal(S.grantPermissions('https://example.com', ['gamepad'], null), 'granted');
    const grants = plain(S.getPermissions());
    assert.deepEqual(grants.map((g) => g.feature).sort(), ['encrypted-media', 'gamepad', 'persistent-storage']);
    for (const grant of grants) {
      const days = (grant.expiresAt - Date.now()) / 86400000;
      assert.ok(days > 89 && days <= 90, `grant expires in about 90 days (${days})`);
    }

    // A stored value carrying an http grant or an auto-feature
    // grant is read without them. A grant whose expiry is present
    // but not a finite number is dropped whole, never kept without
    // its expiry as a permanent grant; a finite future expiry is
    // kept as stated.
    const future = Date.now() + 86400000;
    const cleaned = plain(Y.settingsSchema.sanitize({
      permissions: [
        { origin: 'http://example.com', feature: 'camera' },
        { origin: 'https://example.com', feature: 'screen-wake-lock' },
        { origin: 'https://example.com', feature: 'persistent-storage' },
        { origin: 'https://example.com', feature: 'camera' },
        { origin: 'https://a.example.com', feature: 'camera', expiresAt: String(future) },
        { origin: 'https://b.example.com', feature: 'camera', expiresAt: NaN },
        { origin: 'https://c.example.com', feature: 'camera', expiresAt: Infinity },
        { origin: 'https://d.example.com', feature: 'camera', expiresAt: null },
        { origin: 'https://e.example.com', feature: 'camera', expiresAt: future },
      ],
    }));
    assert.deepEqual(cleaned.permissions, [
      { origin: 'https://example.com', feature: 'camera' },
      { origin: 'https://e.example.com', feature: 'camera', expiresAt: future },
    ]);

    // The saved session's active place is a place among the tabs
    // kept: a tab dropped before it (credentials, say) does not
    // shift it onto a neighbour, a dropped active tab and "none
    // active" are both -1, and -1 survives a round trip.
    const Y2 = load(...SETTINGS_FILES);
    const S2 = Y2.settings;
    const tabA = { url: 'https://a.example/', title: 'A' };
    const tabCred = { url: 'https://user:pw@b.example/', title: 'B' };
    const tabC = { url: 'https://c.example/', title: 'C' };
    S2.saveSession([tabA, tabCred, tabC], 2);
    assert.equal(S2.getSession().tabs.length, 2);
    assert.equal(S2.getSession().activeIndex, 1, 'active follows its tab past the dropped one');
    S2.saveSession([tabA, tabCred, tabC], 1);
    assert.equal(S2.getSession().activeIndex, -1, 'the active tab was dropped: none is active');
    S2.saveSession([tabA, tabC], -1);
    assert.equal(S2.getSession().activeIndex, -1, 'none active stays none');

    // Past the 100-tab cap the tail is dropped and counted, so
    // the shell can warn instead of losing it silently; a save
    // that fits clears the count.
    S2.saveSession(Array.from({ length: 102 }, (_, i) => ({
      url: 'https://t' + i + '.example/', title: 'T' + i,
    })), 0);
    assert.equal(S2.getSession().tabs.length, 100);
    assert.equal(S2.sessionSaveDropped(), 2);
    S2.saveSession([tabA], 0);
    assert.equal(S2.sessionSaveDropped(), 0);

    // A list taken while a page is still loading does not keep
    // the shell's "Loading…" placeholder as the title: the host
    // stands instead, in bookmarks, closed tabs and the saved
    // session alike.
    assert.ok(S2.addBookmark('https://loading.example/page', 'Loading…', null));
    assert.equal(
      plain(S2.getBookmarks()).find((b) => b.url === 'https://loading.example/page').title,
      'loading.example',
      'a bookmark taken mid-load is named by its host, not the placeholder',
    );
    assert.equal(S2.recordClosedTab('https://loading.example/page', 'Loading…'), true);
    assert.equal(S2.getClosedTabs()[0].title, 'loading.example',
      'a closed tab taken mid-load is named by its host');
    S2.saveSession([{ url: 'https://loading.example/page', title: 'Loading…' }], 0);
    assert.equal(S2.getSession().tabs[0].title, 'loading.example',
      'a saved session taken mid-load is named by its host');

    // The closed-tab list holds one entry per address, the most
    // recent closing of it: recording the same final address
    // again replaces the entry instead of adding a second.
    assert.equal(S2.recordClosedTab('https://loading.example/page', 'Loaded'), true);
    assert.equal(
      plain(S2.getClosedTabs()).filter((t) => t.url === 'https://loading.example/page').length,
      1,
      'one closed-tab entry per address',
    );
    assert.equal(S2.getClosedTabs()[0].title, 'Loaded',
      'the newest closing of the address stands');

    // A stored list with a repeated address reads back once, as an
    // import of the same list would (first wins).
    Y2.settingsPersistence.writeKey('yoroxy:bookmarks', JSON.stringify([
      { url: 'https://a.example/', title: 'First' },
      { url: 'https://a.example/', title: 'Second' },
      { url: 'https://b.example/', title: 'B' },
    ]));
    assert.deepEqual(plain(S2.getBookmarks()).map((b) => b.title), ['First', 'B']);

    // Restoring a session snapshot merges without duplicating the
    // tabs already standing, counted with multiplicity: two
    // identical tabs standing and two in the snapshot stay two.
    S2.saveSession([tabA, tabA, tabC], 0);
    const snap = plain(S2.snapshotFeature('sessionRestore'));
    assert.deepEqual(plain(S2.restoreFeature(snap, false)),
      { restored: 3, missing: 0, persisted: true },
      'tabs already standing count as restored, not missing');
    assert.equal(S2.getSession().tabs.length, 3, 'no tab duplicated by the merge');
    assert.equal(S2.getSession().activeIndex, 0);
    // A restricted snapshot tab is not the unrestricted tab
    // standing at the same address: the merge puts it back
    // beside it instead of reporting it restored.
    const restrictedSnap = {
      feature: 'sessionRestore',
      session: {
        tabs: [{ url: 'https://a.example/', title: 'A', pinned: false,
          sandboxRestrictions: [['allow-scripts']] }],
        activeIndex: 0, at: 1,
      },
    };
    assert.deepEqual(plain(S2.restoreFeature(restrictedSnap, false)),
      { restored: 1, missing: 0, persisted: true });
    assert.equal(S2.getSession().tabs.length, 4,
      'the restricted tab stands beside the unrestricted one');
    assert.deepEqual(
      plain(S2.getSession().tabs[3].sandboxRestrictions),
      [['allow-scripts']]);
    // A closed tab keeps its restrictions stored, and a merge
    // into the same address standing unrestricted counts it
    // missing rather than restored.
    assert.equal(S2.recordClosedTab('https://iso.example/', 'Iso',
      [['allow-scripts']]), true);
    assert.deepEqual(
      plain(S2.getClosedTabs()[0].sandboxRestrictions),
      [['allow-scripts']], 'the closed tab keeps its restrictions');
    assert.equal(S2.recordClosedTab('https://iso.example/', 'Iso'),
      true);
    assert.deepEqual(plain(S2.restoreFeature({
      feature: 'closedTabs',
      list: [{ url: 'https://iso.example/', title: 'Iso', at: 3,
        sandboxRestrictions: [['allow-scripts']] }],
    }, false)), { restored: 0, missing: 1, persisted: true },
    'standing unrestricted is not the restricted entry restored');

    // Undo restores report what they could not put back, so the
    // undo is not silently consumed: an entry already back is
    // restored, session restore gone off is a failure, and a
    // bulk restore names its partial count.
    const S3 = load(...SETTINGS_FILES).settings;
    const mark = { url: 'https://mark.example/', title: 'Mark', at: 1 };
    assert.equal(S3.restoreBookmark(mark, 0), 'restored');
    assert.equal(S3.restoreBookmark(mark, 0), 'restored',
      'already bookmarked again: restored, not a failure');
    assert.equal(S3.getBookmarks().length, 1, 'and not duplicated');
    const closed = { url: 'https://closed.example/', title: 'C', at: 2 };
    assert.equal(S3.restoreClosedTab(closed, 0), 'restored');
    assert.equal(S3.restoreClosedTab(closed, 0), 'restored',
      'recorded again: restored, not a failure');
    const dl = S3.recordDownload({
      filename: 'x.txt', url: 'https://x.example/x.txt',
      source: 'https://x.example',
    });
    assert.equal(S3.restoreDownload(plain(dl), 0), 'restored',
      'already in the list: restored, not a failure');
    // Standing under the same identity but other content
    // is not the entry restored, in any list: the undo
    // reports it instead of claiming a restore over a
    // different entry.
    assert.equal(S3.restoreBookmark(
      { url: mark.url, title: 'Other', at: 1 }, 0), null,
    'a bookmark standing under another title is not restored');
    assert.equal(S3.restoreClosedTab(
      { url: closed.url, title: 'Other', at: 2 }, 0), null,
    'a closed tab standing under another title is not restored');
    assert.equal(S3.restoreDownload(
      { ...plain(dl), filename: 'other.txt' }, 0), null,
    'a download id over other content is not restored');
    S3.saveSession([{ url: 'https://sess.example/', title: 'S' }], 0);
    const sessSnap = plain(S3.snapshotFeature('sessionRestore'));
    assert.equal(S3.setSessionRestore(false), true);
    assert.deepEqual(plain(S3.restoreFeature(sessSnap, false)),
      { restored: 0, missing: 1, persisted: false },
      'a bulk restore while session restore is off restores nothing');
    assert.equal(S3.setSessionRestore(true), true);
    assert.equal(S3.restoreFeature(null, false), null);
    // Partial: the standing list leaves room for one of two.
    const bulk = plain(S3.snapshotFeature('closedTabs'));
    assert.equal(bulk.list.length, 1);
    const cap = 25; // MAX_CLOSED_TABS in store.js
    for (let i = 0; i < cap - 1; i++) {
      S3.recordClosedTab(`https://filler-${i}.example/`, 'F');
    }
    assert.equal(S3.getClosedTabs().length, cap);
    S3.removeClosedTab('https://filler-0.example/',
      S3.getClosedTabs().find((t) => t.url.includes('filler-0')).at);
    const two = {
      feature: 'closedTabs',
      list: [
        { url: 'https://new-1.example/', title: 'N1', at: 4 },
        { url: 'https://new-2.example/', title: 'N2', at: 5 },
      ],
    };
    assert.deepEqual(plain(S3.restoreFeature(two, false)),
      { restored: 1, missing: 1, persisted: true },
      'one fits, one does not: the partial restore is reported');

    // Permission restores report the same way: a grant already
    // back is restored, not a failure, and a partial restore
    // names its missing count instead of reading as success.
    const S4 = load(...SETTINGS_FILES).settings;
    const grant = {
      origin: 'https://perm.example.com', feature: 'camera',
      expiresAt: Date.now() + 86400000,
    };
    assert.deepEqual(plain(S4.restorePermissions([grant])),
      { restored: 1, missing: 0, persisted: true });
    assert.deepEqual(plain(S4.restorePermissions([grant])),
      { restored: 1, missing: 0, persisted: true },
      'already stored again: restored, not a failure');
    assert.equal(S4.getPermissions().length, 1, 'and not duplicated');
    const expired = {
      origin: 'https://old.example.com', feature: 'camera',
      expiresAt: Date.now() - 1000,
    };
    assert.deepEqual(plain(S4.restorePermissions([grant, expired])),
      { restored: 1, missing: 1, persisted: true },
      'one already back, one expired meanwhile: partial, reported');
    assert.deepEqual(plain(S4.restorePermissions([])),
      { restored: 0, missing: 0, persisted: true });
    // At the entry cap an already-standing grant still counts as
    // restored; only a grant that would add an entry is missing.
    const S5 = load(...SETTINGS_FILES).settings;
    const capGrants = Array.from({ length: 200 }, (_, i) => ({
      origin: `https://p${i}.example.com`, feature: 'camera',
      expiresAt: Date.now() + 86400000,
    })); // 200 is MAX_PERMISSIONS in schema.js
    assert.deepEqual(plain(S5.restorePermissions(capGrants)),
      { restored: 200, missing: 0, persisted: true });
    assert.deepEqual(plain(S5.restorePermissions([
      capGrants[0],
      { origin: 'https://over.example.com', feature: 'camera',
        expiresAt: Date.now() + 86400000 },
    ])), { restored: 1, missing: 1, persisted: true },
    'full list: the standing grant is restored, the new one is not');
  });

  it('R-UNIT-12: theme defaults to system and export/import validate and exclude credentials', () => {
    const Y = load(...SETTINGS_FILES);
    const S = Y.settings;
    assert.equal(S.load().theme, 'system');
    assert.equal(S.setTheme('dark'), true);
    assert.equal(S.load().theme, 'dark');
    assert.equal(S.setTheme('purple'), false);
    assert.equal(Y.settingsSchema.sanitize({ theme: 'light' }).theme, 'light');
    assert.equal(Y.settingsSchema.sanitize({ theme: 'purple' }).theme, 'system');

    S.addBookmark('https://example.com/', 'Example', null);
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
        settings: {},
        bookmarks: [{ url: 'https://user:pw@example.com/', title: 'x' }],
      },
      {
        format: 'yoroxy-export', version: 1,
        settings: {},
        bookmarks: [{ url: 'javascript:alert(1)', title: 'x' }],
      },
    ]) {
      assert.equal(S.validateImport(bad).ok, false, JSON.stringify(bad));
    }

    // A session for a switch the file leaves off is not restored;
    // a list with no switch is restored as stated, whatever an
    // old file's switch for it said.
    const offList = S.validateImport({
      format: 'yoroxy-export', version: 1,
      settings: { features: { bookmarks: false,
        sessionRestore: false } },
      bookmarks: [{ url: 'https://example.com/', title: 'Example' }],
      session: { tabs: [{ url: 'https://example.com/',
        title: 'Example', pinned: false }], activeIndex: 0, at: 1 },
    });
    assert.equal(offList.ok, true);
    assert.equal(offList.counts.bookmarks, 1);
    assert.equal(offList.counts.sessionTabs, 0);
    assert.equal(offList.data.session, null);
    assert.equal(offList.adjustments.droppedOffFeatureEntries, 1,
      'the dropped session tab is counted for the confirmation');
    assert.equal(offList.adjustments.unknownFields, 1,
      'the bookmarks switch the file stated is an unknown field');

    // Fields this schema does not know are dropped when settings
    // are read, so neither an ordinary save, an export nor an
    // undo snapshot carries them; the known fields around them
    // stand, and reset then undo restores those.
    const Y3 = load(...SETTINGS_FILES);
    const S3 = Y3.settings;
    Y3.settingsPersistence.writeRaw(JSON.stringify({
      theme: 'dark',
      futureTop: { x: 1 },
      features: { bookmarks: true, sessionRestore: false,
        futureFeature: 2 },
      search: {
        defaultEngineId: 'ddg',
        futureSearch: 3,
        customEngines: [{
          id: 'custom-abcd1234', name: 'E',
          template: 'https://e.example/?q=%s', futureEngine: 4,
        }],
      },
      permissions: [],
    }));
    const loaded3 = plain(S3.load());
    assert.equal(loaded3.futureTop, undefined);
    assert.equal(loaded3.features.futureFeature, undefined);
    assert.equal(loaded3.features.bookmarks, undefined);
    assert.equal(loaded3.features.sessionRestore, false);
    assert.equal(loaded3.search.futureSearch, undefined);
    assert.equal(
      loaded3.search.customEngines[0].futureEngine, undefined);
    assert.equal(loaded3.search.customEngines[0].name, 'E');
    const undoSnap = plain(S3.snapshotData());
    assert.equal(undoSnap.settings.futureTop, undefined);
    assert.equal(plain(S3.exportData()).settings.futureTop, undefined);
    assert.equal(S3.exportData().unknownFields, undefined,
      'the export carries no unknown-field count');
    S3.reset();
    assert.equal(S3.load().theme, 'system');
    assert.equal(S3.restoreData(undoSnap).persisted, true);
    const restored = plain(S3.load());
    assert.equal(restored.futureTop, undefined,
      'undo does not restore the unknown top-level field');
    assert.equal(restored.theme, 'dark');
    assert.equal(restored.features.sessionRestore, false);
    assert.equal(restored.search.customEngines[0].name, 'E');
  });

  it('R-UNIT-13: malformed https and unknown schemes are errors, never searches', () => {
    const Y = load(
      'common/config.js',
      'common/permission-detail.js',
      'common/text.js',
      'common/settings/schema.js',
      'common/settings/persistence.js',
      'common/settings/engines.js', 'common/stored-address.js',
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
    // A punycode TLD is a host, not search words; a bare number pair
    // is not an address (12:30 must not become 0.0.0.12:30).
    assert.equal(resolve('example.xn--p1ai').kind, 'web');
    assert.notEqual(resolve('example.xn--p1ai').via, 'search');
    assert.equal(resolve('12:30').via, 'search');
    assert.equal(resolve('12:99999').via, 'search');
    assert.equal(resolve('note: remember this').via, 'search');
    assert.equal(resolve('//example.com/x').url, 'https://example.com/x');
    assert.equal(resolve('https:example.com').url, 'https://example.com/');
  });


  it('R-UNIT-14: zoom levels are the Chrome steps and stepping holds at the ends', () => {
    const Y = load('common/config.js');
    const levels = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175,
      200, 250, 300, 400, 500];
    assert.deepEqual(plain(Y.config.ZOOM_LEVELS), levels);
    for (let i = 0; i < levels.length; i++) {
      assert.ok(Y.zoom.isLevel(levels[i]));
      assert.equal(Y.zoom.step(levels[i], 1),
        levels[Math.min(i + 1, levels.length - 1)], `up from ${levels[i]}`);
      assert.equal(Y.zoom.step(levels[i], -1),
        levels[Math.max(i - 1, 0)], `down from ${levels[i]}`);
    }
    for (const bad of [0, 26, 149, 501, '150', null, undefined, NaN]) {
      assert.ok(!Y.zoom.isLevel(bad), String(bad));
      assert.equal(Y.zoom.step(bad, 1), 110, 'a non-level steps from 100');
      assert.equal(Y.zoom.step(bad, -1), 90);
    }
  });

  it('R-UNIT-15: find messages name no tab, bound the query and the count, and close carries nothing', () => {
    const Y = load('common/config.js', 'common/permission-detail.js',
      'protocol/validators.js', 'protocol/ui-messages.js');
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

  it('R-UNIT-16: persistence: a newer stored value beats a stale memory value', () => {
    const backing = new Map([['yoroxy:settings', 'old'], ['yoroxy:bookmarks', 'old-list']]);
    let quota = false;
    const storage = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => { if (quota) throw new Error('quota'); backing.set(k, String(v)); },
      removeItem: (k) => { if (quota) throw new Error('quota'); backing.delete(k); },
    };
    const Y = loadWithStorage(storage, 'common/config.js', 'common/settings/persistence.js');
    const P = Y.settingsPersistence;
    quota = true;
    P.writeRaw('mine');
    assert.equal(P.readRaw(), 'mine', 'storage unmoved: the memory value is newer');
    // Another window writes a newer value to storage.
    backing.set('yoroxy:settings', 'theirs');
    assert.equal(P.readRaw(), 'theirs', 'storage moved: the stored value is newer');
    // Same for a list key, and for a tombstone.
    P.writeKey('yoroxy:bookmarks', 'my-list');
    assert.equal(P.readKey('yoroxy:bookmarks'), 'my-list');
    backing.set('yoroxy:bookmarks', 'their-list');
    assert.equal(P.readKey('yoroxy:bookmarks'), 'their-list');
    P.removeKey('yoroxy:bookmarks'); // quota: tombstone over 'their-list'
    assert.equal(P.readKey('yoroxy:bookmarks'), null, 'the deletion holds over its base');
    backing.set('yoroxy:bookmarks', 'newer-list');
    assert.equal(P.readKey('yoroxy:bookmarks'), 'newer-list',
      'a value written after the deletion is not hidden by the tombstone');
  });

  it('R-UNIT-17: postmessage guard: the opener origin at child creation is trusted, later sites are not', () => {
    const Y = load(
      'common/config.js',
      'common/url-codec.js',
      'common/stored-address.js', 'common/url-utils.js',
      'container/postmessage-guard.js',
    );
    const handlers = {};
    const tabs = {
      on: (name, fn) => { handlers[name] = fn; },
      getTabs: () => [opener],
    };
    const proxied = (real) => 'http://app.example' + Y.url.proxyPath('/sj/ctrl/frame/', real);
    const opener = {
      id: 'tab-1', closed: false, url: 'https://opener.example/page',
      iframe: { contentWindow: { location: { href: proxied('https://opener.example/page') } } },
    };
    const child = { id: 'tab-2', closed: false, url: 'https://child.example/' };
    const guard = Y.createPostMessageGuard({ tabs });
    let sent = 0;
    const send = () => { sent++; };
    assert.equal(guard.deliver(opener, child, '*', send), false,
      'no trust yet: a "*" to the opener is dropped');
    guard.trustCurrentOrigin(opener, child);
    assert.equal(guard.deliver(opener, child, '*', send), true,
      'the origin standing at creation receives the "*"');
    // Trust is per (receiver, sender) pair: another child of the
    // same opener does not inherit this child's report-back trust.
    const otherChild = { id: 'tab-3', closed: false, url: 'https://other.example/' };
    assert.equal(guard.deliver(opener, otherChild, '*', send), false,
      'a different sender tab is not trusted by this pair');
    // The opener tab moves to another site: not trusted, and its
    // landing does not learn it (no destination was named).
    opener.iframe.contentWindow.location.href = proxied('https://elsewhere.example/');
    handlers.load({ tab: opener, token: 1, shellStarted: true, failed: false });
    assert.equal(guard.deliver(opener, child, '*', send), false,
      'a later site in the opener tab receives nothing');
    assert.equal(sent, 1);
    assert.equal(handlers.update, undefined,
      'learning is bound to a landing, never to an update');

    // Learning is bound to the shell-started load the opener
    // named, by its navigation token: trustOrigin is called once
    // that load has started, and only its successful landing
    // teaches the origin it committed to.
    const land = (tab, token, shellStarted = true, failed = false) =>
      handlers.load({ tab, token, shellStarted, failed });
    const namedTab = (id, token, href) => ({
      id, closed: false, url: href, navToken: token,
      iframe: { contentWindow: { location: { href: proxied(href) } } },
    });
    const show = (tab, href) => {
      tab.iframe.contentWindow.location.href = proxied(href);
    };

    // A reused tab: the frame still holds the previous site while
    // the named load (token 10) is in flight, and that site's own
    // landing teaches nothing. The redirect the named load lands
    // on is learned at its landing.
    const reused = namedTab('tab-4', 10, 'https://old.example/');
    guard.trustOrigin(reused, 'https://dest.example/', opener);
    land(reused, 9);
    assert.equal(guard.deliver(reused, opener, '*', send), false,
      'the previous site of a reused tab is not learned');
    show(reused, 'https://login.example/');
    assert.equal(guard.deliver(reused, opener, '*', send), false,
      'the redirect origin is not learned before the load lands');
    land(reused, 10);
    assert.equal(guard.deliver(reused, opener, '*', send), true,
      'the redirect origin is learned when the named load lands');

    // Stop: the named load is stopped (the token advances, the
    // pending state clears) and the user then takes the tab
    // elsewhere. Neither the stopped load's late landing nor the
    // user's site is learned; only the named origin stays trusted.
    const stopped = namedTab('tab-5', 20, 'https://old.example/');
    guard.trustOrigin(stopped, 'https://dest.example/', opener);
    stopped.navToken = 21;
    land(stopped, 21, false);
    assert.equal(guard.deliver(stopped, opener, '*', send), false,
      'the site standing after Stop is not learned');
    show(stopped, 'https://user.example/');
    land(stopped, 22);
    assert.equal(guard.deliver(stopped, opener, '*', send), false,
      'a site the user takes the tab to after Stop is not learned');
    show(stopped, 'https://dest.example/');
    assert.equal(guard.deliver(stopped, opener, '*', send), true,
      'the origin the opener itself named stays trusted');

    // Supersede: the page navigates itself while the named load
    // is still waiting for the controller, so its landing is not
    // the shell load, and the expectation is spent there.
    const superseded = namedTab('tab-6', 30, 'https://old.example/');
    guard.trustOrigin(superseded, 'https://dest.example/', opener);
    show(superseded, 'https://page.example/');
    land(superseded, 30, false);
    assert.equal(guard.deliver(superseded, opener, '*', send), false,
      'a page-started load superseding the named one is not learned');
    show(superseded, 'https://user.example/');
    land(superseded, 31);
    assert.equal(guard.deliver(superseded, opener, '*', send), false,
      'nor is the next site the tab is taken to');

    // Error: the named load fails onto an error page (a new
    // navigation), and the user then navigates elsewhere.
    const errored = namedTab('tab-7', 40, 'https://old.example/');
    guard.trustOrigin(errored, 'https://dest.example/', opener);
    land(errored, 41, true, true);
    show(errored, 'https://user.example/');
    land(errored, 42);
    assert.equal(guard.deliver(errored, opener, '*', send), false,
      'a site reached after the named load errored is not learned');
    // A landing of the named token itself that failed teaches
    // nothing either, even standing on a web origin.
    const failed = namedTab('tab-8', 50, 'https://login.example/');
    guard.trustOrigin(failed, 'https://dest.example/', opener);
    land(failed, 50, true, true);
    assert.equal(guard.deliver(failed, opener, '*', send), false,
      'a failed landing of the named load is not learned');

    // Reloading the pending destination is a different load: its
    // landing is not learned (fail closed; the named origin and
    // an explicit targetOrigin still reach it).
    const reloaded = namedTab('tab-9', 60, 'https://login.example/');
    guard.trustOrigin(reloaded, 'https://dest.example/', opener);
    land(reloaded, 61);
    assert.equal(guard.deliver(reloaded, opener, '*', send), false,
      'a reload of the named destination is not learned');

    // "/" names the sending document's own origin, decoded from
    // the document actually in the sending tab - never tab.url,
    // which names the pending destination while the sending page
    // still stands. A sender that cannot be identified that way
    // fails closed.
    const slashReceiver = namedTab('tab-11', 0, 'https://dest.example/');
    const slashSender = namedTab('tab-12', 0, 'https://sender.example/page');
    slashSender.url = 'https://dest.example/'; // pending: not yet loaded
    assert.equal(guard.deliver(slashReceiver, slashSender, '/', send), false,
      '"/" is not attributed to the sender tab\'s pending destination');
    show(slashSender, 'https://dest.example/');
    slashSender.url = 'https://elsewhere.example/'; // pending away
    assert.equal(guard.deliver(slashReceiver, slashSender, '/', send), true,
      '"/" reaches the origin the sending document actually stands on');
    slashSender.iframe.contentWindow.location.href =
      'http://app.example/internal/settings.html';
    assert.equal(guard.deliver(slashReceiver, slashSender, '/', send), false,
      'a sender standing on an internal page names no origin');
    slashSender.iframe.contentWindow.location.href = 'about:blank';
    assert.equal(guard.deliver(slashReceiver, slashSender, '/', send), false,
      'a blank sender names no origin');
    show(slashSender, 'https://dest.example/');
    slashSender.closed = true;
    assert.equal(guard.deliver(slashReceiver, slashSender, '/', send), false,
      'a closed sender names no origin');
    slashSender.closed = false;
    const blankReceiver = {
      id: 'tab-13', closed: false, url: 'about:blank',
      iframe: { contentWindow: { location: { href: 'about:blank' } } },
    };
    assert.equal(guard.deliver(blankReceiver, slashSender, '/', send), true,
      'an identified sender reaches a blank receiver with "/"');
    slashSender.iframe.contentWindow.location.href =
      'http://app.example/internal/settings.html';
    assert.equal(guard.deliver(blankReceiver, slashSender, '/', send), false,
      'an unidentified sender does not reach even a blank receiver with "/"');
    assert.equal(guard.deliver(blankReceiver, slashSender, '*', send), true,
      '"*" to a blank receiver is unchanged');

    // The window handle starts the shell load first and names it
    // to the guard second, for assign and replace alike, so the
    // guard records the token of the load just started; replace
    // asks the shell navigation itself to replace the entry.
    const Y2 = load('common/config.js', 'container/window-handle.js');
    const calls = [];
    let seq = 100;
    const handleTab = { id: 'tab-10', closed: false, url: 'https://old.example/', kind: 'web', navToken: 0 };
    const make = Y2.windowHandle.createFactory({
      tabs: {
        navigate: (tab, url, opts) => {
          tab.navToken = ++seq;
          calls.push(['navigate', url, !!(opts && opts.replace), tab.navToken]);
        },
      },
      guard: {
        trustOrigin: (tab, url) => calls.push(['trust', url, tab.navToken]),
      },
    });
    const handle = make(handleTab, opener, null);
    handle.location.replace('https://dest.example/replaced');
    handle.location.assign('https://dest.example/assigned');
    // The navigation target names the opener document's origin
    // as its initiator, so its cookies are judged as a browser
    // judges a navigation that document started.
    const target = (url) => ({
      kind: 'web', url, via: 'url',
      initiatorOrigin: 'https://opener.example',
    });
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
      ['navigate', target('https://dest.example/replaced'), true, 101],
      ['trust', 'https://dest.example/replaced', 101],
      ['navigate', target('https://dest.example/assigned'), false, 102],
      ['trust', 'https://dest.example/assigned', 102],
    ], 'assign and replace both name the load they just started');
  });

  it('R-UNIT-18: tab audio: playing media past the paused cap is muted and audible', () => {
    /* The shell realm's native media accessors, as a browser
     * stands: tab-audio captures and calls these, never the
     * element's own properties. */
    class FakeMedia {}
    for (const prop of ['paused', 'ended', 'muted', 'volume']) {
      Object.defineProperty(FakeMedia.prototype, prop, {
        get() { return this['_' + prop]; },
        set(v) { this['_' + prop] = v; },
      });
    }
    const win = {
      crypto: webcrypto, addEventListener: () => {},
      HTMLMediaElement: FakeMedia,
    };
    runScripts(pageRealm(win), ['container/tab-audio.js']);
    const Y = win.Yoroxy;
    const media = [];
    for (let i = 0; i < 250; i++) {
      media.push({ _paused: true, _ended: false, _muted: false, _volume: 1 });
    }
    const playing = { _paused: false, _ended: false, _muted: false, _volume: 1 };
    media.push(playing);
    const doc = {
      addEventListener: () => {},
      getElementsByTagName: (tag) => (tag === 'audio' ? media : []),
      createTreeWalker: () => ({ nextNode: () => null }),
    };
    const tab = {
      closed: false, muted: true, audible: false,
      iframe: { contentWindow: { document: doc } },
    };
    Y.tabAudio.create({ onChange: () => {} }).scan(tab);
    assert.equal(playing._muted, true, 'the sounding element is reached past 250 paused ones');
    assert.equal(tab.audible, true);
  });

  it('R-UNIT-19: persistence: an unknown base is adopted, and only a write notes recovery', () => {
    const backing = new Map([['yoroxy:settings', 'old']]);
    let readable = false;
    let quota = true;
    const storage = {
      getItem: (k) => {
        if (!readable) throw new Error('denied');
        return backing.has(k) ? backing.get(k) : null;
      },
      setItem: (k, v) => { if (quota) throw new Error('quota'); backing.set(k, String(v)); },
      removeItem: (k) => { if (quota) throw new Error('quota'); backing.delete(k); },
    };
    const Y = loadWithStorage(storage, 'common/config.js', 'common/settings/persistence.js');
    const P = Y.settingsPersistence;
    P.writeRaw('mine'); // base unknown: storage could not be read
    readable = true;
    assert.equal(P.readRaw(), 'mine', 'the adopting read still prefers the memory value');
    backing.set('yoroxy:settings', 'theirs');
    assert.equal(P.readRaw(), 'theirs',
      'after adoption, another window\'s write is recognised as newer');
    assert.equal(P.isPersistent(), false);
    quota = false;
    P.removeKey('yoroxy:bookmarks');
    assert.equal(P.isPersistent(), false,
      'a successful deletion says nothing about writing');
    P.writeKey('yoroxy:bookmarks', 'list');
    assert.equal(P.isPersistent(), true,
      'a successful write updates the write probe');
  });

  it('R-UNIT-20: setSessionRestore: turning it on clears a stale session under the shut gate', () => {
    const Y = load(...SETTINGS_FILES);
    const S = Y.settings;
    assert.equal(S.setSessionRestore(false), true);
    // A session left under the shut gate (a crash mid-deletion).
    Y.settingsPersistence.writeKey('yoroxy:session', JSON.stringify({
      tabs: [{ url: 'https://stale.example/', title: 'Stale',
        pinned: false }],
      activeIndex: 0, at: 1,
    }));
    assert.equal(S.setSessionRestore(true), true);
    assert.equal(S.getSession(), null,
      'the deleted session does not come back when it turns on');
    // Already on: the session stands.
    S.saveSession([{ url: 'https://kept.example/', title: 'Kept' }], 0);
    assert.equal(S.setSessionRestore(true), true);
    assert.equal(S.getSession().tabs.length, 1);
  });

  it('R-UNIT-21: toast dedupe: caller keys differing past a long prefix are distinct', () => {
    const Y = load('common/config.js', 'common/text.js', 'container/toast-registry.js');
    const sent = [];
    const toasts = Y.toastRegistry.create((m) => sent.push(m));
    const prefix = 'k'.repeat(600);
    toasts.toast({ message: 'one', dedupeKey: prefix + 'a' });
    toasts.toast({ message: 'two', dedupeKey: prefix + 'b' });
    toasts.toast({ message: 'one', dedupeKey: prefix + 'a' });
    assert.equal(sent.length, 2, 'only the exact repeat is dropped');

    // Taking a named toast down: the interface is told, its
    // dismissal runs, its action is gone, and the same key
    // shows fresh at once instead of dropping as a repeat of
    // the stale showing.
    const dismissed = [];
    const acted = [];
    const undoId = toasts.toast({
      message: 'Bookmark removed.', actionLabel: 'Undo',
      dedupeKey: 'bookmark-undo\nhttps://example.com/',
      onAction: () => acted.push(1),
      onDismiss: () => dismissed.push(1),
    });
    assert.equal(toasts.dismissKey(
      'bookmark-undo\nhttps://example.com/'), true);
    assert.equal(sent.at(-1).type, 'ui:toastDismiss');
    assert.equal(sent.at(-1).id, undoId);
    assert.deepEqual(dismissed, [1], 'the dismissal ran');
    toasts.onAction(undoId);
    assert.deepEqual(acted, [], 'the stale action is gone');
    assert.notEqual(toasts.toast({
      message: 'Bookmark removed.', actionLabel: 'Undo',
      dedupeKey: 'bookmark-undo\nhttps://example.com/',
      onAction: () => acted.push(2),
    }), null, 'the same key shows fresh');
    assert.equal(toasts.dismissKey('never-shown'), false);
  });

  it('R-UNIT-22: tab audio: past the caps the state is unknown, not audible', () => {
    const Y = load('container/tab-audio.js');
    const media = [];
    for (let i = 0; i < 250; i++) {
      media.push({ paused: false, ended: false, muted: true, volume: 1 });
    }
    const doc = {
      addEventListener: () => {},
      getElementsByTagName: (tag) => (tag === 'audio' ? media : []),
      createTreeWalker: () => ({ nextNode: () => null }),
    };
    const tab = {
      closed: false, muted: false, audible: true, audibleUnknown: false,
      iframe: { contentWindow: { document: doc } },
    };
    Y.tabAudio.create({ onChange: () => {} }).scan(tab);
    assert.equal(tab.audible, false, 'nothing found sounding is not reported audible');
    assert.equal(tab.audibleUnknown, true, 'the playing cap leaves the rest unknown');
  });

  it('R-UNIT-69: tab audio: the walk stops at its caps, not at the document size', () => {
    const Y = load('container/tab-audio.js');
    // A document far past every cap: the scan reads the media
    // and frame lists only as far as the caps reach and steps
    // the element walker only to the examined cap, so its cost
    // is the caps, not the document. Past the caps the state is
    // unknown, as R-UNIT-22 stands.
    let mediaReads = 0;
    let frameReads = 0;
    const counted = (length, make, note) => new Proxy({ length }, {
      get: (target, prop) => {
        if (prop === 'length') return length;
        note();
        return make(Number(prop));
      },
    });
    const paused = () => ({ paused: true, ended: false, muted: false, volume: 1 });
    let steps = 0;
    const doc = {
      addEventListener: () => {},
      getElementsByTagName: (tag) => {
        if (tag === 'audio') {
          return counted(50000, paused, () => { mediaReads++; });
        }
        if (tag === 'iframe') {
          return counted(50000, () => ({}), () => { frameReads++; });
        }
        return [];
      },
      createTreeWalker: () => ({
        nextNode: () => {
          steps++;
          return steps <= 50000 ? { shadowRoot: null } : null;
        },
      }),
    };
    const tab = {
      closed: false, muted: false, audible: false, audibleUnknown: false,
      iframe: { contentWindow: { document: doc } },
    };
    Y.tabAudio.create({ onChange: () => {} }).scan(tab);
    assert.equal(mediaReads, 1000, 'media read to the examined cap only');
    assert.equal(frameReads, 32, 'frames read to the document cap only');
    assert.ok(steps <= 1001, `walker steps bounded (${steps})`);
    assert.equal(tab.audibleUnknown, true, 'past the caps is unknown');
  });

  it('R-UNIT-70: session save: an unchanged stored form is not rewritten', () => {
    const backing = new Map();
    let sessionWrites = 0;
    const storage = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => {
        if (k === 'yoroxy:session') sessionWrites++;
        backing.set(k, String(v));
      },
      removeItem: (k) => { backing.delete(k); },
    };
    const Y = loadWithStorage(storage,
      'common/config.js',
      'common/permission-detail.js',
      'common/text.js',
      'common/settings/schema.js',
      'common/settings/persistence.js',
      'common/settings/engines.js', 'common/stored-address.js',
      'common/settings/store.js',
    );
    const S = Y.settings;
    const tabs = [{ url: 'https://a.example/', title: 'A' }];
    assert.equal(S.saveSession(tabs, 0), true);
    assert.equal(sessionWrites, 1, 'the first save writes');
    // The shell saves on every tab update; one that changes
    // nothing the session holds - the same tabs again, or a
    // title the stored form cleans to the same text - does not
    // write storage again, and still reports the session saved.
    assert.equal(S.saveSession(tabs, 0), true);
    assert.equal(S.saveSession(
      [{ url: 'https://a.example/', title: ' A ' }], 0), true);
    assert.equal(sessionWrites, 1, 'unchanged saves do not rewrite');
    assert.equal(S.saveSession(
      [{ url: 'https://a.example/', title: 'A2' }], 0), true);
    assert.equal(sessionWrites, 2, 'a changed title writes');
    assert.equal(S.getSession().tabs[0].title, 'A2');
  });

  it('R-UNIT-71: a partial session adopt retries only what did not land', () => {
    const backing = new Map();
    let refused = new Set();
    const store = {
      get length() { return backing.size; },
      key: (i) => [...backing.keys()][i] ?? null,
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => {
        if (refused.has(k)) throw new Error('quota');
        backing.set(k, String(v));
      },
      removeItem: (k) => { backing.delete(k); },
    };
    const win = { crypto: webcrypto, addEventListener: () => {},
      sessionStorage: store };
    const context = pageRealm(win);
    runScripts(context, ['common/config.js', 'container/tab-history.js',
      'container/tab-model.js', 'container/container-scramjet.js']);
    const Y = win.Yoroxy;
    const api = Y.containerScramjet.create({ getShell: () => null });
    const key = (prefix, name) =>
      'https://a.example@~s~' + prefix + '@' + name;
    const newTab = () =>
      Y.tabModel.createTabRecord({ id: 'tab-1', iframe: null });

    // A move the quota stops partway: the landed entries stand
    // under the new prefix and the document there owns them -
    // its update, its deletion and its own write of a key that
    // had not landed all survive the retry, which writes only
    // the remainder and then takes the old namespace off.
    backing.set(key('OLD', 'k1'), 'v1');
    backing.set(key('OLD', 'k2'), 'v2');
    backing.set(key('OLD', 'k3'), 'v3');
    const moved = newTab();
    moved.sessionPrefix = 'OLD';
    refused = new Set([key('NEW', 'k2')]);
    api.adoptSession(moved, 'NEW');
    assert.equal(backing.get(key('NEW', 'k1')), 'v1');
    assert.equal(backing.has(key('NEW', 'k2')), false);
    backing.set(key('NEW', 'k1'), 'v1-doc');
    backing.delete(key('NEW', 'k3'));
    backing.set(key('NEW', 'k2'), 'v2-doc');
    // A duplicate taken now clones the standing entries and
    // the remainder together, the document's values winning.
    const snap = plain(api.snapshotSession(moved));
    assert.deepEqual(snap.entries.sort(), [
      ['https://a.example', 'k1', 'v1-doc'],
      ['https://a.example', 'k2', 'v2-doc'],
    ]);
    refused = new Set();
    api.adoptSession(moved, 'NEW');
    assert.equal(backing.get(key('NEW', 'k1')), 'v1-doc',
      'the retry does not roll the document back');
    assert.equal(backing.get(key('NEW', 'k2')), 'v2-doc',
      'a key the document wrote meanwhile stands');
    assert.equal(backing.has(key('NEW', 'k3')), false,
      'a landed entry the document deleted stays deleted');
    assert.equal([...backing.keys()].some((k) => k.includes('~OLD@')),
      false, 'the old namespace comes off once the move lands');
    assert.equal(moved.pendingSessionEntries, null);

    // Closing after a partial move forgets both namespaces:
    // nothing stands for the pooled element's next tab.
    backing.clear();
    backing.set(key('OLD', 'k1'), 'v1');
    backing.set(key('OLD', 'k2'), 'v2');
    const closed = newTab();
    closed.sessionPrefix = 'OLD';
    refused = new Set([key('NEW', 'k2')]);
    api.adoptSession(closed, 'NEW');
    api.forgetSession(closed);
    assert.deepEqual([...backing.keys()], [],
      'forget deletes the partial destination and the source');

    // The pending copy is the same shape: a partial landing
    // retries only the remainder, and a later adopt under
    // another prefix carries the landed, document-updated
    // entries with it instead of stranding them.
    backing.clear();
    const pending = newTab();
    pending.pendingSessionEntries = {
      fromPrefix: 'SRC',
      entries: [['https://a.example', 'k1', 'p1'],
        ['https://a.example', 'k2', 'p2']],
    };
    refused = new Set([key('NEW', 'k2')]);
    api.adoptSession(pending, 'NEW');
    backing.set(key('NEW', 'k1'), 'p1-doc');
    refused = new Set();
    api.adoptSession(pending, 'NEW2');
    assert.equal(backing.get(key('NEW2', 'k1')), 'p1-doc',
      'the landed entry moves with its document value');
    assert.equal(backing.get(key('NEW2', 'k2')), 'p2',
      'the remainder lands under the new prefix');
    assert.deepEqual([...backing.keys()].sort(),
      [key('NEW2', 'k1'), key('NEW2', 'k2')],
      'no partial namespace is left standing');
    api.forgetSession(pending);
    assert.deepEqual([...backing.keys()], []);
  });

  it('R-UNIT-23: sync poller: an undecodable proxied location is refused, never the real URL', () => {
    const Y = load(
      'common/config.js',
      'common/text.js',
      'common/url-codec.js',
      'common/stored-address.js', 'common/url-utils.js',
      'container/tab-model.js',
      'container/tab-history.js',
      'container/tab-sync-poller.js',
    );
    const longReal = 'https://example.com/' + 'a'.repeat(70000);
    const proxied = 'http://app.example' +
      Y.url.proxyPath('/sj/ctrl/frame/', longReal);
    assert.equal(Y.url.fromLocation(proxied).undecodable, true);
    assert.equal(Y.tabSyncPoller.identityUrl(proxied), null);
    const tab = {
      closed: false, kind: 'web', pending: null,
      url: proxied.slice(0, Y.config.MAX_BRIDGE_URL),
      iframe: { contentWindow: { location: { href: proxied } } },
    };
    assert.equal(Y.tabSyncPoller.fullUrl(tab), null,
      'the proxied form itself is never handed back as the address');
    assert.equal(Y.tabSyncPoller.descriptorOf(tab), null);
    // A decodable web page still descriptors as itself, and an
    // internal record over a web frame does not.
    const real = 'https://example.com/page';
    const href = 'http://app.example' + Y.url.proxyPath('/sj/ctrl/frame/', real);
    tab.url = real;
    tab.iframe.contentWindow.location.href = href;
    assert.deepEqual(plain(Y.tabSyncPoller.descriptorOf(tab)),
      { kind: 'web', url: real, via: 'url' });
    tab.kind = 'internal';
    assert.equal(Y.tabSyncPoller.descriptorOf(tab), null,
      'kind mismatch between record and frame refuses');
  });

  it('R-UNIT-33: a replace navigation keeps its intent on the error page and past the loading timeout', async () => {
    const Y = load(
      'common/config.js',
      'common/text.js',
      'common/url-codec.js',
      'common/stored-address.js', 'common/url-utils.js',
      'container/tab-model.js',
      'container/tab-history.js',
      'container/tab-sync-poller.js',
      'container/tab-navigation.js',
    );
    const makeTab = () => ({
      closed: false, kind: 'web',
      url: 'https://old.example/', title: 'Old', internalName: null,
      navToken: 0, replaceNavToken: 0, lateLoad: null,
      fragmentRecorded: null, pending: null, pendingKind: null,
      pendingTitle: null, pendingInternal: null, awaiting: false,
      wantBlank: false, loadState: 'loaded', loadStarted: 0,
      lastWindowName: '', lastRefreshHref: null,
      canGoBack: false, canGoForward: false,
      history: Y.tabHistory.create(),
      iframe: {
        src: '', title: '',
        contentWindow: {
          name: '',
          location: { href: 'about:blank', assign: () => {} },
          document: { title: '' },
        },
      },
    });
    let seq = 0;
    const ctx = {
      nextToken: () => ++seq,
      navigateWeb: () => Promise.reject(new Error('controller failed')),
      refresh: (tab) => Y.tabSyncPoller.refresh(tab),
      recordSameDocument: () => {},
      emit: () => {},
    };

    // Unsupported scheme: the error page is the replace
    // navigation's landing, so its token carries the mark.
    const unsupported = makeTab();
    Y.tabNavigation.navigate(unsupported,
      { kind: 'web', url: 'ftp://dest.example/' }, ctx, { replace: true });
    assert.equal(unsupported.pendingInternal, 'error');
    assert.ok(unsupported.navToken > 0);
    assert.equal(unsupported.replaceNavToken, unsupported.navToken,
      'the error page replaces the entry, it does not push over it');

    // Controller failure: same, through the asynchronous path.
    const failed = makeTab();
    Y.tabNavigation.navigate(failed,
      { kind: 'web', url: 'https://dest.example/' }, ctx, { replace: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(failed.pendingInternal, 'error');
    assert.equal(failed.replaceNavToken, failed.navToken,
      'a controller failure keeps the replacement intent');

    // Without replace, the error page pushes as before.
    const pushed = makeTab();
    Y.tabNavigation.navigate(pushed,
      { kind: 'web', url: 'ftp://dest.example/' }, ctx);
    assert.equal(pushed.pendingInternal, 'error');
    assert.equal(pushed.replaceNavToken, 0);

    // Past the loading timeout the intent moves into lateLoad,
    // named by the timed-out load's token, and the standing
    // mark is spent there.
    const late = makeTab();
    late.history.observe('https://old.example/', {});
    late.pending = 'https://dest.example/';
    late.pendingKind = 'web';
    late.pendingTitle = 'Loading…';
    late.loadState = 'loading';
    late.loadStarted = performance.now() - Y.config.LOADING_TIMEOUT_MS - 1;
    late.navToken = 7;
    late.replaceNavToken = 7;
    Y.tabSyncPoller.refresh(late);
    assert.deepEqual(plain(late.lateLoad), {
      url: 'https://dest.example/', targetIndex: -1, replaceToken: 7,
    }, 'the late load carries the replacement intent with its token');
    assert.equal(late.replaceNavToken, 0, 'the standing mark moved');
    assert.equal(late.pending, null);
    assert.equal(late.loadState, 'failed',
      'the timed-out load settles as failed, spinner stopped');

    // A mark naming another token (a reload advanced past it)
    // is not this load's and is not carried.
    const stale = makeTab();
    stale.history.observe('https://old.example/', {});
    stale.pending = 'https://dest.example/';
    stale.pendingKind = 'web';
    stale.pendingTitle = 'Loading…';
    stale.loadState = 'loading';
    stale.loadStarted = performance.now() - Y.config.LOADING_TIMEOUT_MS - 1;
    stale.navToken = 8;
    stale.replaceNavToken = 7;
    Y.tabSyncPoller.refresh(stale);
    assert.equal(stale.lateLoad.replaceToken, 0,
      'a stale replacement mark does not attach to the late load');
  });

  it('R-UNIT-24: persistence: a deletion that succeeds under quota does not revive the stored base', () => {
    // setItem refuses (full quota) but removeItem succeeds: the
    // deletion must not flip isPersistent, or reads would prefer
    // the stored value the memory value was written over.
    const backing = new Map([
      ['yoroxy:settings', 'old'],
      ['yoroxy:bookmarks', 'old-list'],
      ['yoroxy:closedTabs', 'closed'],
    ]);
    const storage = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: () => { throw new Error('quota'); },
      removeItem: (k) => { backing.delete(k); },
    };
    const Y = loadWithStorage(storage,
      'common/config.js', 'common/settings/persistence.js');
    const P = Y.settingsPersistence;
    assert.equal(P.isPersistent(), false);
    P.writeRaw('mine');
    P.writeKey('yoroxy:bookmarks', 'my-list');
    P.removeKey('yoroxy:closedTabs');
    assert.equal(backing.has('yoroxy:closedTabs'), false,
      'the deletion itself reached storage');
    assert.equal(P.isPersistent(), false,
      'removeItem success is not write persistence');
    assert.equal(P.readRaw(), 'mine',
      'the newer memory settings are not rolled back to the stored base');
    assert.equal(P.readKey('yoroxy:bookmarks'), 'my-list',
      'the newer memory list is not rolled back either');
    P.discardRaw();
    assert.equal(P.isPersistent(), false,
      'discardRaw success is not write persistence either');
    assert.equal(P.readRaw(), null);
    assert.equal(P.readKey('yoroxy:bookmarks'), 'my-list');
  });

  it('R-UNIT-25: ui-channel: a gated-out answer does not consume its outstanding id', () => {
    const listeners = {};
    const win = {
      crypto: webcrypto,
      addEventListener: (type, fn) => { listeners[type] = fn; },
    };
    const context = pageRealm(win);
    runScripts(context, ['common/config.js', 'common/permission-detail.js',
      'protocol/validators.js', 'protocol/ui-messages.js',
      'protocol/ui-channel.js']);
    const frameWindow = { postMessage: () => {} };
    let gateOpen = false;
    const decisions = [];
    const toastAnswers = [];
    const channel = win.Yoroxy.uiChannel.createContainerEnd({
      frame: { contentWindow: frameWindow },
      handlers: {
        'ui:ready': () => {},
        'ui:permissionDecision': (m) => decisions.push(m.id),
        'ui:toastAction': (m) => toastAnswers.push(m.id),
      },
      gate: (m) => m.type === 'ui:ready' || gateOpen,
    });
    channel.send({
      type: 'ui:permissionRequest', id: 'perm-1',
      origin: 'https://example.com', topOrigin: null,
      features: ['camera'], detail: null,
    });
    channel.send({
      type: 'ui:toast', id: 'toast-1', message: 'hi',
      actionLabel: 'Undo', timeout: null, kind: 'info',
    });
    const deliver = (data) => listeners.message({
      source: frameWindow, origin: 'null', data,
    });
    // Gated out: dropped, and the ids stay outstanding.
    deliver({
      type: 'ui:permissionDecision', id: 'perm-1', decision: 'allow',
      features: ['camera'],
    });
    deliver({ type: 'ui:toastAction', id: 'toast-1' });
    assert.deepEqual(decisions, []);
    assert.deepEqual(toastAnswers, []);
    // The genuine answers still land, exactly once.
    gateOpen = true;
    deliver({
      type: 'ui:permissionDecision', id: 'perm-1', decision: 'allow',
      features: ['camera'],
    });
    deliver({ type: 'ui:toastAction', id: 'toast-1' });
    deliver({
      type: 'ui:permissionDecision', id: 'perm-1', decision: 'block',
      features: [],
    });
    assert.deepEqual(decisions, ['perm-1']);
    assert.deepEqual(toastAnswers, ['toast-1']);
    // An answer naming a toast that is not outstanding -
    // never sent, or already answered above - is dropped,
    // as a decision for a request that is not outstanding is.
    deliver({ type: 'ui:toastAction', id: 'toast-99' });
    deliver({ type: 'ui:toastDismiss', id: 'toast-1' });
    assert.deepEqual(toastAnswers, ['toast-1']);

    // A toast dropped from the held queue is reported, so its
    // dismissal can run instead of leaving a confirmation
    // waiting on a toast that will never be shown; a dismissal
    // for a still-queued toast removes it without a report
    // (the container already ran that dismissal itself), and
    // reset reports what it discards.
    const dropped = [];
    const posted = [];
    const frame2 = { postMessage: (m) => posted.push(plain(m)) };
    const channel2 = win.Yoroxy.uiChannel.createContainerEnd({
      frame: { contentWindow: frame2 },
      handlers: { 'ui:ready': () => {} },
      onQueuedDrop: (m) => dropped.push(m.type + ':' + m.id),
    });
    const heldToast = (id) => channel2.send({
      type: 'ui:toast', id, message: 'hi', actionLabel: 'Open',
      timeout: null, kind: 'info',
    });
    heldToast('toast-1');
    heldToast('toast-2');
    channel2.send({ type: 'ui:toastDismiss', id: 'toast-2' });
    assert.deepEqual(dropped, [],
      'withdrawing a queued toast is not a drop report');
    for (let i = 3; i <= 105; i++) heldToast('toast-' + i);
    assert.ok(dropped.includes('ui:toast:toast-1'),
      'pushed out of the held queue: reported');
    assert.ok(!dropped.includes('ui:toast:toast-2'),
      'the withdrawn toast never reappears as a drop');
    const beforeReset = dropped.length;
    channel2.reset();
    assert.ok(dropped.length > beforeReset,
      'reset reports the held messages it discards');
    // The restored interface is sent none of the discarded toasts.
    listeners.message({
      source: frame2, origin: 'null',
      data: { type: 'ui:ready', token: 'x'.repeat(32) },
    });
    assert.deepEqual(posted, []);
  });

  it('R-UNIT-26: sanitize: a custom engine template is trimmed before it is judged', () => {
    const Y = load('common/config.js', 'common/permission-detail.js',
      'common/settings/schema.js');
    const cleaned = plain(Y.settingsSchema.sanitize({
      search: {
        customEngines: [{
          id: 'custom-abcd1234', name: '  Mine  ',
          template: '  https://example.com/?q=%s  ',
        }],
      },
    }));
    assert.deepEqual(cleaned.search.customEngines, [{
      id: 'custom-abcd1234', name: 'Mine',
      template: 'https://example.com/?q=%s',
    }]);
  });

  it('R-UNIT-27: historyEntries names its tab, and only a tab id or null', () => {
    const Y = load('common/config.js', 'common/permission-detail.js',
      'protocol/validators.js', 'protocol/ui-messages.js');
    const { validate } = Y.validators;
    const { FROM_CONTAINER } = Y.uiMessages;
    const entries = [{
      index: 0, label: 'https://example.com/', title: 'Example',
      current: true,
    }];
    assert.ok(validate(FROM_CONTAINER, {
      type: 'ui:historyEntries', id: 'tab-3', direction: 'back', entries,
    }));
    assert.ok(validate(FROM_CONTAINER, {
      type: 'ui:historyEntries', id: null, direction: 'back', entries: [],
    }));
    assert.equal(validate(FROM_CONTAINER, {
      type: 'ui:historyEntries', direction: 'back', entries,
    }), null, 'no tab named: refused');
    assert.equal(validate(FROM_CONTAINER, {
      type: 'ui:historyEntries', id: 'tab-x', direction: 'back', entries,
    }), null, 'not a tab id: refused');
  });

  it('R-UNIT-28: import refuses stated values it would not store as stated', () => {
    const Y = load(...SETTINGS_FILES);
    const S = Y.settings;
    const file = (settings) => ({
      format: 'yoroxy-export', version: 1, settings,
    });
    for (const settings of [
      { features: 'yes' },
      { features: ['sessionRestore'] },
      { features: { sessionRestore: 'yes' } },
      { features: { sessionRestore: 1 } },
      { search: 'yes' },
      { search: [] },
      { search: { defaultEngineId: 'nope' } },
      { search: { defaultEngineId: 7 } },
    ]) {
      const checked = S.validateImport(file(settings));
      assert.equal(checked.ok, false, JSON.stringify(settings));
      assert.ok(checked.errors.length, JSON.stringify(settings));
    }
    // The stated switch itself imports as stated, and keys for
    // settings that no longer exist are unknown fields, dropped
    // and counted, not errors and not stored.
    for (const settings of [
      { features: { sessionRestore: true } },
      { features: { sessionRestore: false } },
      { search: { defaultEngineId: 'ddg' } },
    ]) {
      assert.equal(S.validateImport(file(settings)).ok, true,
        JSON.stringify(settings));
    }
    const legacy = S.validateImport(file({
      maxTabs: 5,
      features: { bookmarks: false, downloads: true,
        sessionRestore: false },
    }));
    assert.equal(legacy.ok, true, JSON.stringify(legacy.errors));
    assert.equal(legacy.data.settings.maxTabs, undefined);
    assert.deepEqual(plain(legacy.data.settings.features),
      { sessionRestore: false });
    assert.equal(legacy.adjustments.unknownFields, 3,
      'the maximum-tabs value and the two dead switches');
    // A default naming a credential-bearing engine is the excluded
    // disposition, not an error: the engine is left out, counted,
    // and the default falls back.
    const excludedDefault = S.validateImport(file({
      search: {
        defaultEngineId: 'custom-abcd1234',
        customEngines: [{
          id: 'custom-abcd1234', name: 'Secret',
          template: 'https://user:pw@example.com/?q=%s',
        }],
      },
    }));
    assert.equal(excludedDefault.ok, true,
      JSON.stringify(excludedDefault.errors));
    assert.equal(excludedDefault.excludedEngines, 1);
    assert.equal(excludedDefault.data.settings.search.defaultEngineId,
      'startpage');
    // Stored settings are still sanitised leniently when read:
    // the strictness above is the import boundary only.
    const cleaned = plain(Y.settingsSchema.sanitize({
      maxTabs: 5.5, features: { bookmarks: 'yes' }, search: 'yes',
    }));
    assert.equal(cleaned.maxTabs, undefined);
    assert.deepEqual(cleaned.features, { sessionRestore: true });
    assert.equal(cleaned.search.defaultEngineId, 'startpage');
  });

  it('R-UNIT-29: a deleted engine restores at its old place', () => {
    const Y = load(...SETTINGS_FILES);
    const S = Y.settings;
    const names = () => plain(S.load().search.customEngines)
      .map((e) => e.name);
    const a = S.addEngine({ name: 'Alpha', template: 'https://a.example/?q=%s' }).engine;
    const b = S.addEngine({ name: 'Beta', template: 'https://b.example/?q=%s' }).engine;
    const c = S.addEngine({ name: 'Gamma', template: 'https://c.example/?q=%s' }).engine;
    assert.deepEqual(names(), ['Alpha', 'Beta', 'Gamma']);
    assert.equal(S.deleteEngine(b.id).ok, true);
    assert.equal(S.restoreEngine(b, false, 1), 'restored');
    assert.deepEqual(names(), ['Alpha', 'Beta', 'Gamma'],
      'back at index 1, not appended');
    // The list moved on meanwhile: the old index still names the
    // place, clamped to the list as it stands.
    assert.equal(S.deleteEngine(b.id).ok, true);
    S.addEngine({ name: 'Delta', template: 'https://d.example/?q=%s' });
    assert.equal(S.restoreEngine(b, false, 1), 'restored');
    assert.deepEqual(names(), ['Alpha', 'Beta', 'Gamma', 'Delta']);
    assert.equal(S.restoreEngine(b, false, 1), 'restored',
      'already there as itself: restored, as the list restores judge');
    assert.equal(S.restoreEngine(
      { ...b, template: 'https://other.example/?q=%s' }, false, 1),
    null, 'another engine under the id is not this one restored');
    assert.deepEqual(names(), ['Alpha', 'Beta', 'Gamma', 'Delta'],
      'and the standing engine is untouched');
    assert.ok(a && c);
  });

  it('R-UNIT-30: focusAddress carries only the conditional flag', () => {
    const Y = load('common/config.js', 'common/permission-detail.js',
      'protocol/validators.js', 'protocol/ui-messages.js');
    const { validate } = Y.validators;
    const { FROM_CONTAINER } = Y.uiMessages;
    assert.equal(validate(FROM_CONTAINER, { type: 'ui:focusAddress' }),
      null, 'the flag is always sent');
    assert.ok(validate(FROM_CONTAINER, {
      type: 'ui:focusAddress', onlyIfFocusDropped: false,
    }));
    assert.ok(validate(FROM_CONTAINER, {
      type: 'ui:focusAddress', onlyIfFocusDropped: true,
    }));
    assert.equal(validate(FROM_CONTAINER, {
      type: 'ui:focusAddress', onlyIfFocusDropped: 'yes',
    }), null);
    assert.equal(validate(FROM_CONTAINER, {
      type: 'ui:focusAddress', other: true,
    }), null);
  });

  it('R-UNIT-31: persistence: a probe another frame updated is re-read, not the load-time copy', () => {
    // Two frames of one top window share the memory holder and the
    // storage. Frame A loads while writes reach storage; then the
    // quota fills and frame B's writes land in memory only, noting
    // the refusal in the shared probe. A's reads must prefer B's
    // newer memory values over the stored bases they were written
    // over, and isPersistent must report the refusal A never saw.
    const backing = new Map([
      ['yoroxy:settings', 'old'],
      ['yoroxy:bookmarks', 'old-list'],
    ]);
    let quota = false;
    const storage = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => {
        if (quota) throw new Error('quota');
        backing.set(k, String(v));
      },
      removeItem: (k) => { backing.delete(k); },
    };
    const top = {};
    const frame = () => {
      const win = {
        crypto: webcrypto, addEventListener: () => {},
        localStorage: storage, top,
      };
      const context = pageRealm(win);
      runScripts(context, ['common/config.js', 'common/settings/persistence.js']);
      return win.Yoroxy.settingsPersistence;
    };
    const a = frame();
    const b = frame();
    assert.equal(a.isPersistent(), true);
    quota = true;
    b.writeRaw('mine');
    b.writeKey('yoroxy:bookmarks', 'my-list');
    assert.equal(a.readRaw(), 'mine',
      'the other frame\'s memory value beats the stored base');
    assert.equal(a.readKey('yoroxy:bookmarks'), 'my-list',
      'the same for a list key');
    assert.equal(a.isPersistent(), false,
      'the refusal the other frame noted is reported here too');
    // Recovery noted by the other frame is re-read the same way,
    // but the list value still unflushed in memory keeps the
    // report non-persistent until that same key is written.
    quota = false;
    b.writeRaw('newer');
    assert.equal(a.readRaw(), 'newer');
    assert.equal(a.readKey('yoroxy:bookmarks'), 'my-list',
      'the unflushed list value stands over its stored base');
    assert.equal(a.isPersistent(), false,
      'a write to another key does not flush the pending list');
    b.writeKey('yoroxy:bookmarks', 'my-list');
    assert.equal(a.isPersistent(), true,
      'writing the pending key itself clears the report');
  });

  it('R-UNIT-32: session restore turning on: a manual turn-on leaves no session, an undo leaves its own', () => {
    // The shell saves the open tabs at once when session restore
    // turns on only while no saved session stands (container.js
    // settingsChanged). That tells a manual turn-on, which clears
    // any stale session first, from an undo, which writes its
    // session back before opening the gate: the undo's session
    // must not be overwritten by the tabs open now.
    const loadStore = () => load(...SETTINGS_FILES);
    const saved = [{ url: 'https://saved.example/', title: 'Saved' }];

    // Manual turn-on over a stale session: none stands afterwards.
    const Y1 = loadStore();
    assert.equal(Y1.settings.setSessionRestore(false), true);
    Y1.settingsPersistence.writeKey('yoroxy:session', JSON.stringify({
      tabs: saved, activeIndex: 0, at: 1,
    }));
    Y1.settings.setSessionRestore(true);
    assert.equal(Y1.settings.getSession(), null,
      'a manual turn-on clears the stale session, so the shell saves the open tabs');

    // Feature-off undo: the restored session stands.
    const S2 = loadStore().settings;

    S2.saveSession(saved, 0);
    const featureSnap = plain(S2.snapshotFeature('sessionRestore'));
    S2.setSessionRestore(false);
    assert.deepEqual(plain(S2.restoreFeature(featureSnap, true)),
      { restored: 1, missing: 0, persisted: true });
    assert.deepEqual(plain(S2.getSession()).tabs.map((t) => t.url),
      ['https://saved.example/'],
      'the undo session stands, so the shell does not overwrite it');

    // Import / reset undo: the restored session stands the same way.
    const S3 = loadStore().settings;

    S3.saveSession(saved, 0);
    const dataSnap = plain(S3.snapshotData());
    S3.reset();
    assert.equal(S3.load().features.sessionRestore, true,
      'reset restores the default, on');
    assert.equal(S3.getSession(), null, 'reset deletes the session');
    assert.equal(S3.restoreData(dataSnap).persisted, true);
    assert.equal(S3.load().features.sessionRestore, true);
    assert.deepEqual(plain(S3.getSession()).tabs.map((t) => t.url),
      ['https://saved.example/'],
      'the restored session stands, so the shell does not overwrite it');

    // A restore that turns the feature on with no session in it
    // leaves none standing, as a manual turn-on does.
    const S4 = loadStore().settings;

    const emptySnap = plain(S4.snapshotData());
    S4.reset();
    assert.equal(S4.restoreData(emptySnap).persisted, true);
    assert.equal(S4.load().features.sessionRestore, true);
    assert.equal(S4.getSession(), null,
      'no session restored: the shell saves the open tabs');
  });

  it('R-UNIT-34: persistence: unflushed memory stands after another key writes', () => {
    const backing = new Map([
      ['yoroxy:settings', 'old'],
      ['yoroxy:bookmarks', 'old-list'],
      ['yoroxy:closed-tabs', 'old-closed'],
    ]);
    let quota = false;
    const storage = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => {
        if (quota) throw new Error('quota');
        backing.set(k, String(v));
      },
      removeItem: (k) => {
        if (quota) throw new Error('quota');
        backing.delete(k);
      },
    };
    const Y = loadWithStorage(storage,
      'common/config.js', 'common/settings/persistence.js');
    const P = Y.settingsPersistence;
    quota = true;
    P.writeRaw('mine');
    P.writeKey('yoroxy:bookmarks', 'my-list');
    P.removeKey('yoroxy:closed-tabs'); // tombstone over 'old-closed'
    quota = false;
    P.writeKey('yoroxy:downloads', 'downloads');
    assert.equal(backing.get('yoroxy:downloads'), 'downloads',
      'the other key really reached storage');
    assert.equal(P.readRaw(), 'mine',
      'the pending settings value is not rolled back to its base');
    assert.equal(P.readKey('yoroxy:bookmarks'), 'my-list',
      'the pending list value is not rolled back either');
    assert.equal(P.readKey('yoroxy:closed-tabs'), null,
      'the tombstone still hides the value it deleted');
    assert.equal(P.isPersistent(), false,
      'unflushed values remain, so this is not persistent yet');
    P.writeRaw('mine');
    assert.equal(P.isPersistent(), false,
      'flushing the settings leaves the list and tombstone pending');
    P.writeKey('yoroxy:bookmarks', 'my-list');
    assert.equal(P.isPersistent(), false,
      'flushing the list leaves the tombstone pending');
    P.removeKey('yoroxy:closed-tabs');
    assert.equal(P.isPersistent(), true,
      'the last pending entry flushed: persistent again');

    // The theme read follows the same rule: a pending dark theme
    // is not rolled back to the stored light one by a successful
    // write under another key.
    const themeBacking = new Map([
      ['yoroxy:settings', JSON.stringify({ theme: 'light' })],
    ]);
    let themeQuota = false;
    const themeStorage = {
      getItem: (k) => (themeBacking.has(k) ? themeBacking.get(k) : null),
      setItem: (k, v) => {
        if (themeQuota) throw new Error('quota');
        themeBacking.set(k, String(v));
      },
      removeItem: (k) => { themeBacking.delete(k); },
    };
    let appliedTheme = null;
    const win = {
      crypto: webcrypto,
      addEventListener: () => {},
      localStorage: themeStorage,
      document: {
        documentElement: {
          setAttribute: (name, value) => { appliedTheme = value; },
        },
      },
    };
    win.top = win;
    const context = pageRealm(win);
    const run = (f) => runScripts(context, [f]);
    run('common/config.js');
    run('common/settings/persistence.js');
    themeQuota = true;
    win.Yoroxy.settingsPersistence.writeRaw(
      JSON.stringify({ theme: 'dark' }));
    themeQuota = false;
    win.Yoroxy.settingsPersistence.writeKey('yoroxy:bookmarks', '[]');
    run('common/theme.js');
    assert.equal(appliedTheme, 'dark',
      'the pending theme stands after another key writes');
  });

  it('R-UNIT-35: grantPermissions refuses over unreadable settings', () => {
    const stack = [
      'common/config.js',
      'common/permission-detail.js',
      'common/text.js',
      'common/settings/schema.js',
      'common/settings/persistence.js',
      'common/settings/engines.js', 'common/stored-address.js',
      'common/settings/store.js',
    ];
    for (const [stored, problem] of [
      ['{not json', 'corrupt'],
      ['x'.repeat(256 * 1024 + 1), 'oversize'],
    ]) {
      const backing = new Map([['yoroxy:settings', stored]]);
      const storage = {
        getItem: (k) => (backing.has(k) ? backing.get(k) : null),
        setItem: (k, v) => { backing.set(k, String(v)); },
        removeItem: (k) => { backing.delete(k); },
      };
      const S = loadWithStorage(storage, ...stack).settings;
      assert.equal(S.loadError(), problem);
      assert.equal(
        S.grantPermissions('https://example.com', ['camera'], null),
        null, problem + ': the grant is not stored');
      assert.equal(
        S.grantPermissions('https://example.com', ['camera'], null),
        null, problem + ': a renewal attempt refuses the same way');
      assert.equal(backing.get('yoroxy:settings'), stored,
        problem + ': the unreadable value is left exactly as it stood');
      assert.deepEqual(plain(S.getPermissions()), []);
    }
    // Once the user discards the unreadable value, granting works.
    const backing = new Map([['yoroxy:settings', '{not json']]);
    const storage = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => { backing.set(k, String(v)); },
      removeItem: (k) => { backing.delete(k); },
    };
    const S = loadWithStorage(storage, ...stack).settings;
    assert.equal(S.discardUnreadable(), true);
    assert.equal(
      S.grantPermissions('https://example.com', ['camera'], null),
      'granted');

    // Corrupt settings over readable lists: the session-restore
    // gate is unknown, not shut. Ordinary saves refuse instead
    // of overwriting the unreadable value or clearing a list as
    // stale, counts name the readable entries, export includes
    // them flagged, and reset/import undo restores the
    // unreadable value and the lists exactly.
    for (const stored of ['{corrupt', 'x'.repeat(256 * 1024 + 1)]) {
      const lists = new Map([
        ['yoroxy:settings', stored],
        ['yoroxy:bookmarks', JSON.stringify([
          { url: 'https://a.example/', title: 'A', at: 1 }])],
        ['yoroxy:closed-tabs', JSON.stringify([
          { url: 'https://b.example/', title: 'B', at: 2 }])],
        ['yoroxy:downloads', JSON.stringify([{
          id: 'dl-1', filename: 'x.txt', url: null,
          source: 'a.example', at: 3 }])],
        ['yoroxy:session', JSON.stringify({
          tabs: [{ url: 'https://c.example/', title: 'C',
            pinned: true }],
          activeIndex: 0, at: 4 })],
      ]);
      const listStorage = {
        getItem: (k) => (lists.has(k) ? lists.get(k) : null),
        setItem: (k, v) => { lists.set(k, String(v)); },
        removeItem: (k) => { lists.delete(k); },
      };
      const SL = loadWithStorage(listStorage, ...stack).settings;
      assert.ok(SL.loadError());
      for (const feature of
        ['bookmarks', 'closedTabs', 'downloads', 'sessionRestore']) {
        assert.equal(SL.featureCount(feature), 1,
          feature + ': the readable entry is counted, not zero');
      }
      assert.equal(SL.setTheme('dark'), false,
        'a theme change does not overwrite the unreadable value');
      assert.equal(SL.setTabLayout('vertical'), false);
      assert.equal(SL.setSessionRestore(true), false,
        'turning session restore on does not clear its readable list');
      assert.equal(SL.setSessionRestore(false), false);
      assert.equal(SL.addEngine(
        { name: 'E', template: 'https://e.example/?q=%s' }).ok,
        false, 'adding an engine does not save over it either');
      assert.equal(SL.setDefaultEngine('ddg'), false);
      assert.equal(SL.clearBookmarks(), false);
      assert.deepEqual(plain(SL.restorePermissions([{
        origin: 'https://example.com', feature: 'camera',
        expiresAt: Date.now() + 86400000,
      }])), { restored: 0, missing: 1, persisted: false });
      assert.equal(lists.get('yoroxy:settings'), stored,
        'the unreadable value stands exactly as it was');
      assert.equal(JSON.parse(lists.get('yoroxy:bookmarks')).length, 1,
        'and so does the readable list');

      const exported = plain(SL.exportData());
      assert.equal(exported.settingsUnreadable, true,
        'the export is flagged as holding defaults, not the value');
      assert.equal(exported.unreadableSettings, null,
        'the unreadable value itself never travels in an export');
      assert.equal(exported.bookmarks.length, 1);
      assert.equal(exported.closedTabs.length, 1);
      assert.equal(exported.downloads.length, 1);
      assert.equal(exported.session.tabs.length, 1);
      assert.deepEqual(exported.settings.features,
        { sessionRestore: true },
        'the defaults hold session restore on, so importing ' +
        'the export keeps the standing session');
      const reimported = SL.validateImport(exported);
      assert.equal(reimported.ok, true,
        JSON.stringify(reimported.errors));
      assert.equal(reimported.counts.bookmarks, 1);

      // Reset deletes, and its undo restores the unreadable
      // value and every readable list.
      const snapshot = plain(SL.snapshotData());
      assert.equal(snapshot.unreadableSettings, stored);
      SL.reset();
      assert.equal(SL.loadError(), null);
      assert.equal(lists.has('yoroxy:bookmarks'), false);
      assert.equal(SL.restoreData(snapshot).persisted, true);
      assert.equal(lists.get('yoroxy:settings'), stored,
        'undo puts the unreadable value back exactly');
      assert.ok(SL.loadError());
      for (const feature of
        ['bookmarks', 'closedTabs', 'downloads', 'sessionRestore']) {
        assert.equal(SL.featureCount(feature), 1,
          feature + ': undo restores the readable list');
      }

      // Import likewise: its undo restores the same state.
      const importSnapshot = plain(SL.snapshotData());
      const checked = SL.validateImport({
        format: 'yoroxy-export', version: 1,
        settings: { theme: 'light' },
      });
      assert.equal(checked.ok, true);
      assert.equal(SL.restoreData(checked.data).persisted, true);
      assert.equal(SL.load().theme, 'light');
      assert.equal(lists.has('yoroxy:bookmarks'), false,
        'the import replaced the standing lists');
      assert.equal(SL.restoreData(importSnapshot).persisted, true);
      assert.equal(lists.get('yoroxy:settings'), stored);
      assert.equal(SL.featureCount('bookmarks'), 1);

      // Discarding keeps the standing data live: the defaults
      // are saved, session restore on among them, and a later
      // setting change saves without losing the lists.
      assert.equal(SL.discardUnreadable(), true);
      assert.equal(SL.loadError(), null);
      assert.deepEqual(plain(SL.load().features),
        { sessionRestore: true });
      assert.equal(SL.getBookmarks().length, 1);
      assert.equal(SL.getSession().tabs.length, 1);
      assert.equal(SL.setTheme('dark'), true);
      assert.equal(SL.getBookmarks().length, 1,
        'the kept list survives the next ordinary save');
    }
  });

  it('R-UNIT-36: an unreadable list value is kept, not overwritten', () => {
    const Y = load(...SETTINGS_FILES);
    const S = Y.settings;
    const P = Y.settingsPersistence;
    const raw = {
      bookmarks: 'not json',
      closedTabs: '{"x":1}',
      sessionRestore: '{"tabs":{}}',
      downloads: '123',
    };
    const keys = {
      bookmarks: 'yoroxy:bookmarks',
      closedTabs: 'yoroxy:closed-tabs',
      sessionRestore: 'yoroxy:session',
      downloads: 'yoroxy:downloads',
    };
    for (const feature of Object.keys(raw)) {
      P.writeKey(keys[feature], raw[feature]);
      assert.equal(S.unreadableList(feature), raw[feature],
        feature + ': the whole value is unreadable, not empty');
      assert.equal(S.featureCount(feature), 0,
        feature + ': no readable entries, yet not an empty list');
    }
    assert.deepEqual(plain(S.getBookmarks()), []);
    assert.equal(S.getSession(), null);
    const exported = plain(S.exportData());
    assert.deepEqual(exported.unreadableLists,
      ['bookmarks', 'closedTabs', 'sessionRestore', 'downloads'],
      'the export names the unreadable values it left out');
    assert.deepEqual(exported.bookmarks, []);
    assert.equal(exported.session, null);

    // Automatic recording refuses, and the values stand unchanged:
    // nothing new is recorded until the user discards them.
    assert.equal(S.addBookmark('https://example.com/', 'Example', null), null);
    assert.equal(S.recordClosedTab('https://example.com/', 'Example'), false);
    assert.equal(S.recordDownload({
      filename: 'a.txt', url: 'https://example.com/a.txt',
      source: 'https://example.com',
    }), null);
    assert.equal(S.saveSession(
      [{ url: 'https://example.com/', title: 'Example' }], 0), false);
    assert.equal(S.saveSession([], -1), false,
      'even the empty-session deletion refuses');
    assert.equal(S.restoreBookmark(
      { url: 'https://example.com/', title: 'Example', at: 1 }, 0), null,
      'an unreadable list restores nothing');
    assert.match(S.listBlockedText('bookmarks'),
      /could not be read whole/,
      'the blocked wording is the store\'s, shared with the shell');
    assert.match(Y.storedAddress.bookmarkEditRefusalText(),
      /^That address cannot be saved:/);
    for (const feature of Object.keys(raw)) {
      assert.equal(P.readKey(keys[feature]), raw[feature],
        feature + ': stored value unchanged');
    }

    // Discarding is the way out, and recording resumes after it.
    assert.equal(S.discardUnreadableList('bookmarks'), true);
    assert.equal(S.unreadableList('bookmarks'), null);
    assert.equal(S.discardUnreadableList('bookmarks'), false,
      'nothing unreadable left to discard');
    assert.ok(S.addBookmark('https://example.com/', 'Example', null));

    // A list holding an entry this version would drop is not
    // readable whole: the readable entries still show, but
    // recording refuses to overwrite the value and drop the
    // rest silently, until the user discards it.
    const damagedClosed = JSON.stringify([
      { url: 'javascript:alert(1)', title: 'Bad' },
      { url: 'https://kept.example/', title: 'Kept', at: 1 },
    ]);
    P.writeKey(keys.closedTabs, damagedClosed);
    assert.equal(S.unreadableList('closedTabs'), damagedClosed);
    assert.deepEqual(plain(S.getClosedTabs()).map((t) => t.url),
      ['https://kept.example/'], 'the readable entry still shows');
    assert.equal(S.recordClosedTab('https://new.example/', 'New'), false);
    assert.equal(P.readKey(keys.closedTabs), damagedClosed,
      'recording did not overwrite the damaged value');
    // Removing or editing a readable entry refuses the same
    // way: writing the readable projection back would drop
    // the damaged remainder silently.
    assert.equal(S.removeClosedTab('https://kept.example/', 1), -1);
    assert.equal(P.readKey(keys.closedTabs), damagedClosed);
    const damagedBookmarks = JSON.stringify([
      { url: 'javascript:alert(1)', title: 'Bad', at: 2 },
      { url: 'https://kept.example/', title: 'Kept', at: 1 },
    ]);
    P.writeKey(keys.bookmarks, damagedBookmarks);
    assert.deepEqual(plain(S.getBookmarks()).map((b) => b.url),
      ['https://kept.example/']);
    assert.equal(S.removeBookmark('https://kept.example/'), false);
    assert.equal(S.updateBookmark('https://kept.example/',
      'https://moved.example/', 'Moved'), null);
    assert.equal(S.addBookmark('https://new.example/', 'New', null),
      null, 'adding refuses too');
    assert.equal(P.readKey(keys.bookmarks), damagedBookmarks,
      'the damaged remainder stands');
    assert.equal(S.discardUnreadableList('bookmarks'), true);
    const damagedDownloads = JSON.stringify([
      { filename: 'bad.bin', url: null, source: 'x', at: 2,
        futureField: true },
      { id: 'kept-id', filename: 'kept.bin', url: null,
        source: 'x', at: 1 },
    ]);
    P.writeKey(keys.downloads, damagedDownloads);
    assert.equal(S.removeDownload('kept-id'), false);
    assert.equal(P.readKey(keys.downloads), damagedDownloads);
    P.writeKey(keys.downloads, raw.downloads);
    assert.equal(S.discardUnreadableList('closedTabs'), true);
    assert.equal(S.recordClosedTab('https://new.example/', 'New'), true);
    const damagedSession = JSON.stringify({
      tabs: [
        { url: 'javascript:alert(1)', title: 'Bad' },
        { url: 'https://kept.example/', title: 'Kept' },
      ],
      activeIndex: 1,
      at: 1,
    });
    P.writeKey(keys.sessionRestore, damagedSession);
    assert.equal(S.unreadableList('sessionRestore'), damagedSession);
    assert.equal(S.getSession().tabs.length, 1);
    assert.equal(S.saveSession(
      [{ url: 'https://new.example/', title: 'New' }], 0), false,
      'the automatic session save does not overwrite it either');
    assert.equal(S.removeSessionTab('https://kept.example/'), null);
    assert.equal(P.readKey(keys.sessionRestore), damagedSession);
    assert.equal(S.discardUnreadableList('sessionRestore'), true);

    // An empty list and no value are empty, not unreadable; an
    // empty string is a value that cannot be parsed.
    assert.equal(S.discardUnreadableList('downloads'), true);
    P.writeKey(keys.downloads, '[]');
    assert.equal(S.unreadableList('downloads'), null);
    assert.ok(S.recordDownload({
      filename: 'a.txt', url: null, source: 'Yoroxy',
    }));
    P.writeKey(keys.downloads, '');
    assert.equal(S.unreadableList('downloads'), '');
    assert.equal(S.discardUnreadableList('downloads'), true);

    // A value under the shut session gate is stale, not
    // unreadable data: turning it on clears it and saving works.
    assert.equal(S.setSessionRestore(false), true);
    P.writeKey(keys.sessionRestore, 'not json');
    assert.equal(S.unreadableList('sessionRestore'), null);
    assert.equal(S.setSessionRestore(true), true);
    assert.equal(S.unreadableList('sessionRestore'), null);
    assert.equal(S.saveSession(
      [{ url: 'https://b.example/', title: 'B' }], 0), true);

    // Settings themselves unreadable: the gate's state is
    // unknown, not shut, so an unreadable list is still
    // shown, kept and named in the export instead of being
    // treated as a stale value under a shut gate.
    const backing = new Map([
      ['yoroxy:settings', '{not json'],
      ['yoroxy:bookmarks', 'also not json'],
    ]);
    const storage = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => { backing.set(k, String(v)); },
      removeItem: (k) => { backing.delete(k); },
    };
    const S2 = loadWithStorage(storage,
      'common/config.js',
      'common/permission-detail.js',
      'common/text.js',
      'common/settings/schema.js',
      'common/settings/persistence.js',
      'common/settings/engines.js', 'common/stored-address.js',
      'common/settings/store.js').settings;
    assert.equal(S2.unreadableList('bookmarks'), 'also not json');
    assert.deepEqual(plain(S2.exportData()).unreadableLists,
      ['bookmarks']);
    assert.equal(S2.addBookmark('https://example.com/', 'Example', null), null);
    assert.equal(backing.get('yoroxy:bookmarks'), 'also not json');
    assert.equal(S2.discardUnreadableList('bookmarks'), true);
  });

  it('R-UNIT-37: addBookmark refuses credentials and non-http, adds never', () => {
    const S = load(...SETTINGS_FILES).settings;
    assert.equal(
      S.addBookmark('https://user:pw@example.com/page', 'Page', null),
      null, 'adding the credential address stays refused');
    assert.deepEqual(plain(S.getBookmarks()), []);
    assert.ok(S.addBookmark('https://example.com/page', 'Page', null));
    // A non-http address names no bookmark.
    assert.equal(S.addBookmark('ftp://example.com/page', 'Page', null),
      null);
    assert.equal(S.getBookmarks().length, 1);

    // Past the stored-URL cap only because of its credentials:
    // refused, and the stripped form standing there is untouched.
    const long = 'https://example.com/' + 'a'.repeat(8170);
    assert.equal(long.length, 8190);
    assert.ok(S.addBookmark(long, 'Long', null));
    const credentialLong =
      'https://user:pw@example.com/' + 'a'.repeat(8170);
    assert.ok(credentialLong.length > 8192);
    assert.equal(S.addBookmark(credentialLong, 'Long', null), null);

    // An address under the cap as handed in whose normalised
    // form passes it (each あ becomes nine characters) is
    // refused on
    // every recording path, not stored and then unreadable.
    const expanding = 'https://example.com/' + 'あ'.repeat(1000);
    assert.ok(expanding.length < 8192);
    assert.ok(new URL(expanding).href.length > 8192);
    const before = S.getBookmarks().length;
    assert.equal(S.addBookmark(expanding, 'Wide', null), null);
    assert.equal(S.getBookmarks().length, before);
    assert.equal(S.unreadableList('bookmarks'), null);
    assert.equal(S.recordClosedTab(expanding, 'Wide'), false);
    assert.equal(S.saveSession(
      [{ url: expanding, title: 'Wide' }], 0), false);
    const download = S.recordDownload({
      filename: 'wide.bin', url: expanding, source: 'example.com',
    });
    assert.equal(download.url, null,
      'the download stands with no address, as a credential ' +
      'address does');
    const checkedWide = S.validateImport({
      format: 'yoroxy-export', version: 1,
      settings: {},
      bookmarks: [{ url: expanding, title: 'Wide', at: 1 }],
    });
    assert.equal(checkedWide.ok, false,
      'import refuses it by the stored form too');
  });

  it('R-UNIT-38: excludedPermissions counts entries not remaining separate', () => {
    const S = load(...SETTINGS_FILES).settings;
    const soon = Date.now() + 86400000;
    const later = Date.now() + 2 * 86400000;
    const checked = S.validateImport({
      format: 'yoroxy-export',
      version: 1,
      settings: {
        permissions: [
          { origin: 'https://example.com', feature: 'camera',
            expiresAt: soon },
          // A duplicate: merges into the grant above, keeping the
          // later expiry, and is not a separate entry.
          { origin: 'https://example.com', feature: 'camera',
            expiresAt: later },
          { origin: 'https://old.example.com', feature: 'camera',
            expiresAt: Date.now() - 1000 },
          { origin: 'http://example.com', feature: 'camera' },
        ],
      },
    });
    assert.equal(checked.ok, true, JSON.stringify(checked.errors));
    assert.equal(checked.counts.permissions, 1);
    assert.equal(checked.excludedPermissions, 3,
      'the merged duplicate, the expired and the http entry');
    assert.equal(checked.data.settings.permissions[0].expiresAt, later,
      'the duplicate merged into the longest-standing grant');

    // Past sanitize's scan cap the tail is excluded whole and
    // counted from the stated length, not walked: its unknown
    // fields are not counted entry by entry.
    const many = S.validateImport({
      format: 'yoroxy-export', version: 1,
      settings: {
        permissions: Array.from({ length: 1500 }, () => ({
          origin: 'http://example.com', feature: 'camera', junk: 1,
        })),
      },
    });
    assert.equal(many.ok, true, JSON.stringify(many.errors));
    assert.equal(many.excludedPermissions, 1500);
    assert.equal(many.adjustments.unknownFields, 1000,
      'only the scanned range is counted field by field');

    // Every lenient normalisation is counted by kind for the
    // confirmation, and a default naming an excluded
    // credential-bearing engine is counted as falling back
    // instead of silently moving to Startpage.
    const adjusted = S.validateImport({
      format: 'yoroxy-export', version: 1, futureFile: 1,
      settings: {
        futureTop: 1,
        features: { bookmarks: true, downloads: true,
          sessionRestore: true },
        search: {
          defaultEngineId: 'custom-abcd1234',
          customEngines: [{
            id: 'custom-abcd1234', name: ' Secret ',
            template: 'https://user:pw@example.com/?q=%s',
            futureEngine: 1,
          }],
        },
      },
      bookmarks: [
        { url: 'HTTPS://EXAMPLE.com:443/a',
          title: 'x'.repeat(300), at: -5, extra: 1 },
        { url: 'https://example.com/a', title: 'dup', at: 1 },
      ],
      downloads: [{
        filename: 'a'.repeat(300) + '.txt',
        url: 'javascript:alert(1)', source: ' x ', at: -1,
      }],
      session: {
        tabs: [{ url: 'https://s.example/', title: 'S',
          pinned: 'yes' }],
        activeIndex: 99, at: -2,
      },
    });
    assert.equal(adjusted.ok, true, JSON.stringify(adjusted.errors));
    assert.equal(adjusted.data.settings.search.defaultEngineId,
      'startpage');
    assert.deepEqual(plain(adjusted.adjustments), {
      // futureFile, futureTop, futureEngine and the bookmarks
      // and downloads switches the file states, which no
      // setting answers to any more.
      unknownFields: 6,
      trimmedEngineValues: 1,
      // tabLayout, theme and permissions are not stated and
      // take their defaults.
      defaultedSettings: 3,
      defaultEngineFallback: 1,
      normalizedAddresses: 1,
      adjustedTitles: 1,
      adjustedTimes: 3,
      duplicateEntries: 1,
      droppedDownloadAddresses: 1,
      adjustedDownloadNames: 1,
      adjustedDownloadSources: 1,
      reissuedDownloadIds: 1,
      coercedPins: 1,
      adjustedActiveIndex: 1,
    }, 'each silent normalisation is counted exactly once');

    // A file already in stored form, stating every setting,
    // adjusts nothing.
    const clean = S.validateImport({
      format: 'yoroxy-export', version: 1,
      settings: {
        tabLayout: 'horizontal', theme: 'system',
        features: { sessionRestore: false },
        search: { defaultEngineId: 'startpage', customEngines: [] },
        permissions: [],
      },
      bookmarks: [{ url: 'https://a.example/', title: 'A', at: 1 }],
    });
    assert.equal(clean.ok, true, JSON.stringify(clean.errors));
    assert.deepEqual(plain(clean.adjustments), {});

    // A permission entry with no expiry is given 90 days, an
    // empty detail is dropped to the no-detail form, and a
    // detail list is sorted and deduplicated: each is counted
    // for the confirmation, and none stands as stated.
    const grants = S.validateImport({
      format: 'yoroxy-export', version: 1,
      settings: {
        tabLayout: 'horizontal', theme: 'system',
        features: { sessionRestore: false },
        search: { defaultEngineId: 'startpage', customEngines: [] },
        permissions: [
          { origin: 'https://a.example', feature: 'camera' },
          { origin: 'https://b.example', feature: 'midi',
            detail: {}, expiresAt: soon },
          { origin: 'https://c.example',
            feature: 'xr-spatial-tracking',
            detail: { xrMode: 'immersive-vr',
              xrRequiredFeatures: ['local', 'anchors', 'local'] },
            expiresAt: soon + 0.5 },
        ],
      },
    });
    assert.equal(grants.ok, true, JSON.stringify(grants.errors));
    assert.deepEqual(plain(grants.adjustments), {
      givenExpiries: 1,
      emptyPermissionDetails: 1,
      adjustedPermissionDetails: 1,
      adjustedExpiries: 1,
    });
    const byOrigin = {};
    grants.data.settings.permissions.forEach((g) => {
      byOrigin[g.origin] = g;
    });
    assert.ok(byOrigin['https://a.example'].expiresAt >
      Date.now() + 89 * 86400000 &&
      byOrigin['https://a.example'].expiresAt <=
      Date.now() + 90 * 86400000,
      'the no-expiry entry is given 90 days, not permanence');
    assert.equal(byOrigin['https://b.example'].detail, undefined);
    assert.deepEqual(
      plain(byOrigin['https://c.example'].detail.xrRequiredFeatures),
      ['anchors', 'local']);
    assert.deepEqual(
      plain(byOrigin['https://c.example'].detail.xrOptionalFeatures),
      [], 'the omitted XR list is filled empty');

    // Duplicates of one grant collapse to the entry that
    // stands, and its adjustments are counted once, for that
    // entry's first stated form, not once per duplicate.
    const duplicated = S.validateImport({
      format: 'yoroxy-export', version: 1,
      settings: {
        tabLayout: 'horizontal', theme: 'system',
        features: { sessionRestore: false },
        search: { defaultEngineId: 'startpage', customEngines: [] },
        permissions: Array.from({ length: 5 }, () => ({
          origin: 'https://a.example', feature: 'camera',
          unknownField: true,
        })),
      },
    });
    assert.equal(duplicated.ok, true, JSON.stringify(duplicated.errors));
    assert.equal(duplicated.data.settings.permissions.length, 1);
    assert.deepEqual(plain(duplicated.adjustments), {
      givenExpiries: 1,
      unknownFields: 1,
    });

    // The expired-permission count names grants that are
    // expired and nothing else: an entry that is no grant in
    // some other respect is not counted, and a prune refused
    // over an unreadable value removes and reports nothing.
    const backing = new Map([
      ['yoroxy:settings', JSON.stringify({
        permissions: [
          { origin: 'https://a.example', feature: 'camera',
            expiresAt: Date.now() - 1000 },
          { origin: 'http://b.example', feature: 'camera',
            expiresAt: Date.now() - 1000 },
          { origin: 'https://c.example', feature: 'no-such',
            expiresAt: Date.now() - 1000 },
          { origin: 'https://d.example', feature: 'camera',
            expiresAt: Date.now() + 86400000 },
        ],
      })],
    ]);
    const storage = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => { backing.set(k, String(v)); },
      removeItem: (k) => { backing.delete(k); },
    };
    const files = SETTINGS_FILES;
    const S2 = loadWithStorage(storage, ...files).settings;
    assert.equal(S2.countExpiredPermissions(), 1,
      'only the expired grant counts');
    assert.equal(S2.pruneExpiredPermissions(), 1);
    assert.equal(S2.countExpiredPermissions(), 0);
    backing.set('yoroxy:settings', '{not json');
    const S3 = loadWithStorage(storage, ...files).settings;
    assert.equal(S3.countExpiredPermissions(), 0);
    assert.equal(S3.pruneExpiredPermissions(), 0);
    assert.equal(backing.get('yoroxy:settings'), '{not json',
      'the unreadable value stands');
  });
  it('R-UNIT-39: shell-ui drops updates outside its tab list, and a history answer opens only for the standing ask', () => {
    const sent = [];
    const renders = [];
    const tabUpdates = [];
    const menus = [];
    let menuKey = null;
    let handlers = null;
    let toolbarHandlers = null;
    const elements = {};
    const element = (id) => {
      if (!elements[id]) {
        const attrs = {};
        elements[id] = {
          id,
          hidden: id === 'site-panel',
          textContent: '',
          style: { setProperty: () => {} },
          classList: {
            add: () => {}, remove: () => {}, contains: () => false,
          },
          setAttribute: (k, v) => { attrs[k] = v; },
          getAttribute: (k) => (k in attrs ? attrs[k] : null),
          removeAttribute: (k) => { delete attrs[k]; },
          addEventListener: () => {},
          getBoundingClientRect: () => ({
            left: 0, right: 100, top: 0, bottom: 20, width: 100, height: 20,
          }),
          contains: () => false,
          querySelector: () => null,
          focus: () => {},
        };
      }
      return elements[id];
    };
    const win = {
      crypto: webcrypto,
      addEventListener: () => {},
      location: { search: '' },
      innerWidth: 1000,
      MutationObserver: class { observe() {} },
    };
    const context = pageRealm(win, {
      document: {
        baseURI: 'http://app.example/shell-ui.html',
        documentElement: element('root'),
        activeElement: null,
        body: element('body'),
        getElementById: element,
        createElement: (tag) => element('created-' + tag),
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });
    const run = (f) => runScripts(context, [f]);
    run('common/config.js');
    const Y = win.Yoroxy;
    Y.ui = {
      drawerOpen: () => false,
      permissionPromptOpen: () => false,
      contextMenuOpen: () => menuKey !== null,
      contextMenuKey: () => menuKey,
      hideContextMenu: () => { menuKey = null; },
      showContextMenu: (x, y, items, opts) => {
        menuKey = opts.key;
        menus.push(opts.key);
      },
      createPermissionDialog: () => ({ request: () => {}, cancel: () => {} }),
      createTabBar: () => ({
        render: (tabs, activeId) => renders.push(activeId),
        updateTab: (tab, activeId) => tabUpdates.push(tab.id + ':' + activeId),
        setLayout: () => {},
      }),
      toast: () => null,
      updateContextZoom: () => {},
      createBookmarkBar: () => ({
        setBookmarks: () => {}, editResult: () => false,
        closeEdit: () => false,
      }),
    };
    Y.uiChannel = {
      createUiEnd: (opts) => {
        handlers = opts.handlers;
        return { send: (m) => sent.push(plain(m)) };
      },
    };
    Y.createToolbar = (els, opts) => {
      toolbarHandlers = opts;
      return {
        focusAddress: () => {},
        renderSuggestions: () => {},
        hideSuggestions: () => {},
        draft: () => null,
        restoreDraft: () => {},
        setTabCount: () => {},
        setUrl: () => {},
        setNav: () => {},
        setLoading: () => {},
        setBookmarked: () => {},
        setZoom: () => {},
      };
    };
    Y.createFindBar = () => ({
      setActiveTab: () => {}, result: () => {},
      open: () => {}, step: () => {}, close: () => false,
    });
    Y.installShortcuts = () => {};
    Y.icons = { hydrate: () => {}, svg: () => '' };
    run('ui/shell-ui.js');

    const tab = (id, over) => ({
      id,
      url: 'https://example.com/',
      title: id,
      favicon: null,
      faviconId: null,
      loadState: 'complete',
      canGoBack: true,
      canGoForward: true,
      address: 'https://example.com/',
      bookmarked: false,
      pinned: false,
      muted: false,
      audible: false,
      audibleUnknown: false,
      zoom: 100,
      permissionWaiting: false,
      ...over,
    });
    const tabs = () => [tab('tab-1'), tab('tab-2')];
    handlers['ui:tabs']({ tabs: tabs(), activeId: 'tab-1', reopenCount: 0 });
    renders.length = 0;

    // An update for a tab the list does not hold, and one naming
    // an active tab the list does not hold, are dropped whole:
    // no redraw, and the active tab does not move (the history
    // ask below still names tab-1).
    handlers['ui:update']({ tab: tab('tab-9'), activeId: 'tab-1' });
    handlers['ui:update']({
      tab: tab('tab-2', { title: 'moved' }), activeId: 'tab-9',
    });
    assert.deepEqual(renders, []);
    assert.deepEqual(tabUpdates, []);
    // A known tab with no active tab named, and the active tab
    // itself, still update.
    handlers['ui:update']({
      tab: tab('tab-2', { title: 'moved' }), activeId: null,
    });
    assert.deepEqual(renders, [null],
      'the active tab clearing redraws the list');
    handlers['ui:active']({ tabs: tabs(), activeId: 'tab-1', reopenCount: 0 });
    handlers['ui:update']({
      tab: tab('tab-1', { title: 'renamed' }), activeId: 'tab-1',
    });
    assert.deepEqual(tabUpdates, ['tab-1:tab-1']);

    const entries = [{
      index: 0, label: 'https://example.com/', title: 'Example',
      current: true,
    }];
    const answer = (id, direction) => handlers['ui:historyEntries'](
      { id, direction, entries });
    const asks = () => sent.filter((m) => m.type === 'ui:historyMenu')
      .map((m) => m.direction);

    // The standing ask is Back on tab-1: a Forward answer does
    // not spend it, the matching Back answer opens once, and a
    // second copy of it opens nothing.
    toolbarHandlers.onHistory('back');
    assert.deepEqual(asks(), ['back']);
    answer('tab-1', 'forward');
    assert.deepEqual(menus, []);
    answer('tab-1', 'back');
    assert.deepEqual(menus, ['history-back']);
    menuKey = null; // the user closes the list
    answer('tab-1', 'back');
    assert.deepEqual(menus, ['history-back']);

    // Pressing the same direction again while the ask stands
    // cancels it: no second ask is sent, and its answer, when
    // it lands, opens nothing.
    toolbarHandlers.onHistory('back');
    toolbarHandlers.onHistory('back');
    assert.deepEqual(asks(), ['back', 'back']);
    answer('tab-1', 'back');
    assert.deepEqual(menus, ['history-back']);

    // The active tab moving on clears the standing ask, so a
    // press on the new tab asks afresh instead of cancelling
    // the old tab's ask, and the old tab's answer opens nothing.
    toolbarHandlers.onHistory('forward');
    handlers['ui:active']({ tabs: tabs(), activeId: 'tab-2', reopenCount: 0 });
    answer('tab-1', 'forward');
    assert.deepEqual(menus, ['history-back']);
    toolbarHandlers.onHistory('forward');
    assert.deepEqual(asks(), ['back', 'back', 'forward', 'forward']);
    // An answer naming another tab does not spend this ask.
    answer('tab-1', 'forward');
    assert.deepEqual(menus, ['history-back']);
    answer('tab-2', 'forward');
    assert.deepEqual(menus, ['history-back', 'history-forward']);
  });

  it('R-UNIT-40: suggestions may be asked for from New Tab only, on both ends', async () => {
    // The shell end (bridge-internal): a Settings tab asking is
    // dropped before the suggestions are computed; New Tab is
    // answered.
    const listeners = {};
    const win = {
      crypto: webcrypto,
      addEventListener: (type, fn) => { listeners[type] = fn; },
    };
    const context = pageRealm(win);
    const run = (f) => runScripts(context, [f]);
    run('common/config.js');
    run('common/permission-detail.js');
    run('protocol/validators.js');
    run('protocol/ui-messages.js');
    win.Yoroxy.url = {
      appOrigin: () => 'http://app.example',
      fromLocation: (href) => {
        const m = /\/internal\/([a-z]+)\.html$/.exec(new URL(href).pathname);
        return m ? { kind: 'internal', name: m[1] } : { kind: 'web' };
      },
    };
    run('container/bridge-internal.js');
    const replies = [];
    const source = {
      location: { href: 'http://app.example/internal/settings.html' },
      postMessage: (m) => replies.push(plain(m)),
    };
    let computed = 0;
    win.Yoroxy.createBridgeInternal({
      tabs: {
        getTabs: () => [{ closed: false, iframe: { contentWindow: source } }],
      },
      submitText: () => {},
      newTab: () => {},
      settingsChanged: () => {},
      suggestions: (text) => { computed++; return ['s:' + text]; },
    });
    const ask = (id) => listeners.message({
      origin: 'http://app.example',
      source,
      data: { type: 'yoroxy:suggestions', id, text: 'ex' },
    });
    ask('req-1');
    assert.equal(computed, 0, 'Settings may not ask');
    assert.deepEqual(replies, []);
    source.location.href = 'http://app.example/internal/newtab.html';
    ask('req-2');
    assert.equal(computed, 1, 'New Tab may ask');
    assert.deepEqual(replies, [
      { type: 'yoroxy:response', id: 'req-2', data: ['s:ex'] },
    ]);

    // The page end (shell-client): the same table, so a Settings
    // page does not even send the ask.
    const clientFor = (pathname) => {
      const posted = [];
      const pageListeners = {};
      const parent = {
        location: { href: 'http://app.example/container.html' },
        document: {
          getElementById: (id) => (id === 'ui'
            ? { tagName: 'IFRAME' } : {}),
        },
        postMessage: (m) => posted.push(plain(m)),
      };
      const page = {
        crypto: webcrypto,
        addEventListener: (type, fn) => { pageListeners[type] = fn; },
        location: {
          pathname,
          origin: 'http://app.example',
          href: 'http://app.example' + pathname,
        },
        parent,
      };
      const pageContext = pageRealm(page, {
        setTimeout,
        clearTimeout,
        document: { baseURI: 'http://app.example' + pathname },
      });
      runScripts(pageContext, ['common/config.js', 'common/shortcut-keys.js',
        'common/shell-client.js']);
      return { client: page.Yoroxy.shellClient, posted, pageListeners, parent };
    };
    const settings = clientFor('/internal/settings.html');
    assert.equal(await settings.client.suggestions('ex'), null);
    assert.deepEqual(settings.posted, [], 'Settings does not send the ask');
    const newtab = clientFor('/internal/newtab.html');
    const pending = newtab.client.suggestions('ex');
    assert.equal(newtab.posted.length, 1, 'New Tab sends the ask');
    assert.equal(newtab.posted[0].type, 'yoroxy:suggestions');
    newtab.pageListeners.message({
      origin: 'http://app.example',
      source: newtab.parent,
      data: { type: 'yoroxy:response', id: newtab.posted[0].id, data: ['s:ex'] },
    });
    assert.deepEqual(plain(await pending), ['s:ex']);
  });
  it('R-UNIT-41: ui-channel reports a held permission request dropped from the queue', () => {
    const listeners = {};
    const win = {
      crypto: webcrypto,
      addEventListener: (type, fn) => { listeners[type] = fn; },
    };
    const context = pageRealm(win);
    runScripts(context, ['common/config.js', 'common/permission-detail.js',
      'protocol/validators.js', 'protocol/ui-messages.js',
      'protocol/ui-channel.js']);
    const dropped = [];
    const frame = { postMessage: () => {} };
    const channel = win.Yoroxy.uiChannel.createContainerEnd({
      frame: { contentWindow: frame },
      handlers: { 'ui:ready': () => {} },
      onQueuedDrop: (m) => dropped.push(m.type + ':' + m.id),
    });
    const request = (id) => channel.send({
      type: 'ui:permissionRequest', id,
      origin: 'https://example.com', topOrigin: null,
      features: ['camera'], detail: null,
    });
    // Pushed out of the held queue: the request at its head is
    // the first of its tier to go once the queue is full, and
    // the drop is reported so the container can withdraw it
    // instead of leaving the page waiting.
    request('perm-1');
    for (let i = 1; i <= 100; i++) {
      channel.send({
        type: 'ui:toast', id: 'toast-' + i, message: 'hi',
        actionLabel: null, timeout: null, kind: 'info',
      });
    }
    assert.ok(dropped.includes('ui:permissionRequest:perm-1'),
      'pushed out of the held queue: reported');
    // Discarded by reset: reported the same way.
    channel.reset();
    dropped.length = 0;
    request('perm-2');
    assert.deepEqual(dropped, []);
    channel.reset();
    assert.deepEqual(dropped, ['ui:permissionRequest:perm-2']);
  });

  it('R-UNIT-42: internal pages mark failures, quote searches as typed, and colour confirms by danger', () => {
    const elements = new Map();
    const makeElement = (id = '') => {
      const classes = new Set();
      const el = {
        id,
        hidden: false,
        textContent: '',
        className: '',
        value: '',
        attrs: {},
        listeners: {},
        classList: {
          toggle(name, force) {
            if (force) classes.add(name);
            else classes.delete(name);
          },
          contains: (name) => classes.has(name),
        },
        setAttribute(name, value) { el.attrs[name] = value; },
        addEventListener(type, fn) { el.listeners[type] = fn; },
        focus() { documentFake.activeElement = el; },
        contains: () => false,
        closest: () => null,
      };
      if (id) elements.set(id, el);
      return el;
    };
    const cancel = makeElement();
    const confirm = makeElement();
    confirm.className = 'btn btn-danger-solid';
    const dialog = makeElement('confirm-dialog');
    dialog.open = false;
    dialog.returnValue = '';
    dialog.querySelector = (selector) =>
      selector.includes('cancel') ? cancel : confirm;
    dialog.showModal = () => { dialog.open = true; };
    makeElement('confirm-dialog-title');
    makeElement('confirm-text');
    const search = makeElement('list-search');
    const clear = makeElement('list-search-clear');
    const body = makeElement();
    const heading = makeElement();
    const documentFake = {
      baseURI: 'http://app.example/internal/history.html',
      activeElement: body,
      body,
      getElementById: (id) => elements.get(id) || null,
      querySelector: () => heading,
      contains: () => true,
      createElement: () => makeElement(),
    };
    const win = { crypto: webcrypto, addEventListener: () => {} };
    const context = pageRealm(win, { document: documentFake });
    runScripts(context, [...SETTINGS_FILES, 'pages/internal-common.js']);
    const P = win.Yoroxy.internalPage;

    const notice = makeElement();
    P.showStatus(notice, 'It could not be done.', true);
    assert.equal(notice.attrs.role, 'alert');
    assert.equal(notice.classList.contains('is-error'), true);
    P.showStatus(notice, 'Done.');
    assert.equal(notice.attrs.role, 'status');
    assert.equal(notice.classList.contains('is-error'), false,
      'a later success does not keep the failure marking');

    assert.equal(P.sessionRestoreOnText(),
      'Session restore is on. Open web tabs are saved as they change.');
    assert.equal(P.matchesQuery('example camera',
      ['https://example.com', 'Camera']), true,
      'every search word must match');
    assert.equal(P.matchesQuery('example microphone',
      ['https://example.com', 'Camera']), false);

    let applied = null;
    P.initListSearch('list-search', 'list-search-clear',
      (query, text) => { applied = [query, text]; });
    search.value = '  Foo   Bar ';
    search.listeners.input();
    assert.deepEqual(applied, ['foo   bar', 'Foo   Bar'],
      'matching is lower-cased, quoting keeps the input as typed');
    assert.equal(clear.hidden, false);

    P.openConfirm({
      danger: false, title: 'Restore?', text: 'Restore all?',
      confirmLabel: 'Restore all', onConfirm: () => {},
    });
    assert.equal(confirm.className, 'btn btn-primary',
      'opening tabs is not coloured as destruction');
    dialog.returnValue = 'cancel';
    dialog.open = false;
    dialog.listeners.close();
    P.openConfirm({
      danger: true, title: 'Delete?', text: 'Delete all?',
      confirmLabel: 'Delete all', onConfirm: () => {},
    });
    assert.equal(confirm.className, 'btn btn-danger-solid');
  });

  it('R-UNIT-43: proxied addresses drop every $-parameter and error addresses travel encoded', () => {
    const Y = load('common/config.js', 'common/text.js',
      'common/url-codec.js', 'common/stored-address.js', 'common/url-utils.js');
    const real = 'https://example.com/watch?v=abc';
    const proxied = '/sj/ctrl1/frame1/' + Y.urlCodec.encode(real) +
      '?%24io=https%3A%2F%2Fexample.com&%24rfs=' +
      encodeURIComponent('https://referrer.example/page?secret=1') +
      '&%24dest=video&extra=kept';
    const [pathPart, searchPart] = proxied.split('?');
    const decoded = Y.url.decodeProxyPath(pathPart, '?' + searchPart, '');
    assert.ok(decoded.startsWith(real), decoded);
    assert.ok(decoded.includes('extra=kept'), 'a form extra is kept');
    assert.ok(!decoded.includes('$'), 'no $-parameter reaches the display');
    assert.ok(!decoded.includes('referrer.example'),
      'the referrer does not reach the display');
    const errorPath = Y.url.internalPath(
      { kind: 'error', type: 'sw-failed', url: real });
    assert.ok(!errorPath.includes('example.com'),
      'the error page address carries no plain destination: ' + errorPath);
    const carried = new URLSearchParams(errorPath.split('?')[1]).get('url');
    assert.equal(Y.urlCodec.decode(carried), real,
      'the encoded destination decodes back for the retry');
  });

  it('R-UNIT-44: a download is recorded and announced only once the shell saves it', () => {
    const anchors = [];
    class FakeURL extends URL {
      static createObjectURL() { return 'blob:fake/1'; }
      static revokeObjectURL() {}
    }
    const win = { crypto: webcrypto, addEventListener: () => {} };
    const context = pageRealm(win, {
      URL: FakeURL,
      setTimeout,
      document: {
        baseURI: 'http://app.example/container.html',
        createElement: () => {
          const a = {
            href: '', download: '', clicked: false,
            click() { this.clicked = true; },
            remove() {},
          };
          anchors.push(a);
          return a;
        },
        body: { appendChild: () => {} },
        documentElement: { appendChild: () => {} },
      },
    });
    runScripts(context, BRIDGE_PROXY_FILES);
    win.document = context.document;
    const Y = win.Yoroxy;
    const recorded = [];
    Y.settings = {
      cleanDownloadFilename: Y.settings.cleanDownloadFilename,
      recordDownload: (entry) => { recorded.push(entry); return true; },
    };
    const toasts = [];
    const frameWin = {
      location: {
        href: 'http://app.example/sj/ctrl1/frame1/' +
          Y.urlCodec.encode('https://example.com/page'),
      },
    };
    const tab = {
      id: 'tab-1', closed: false, url: 'https://example.com/page',
      iframe: { contentWindow: frameWin }, noticeTimes: [],
      downloadTimes: [],
    };
    const bridge = Y.createBridgeProxy({
      tabs: {
        tabForWindow: (w) => (w === frameWin ? tab : null),
        getActive: () => tab,
        on: () => {},
      },
      toast: (t) => toasts.push(t),
      openDownloads: () => {},
    });
    const blob = { size: 2, type: 'text/plain', arrayBuffer: async () => new ArrayBuffer(2) };

    assert.equal(bridge.saveDownload({
      opener: frameWin, blob, filename: 'file.txt',
      url: 'https://example.com/file.txt', trusted: true,
    }), true);
    assert.equal(anchors.length, 1);
    assert.equal(anchors[0].download, 'file.txt');
    assert.equal(anchors[0].clicked, true, 'the shell saves the blob');
    assert.deepEqual(plain(recorded), [{
      filename: 'file.txt', url: 'https://example.com/file.txt',
      source: 'example.com',
    }]);
    assert.match(toasts.at(-1).message, /Download started: file\.txt/);

    /* A download the page started by itself is saved, recorded
     * and announced as a trusted click's is. */
    assert.equal(bridge.saveDownload({
      opener: frameWin, blob, filename: 'export.csv',
      url: null, trusted: false,
    }), true);
    assert.equal(anchors.length, 2);
    assert.equal(recorded.length, 2);
    assert.equal(recorded.at(-1).filename, 'export.csv');
    assert.match(toasts.at(-1).message, /Download started: export\.csv/);

    /* A cross-origin address is not kept for re-fetching, and a
     * filename cannot carry a path: the name saved, announced
     * and recorded is the one disposition's, leading dots gone
     * as the browser would strip them. */
    assert.equal(bridge.saveDownload({
      opener: frameWin, blob, filename: '../../evil.txt',
      url: 'https://other.example/file.txt', trusted: true,
    }), true);
    assert.equal(recorded.at(-1).url, null);
    assert.equal(recorded.at(-1).filename, '_.._evil.txt');
    assert.equal(anchors.at(-1).download, '_.._evil.txt',
      'the saved name is the recorded name');
    assert.match(toasts.at(-1).message,
      /Download started: _\.\._evil\.txt/);

    /* Not a blob, not a tab: nothing saved, nothing recorded. */
    assert.equal(bridge.saveDownload({
      opener: frameWin, blob: { size: 'x' }, filename: 'x',
      url: null, trusted: true,
    }), false);
    assert.equal(bridge.saveDownload({
      opener: {}, blob, filename: 'x', url: null, trusted: true,
    }), false);
    assert.equal(recorded.length, 3);

    /* A failed download is announced as a failure, never recorded. */
    assert.equal(bridge.notify({
      opener: frameWin, kind: 'download-failed', detail: 'file.txt',
    }), true);
    assert.match(toasts.at(-1).message, /Download failed: file\.txt/);
    assert.equal(toasts.at(-1).kind, 'warning');
    assert.equal(recorded.length, 3);

    /* Script-started downloads past the per-tab rate limit the
     * page notices share (three in the window, one already spent
     * above) are refused with a warning and save nothing; a
     * trusted click is not counted. */
    const anchorsBefore = anchors.length;
    const results = [0, 1, 2, 3].map((i) => bridge.saveDownload({
      opener: frameWin, blob, filename: 'loop' + i + '.txt',
      url: null, trusted: false,
    }));
    assert.deepEqual(results, [true, true, false, false]);
    assert.equal(anchors.length, anchorsBefore + 2);
    assert.equal(recorded.length, 5);
    assert.equal(toasts.at(-1).kind, 'warning');
    assert.match(toasts.at(-1).message, /extra downloads were blocked/);
    assert.equal(bridge.saveDownload({
      opener: frameWin, blob, filename: 'trusted.txt',
      url: null, trusted: true,
    }), true);
    assert.equal(recorded.at(-1).filename, 'trusted.txt');
  });

  it('R-UNIT-45: leaving a beforeunload page keeps its title and marks the pending load', async () => {
    const Y = load('common/config.js', 'common/text.js',
      'common/url-codec.js', 'common/stored-address.js', 'common/url-utils.js',
      'container/tab-history.js', 'container/tab-model.js',
      'container/tab-sync-poller.js', 'container/tab-navigation.js');
    const ctx = {
      nextToken: () => 1,
      navigateWeb: () => new Promise(() => {}),
      refresh: () => false,
      emit: () => {},
      recordSameDocument: () => {},
    };
    const makeTab = (patch) => Object.assign(
      Y.tabModel.createTabRecord({
        id: 'tab-1',
        iframe: { contentWindow: { location: { href: 'about:blank' } } },
      }),
      { kind: 'web', url: 'https://example.com/form', title: 'Form' },
      patch);

    const guarded = makeTab({ beforeUnload: true });
    Y.tabNavigation.navigate(guarded, 'https://example.com/next', ctx);
    assert.equal(guarded.pendingBeforeUnload, true);
    assert.equal(guarded.pendingTitle, 'Form',
      'the showing page keeps its title; the destination may never load');

    const plainTab = makeTab({ beforeUnload: false });
    Y.tabNavigation.navigate(plainTab, 'https://example.com/next', ctx);
    assert.equal(plainTab.pendingBeforeUnload, false);
    assert.equal(plainTab.pendingTitle, 'Loading…');

    const fragment = makeTab({ beforeUnload: true });
    Y.tabNavigation.navigate(fragment, 'https://example.com/form#part', ctx);
    assert.equal(fragment.pendingBeforeUnload, false,
      'a fragment step never leaves the document');
  });

  it('R-UNIT-46: Ctrl+P prints through the shortcut table and the message shapes', () => {
    const Y = load('common/config.js', 'common/permission-detail.js',
      'protocol/validators.js', 'protocol/ui-messages.js');
    const { validate } = Y.validators;
    assert.ok(validate(Y.uiMessages.FROM_UI, { type: 'ui:print' }));
    assert.ok(validate(Y.uiMessages.FROM_CONTAINER,
      { type: 'ui:shortcut', action: 'print', index: null }));

    const listeners = {};
    const win = { crypto: webcrypto, addEventListener: () => {} };
    const context = pageRealm(win, {
      document: {
        baseURI: 'http://app.example/container.html',
        addEventListener: (type, fn) => { listeners[type] = fn; },
      },
    });
    runScripts(context, ['common/shortcut-keys.js', 'ui/shortcuts.js']);
    win.Yoroxy.ui = {
      contextMenuOpen: () => false,
      permissionPromptOpen: () => false,
      drawerOpen: () => false,
    };
    let printed = 0;
    win.Yoroxy.installShortcuts({
      newTab() {}, closeActive() {}, focusAddress() {},
      closeDrawer: () => false, stopLoading() {}, activateAt() {},
      back() {}, forward() {}, reload() {}, home() {},
      bookmarkPage() {}, openHistory() {}, openBookmarks() {},
      openDownloads() {}, reopenClosed() {}, nextTab() {},
      prevTab() {}, zoomIn() {}, zoomOut() {}, zoomReset() {},
      find() {}, findNext() {}, findPrev() {},
      print: () => { printed += 1; }, closeFind: () => false,
    });
    const ev = {
      ctrlKey: true, altKey: false, metaKey: false, shiftKey: false,
      code: 'KeyP', key: 'p', repeat: false, isComposing: false,
      keyCode: 80, prevented: false,
      preventDefault() { this.prevented = true; },
    };
    listeners.keydown(ev);
    assert.equal(printed, 1);
    assert.equal(ev.prevented, true,
      'the interface document itself is not printed');
    listeners.keydown({ ...ev, shiftKey: true, prevented: false });
    assert.equal(printed, 1, 'Ctrl+Shift+P is not the print chord');
  });

  it('R-UNIT-47: only the tab top document reports a beforeunload handler', () => {
    const win = { crypto: webcrypto, addEventListener: () => {} };
    const context = pageRealm(win, { setTimeout });
    runScripts(context, BRIDGE_PROXY_FILES);
    const Y = win.Yoroxy;
    const frameWin = { location: { href: 'http://app.example/sj/c/f/x' } };
    const tab = {
      id: 'tab-1', closed: false, beforeUnload: false,
      iframe: { contentWindow: frameWin },
    };
    const bridge = Y.createBridgeProxy({
      tabs: {
        tabForWindow: (w) => (w === frameWin ? tab : null),
        getActive: () => tab,
        on: () => {},
      },
      toast: () => {},
    });
    assert.equal(bridge.noteBeforeUnload(
      { opener: frameWin, present: true }), true);
    assert.equal(tab.beforeUnload, true);
    assert.equal(bridge.noteBeforeUnload(
      { opener: {}, present: false }), false,
      'a nested frame cannot clear the top document report');
    assert.equal(tab.beforeUnload, true);
    assert.equal(bridge.noteBeforeUnload(
      { opener: frameWin, present: false }), true);
    assert.equal(tab.beforeUnload, false);
  });

  it('R-UNIT-48: a saved-page link points at the goto hand-off, never the real address', () => {
    const win = {
      crypto: webcrypto,
      addEventListener: () => {},
    };
    const fakeEl = (tag) => ({
      tag,
      children: [],
      setAttribute() {},
      addEventListener() {},
      appendChild(child) { this.children.push(child); return child; },
    });
    const context = pageRealm(win, {
      setTimeout,
      document: {
        baseURI: 'http://app.example/internal/bookmarks.html',
        createElement: fakeEl,
        getElementById: () => null,
      },
      navigator: {},
    });
    runScripts(context, [
      ...SETTINGS_FILES, 'common/url-codec.js',
      'pages/internal-common.js',
    ]);
    const page = win.Yoroxy.internalPage;
    const target = win.Yoroxy.urlCodec.gotoTarget('https://example.com/path?q=secret');
    assert.ok(target.startsWith('/container.html#goto='),
      'web address goes through the container hand-off');
    assert.ok(!target.includes('example.com'),
      'the real host is not plain in the href');
    assert.ok(!target.includes('secret'),
      'the real query is not plain in the href');
    assert.equal(win.Yoroxy.urlCodec.gotoTarget('yoroxy://settings/content'),
      '/internal/settings.html?section=content');
    assert.equal(win.Yoroxy.urlCodec.gotoTarget('about:blank'),
      '/container.html#goto=about%3Ablank',
      'a form naming no site rides in the hand-off as written');
    const row = page.savedRow(
      { url: 'https://example.com/path', title: 'Example' }, {});
    const link = row.children[0].children[0];
    assert.ok(link.href.startsWith('/container.html#goto='));
    assert.ok(!link.href.includes('example.com'));
    assert.ok(link.title.includes('https://example.com/path'),
      'the real address stays in the title');
    assert.equal(row.children[0].children[1].textContent,
      'https://example.com/path',
      'the real address stays as the row text');
  });

  it('R-UNIT-49: a beforeunload report names its document so its own load keeps it', () => {
    const win = { crypto: webcrypto, addEventListener: () => {} };
    const context = pageRealm(win, { setTimeout });
    runScripts(context, BRIDGE_PROXY_FILES);
    const doc = { name: 'parsing document' };
    const frameWin = {
      location: { href: 'http://app.example/sj/c/f/x' },
      document: doc,
    };
    const tab = {
      id: 'tab-1', closed: false, beforeUnload: false,
      beforeUnloadDoc: null,
      iframe: { contentWindow: frameWin },
    };
    const bridge = win.Yoroxy.createBridgeProxy({
      tabs: {
        tabForWindow: (w) => (w === frameWin ? tab : null),
        getActive: () => tab,
        on: () => {},
      },
      toast: () => {},
    });
    assert.equal(bridge.noteBeforeUnload(
      { opener: frameWin, present: true }), true);
    assert.equal(tab.beforeUnload, true);
    assert.equal(tab.beforeUnloadDoc, doc,
      'the load handler can tell this report is its own document');
    assert.equal(bridge.noteBeforeUnload(
      { opener: frameWin, present: false }), true);
    assert.equal(tab.beforeUnload, false);
    assert.equal(tab.beforeUnloadDoc, null);
  });

  it('R-UNIT-51: SMIL, attributionsrc, blob:/data: and the stash carry no plain real URL', () => {
    const { encode, decode } = load('common/url-codec.js').urlCodec;
    /* blob:/data: addresses encode whole, like http(s). */
    for (const url of [
      'blob:https://example.com/550e8400-e29b-41d4-a716-446655440000',
      'data:text/html,<b>secret keyword</b>',
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
    ]) {
      const encoded = encode(url);
      assert.match(encoded, /^~\.[A-Za-z0-9_-]+$/);
      assert.equal(decode(encoded), url, 'round-trip: ' + url.slice(0, 40));
      assert.ok(!encoded.includes('example') && !encoded.includes('secret'));
      const plainB64 = Buffer.from(
        encoded.slice(2).replace(/-/g, '+').replace(/_/g, '/'),
        'base64').toString('latin1');
      assert.ok(!plainB64.includes('example') &&
        !plainB64.includes('secret'), 'no readable text under base64');
    }
    /* A fragment starting data: round-trips through the encoded form. */
    assert.equal(decode(encode('data:section')), 'data:section');

    /* The vendor rewriter itself, in a bare realm. */
    const { SJ, sandbox } = loadVendor();
    /* The JS rewriter is wasm: without it an inline script's
     * rewrite fails open and its source stands plaintext, which
     * is not the form this test judges. */
    SJ.setWasm(fs.readFileSync(
      new URL('../../../public/scramjet/scramjet.wasm', import.meta.url)));
    const { context, meta } = vendorContext(SJ, encode, decode);
    for (const url of [
      'blob:https://example.com/uuid-1',
      'data:text/html,<b>hi</b>',
    ]) {
      const rewritten = SJ.rewriteUrl(url, context, meta);
      assert.ok(!rewritten.includes('example.com') &&
        !rewritten.includes('blob:') && !rewritten.includes('data:'),
        'encoded form only: ' + rewritten);
      assert.equal(SJ.unrewriteUrl(rewritten, context), url);
    }
    const html = '<html><head></head><body>' +
      '<a href="https://example.com/a">x</a>' +
      '<svg><a><animate attributeName="href" ' +
      'values="https://example.com/b;https://example.com/c" ' +
      'to="/d" dur="1s"/></a>' +
      '<image><set attributeName="xlink:href" ' +
      'to="https://example.com/i.png"/></image>' +
      '<animate attributeName="fill" ' +
      'values="red;url(https://example.com/f.svg)"/>' +
      '<a><set attributeName="href" ' +
      'values="https://example.com/set1;https://example.com/set2"/></a>' +
      '<image><animateColor attributeName="href" ' +
      'values="https://example.com/ac1;https://example.com/ac2" ' +
      'to="https://example.com/ac3"/></image>' +
      '<animate attributeName="background-image" ' +
      'values="url(https://example.com/bg1.png);' +
      'url(https://example.com/bg2.png)"/>' +
      '<animate attributeName="mask-image" ' +
      'to="url(https://example.com/mask.png)"/>' +
      '<animate attributeName="-webkit-mask-image" ' +
      'from="url(https://example.com/wmask.png)"/>' +
      '<animate attributeName="content" ' +
      'values="url(https://example.com/content.png)"/>' +
      '<animate attributeName="border-image-source" ' +
      'by="url(https://example.com/border.png)"/>' +
      '<animate attributeName="shape-outside" ' +
      'values="url(https://example.com/shape.png)"/>' +
      '<animate attributeName="list-style-image" ' +
      'values="url(https://example.com/list.png)"/>' +
      '<animate attributeName="offset-path" ' +
      'values="url(https://example.com/offset.svg)"/>' +
      '<animate attributeName="background" ' +
      'values="url(https://example.com/bgcss.png);' +
      'https://example.com/bgplain.png"/>' +
      '<animate attributeName="src" ' +
      'values="url(https://example.com/srccss.png)" ' +
      'to="https://example.com/srcplain.png"/></svg>' +
      '<img attributionsrc="https://example.com/attr ' +
      'https://example.com/attr2" src="/i.png">' +
      '<a attributionsrc="https://example.com/attr3" href="/x">a</a>' +
      '<link attributionsrc="https://example.com/attr4">' +
      '<install installurl="https://example.com/install" ' +
      'manifestid="https://example.com/manifest-id"></install>' +
      '<a href="/rel?blockedkeyword=youtube-rel">rel</a>' +
      '<script>var kwInline = "blockedkeyword-youtube-inline";</script>' +
      '<iframe src="blob:https://example.com/uuid-2"></iframe>' +
      '<iframe src="data:text/html,hello"></iframe>' +
      '</body></html>';
    const out = SJ.rewriteHtml(html, context, meta, {
      loadScripts: false, inline: true,
      source: meta.origin.href, apisource: 'test',
    });
    assert.ok(!out.includes('example.com'),
      'no plain real host anywhere in the rewritten document: ' + out);
    assert.ok(!out.includes('~b64:'), 'no plain-base64 stash');
    const stash = /scramjet-attr-href="(~x:[A-Za-z0-9_-]+)"/.exec(out);
    assert.ok(stash, 'the stash is present in XOR form');
    const stashPlain = Buffer.from(
      stash[1].slice(3).replace(/-/g, '+').replace(/_/g, '/'),
      'base64').toString('latin1');
    assert.ok(!stashPlain.includes('example'),
      'a plain base64 decode of the stash is not readable');
    /* Every stash value is in the ~x: XOR form - the relative
     * values and the inline script's source included, not only
     * the absolute URLs - and none of them plain-base64-decodes
     * to the original it keeps. */
    const stashes = [...out.matchAll(/scramjet-attr-[a-z0-9-]+="([^"]*)"/g)]
      .map((m) => m[1]);
    assert.ok(stashes.length >= 8,
      `stash attributes are present (${stashes.length}) in ${out}`);
    for (const value of stashes) {
      assert.match(value, /^~x:[A-Za-z0-9_-]+$/,
        'every stash value is in ~x: form: ' + value);
      const plain = Buffer.from(
        value.slice(3).replace(/-/g, '+').replace(/_/g, '/'),
        'base64').toString('latin1');
      for (const word of ['example', 'blockedkeyword', '/i.png', '/rel']) {
        assert.ok(!plain.includes(word),
          `a plain base64 decode of a stash must not read ${word}`);
      }
    }
    assert.match(out, /scramjet-attr-src="~x:[A-Za-z0-9_-]+"/,
      'the relative img src is stashed in ~x: form: ' + out);
    assert.match(out,
      /scramjet-attr-script-source-src="~x:[A-Za-z0-9_-]+"/,
      'the inline script source is stashed in ~x: form: ' + out);
    /* Reading the document back restores every original, SMIL and
     * attributionsrc included, and the relative value too. */
    const back = SJ.unrewriteHtml(out);
    for (const original of [
      'href="https://example.com/a"',
      'values="https://example.com/b;https://example.com/c"',
      'to="/d"',
      'to="https://example.com/i.png"',
      'values="red;url(https://example.com/f.svg)"',
      'values="https://example.com/set1;https://example.com/set2"',
      'values="https://example.com/ac1;https://example.com/ac2"',
      'to="https://example.com/ac3"',
      'values="url(https://example.com/bg1.png);' +
        'url(https://example.com/bg2.png)"',
      'to="url(https://example.com/mask.png)"',
      'from="url(https://example.com/wmask.png)"',
      'values="url(https://example.com/content.png)"',
      'by="url(https://example.com/border.png)"',
      'values="url(https://example.com/shape.png)"',
      'values="url(https://example.com/list.png)"',
      'values="url(https://example.com/offset.svg)"',
      'values="url(https://example.com/bgcss.png);' +
        'https://example.com/bgplain.png"',
      'values="url(https://example.com/srccss.png)"',
      'to="https://example.com/srcplain.png"',
      'attributionsrc="https://example.com/attr ' +
        'https://example.com/attr2"',
      'attributionsrc="https://example.com/attr3"',
      'attributionsrc="https://example.com/attr4"',
      'installurl="https://example.com/install"',
      'manifestid="https://example.com/manifest-id"',
      'src="/i.png"',
      'href="/rel?blockedkeyword=youtube-rel"',
      'var kwInline = "blockedkeyword-youtube-inline";',
      'src="blob:https://example.com/uuid-2"',
      'src="data:text/html,hello"',
    ]) {
      assert.ok(back.includes(original),
        'unrewrite restores ' + original + ' in ' + back);
    }
    /* A url() in a value animating a name that carries no
     * address is not CSS and stands as written: judging
     * every url() in values would rewrite a non-CSS
     * attribute's value out of its own grammar. */
    const nonCss = SJ.rewriteHtml(
      '<svg><animate attributeName="opacity" ' +
      'values="url(https://example.com/notcss)"/></svg>',
      context, meta, {
        loadScripts: false, inline: true,
        source: meta.origin.href, apisource: 'test',
      });
    assert.ok(nonCss.includes(
      'values="url(https://example.com/notcss)"'),
      'a non-CSS SMIL value stands as written: ' + nonCss);
    /* An about:blank child resolves relative addresses against the
     * proxied opener that created it, not against about:blank. */
    sandbox.opener = {
      location: { href: SJ.rewriteUrl(meta.origin.href, context, meta) },
    };
    const metaBlank = {
      origin: new URL('about:blank'), base: new URL('about:blank'),
      topFrameName: 'top', parentFrameName: 'parent',
    };
    const blankOut = SJ.rewriteHtml('<img src="/i.png">', context,
      metaBlank, {
        loadScripts: false, inline: true,
        source: 'about:blank', apisource: 'test',
      });
    assert.ok(!blankOut.includes('src="/i.png"'),
      'the relative src is rewritten: ' + blankOut);
    const blankSrc = /src="http:\/\/app\.example\/sj\/ctrl\/frame\/([^"?]+)/
      .exec(blankOut);
    assert.ok(blankSrc, 'proxied form: ' + blankOut);
    assert.equal(decode(blankSrc[1]), 'https://example.com/i.png');

    /* The dynamic paths and the patch-side pieces are in place.
     * The static forms - the attributionsrc table (img and a
     * above, area and script in R-UNIT-53) and the SMIL values
     * table (animate, set and animateColor above) - are judged by the rewriting
     * itself, so no identifier marker stands for them. What
     * remains pinned is what a rewriteHtml judgement cannot
     * reach: the attributionSrc property setters, the dynamic
     * attributeName path, and setAttributeNodeNS. The
     * service-worker codec decode and the text-only selection
     * copy are judged by behaviour instead - the redirect frame's
     * $rfs in NEW-T13 and the clipboard in NEW-T19. */
    const vendor = fs.readFileSync(
      new URL('../../../public/scramjet/scramjet.js', import.meta.url),
      'utf8');
    for (const marker of [
      'attributionSrc:[t.HTMLAnchorElement,t.HTMLImageElement,' +
        't.HTMLAreaElement,t.HTMLScriptElement]',
      '"attributename"===r.toLowerCase()',
      'Element.prototype.setAttributeNodeNS',
    ]) {
      assert.ok(vendor.includes(marker), 'vendor patch present: ' + marker);
    }
    assert.ok(!vendor.includes('~b64:'), 'no plain-base64 stash remains');
    /* The rewriter wasm compiles once, the $io a static import generates is
     * encoded after the wasm rewrite, one markup rewrite reads
     * the document base once, and a shared worker's rewritten
     * address is reused so constructions naming one worker
     * share it. */
    for (const marker of [
      'yoroxyWasmReady', 'yoroxyEncodeModuleIo',
      'yoroxyMetaSnapshot', '__yoroxySharedWorkerUrls',
    ]) {
      assert.ok(vendor.includes(marker), 'vendor patch present: ' + marker);
    }
    /* $io/$rfs carry no plain real address in either direction:
     * generation writes the codec form (an empty $rfs for no
     * referrer, no $io for an opaque initiator), and parsing
     * reads only the codec form - a plain non-empty value is
     * treated as absent, never as the address it names. */
    for (const marker of [
      '"null"!==d){',
      'let yoroxyIo=t.interface.codecEncode(d)',
      'searchParams.set(o.QP.referrerSource,' +
        'a&&/^https?:\\/\\//.test(a)?' +
        'e.context.interface.codecEncode(a):"")',
      'l.referrerSource.startsWith("~")?' +
        'new i.xP(t.context.interface.codecDecode(l.referrerSource))' +
        ':void 0',
      'l.initiatorOrigin&&l.initiatorOrigin.startsWith("~")?' +
        't.context.interface.codecDecode(l.initiatorOrigin):void 0',
    ]) {
      assert.ok(vendor.includes(marker),
        '$io/$rfs codec-only form present: ' + marker);
    }
    for (const plain of [
      'codecDecode(l.referrerSource):l.referrerSource',
      'codecDecode(l.initiatorOrigin):l.initiatorOrigin',
    ]) {
      assert.ok(!vendor.includes(plain),
        'no plain $io/$rfs acceptance remains: ' + plain);
    }
    const patch = fs.readFileSync(
      new URL('container/scramjet-patch.js', JS), 'utf8');
    for (const marker of [
      "'og:image:secure_url'", "'og:video:url'", "'og:audio:url'",
      "'twitter:image:src'", "'twitter:player'",
      'stashEncode(value)', 'value = stashDecode(value);',
    ]) {
      assert.ok(patch.includes(marker), 'patch present: ' + marker);
    }
    assert.ok(!patch.includes('~b64:'), 'no plain-base64 stash in the patch');
  });

  it('R-UNIT-52: a navigation that becomes a download is recorded and settles its tab', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const win = { crypto: webcrypto, addEventListener: () => {} };
    const context = pageRealm(win, { setTimeout: (...args) => globalThis.setTimeout(...args) });
    runScripts(context, BRIDGE_PROXY_FILES);
    const Y = win.Yoroxy;
    const recorded = [];
    Y.settings = {
      cleanDownloadFilename: Y.settings.cleanDownloadFilename,
      recordDownload: (entry) => { recorded.push(entry); return true; },
    };
    const toasts = [];
    const closed = [];
    const stopped = [];
    const frameWin = { location: { href: 'about:blank' } };
    /* The measured shape at note time: already a web tab standing
     * on the attachment address, history still empty. */
    const freshTab = {
      id: 'tab-fresh', closed: false, kind: 'web',
      url: 'https://example.com/file.bin',
      loadState: 'loading', pending: 'https://example.com/file.bin',
      history: { snapshot: () => ({ urls: [] }) },
      iframe: { contentWindow: frameWin }, noticeTimes: [],
      downloadNoteTimes: [], lastNavigationDownload: null,
    };
    let currentTab = freshTab;
    const bridge = Y.createBridgeProxy({
      tabs: {
        tabForWindow: (w) => (currentTab &&
          w === currentTab.iframe.contentWindow ? currentTab : null),
        getActive: () => currentTab,
        on: () => {},
        close: (id) => closed.push(id),
        stop: (tab) => stopped.push(tab.id),
      },
      toast: (toast) => toasts.push(toast),
      openDownloads: () => {},
    });
    assert.equal(bridge.noteNavigationDownload({
      opener: frameWin, url: 'https://example.com/file.bin',
      filename: 'file.bin',
    }), true);
    assert.deepEqual(plain(recorded), [{
      filename: 'file.bin', url: 'https://example.com/file.bin',
      source: 'example.com',
    }]);
    assert.match(toasts.at(-1).message, /Download started: file\.bin/);
    assert.deepEqual(closed, [], 'not closed before the browser takes it');
    t.mock.timers.tick(1000);
    assert.deepEqual(closed, ['tab-fresh'],
      'the fresh tab left blank by the download is closed');

    /* A fresh tab taken elsewhere during the wait is left alone:
     * the settle judgement is made again, not remembered. */
    const movedWin = { location: { href: 'about:blank' } };
    const movedTab = {
      id: 'tab-moved', closed: false, kind: 'web',
      url: 'https://example.com/dl2.bin', loadState: 'loading',
      pending: 'https://example.com/dl2.bin',
      history: { snapshot: () => ({ urls: [] }) },
      iframe: { contentWindow: movedWin }, noticeTimes: [],
      downloadNoteTimes: [], lastNavigationDownload: null,
    };
    currentTab = movedTab;
    assert.equal(bridge.noteNavigationDownload({
      opener: movedWin, url: 'https://example.com/dl2.bin',
      filename: 'dl2.bin',
    }), true);
    movedTab.url = 'https://example.com/other';
    movedTab.pending = null;
    t.mock.timers.tick(1000);
    assert.deepEqual(closed, ['tab-fresh'],
      'the moved tab is not closed');
    assert.deepEqual(stopped, [], 'the moved tab is not stopped');

    /* An existing tab keeps its page; only its loading ends. */
    const pageWin = {
      location: {
        href: 'http://app.example/sj/ctrl1/frame1/' +
          Y.urlCodec.encode('https://example.com/page'),
      },
    };
    const pageTab = {
      id: 'tab-page', closed: false, kind: 'web',
      url: 'https://example.com/page', loadState: 'loading', pending: null,
      history: { snapshot: () => ({ urls: ['https://example.com/page'] }) },
      iframe: { contentWindow: pageWin }, noticeTimes: [],
      downloadNoteTimes: [], lastNavigationDownload: null,
    };
    currentTab = pageTab;
    const frameWin2 = pageWin;
    assert.equal(bridge.noteNavigationDownload({
      opener: frameWin2, url: 'https://cdn.example/report.pdf',
      filename: '',
    }), true);
    assert.equal(recorded.at(-1).filename, 'report.pdf',
      'the filename falls back to the address');
    t.mock.timers.tick(1000);
    assert.deepEqual(stopped, ['tab-page']);
    assert.deepEqual(closed, ['tab-fresh'], 'the page tab is not closed');

    /* A 204 / 205 navigation settles the loading tab and
     * records and announces nothing; a subframe's settles
     * nothing, and a tab taken elsewhere in the wait (its
     * generation moved) is left alone. */
    pageTab.loadState = 'loading';
    assert.equal(bridge.noteNavigationNoContent({
      opener: frameWin2, url: 'https://example.com/no-content',
    }), true);
    t.mock.timers.tick(1000);
    assert.deepEqual(stopped, ['tab-page', 'tab-page'],
      'the no-content navigation ends the loading');
    assert.equal(recorded.length, 3,
      'a no-content navigation records no download');
    pageTab.loadState = 'loading';
    assert.equal(bridge.noteNavigationNoContent({
      opener: frameWin2, url: 'https://example.com/no-content',
      subframe: true,
    }), true);
    t.mock.timers.tick(1000);
    assert.deepEqual(stopped, ['tab-page', 'tab-page'],
      'a subframe no-content response settles no tab');
    assert.equal(bridge.noteNavigationNoContent({
      opener: frameWin2, url: 'data:text/plain,x',
    }), false);

    /* Not a tab, not an http(s) address: nothing recorded. */
    assert.equal(bridge.noteNavigationDownload({
      opener: {}, url: 'https://example.com/x', filename: 'x',
    }), false);
    assert.equal(bridge.noteNavigationDownload({
      opener: frameWin2, url: 'data:text/plain,x', filename: 'x',
    }), false);
    assert.equal(recorded.length, 3);

    /* The plugin's fetch hook names the download for the shell. */
    const taps = [];
    win.$scramjetController = {
      ManagedPlugin: class {
        constructor(name) { this.name = name; }
        tap(hook, fn) { taps.push([hook, fn]); }
      },
    };
    vm.runInContext(fs.readFileSync(
      new URL('container/scramjet-patch.js', JS), 'utf8'),
      context, { filename: fileURLToPath(new URL('container/scramjet-patch.js', JS)) });
    const noted = [];
    const noContent = [];
    const plugin = Y.createScramjetPatchPlugin(() => ({
      noteNavigationDownload: (req) => noted.push(req),
      noteNavigationNoContent: (req) => noContent.push(req),
    }));
    const frame = {
      hooks: { init: { post: 'init-post' }, fetch: { response: 'fetch' } },
      element: { contentWindow: frameWin },
      prefix: '/sj/ctrl1/frame1/',
    };
    plugin.install(frame);
    const fetchTap = taps.find(([hook]) => hook === 'fetch')[1];
    const respond = (parsed, disposition, status = 200, type = null) =>
      fetchTap(
        { parsed },
        { response: {
          status,
          headers: {
            get: (name) => name === 'content-type' ? type : disposition,
          },
        } });
    respond(
      { destination: 'iframe', isIframe: false,
        url: new URL('https://example.com/file.bin') },
      'attachment; filename*=UTF-8\'\'report%20final.pdf');
    assert.equal(noted.length, 1);
    assert.equal(noted[0].filename, 'report final.pdf');
    assert.equal(noted[0].url, 'https://example.com/file.bin');
    assert.equal(noted[0].opener, frameWin);
    respond(
      { destination: 'iframe', isIframe: true,
        url: new URL('https://example.com/file.bin') },
      'attachment; filename="x.bin"');
    assert.equal(noted.length, 2,
      'a subframe attachment download is noted');
    assert.equal(noted[1].subframe, true,
      'and marked as settling no tab');
    respond(
      { destination: 'iframe', isIframe: false,
        url: new URL('https://example.com/page') },
      'inline', 200, 'text/html');
    respond(
      { destination: 'image', isIframe: false,
        url: new URL('https://example.com/i.png') },
      'attachment; filename="i.png"');
    respond(
      { destination: 'document', isIframe: false,
        url: new URL('https://example.com/doc.pdf') },
      'inline; filename="doc.pdf"', 200, 'application/pdf');
    respond(
      { destination: 'document', isIframe: false,
        url: new URL('https://example.com/data.json') },
      null, 200, 'application/json');
    assert.equal(noted.length, 2,
      'inline pages, non-navigation responses and rendered types ' +
      'are not noted');
    /* A type the browser cannot show downloads with no
     * attachment disposition, an inline file name on one
     * included; an undecodable filename* does not hide the
     * filename beside it. */
    respond(
      { destination: 'iframe', isIframe: false,
        url: new URL('https://example.com/blob.bin') },
      null, 200, 'application/octet-stream');
    respond(
      { destination: 'iframe', isIframe: false,
        url: new URL('https://example.com/thing') },
      'inline; filename="thing.xyz"', 200, 'application/x-thing');
    respond(
      { destination: 'iframe', isIframe: false,
        url: new URL('https://example.com/both.bin') },
      "attachment; filename*=UTF-8''%E0%A4%A; filename=plain.bin",
      200, 'application/octet-stream');
    assert.equal(noted.length, 5);
    assert.equal(noted[2].filename, '',
      'no disposition name: the shell names it from the address');
    assert.equal(noted[3].filename, 'thing.xyz');
    assert.equal(noted[4].filename, 'plain.bin',
      'an undecodable filename* falls through to filename');
    /* A plain filename carrying raw Shift_JIS bytes, and a
     * filename* naming Shift_JIS, both read as the Japanese name
     * the vendor layer saves the file under. */
    const sjisRaw = Buffer.from(
      [0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea]).toString('latin1');
    respond(
      { destination: 'document', isIframe: false,
        url: new URL('https://example.com/sjis') },
      `attachment; filename="${sjisRaw}.txt"`);
    respond(
      { destination: 'document', isIframe: false,
        url: new URL('https://example.com/star') },
      "attachment; filename*=Shift_JIS''%93%FA%96%7B%8C%EA.txt");
    assert.equal(noted.length, 7);
    assert.equal(noted[5].filename, '日本語.txt',
      'raw Shift_JIS filename bytes read back');
    assert.equal(noted[6].filename, '日本語.txt',
      'filename* decoded as the charset it names');
    /* A 204 / 205 navigation answer is noted as no-content,
     * never as a download; a subresource 204 is neither. */
    respond(
      { destination: 'document', isIframe: false,
        url: new URL('https://example.com/no-content') },
      null, 204, 'text/html');
    respond(
      { destination: 'iframe', isIframe: true,
        url: new URL('https://example.com/reset') },
      null, 205, 'text/html');
    respond(
      { destination: 'image', isIframe: false,
        url: new URL('https://example.com/i.png') },
      null, 204, 'image/png');
    assert.equal(noContent.length, 2,
      '204 and 205 navigations are noted: ' +
        JSON.stringify(noContent));
    assert.equal(noContent[1].subframe, true);
    assert.equal(noted.length, 7,
      'a no-content answer is not noted as a download');
  });

  it('R-UNIT-53: presentation, SVG/MathML href, legacy and speculation load targets carry no plain real URL', () => {
    const { encode, decode } = load('common/url-codec.js').urlCodec;
    const { SJ } = loadVendor();
    const { context, meta } = vendorContext(SJ, encode, decode);
    const html = '<svg><rect fill="url(https://example.com/f.svg#p)" ' +
      'stroke="red" clip-path="url(#c)" ' +
      'filter="url(https://example.com/flt.svg)" ' +
      'mask="url(https://example.com/m.svg)" ' +
      'marker-start="url(https://example.com/mk.svg)" ' +
      'marker-mid="url(https://example.com/mkm.svg)" ' +
      'marker-end="url(https://example.com/mke.svg)" ' +
      'cursor="url(https://example.com/c.cur), pointer"/>' +
      '<script href="https://example.com/s.js"></script>' +
      '<cursor xlink:href="https://example.com/c.cur"/>' +
      '<color-profile xlink:href="https://example.com/p.icc" ' +
      'src="https://example.com/p2.icc"/>' +
      '<isindex action="https://example.com/search">' +
      '<math><mglyph src="https://example.com/g.png"/></math>' +
      '<font-face><font-face-src>' +
      '<font-face-uri xlink:href="https://example.com/f.woff"/>' +
      '</font-face-src></font-face>' +
      '<text><altGlyph xlink:href="https://example.com/g">x</altGlyph>' +
      '<tref xlink:href="https://example.com/t"/></text>' +
      '<use xlink:href="https://example.com/u"/>' +
      '<text><textPath xlink:href="https://example.com/tp">x</textPath></text>' +
      '<animateMotion><mpath xlink:href="https://example.com/mp"/></animateMotion>' +
      '<filter><feImage xlink:href="https://example.com/fe"/></filter></svg>' +
      '<math><mi href="https://example.com/m">x</mi>' +
      '<annotation href="https://example.com/an">a</annotation>' +
      '<mrow href="/rel"><mn>1</mn></mrow>' +
      '<malignmark href="https://example.com/am"/>' +
      '<unknownfoo href="https://example.com/un">u</unknownfoo>' +
      '</math>' +
      '<table><caption background="https://example.com/cap.png">c' +
      '</caption><colgroup background="https://example.com/cg.png">' +
      '<col background="https://example.com/col.png"></colgroup>' +
      '</table>' +
      '<svg><image src="https://example.com/img.png"/>' +
      '<rect color-profile="url(https://example.com/cp.icc)" ' +
      'enable-background="new url(https://example.com/eb.svg)"/>' +
      '</svg>' +
      '<area attributionsrc="https://example.com/a">' +
      '<script attributionsrc="https://example.com/b"></script>' +
      '<object codebase="https://example.com/base/" ' +
      'archive="https://example.com/a.jar https://example.com/b.jar">' +
      '</object><embed pluginspage="https://example.com/plug">' +
      '<img dynsrc="https://example.com/v.avi" ' +
      'lowsrc="https://example.com/low.png">' +
      '<svg><a><animate attributeName="ping" ' +
      'values="https://example.com/p1 https://example.com/p2;' +
      'https://example.com/p3"/></a>' +
      '<animate attributeName="attributionsrc" ' +
      'values="https://example.com/at"/>' +
      '<animate attributeName="usemap" ' +
      'values="#m;https://example.com/map"/>' +
      '<animate attributeName="archive" ' +
      'values="https://example.com/a.jar https://example.com/b.jar"/>' +
      '<animate attributeName="codebase" ' +
      'to="https://example.com/base2/"/></svg>';
    const out = SJ.rewriteHtml(html, context, meta, {
      loadScripts: false, inline: true,
      source: meta.origin.href, apisource: 'test',
    });
    assert.ok(!out.includes('example.com'),
      'no plain real host anywhere in the rewritten document: ' + out);
    assert.ok(out.includes('clip-path="url(#c)"'),
      'a fragment-only presentation reference stays local: ' + out);
    assert.ok(out.includes('stroke="red"'),
      'a plain paint value stands: ' + out);
    const back = SJ.unrewriteHtml(out);
    for (const original of [
      'fill="url(https://example.com/f.svg#p)"',
      'href="https://example.com/s.js"',
      'xlink:href="https://example.com/c.cur"',
      'xlink:href="https://example.com/p.icc"',
      'src="https://example.com/p2.icc"',
      'action="https://example.com/search"',
      'src="https://example.com/g.png"',
      'xlink:href="https://example.com/f.woff"',
      'xlink:href="https://example.com/g"',
      'xlink:href="https://example.com/t"',
      'xlink:href="https://example.com/u"',
      'xlink:href="https://example.com/tp"',
      'xlink:href="https://example.com/mp"',
      'xlink:href="https://example.com/fe"',
      'href="https://example.com/m"',
      'href="https://example.com/an"',
      'href="/rel"',
      'href="https://example.com/am"',
      'href="https://example.com/un"',
      'background="https://example.com/cap.png"',
      'background="https://example.com/cg.png"',
      'background="https://example.com/col.png"',
      'src="https://example.com/img.png"',
      'color-profile="url(https://example.com/cp.icc)"',
      'enable-background="new url(https://example.com/eb.svg)"',
      'attributionsrc="https://example.com/a"',
      'attributionsrc="https://example.com/b"',
      'codebase="https://example.com/base/"',
      'archive="https://example.com/a.jar https://example.com/b.jar"',
      'pluginspage="https://example.com/plug"',
      'dynsrc="https://example.com/v.avi"',
      'lowsrc="https://example.com/low.png"',
      'values="https://example.com/p1 https://example.com/p2;' +
        'https://example.com/p3"',
      'values="https://example.com/at"',
      'values="#m;https://example.com/map"',
      'to="https://example.com/base2/"',
    ]) {
      assert.ok(back.includes(original),
        'unrewrite restores ' + original + ' in ' + back);
    }
    /* A base inside a template or in a foreign namespace
     * does not move the base following addresses resolve
     * against, as a browser reads it; a document base does. */
    const imgOf = (markup) => SJ.unrewriteUrl(
      SJ.rewriteHtml(
        markup + '<img src="pic.png">', context,
        { ...meta, base: new URL(meta.base.href) }, {
          loadScripts: false, inline: true,
          source: meta.origin.href, apisource: 'test',
        }).match(/<img src="([^"]*)"/)[1], context);
    const plainImg = imgOf('');
    assert.equal(plainImg, 'https://example.com/dir/pic.png');
    for (const [label, markup] of [
      ['template',
        '<template><base href="https://evil.example/"></template>'],
      ['svg', '<svg><base href="https://evil.example/"></svg>'],
      ['math', '<math><base href="https://evil.example/"></math>'],
    ]) {
      assert.equal(imgOf(markup), plainImg,
        label + ' base does not move the document base');
    }
    assert.equal(
      imgOf('<base href="https://evil.example/">'),
      'https://evil.example/pic.png',
      'a document base does move it');
    /* Speculation rules: the urls the browser would prerender or
     * prefetch are rewritten like an import map's; a where pattern
     * is matching text against the page's own addresses and stays
     * readable, as SECURITY.md states. */
    const spec = SJ.rewriteHtml(
      '<script type="speculationrules">{"prerender":[{"urls":' +
      '["https://example.com/next","/rel"],"where":' +
      '{"href_matches":"https://example.com/*"}}],"prefetch":' +
      '[{"urls":["https://example.com/pre"]}]}</script>',
      context, meta, {
        loadScripts: false, inline: true,
        source: meta.origin.href, apisource: 'test',
      });
    assert.ok(!spec.includes('"https://example.com/next"') &&
      !spec.includes('"https://example.com/pre"') &&
      !spec.includes('"/rel"'),
      'speculation urls are in proxied form: ' + spec);
    assert.ok(spec.includes('"href_matches":"https://example.com/*"'),
      'the where pattern stays readable matching text: ' + spec);
    /* The dynamic paths are in place: NamedNodeMap writes route
     * through the element's setAttributeNode path, DOMParser
     * rewrites the XML types, the Sanitizer API entry points
     * rewrite like setHTMLUnsafe, and the patch scrubs every meta
     * media key under property, name and itemprop alike. The
     * static tables are judged by the rewriting above and in
     * R-UNIT-51/55 (attributionsrc, archive, codebase,
     * pluginspage, dynsrc, the presentation attributes, the
     * ping/attributionsrc/archive SMIL names, the SVG/MathML
     * href elements named here, speculation rules), so no marker
     * stands for them; what remains is the dynamic paths, the
     * property setters, and the SMIL name list whose
     * pluginspage/dynsrc/lowsrc entries no rewriteHtml judgement
     * exercises in SMIL form. */
    const vendor = fs.readFileSync(
      new URL('../../../public/scramjet/scramjet.js', import.meta.url),
      'utf8');
    for (const marker of [
      '"setNamedItem"===n?a=>el.setAttributeNode(a)',
      '"setNamedItemNS"===n?a=>el.setAttributeNodeNS(a)',
      '"removeNamedItem"===n?name=>',
      '"removeNamedItemNS"===n?(ns,local)=>',
      '"image/svg+xml"===i',
      '"application/xhtml+xml"===i',
      '"text/xml"===i',
      '"application/xml"===i',
      'yoroxyScrubParsedXml(yoroxyDoc)',
      '"XMLHttpRequest.prototype.responseXML"',
      'e.Proxy("Element.prototype.setHTML"',
      'e.Proxy("ShadowRoot.prototype.setHTML"',
      'e.Proxy("Document.parseHTML"',
      'e.Proxy("Document.parseHTMLUnsafe"',
      'yoroxyRestoreStash(',
      '"usemap","codebase","pluginspage","dynsrc","lowsrc"',
      'attributionSrc:[t.HTMLAnchorElement,t.HTMLImageElement,' +
        't.HTMLAreaElement,t.HTMLScriptElement]',
      'codeBase:[t.HTMLObjectElement]',
    ]) {
      assert.ok(vendor.includes(marker), 'vendor patch present: ' + marker);
    }
    const patch = fs.readFileSync(
      new URL('container/scramjet-patch.js', JS), 'utf8');
    for (const marker of [
      "'og:video:secure_url'", "'og:audio:secure_url'",
      "'twitter:player:stream'", "'msapplication-tileimage'",
      "'thumbnail'", "['property', 'name', 'itemprop']",
      "['content', 'property', 'name', 'itemprop']",
    ]) {
      assert.ok(patch.includes(marker), 'patch present: ' + marker);
    }
  });

  it('R-UNIT-54: image-set strings, the CSS entry points beside the vendor hooks, and the favicon fetch carry no plain real URL', async () => {
    const { encode, decode } = load('common/url-codec.js').urlCodec;
    const { SJ } = loadVendor();
    const { context, meta } = vendorContext(SJ, encode, decode);
    /* The image-set string form, both spellings: the string options
     * are rewritten, a type("...") string and a url("...") option
     * are not rewritten a second time, and a string that merely
     * mentions image-set is text and stands. */
    for (const css of [
      '.a{background:image-set("https://example.com/a.png" 1x, ' +
        "'https://example.com/b.png' 2x)}",
      '.a{background:-webkit-image-set("https://example.com/a.png" 1x)}',
      '.a{background:image-set(url("https://example.com/a.png") 1x ' +
        'type("image/png"), "rel.png" 2x)}',
      '.a{background:image-set(linear-gradient(red,blue) 1x, ' +
        '"https://example.com/a.png" 2x)}',
    ]) {
      const out = SJ.rewriteCss(css, context, meta);
      assert.ok(!out.includes('example.com') && !out.includes('rel.png'),
        'no plain real address in ' + out);
      assert.equal(SJ.rewriteCss(out, context, meta), out,
        'rewriting a rewritten sheet changes nothing: ' + out);
    }
    const typed = SJ.rewriteCss(
      '.a{background:image-set(url("https://example.com/a.png") 1x ' +
      'type("image/png"))}', context, meta);
    assert.ok(typed.includes('type("image/png")'),
      'the type string stands: ' + typed);
    assert.equal(
      SJ.unrewriteCss(SJ.rewriteCss(
        '.a{background:image-set("https://example.com/a.png" 1x)}',
        context, meta), context),
      '.a{background:image-set("https://example.com/a.png" 1x)}',
      'unrewrite reads the image-set string back');
    const mention = '.a{content:"image-set(\\"https://example.com/x.png\\" 1x)"}';
    assert.equal(SJ.rewriteCss(mention, context, meta), mention,
      'a string mentioning image-set is text and stands');
    /* The string-variable forms: a var() fallback string in an
     * image-set option and a lone absolute-URL string standing
     * as a custom property value (an @property initial-value
     * included) are rewritten and read back; a content string,
     * a relative or multi-token definition, and a fallback
     * outside an image-set option are text and stand. */
    for (const css of [
      '.a{background:image-set(var(--x,"https://example.com/a.png") 1x)}',
      '.a{background:image-set(var(--x,var(--y,' +
        '"https://example.com/a.png")) 1x)}',
      ':root{--x:"https://example.com/a.png"}' +
        '.a{background:image-set(var(--x) 1x)}',
      "@property --x{syntax:'<string>';inherits:false;" +
        'initial-value:"https://example.com/a.png"}',
    ]) {
      const out = SJ.rewriteCss(css, context, meta);
      assert.ok(!out.includes('example.com'),
        'no plain real address in ' + out);
      assert.equal(SJ.rewriteCss(out, context, meta), out,
        'rewriting a rewritten sheet changes nothing: ' + out);
      assert.equal(SJ.unrewriteCss(out, context), css,
        'unrewrite reads the string variable back: ' + out);
    }
    for (const css of [
      '.a{content:"https://example.com/a.png"}',
      ':root{--x:"rel.png"}',
      ':root{--x:"https://example.com/a.png" 1x}',
      ':root{--x:var(--y,"https://example.com/a.png")}',
      '.a{background:linear-gradient(var(--c,' +
        '"https://example.com/a.png"))}',
    ]) {
      assert.equal(SJ.rewriteCss(css, context, meta), css,
        'text stands: ' + css);
    }
    /* An address already in proxied form, path or absolute, stands
     * under the vendor rewriter, so a value the patch rewrote first
     * is not encoded a second time when it crosses a vendor hook. */
    const proxiedPath = '/sj/ctrl/frame/' +
      encode('https://example.com/a.png');
    for (const css of [
      '.a{background:url("' + proxiedPath + '")}',
      '.a{background:image-set("' + proxiedPath + '" 1x)}',
      '.a{background:url("http://app.example' + proxiedPath + '")}',
      '@import "' + proxiedPath + '";',
    ]) {
      assert.equal(SJ.rewriteCss(css, context, meta), css,
        'already proxied stands: ' + css);
    }
    /* CSS function and at-rule names are case-insensitive, so the
     * uppercase spellings rewrite like the lowercase ones: an
     * @IMPORT string is not left pointing at the real address,
     * and an @import URL(...) is not encoded a second time by
     * the @import pass after the url() pass rewrote it. */
    for (const css of [
      '.a{background:URL("https://example.com/a.png")}',
      '@IMPORT "https://example.com/a.css";',
      '@import URL("https://example.com/a.css");',
      '@IMPORT URL("https://example.com/a.css");',
    ]) {
      const out = SJ.rewriteCss(css, context, meta);
      assert.ok(!out.includes('example.com'),
        'no plain real address in ' + out);
      assert.equal(SJ.rewriteCss(out, context, meta), out,
        'rewriting a rewritten sheet changes nothing: ' + out);
    }

    /* The favicon fetch is the shell's own, at the proxied form:
     * the page's fetch is never handed the real address, which is
     * what a non-HTML document (no inject to hook it) and a page
     * that replaced window.fetch both exposed. */
    const shellCalls = [];
    let pageFetchCalls = 0;
    class FakeFileReader {
      readAsDataURL(blob) {
        blob.arrayBuffer().then((buf) => {
          this.result = 'data:image/png;base64,' +
            Buffer.from(buf).toString('base64');
          this.onload();
        });
      }
    }
    const win = {
      crypto: webcrypto,
      addEventListener: () => {},
      AbortController,
      fetch: (url) => {
        shellCalls.push(url);
        return Promise.resolve(new Response(
          new Blob(['icon'], { type: 'image/png' }),
          { headers: { 'content-type': 'image/png' } }));
      },
    };
    const favCtx = pageRealm(win, {
      TextEncoder,
      setTimeout,
      clearTimeout,
      Blob,
      FileReader: FakeFileReader,
    });
    runScripts(favCtx, ['common/config.js', 'common/url-codec.js',
      'common/stored-address.js', 'common/url-utils.js', 'container/tab-favicon.js']);
    const Y = win.Yoroxy;
    const tab = {
      kind: 'web', url: 'https://example.com/page', pending: null,
      iframe: {
        contentWindow: {
          document: { querySelectorAll: () => [] },
          location: {
            href: 'http://app.example' + Y.url.proxyPath(
              '/sj/ctrl/frame/', 'https://example.com/page'),
          },
          fetch: () => {
            pageFetchCalls++;
            return Promise.reject(new Error('page fetch'));
          },
        },
      },
    };
    Y.tabFavicon.updateFaviconWithRetry(tab, () => {},
      () => '/sj/ctrl/frame/');
    for (let i = 0; i < 100 && !tab.favicon; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    Y.tabFavicon.cancelFavicon(tab);
    assert.equal(pageFetchCalls, 0, 'the page fetch is never called');
    assert.equal(shellCalls.length, 1, 'one shell fetch');
    assert.ok(shellCalls[0].startsWith('/sj/ctrl/frame/~'),
      'the shell fetches the proxied form: ' + shellCalls[0]);
    assert.ok(!shellCalls[0].includes('example.com'),
      'no plain real host in the fetched address');
    assert.ok(tab.favicon && tab.favicon.startsWith('data:image/png'),
      'the icon lands: ' + tab.favicon);
    /* Without a frame prefix there is no proxied form, and the
     * real address is not fetched directly as a fallback. */
    const tab2 = { ...tab, favicon: undefined, faviconSource: undefined,
      faviconCandidateKey: undefined, faviconFailed: undefined,
      faviconAttemptSource: undefined, faviconAttempts: undefined };
    Y.tabFavicon.updateFaviconWithRetry(tab2, () => {}, () => null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    Y.tabFavicon.cancelFavicon(tab2);
    assert.equal(shellCalls.length, 1, 'no fetch without a prefix');
    assert.equal(pageFetchCalls, 0, 'and no page fetch either');

    /* The patch-side entry points are in place. Their behaviour is
     * judged by the requests they issue in the browser specs; the
     * markers here pin the hooks a behaviour test cannot reach
     * without a page for each. */
    const patch = fs.readFileSync(
      new URL('container/scramjet-patch.js', JS), 'utf8');
    for (const marker of [
      "wrapCssMethod(o.Element && o.Element.prototype, 'animate'",
      "wrapCssConstructor('KeyframeEffect'",
      "'setKeyframes'",
      "'addRule'",
      "o.CSSGroupingRule && o.CSSGroupingRule.prototype",
      "'appendRule'",
      'CSS_URL_PROPERTIES',
      "src: 'src'",
      "['HTMLElement', 'SVGElement', 'MathMLElement']",
      'styleProxy(callFn(nativeGet, this))',
      "o.StylePropertyMap && o.StylePropertyMap.prototype",
      "'parseAll'",
      "wrapCssConstructor('CSSUnparsedValue'",
      "'registerProperty'",
      'nativeCssSetProperty',
    ]) {
      assert.ok(patch.includes(marker), 'patch present: ' + marker);
    }
    /* The vendor image-set and already-proxied CSS patches are
     * judged by the rewriteCss calls above, so no identifier
     * marker stands for either. */
    const favicon = fs.readFileSync(
      new URL('container/tab-favicon.js', JS), 'utf8');
    assert.ok(!favicon.includes('win.fetch'),
      'the favicon fetch never goes through the page');
    assert.ok(favicon.includes('global.fetch(proxied'),
      'the shell fetches the proxied form');
    assert.ok(favicon.includes('Y.url.proxyPath(prefix, iconUrl)'),
      'the fetched address is the codec form under the frame prefix');
    const manager = fs.readFileSync(
      new URL('container/tab-manager.js', JS), 'utf8');
    assert.ok(manager.includes('opts.scramjet.ensureFrame(tab)'),
      'the prefix comes from container-scramjet');
  });

  it('R-UNIT-55: table-section background, ping, legacy load attributes and direct-connection APIs carry no plain real URL', () => {
    const { encode, decode } = load('common/url-codec.js').urlCodec;
    const { SJ } = loadVendor();
    const { context, meta } = vendorContext(SJ, encode, decode);
    const E = 'https://example.com';
    /* The table sections and row fetch a background like the
     * table and cells do; a ping is taken off the link outright
     * (only its encoded stash stands, so the browser has no
     * address to POST to); the legacy load attributes that
     * Chromium does not fetch still hold no plain address; and
     * a srcdoc document is rewritten with the same table, its
     * row background and ping included. */
    const html =
      '<body background="' + E + '/body.png">' +
      '<table background="' + E + '/table.png">' +
      '<thead background="' + E + '/thead.png">' +
      '<tr background="' + E + '/tr.png">' +
      '<th background="' + E + '/th.png">h</th>' +
      '<td background="' + E + '/td.png">c</td></tr></thead>' +
      '<tbody background="' + E + '/tbody.png">' +
      '<tr><td>x</td></tr></tbody>' +
      '<tfoot background="' + E + '/tfoot.png">' +
      '<tr><td>y</td></tr></tfoot></table>' +
      '<a href="/x" ping="' + E + '/ping1 ' + E + '/ping2">x</a>' +
      '<map><area href="/y" ping="' + E + '/ping3"></map>' +
      '<object classid="' + E + '/obj.cls" codebase="' + E +
      '/base/" archive="' + E + '/a.jar"></object>' +
      '<embed pluginurl="' + E + '/plug" href="' + E +
      '/ehref" codebase="' + E + '/ebase/">' +
      '<applet codebase="' + E + '/abase/" archive="' + E +
      '/ap.jar ' + E + '/ap2.jar" classid="' + E +
      '/ap.cls"></applet>' +
      '<bgsound src="' + E + '/sound.wav"></bgsound>' +
      '<svg><text><glyphRef xlink:href="' + E + '/g1" href="' +
      E + '/g2"/></text>' +
      '<animateColor attributeName="fill" href="' + E +
      '/ac1" xlink:href="' + E + '/ac2"/>' +
      '<definition-src xlink:href="' + E + '/ds1" href="' +
      E + '/ds2"/></svg>' +
      '<iframe srcdoc="<table><tr background=&quot;' + E +
      '/srcdoc-tr.png&quot;><td>c</td></tr></table>' +
      '<a href=&quot;/z&quot; ping=&quot;' + E +
      '/srcdoc-ping&quot;>z</a>"></iframe>';
    const out = SJ.rewriteHtml(html, context, meta, {
      loadScripts: false, inline: true,
      source: meta.origin.href, apisource: 'test',
    });
    assert.ok(!out.includes('example.com'),
      'no plain real host anywhere in the rewritten document: ' + out);
    assert.ok(!/ ping="/.test(out),
      'no ping attribute stands for the browser to POST: ' + out);
    assert.match(out, /scramjet-attr-ping="~x:[A-Za-z0-9_-]+"/,
      'the ping original stands only as its encoded stash: ' + out);
    const back = SJ.unrewriteHtml(out);
    for (const original of [
      'background="' + E + '/body.png"',
      'background="' + E + '/table.png"',
      'background="' + E + '/thead.png"',
      'background="' + E + '/tr.png"',
      'background="' + E + '/th.png"',
      'background="' + E + '/td.png"',
      'background="' + E + '/tbody.png"',
      'background="' + E + '/tfoot.png"',
      'ping="' + E + '/ping1 ' + E + '/ping2"',
      'ping="' + E + '/ping3"',
      'classid="' + E + '/obj.cls"',
      'pluginurl="' + E + '/plug"',
      'href="' + E + '/ehref"',
      'codebase="' + E + '/ebase/"',
      'codebase="' + E + '/abase/"',
      'archive="' + E + '/ap.jar ' + E + '/ap2.jar"',
      'classid="' + E + '/ap.cls"',
      'src="' + E + '/sound.wav"',
      'xlink:href="' + E + '/g1"',
      'href="' + E + '/g2"',
      'href="' + E + '/ac1"',
      'xlink:href="' + E + '/ac2"',
      'xlink:href="' + E + '/ds1"',
      'href="' + E + '/ds2"',
      'background=&quot;' + E + '/srcdoc-tr.png&quot;',
      'ping=&quot;' + E + '/srcdoc-ping&quot;',
    ]) {
      assert.ok(back.includes(original),
        'unrewrite restores ' + original + ' in ' + back);
    }
    /* The dynamic paths and the direct-connection deletions are
     * in place: the ping property setter routes through the
     * table's null rule, setAttributeNS takes a null-rule
     * attribute off instead of writing the string "null", and
     * WebTransport / RTCPeerConnection are deleted in both the
     * page and worker scopes, so neither can connect to a real
     * address outside the proxy. Their behaviour is judged by
     * the requests they do not issue in the browser specs; the
     * markers pin the hooks a unit realm cannot reach. The static
     * tables (ping on a/area, classid, pluginurl, the
     * glyphRef/animateColor/definition-src hrefs) are judged by
     * the rewriting above, so no marker stands for them; the
     * classid/pluginurl marker that remains is the SMIL name
     * list, which no rewriteHtml judgement exercises. */
    const vendor = fs.readFileSync(
      new URL('../../../public/scramjet/scramjet.js', import.meta.url),
      'utf8');
    for (const marker of [
      'r("WebTransport")',
      'r("RTCPeerConnection")',
      'r("webkitRTCPeerConnection")',
      'ping:[t.HTMLAnchorElement,t.HTMLAreaElement]',
      '"classid","pluginurl"',
      'yoroxyOut',
    ]) {
      assert.ok(vendor.includes(marker), 'vendor patch present: ' + marker);
    }
    const patch = fs.readFileSync(
      new URL('container/scramjet-patch.js', JS), 'utf8');
    assert.ok(patch.includes('if (link) takePing(link);'),
      'the click capture takes a plain ping off before activation');
    assert.ok(!patch.includes("attributeFilter: ['ping']"),
      'no asynchronous ping observer stands in for the table');
  });

  it('R-UNIT-57: refresh destinations, sandbox restrictions and click/form plans carry no plain real URL', () => {
    const { encode, decode } = load('common/url-codec.js').urlCodec;
    const { SJ } = loadVendor();
    const { context, meta } = vendorContext(SJ, encode, decode);
    /* A static meta refresh, absolute, relative, non-http(s) or
     * not a refresh yet, stands with no content at all: the
     * browser schedules no refresh timer of its own beside the
     * patch's, and the original stands only as the encoded
     * stash the patch reads back. */
    const html = '<html><head>' +
      '<meta http-equiv="refresh" content="0;url=https://example.com/next">' +
      '<meta http-equiv="refresh" content="5;url=/rel">' +
      '<meta http-equiv="refresh" content="0;url=data:text/html,hi">' +
      '<meta http-equiv="refresh" content="0;url=javascript:void(0)">' +
      '<meta name="x" content="0;url=https://example.com/later">' +
      '<meta name="description" content="a plain description">' +
      '</head><body></body></html>';
    const out = SJ.rewriteHtml(html, context, meta, {
      loadScripts: false, inline: true,
      source: meta.origin.href, apisource: 'test',
    });
    assert.ok(!out.includes('example.com'),
      'no plain real host in a refresh destination: ' + out);
    assert.ok(!out.includes('data:text/html') &&
      !out.includes('javascript:void'),
      'no non-http(s) refresh destination stands: ' + out);
    const contents = [...out.matchAll(/<meta[^>]*? content="([^"]*)"/g)]
      .map((m) => m[1]);
    assert.deepEqual(contents, ['a plain description'],
      'every refresh-shaped content is taken off: ' + out);
    assert.ok(contents.includes('a plain description'),
      'a content that is not refresh-shaped stands as written: ' + out);
    const back = SJ.unrewriteHtml(out);
    for (const original of [
      'content="0;url=https://example.com/next"',
      'content="5;url=/rel"',
      'content="0;url=data:text/html,hi"',
      'content="0;url=javascript:void(0)"',
      'content="0;url=https://example.com/later"',
    ]) {
      assert.ok(back.includes(original),
        'unrewrite restores ' + original + ' in ' + back);
    }
    /* The paths a rewriteHtml judgement cannot reach are pinned
     * by their anchors: the Refresh response header and the
     * special-scheme redirect in the service-worker layer, the
     * meta content property setter, and the patch-side sandbox
     * enforcement, detached click, form modifier capture,
     * external-scheme form confirmation, javascript: target
     * block and window.open feature parsing. Their behaviour is
     * judged in NEW-T21/NEW-T22. */
    const vendor = fs.readFileSync(
      new URL('../../../public/scramjet/scramjet.js', import.meta.url),
      'utf8');
    for (const marker of [
      'yoroxyRewriteRefresh',
      'o.has("refresh")',
      'yoroxyMetaContent',
      'content:["meta"]',
      'content:[t.HTMLMetaElement]',
      'scramjet-attr-content',
      'Page unavailable',
    ]) {
      assert.ok(vendor.includes(marker), 'vendor patch present: ' + marker);
    }
    const patch = fs.readFileSync(
      new URL('container/scramjet-patch.js', JS), 'utf8');
    for (const marker of [
      'sandboxRestrictions',
      "sandboxAllows('allow-top-navigation')",
      "sandboxAllows('allow-popups')",
      "sandboxAllows('allow-forms')",
      "sandboxAllows('allow-downloads')",
      "sandboxAllows('allow-modals')",
      'detachedLinkClick',
      'takeFormModifier',
      "mode: 'external', scheme: actionScheme",
      "reason: 'javascript-target'",
      'stringSplit(NativeString(features), /[\\s,]+/)',
      "value !== 'false' && value !== 'no'",
      'observer.observe(patchDocument,',
      'navigateWindowReplace(o, target)',
    ]) {
      assert.ok(patch.includes(marker), 'patch present: ' + marker);
    }
  });


  it('R-UNIT-58: per-site storage separation patches are in the vendor bundles', () => {
    /* Behaviour is judged in NEW-T23; what is pinned here is that
     * every vendor sub-patch the vendor/scramjet/UPSTREAM.md checklist names is
     * present, and the cookie persistence it removed is absent. */
    const vendor = fs.readFileSync(
      new URL('../../../public/scramjet/scramjet.js', import.meta.url),
      'utf8');
    for (const marker of [
      'yoroxyOrigin',
      '~s~',
      '__yoroxyNativeStorage',
      '__yoroxySandboxOpaque',
      'yoroxyStoragePrefix',
      'IDBFactory.prototype.databases',
      'IDBFactory.prototype.deleteDatabase',
      'CacheStorage.prototype.match',
      'encodeURIComponent(yoroxyOrigin(e))',
      'StorageManager.prototype.estimate',
      'LockManager.prototype.request',
      'LockManager.prototype.query',
      'BroadcastChannel.prototype.name',
      'Navigator.prototype.storageBuckets',
      'WorkerNavigator.prototype.storageBuckets',
      'webkitRequestFileSystem',
      'webkitRequestFileSystemSync',
    ]) {
      assert.ok(vendor.includes(marker), 'vendor patch present: ' + marker);
    }
    const controller = fs.readFileSync(
      new URL('../../../public/scramjet/controller.api.js', import.meta.url),
      'utf8');
    for (const marker of [
      'yoroxyDeleteLegacyCookies',
      'deleteDatabase("__scramjet_controller")',
      'deleteCookiesForHost',
      'yoroxyDeleteHostCookies',
      'deleteHost',
    ]) {
      assert.ok(controller.includes(marker),
        'controller patch present: ' + marker);
    }
    assert.ok(!controller.includes('__scramjet_controller_channel'),
      'no cookie sync channel remains');
    assert.ok(!controller.includes('Failed to persist controller cookies'),
      'cookies are not persisted');
    const inject = fs.readFileSync(
      new URL('../../../public/scramjet/controller.inject.js', import.meta.url),
      'utf8');
    assert.ok(inject.includes('deleteHost'),
      'inject applies deleteHost to the page jar');
  });


  it('R-UNIT-60: download names, credential entries, srcset and embed/object/fencedframe destinations', () => {
    /* The recorded name is the saved name: one disposition in
     * the store, judged here through recordDownload, with the
     * bridge and patch copies pinned by their anchors below. */
    const Y = load(...SETTINGS_FILES);
    const S = Y.settings;
    const recordedName = (filename) => {
      S.recordDownload({ filename, url: null, source: 'example.com' });
      return S.getDownloads()[0].filename;
    };
    assert.equal(recordedName('../../etc/passwd'), '_.._etc_passwd');
    assert.equal(recordedName('a\\b<c>d:e"f|g?h*i.txt'),
      'a_b_c_d_e_f_g_h_i.txt');
    assert.equal(recordedName('report\u202Etxt.exe'), 'reporttxt.exe',
      'a bidi override does not stand in the name');
    assert.equal(recordedName('..'), 'Download');
    assert.equal(recordedName('   '), 'Download');
    assert.equal(recordedName(''), 'Download');
    assert.equal(recordedName(' name.txt. '), 'name.txt');
    /* Leading dots go, as the browser strips them when it saves:
     * the recorded name is the saved name, not the name as handed
     * over. A space the dots leave first becomes '_', the form
     * the browser saves that name in. */
    assert.equal(recordedName('.hidden'), 'hidden');
    assert.equal(recordedName('../../evil.txt'), '_.._evil.txt');
    assert.equal(recordedName('.._.._evil.txt'), '_.._evil.txt');
    assert.equal(recordedName('. hidden.txt'), '_hidden.txt');
    assert.equal(recordedName('. .txt'), '_.txt');
    /* A Windows device name gains a '_' on its stem, with any
     * extension; a name that merely starts with one stands. */
    assert.equal(recordedName('CON.txt'), 'CON_.txt');
    assert.equal(recordedName('con'), 'con_');
    assert.equal(recordedName('PRN.txt'), 'PRN_.txt');
    assert.equal(recordedName('AUX.txt'), 'AUX_.txt');
    assert.equal(recordedName('NUL.txt'), 'NUL_.txt');
    assert.equal(recordedName('COM1.txt'), 'COM1_.txt');
    assert.equal(recordedName('LPT9.txt'), 'LPT9_.txt');
    assert.equal(recordedName('.CON.txt'), 'CON_.txt');
    assert.equal(recordedName('COM0.txt'), 'COM0.txt');
    assert.equal(recordedName('COM10.txt'), 'COM10.txt');
    assert.equal(recordedName('CONSOLE.txt'), 'CONSOLE.txt');
    /* A double extension stands, as a browser saves it. */
    assert.equal(recordedName('report.pdf.exe'), 'report.pdf.exe');
    /* The disposition is idempotent: a name already judged here
     * (the bridge re-judges the patch's choice) stands. */
    for (const name of ['_.._evil.txt', 'hidden', '_hidden.txt',
      'CON_.txt', 'report.pdf.exe']) {
      assert.equal(recordedName(name), name, name + ' stands');
    }
    /* Spaces or dots between a device stem and its extension
     * do not save it on Windows, and zero-width and unpaired
     * surrogate characters do not stand: the saving browser
     * rewrites or drops them, and the recorded name is the
     * saved name. */
    assert.equal(recordedName('con .txt'), 'con_.txt');
    assert.equal(recordedName('con..txt'), 'con_.txt');
    assert.equal(recordedName('file\u200bname.txt'), 'filename.txt');
    assert.equal(recordedName('a\ud800b.txt'), 'ab.txt');
    /* Every invisible or reordering character goes, not only
     * the bidi overrides: the Arabic letter mark, the soft
     * hyphen, the Mongolian vowel separator, the invisible
     * operators, the deprecated format characters, the
     * interlinear annotation anchors and the tag characters
     * that carry a hidden copy of ASCII text. The joiner and
     * non-joiner stand, as they shape the name around them. */
    assert.equal(
      recordedName('report\u061c\u206a\u{E0067}\u{E0069}\u{E0066}.pdf'),
      'report.pdf', 'no hidden tag text stands in the name');
    for (const ch of ['\u00ad', '\u180e', '\u2028', '\u2029',
      '\u2061', '\u2064',
      '\u206f', '\ufff9', '\ufffb', '\u{E0001}', '\u{E0020}',
      '\u{E007f}']) {
      assert.equal(recordedName('a' + ch + 'b.txt'), 'ab.txt',
        'U+' + ch.codePointAt(0).toString(16).toUpperCase() +
        ' does not stand in the name');
    }
    assert.equal(recordedName('a\u200db.txt'), 'a\u200db.txt',
      'the zero-width joiner stands');
    assert.equal(recordedName('a\u200cb.txt'), 'a\u200cb.txt',
      'the zero-width non-joiner stands');
    const long = recordedName('a'.repeat(300) + '.txt');
    assert.equal(long.length, 255);
    assert.ok(long.endsWith('.txt'),
      'the cap keeps the extension: ' + long.slice(-10));
    const paired = recordedName('a'.repeat(255) + '\u{1F600}.txt');
    assert.ok(!/[\uD800-\uDBFF]$/.test(paired.slice(0, -4)),
      'the cap does not split a surrogate pair');
    const clustered = recordedName(
      'a'.repeat(250) + '👨‍👩‍👧‍👦' + '.txt');
    assert.equal(clustered, 'a'.repeat(250) + '.txt',
      'the cap drops a ZWJ sequence whole rather than halving it');
    /* The cap is 255 UTF-8 bytes, the file-name limit the
     * saving browser applies: a multibyte name cut only in
     * characters would pass it and be saved under a fallback
     * name instead of the recorded one. */
    const multibyte = recordedName('あ'.repeat(100) + '.txt');
    assert.equal(multibyte, 'あ'.repeat(83) + '.txt');
    assert.ok(new TextEncoder().encode(multibyte).length <= 255);
    assert.equal(recordedName(multibyte), multibyte,
      'the byte cap is idempotent');
    /* A cut that leaves a device name does not leave it
     * standing, even when the '_' itself would pass the cap. */
    const cutDevice = recordedName(
      'con' + 'x'.repeat(10) + '.' + 'e'.repeat(251));
    assert.ok(cutDevice.startsWith('co.'),
      'no device name stands after the cut: ' + cutDevice.slice(0, 8));
    assert.ok(new TextEncoder().encode(cutDevice).length <= 255);
    /* An import entry whose address carries credentials keeps
     * the entry with no address instead of refusing the whole
     * import, and its source loses line breaks and bidi
     * overrides. */
    const imported = S.validateImport({
      format: 'yoroxy-export', version: 1,
      settings: {},
      downloads: [{
        filename: 'x.bin',
        url: 'https://user:secret@example.com/x.bin',
        source: 'exa\nmple\u202E.com',
        at: 1700000000000,
      }],
    });
    assert.equal(imported.ok, true,
      'one credential entry does not refuse the import: ' +
      JSON.stringify(imported.errors));
    assert.equal(imported.data.downloads[0].url, null);
    assert.equal(imported.data.downloads[0].source, 'example.com');
    assert.ok(!JSON.stringify(imported.data).includes('secret'),
      'the credential is nowhere in the validated data');
    // A saved title carries no control, bidi-override,
    // zero-width or unpaired-surrogate characters, as the
    // other saved text fields do not.
    assert.ok(S.addBookmark('https://t.example/',
      'A\u0007B\u202EC\u200bD\ud800E', null));
    assert.equal(S.getBookmarks()[0].title, 'ABCDE');
    // A download source or id holding unpaired surrogates
    // does not make the written list unreadable: the source
    // loses them and the id is reissued, so the list the
    // import wrote is the list that reads back.
    const surrogates = S.validateImport({
      format: 'yoroxy-export', version: 1,
      settings: {},
      downloads: Array.from({ length: 200 }, (_, i) => ({
        id: '\ud800'.repeat(64),
        filename: 'f' + i + '.bin',
        url: null,
        source: '\ud800'.repeat(256),
        at: 1700000000000,
      })),
    });
    assert.equal(surrogates.ok, true,
      JSON.stringify(surrogates.errors));
    assert.equal(S.restoreData(surrogates.data).persisted, true);
    assert.equal(S.unreadableList('downloads'), null,
      'the imported list reads back whole');
    assert.equal(S.getDownloads().length, 200);
    assert.ok(S.getDownloads().every((d) =>
      !/[\ud800-\udfff]/.test(d.source) &&
      !/[\ud800-\udfff]/.test(d.id)));

    /* The vendor rewriting: srcset candidates keep their
     * descriptors and commas and every candidate is rewritten;
     * embed src / object data / fencedframe src stand taken
     * off, the original only as the encoded stash. */
    const { encode, decode } = load('common/url-codec.js').urlCodec;
    const { SJ } = loadVendor();
    const { context, meta } = vendorContext(SJ, encode, decode);
    const rewrite = (html) => SJ.rewriteHtml(html, context, meta, {
      loadScripts: false, inline: true,
      source: meta.origin.href, apisource: 'test',
    });
    const srcset = rewrite(
      '<img srcset="/a.png 1x, /b.png 2x">' +
      '<img srcset="/c.png, /d.png 480w">');
    assert.ok(!srcset.includes('example.com'),
      'no plain real host in a srcset: ' + srcset);
    assert.ok(!/srcset="[^"]*\/(a|b|c|d)\.png/.test(srcset),
      'every srcset candidate is rewritten: ' + srcset);
    for (const descriptor of [' 1x,', ' 2x"', ',', ' 480w"']) {
      assert.ok(srcset.includes(descriptor),
        'srcset keeps ' + JSON.stringify(descriptor) + ': ' + srcset);
    }
    const embed = rewrite(
      '<embed src="/doc.pdf" type="application/pdf">' +
      '<object data="/doc.pdf" type="application/pdf"></object>' +
      '<fencedframe src="/doc.pdf"></fencedframe>');
    assert.ok(!/<embed[^>]* src=/.test(embed) &&
      !/<object[^>]* data=/.test(embed) &&
      !/<fencedframe[^>]* src=/.test(embed),
      'embed, object and fencedframe addresses stand taken ' +
      'off: ' + embed);
    assert.ok(embed.includes('scramjet-attr-src=') &&
      embed.includes('scramjet-attr-data='),
      'the originals stand only as encoded stashes: ' + embed);
    assert.ok(!embed.includes('example.com') &&
      !embed.includes('/doc.pdf'),
      'no plain real address in an embed/object/fencedframe: ' +
      embed);
    const back = SJ.unrewriteHtml(embed);
    assert.ok(back.includes('src="/doc.pdf"') &&
      back.includes('data="/doc.pdf"') &&
      back.includes('<fencedframe src="/doc.pdf">'),
      'unrewrite restores the embed/object/fencedframe ' +
      'originals: ' + back);

    /* The copies and paths a unit judgement cannot reach are
     * pinned by their anchors; their behaviour is the browser
     * specs' to judge. */
    const patch = fs.readFileSync(
      new URL('container/scramjet-patch.js', JS), 'utf8');
    /* The page-realm copies of the invisible-character set -
     * the download name above and the permission detail -
     * carry the same set the store judges by. */
    assert.equal(patch.split('code === 0x061c').length - 1, 2,
      'both patch copies refuse the Arabic letter mark');
    assert.equal(patch.split('code === 0xdb40').length - 1, 2,
      'both patch copies refuse tag characters');
    for (const marker of [
      'function cleanDownloadFilename',
      'filenameSegmenter.segment(sliceOf(stem, 0, cut + 2))',
      'utf8ByteLength(text) > 255',
      "callFn(nativeAddEventListener, o, 'cut', onCopyCut)",
      'function realUrlInSrcset',
      "notifyShell('file-drop-blocked')",
      'function embedObject()',
      'nativeObjectUrl',
      "callFn(nativeAddEventListener, o, 'pagehide', onPageHide)",
      "callFn(nativeAddEventListener, o, 'pageshow', onPageShow)",
      'var restoreHref = neutralize(el, \'href\', NEUTRAL_HREF);',
    ]) {
      assert.ok(patch.includes(marker), 'patch present: ' + marker);
    }
    const bridge = fs.readFileSync(
      new URL('container/bridge-proxy.js', JS), 'utf8');
    for (const marker of [
      'Y.settings.cleanDownloadFilename',
      "takeRateSlot(tab, 'downloadNoteTimes')",
      'req.subframe === true',
      "'file-drop-blocked'",
    ]) {
      assert.ok(bridge.includes(marker), 'bridge present: ' + marker);
    }
    /* The definition in the settings store is the final
     * disposition: the bridge reads it for the name saved,
     * announced and recorded, and re-judges the name the
     * page-realm copy in the patch chose, so the recorded name
     * is the saved name whether or not the patch's copy carries
     * every step of it (the disposition is idempotent, judged
     * above). */
    const store = fs.readFileSync(
      new URL('common/settings/store.js', JS), 'utf8');
    assert.ok(store.includes('function cleanDownloadFilename'),
      'store cleanDownloadFilename present');
    const shellUi = fs.readFileSync(
      new URL('ui/shell-ui.js', JS), 'utf8');
    assert.ok(shellUi.includes("label: 'Print"),
      'the main menu holds Print');
    const settingsPage = fs.readFileSync(
      new URL('pages/settings.js', JS), 'utf8');
    assert.ok(!settingsPage.includes('S.recordDownload'),
      'the Settings export does not record itself');
  });

  it('R-UNIT-61: a failed proxied request never shows the internal error, and cache-mode headers keep the request as made', async () => {
    /* The message forms sw.js judges are the vendored bundles'
     * own; pin them there, so an update that changes a form
     * fails here instead of silently restoring the raw error. */
    const controllerSw = fs.readFileSync(
      new URL('../../../public/scramjet/controller.sw.js', import.meta.url),
      'utf8');
    assert.ok(controllerSw.includes('Internal Service Worker Error: '),
      'controller failure form present');
    const libcurl = fs.readFileSync(
      new URL('../../../public/scramjet/libcurl.js', import.meta.url),
      'utf8');
    assert.ok(libcurl.includes('Request failed with error code'),
      'transport failure form present');
    assert.ok(libcurl.includes('The operation was aborted.'),
      'transport abort form present');
    assert.ok(controllerSw.includes('x-yoroxy-internal-error'),
      'controller internal-failure marker present');

    let nextResponse = null;
    let routedEvent = null;
    let fetchHandler = null;
    let messageHandler = null;
    const clientUrls = [
      'http://app.example/internal/controller-host.html',
      'http://app.example/sj/ctrl/frame/~.abc',
      'about:srcdoc',
      'blob:http://app.example/1234',
      'data:text/html,hi',
      'about:blank',
      'http://app.example/internal/version.html',
      'http://app.example/container.html',
      'http://app.example/internal/newtab.html',
    ];
    const sandbox = {
      console, URL, URLSearchParams, Response, TextDecoder, Headers,
      importScripts: () => {},
      $scramjetController: {
        shouldRoute: () => true,
        route: async (event) => {
          routedEvent = event;
          return nextResponse;
        },
      },
      self: {
        clients: {
          matchAll: async () => clientUrls.map((url) => ({ url })),
        },
        addEventListener: (type, handler) => {
          if (type === 'fetch') fetchHandler = handler;
          if (type === 'message') messageHandler = handler;
        },
      },
    };
    vm.runInContext(fs.readFileSync(
      new URL('../../../public/scramjet/sw.js', import.meta.url), 'utf8'),
      vm.createContext(sandbox), { filename: 'sw.js' });
    assert.ok(fetchHandler, 'fetch handler registered');
    const route = async (request, response, eventFields = {}) => {
      nextResponse = response;
      let answered = null;
      fetchHandler({
        request,
        ...eventFields,
        respondWith: (promise) => { answered = promise; },
      });
      return answered;
    };
    const vendorError = (message) => new Response(
      'Internal Service Worker Error: ' + message, {
        status: 500,
        headers: { 'x-yoroxy-internal-error': '1' },
      });
    const segment = '~.abc-_123';
    const proxied = 'http://app.example/sj/ctrl/frame/' + segment;

    /* A site whose TLS handshake fails: the navigation lands on
     * the internal error page as that kind, destination carried
     * codec-encoded, the internal message and its error code
     * nowhere in the answer. */
    let res = await route(
      { url: proxied, method: 'GET', mode: 'navigate' },
      vendorError('TypeError: Request failed with error code 35: ' +
        'SSL connect error'));
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    let location = new URL(res.headers.get('location'),
      'http://app.example');
    assert.equal(location.pathname, '/internal/error.html');
    assert.equal(location.searchParams.get('type'), 'tls');
    assert.equal(location.searchParams.get('url'), segment,
      'the destination travels in codec form');
    assert.ok(!res.headers.get('location').includes('error code'),
      'no internal error code in the redirect');

    /* A submitted form's failure is told apart, so the error page
     * does not promise a resubmission it cannot make. */
    res = await route(
      { url: proxied, method: 'POST', mode: 'navigate' },
      vendorError('TypeError: Request failed with error code 52: ' +
        'Server returned nothing (no headers, no data)'));
    location = new URL(res.headers.get('location'), 'http://app.example');
    assert.equal(location.searchParams.get('type'), 'network');
    assert.equal(location.searchParams.get('submitted'), '1');

    /* A failure on Yoroxy's side is its own kind, not a site that
     * cannot be reached. */
    res = await route(
      { url: proxied, method: 'GET', mode: 'navigate' },
      vendorError('Error: No frame found for request'));
    location = new URL(res.headers.get('location'), 'http://app.example');
    assert.equal(location.searchParams.get('type'), 'proxy-failed');

    /* No codec segment, no destination carried. */
    res = await route(
      { url: 'http://app.example/sj/ctrl/frame/plain',
        method: 'GET', mode: 'navigate' },
      vendorError('TypeError: Request failed with error code 35: ' +
        'SSL connect error'));
    location = new URL(res.headers.get('location'), 'http://app.example');
    assert.equal(location.searchParams.get('url'), null);

    /* An aborted navigation gets no error page: stopping a load
     * must not land on one. */
    res = await route(
      { url: proxied, method: 'GET', mode: 'navigate' },
      vendorError('Error: The operation was aborted.'));
    assert.equal(res.status, 0, 'a network error response');
    assert.equal(res.type, 'error');

    /* A non-navigation failure is a network error, so a fetch
     * rejects instead of resolving with the internal error. */
    res = await route(
      { url: proxied, method: 'GET', mode: 'cors' },
      vendorError('TypeError: Request failed with error code 52: ' +
        'Server returned nothing (no headers, no data)'));
    assert.equal(res.status, 0);
    assert.equal(res.type, 'error');

    /* A site's own 500 stands, in plain text and in HTML alike -
     * even one whose body begins with the controller's failure
     * text, since it carries no marker header - and so does
     * every other response. */
    res = await route(
      { url: proxied, method: 'GET', mode: 'navigate' },
      new Response('the site is down', { status: 500 }));
    assert.equal(res.status, 500);
    assert.equal(await res.text(), 'the site is down');
    res = await route(
      { url: proxied, method: 'GET', mode: 'navigate' },
      new Response('Internal Service Worker Error: ours', {
        status: 500,
        headers: { 'content-type': 'text/plain' },
      }));
    assert.equal(res.status, 500);
    assert.equal(await res.text(),
      'Internal Service Worker Error: ours');
    res = await route(
      { url: proxied, method: 'GET', mode: 'cors' },
      new Response('Internal Service Worker Error: ours', {
        status: 500,
        headers: { 'content-type': 'text/plain' },
      }));
    assert.equal(res.status, 500,
      'a fetch reads the site\'s own 500 body as it stands');
    res = await route(
      { url: proxied, method: 'GET', mode: 'navigate' },
      new Response('hello', { status: 200 }));
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'hello');

    /* The failure kind is what the message distinguishes: the
     * recorded wisp close reason first, then the curl code. */
    const kindOf = async (message) => {
      const answered = await route(
        { url: proxied, method: 'GET', mode: 'navigate' },
        vendorError(message));
      return new URL(answered.headers.get('location'),
        'http://app.example').searchParams.get('type');
    };
    assert.equal(await kindOf(
      'TypeError: Request failed with error code 52: Server ' +
      'returned nothing (wisp close reason 72)'), 'blocked');
    assert.equal(await kindOf(
      'TypeError: Request failed with error code 52: Server ' +
      'returned nothing (wisp close reason 68)'), 'refused');
    assert.equal(await kindOf(
      'TypeError: Request failed with error code 52: Server ' +
      'returned nothing (wisp close reason 66)'), 'unreachable');
    assert.equal(await kindOf(
      'TypeError: Request failed with error code 28: Timeout ' +
      'was reached'), 'timeout');
    assert.equal(await kindOf(
      'TypeError: Request failed with error code 60: SSL peer ' +
      'certificate or SSH remote key was not OK'), 'tls');
    assert.equal(await kindOf(
      'TypeError: Request failed with error code 61: ' +
      'Unrecognized or bad HTTP Content or Transfer-Encoding'),
    'invalid-response');
    assert.equal(await kindOf(
      'TypeError: Request failed with error code 100: A value ' +
      'or data field grew larger than allowed'), 'invalid-response');
    assert.equal(await kindOf('TypeError: Failed to fetch'),
      'invalid-response', 'a body cut short mid-read');
    assert.equal(await kindOf(
      'TypeError: Request failed with error code 52: Server ' +
      'returned nothing'), 'network',
    'undistinguished stays network');

    /* A redirect chain: the nineteenth redirect answer in a row
     * for one client is replaced with the loop error page, a
     * non-redirect answer ends the count, and another client's
     * chain is its own. */
    const redirect = () => new Response(null, {
      status: 302, headers: { location: '/sj/ctrl/frame/' + segment },
    });
    const nav = { url: proxied, method: 'GET', mode: 'navigate' };
    for (let i = 0; i < 18; i++) {
      res = await route(nav, redirect(), { resultingClientId: 'c1' });
      assert.equal(res.status, 302, `hop ${i + 1} stands`);
    }
    res = await route(nav, redirect(), { resultingClientId: 'c2' });
    assert.equal(res.status, 302, 'another client starts its own count');
    res = await route(nav, redirect(), { resultingClientId: 'c1' });
    assert.equal(res.status, 303, 'the nineteenth hop is replaced');
    location = new URL(res.headers.get('location'), 'http://app.example');
    assert.equal(location.searchParams.get('type'), 'redirect-loop');
    assert.equal(location.searchParams.get('url'), segment);
    for (let i = 0; i < 18; i++) {
      await route(nav, redirect(), { resultingClientId: 'c1' });
    }
    res = await route(nav, new Response('landed', { status: 200 }),
      { resultingClientId: 'c1' });
    assert.equal(res.status, 200);
    res = await route(nav, redirect(), { resultingClientId: 'c1' });
    assert.equal(res.status, 302, 'a landed page ended the count');

    /* A revalidating cache mode writes its headers into the
     * header list the controller reads, the request standing as
     * the browser made it: a form submission into a frame
     * (cache no-cache) keeps its destination, mode, referrer
     * and Origin, and the browser's own header list is not
     * written into. */
    const formHeaders = new Headers({
      origin: 'http://site.example',
      'content-type': 'application/x-www-form-urlencoded',
    });
    res = await route({
      url: proxied, method: 'POST', mode: 'navigate',
      destination: 'iframe', cache: 'no-cache',
      referrer: 'http://site.example/form',
      headers: formHeaders,
    }, new Response('landed', { status: 200 }),
    { clientId: 'c1', resultingClientId: 'c2' });
    assert.equal(res.status, 200);
    assert.equal(routedEvent.request.destination, 'iframe');
    assert.equal(routedEvent.request.mode, 'navigate');
    assert.equal(routedEvent.request.referrer,
      'http://site.example/form');
    assert.equal(routedEvent.request.headers.get('cache-control'),
      'max-age=0');
    assert.equal(routedEvent.request.headers.get('origin'),
      'http://site.example');
    assert.equal(formHeaders.get('cache-control'), null,
      'the browser\'s header list stands unwritten');
    assert.equal(routedEvent.clientId, 'c1');
    assert.equal(routedEvent.resultingClientId, 'c2');

    /* The cookie-sync broadcast's recipients stand narrowed
     * to the jar-holding documents (NEW-T86): matchAll
     * answers the controller host, the proxied document and
     * the srcdoc, blob: and data: children, and no
     * about:blank child, internal page or shell document. A
     * message handler registered after the narrowing is
     * called by form: a controller init from the controller
     * host alone, a transport init or acknowledgement from
     * the jar-holding documents and a frame's initial
     * document (its source address empty or about:blank),
     * and no other form or sender, a sourceless message
     * included. */
    assert.deepEqual(
      (await sandbox.self.clients.matchAll()).map((c) => c.url),
      clientUrls.slice(0, 5),
      'matchAll answers only the jar-holding clients');
    const heard = [];
    sandbox.self.addEventListener('message',
      (event) => heard.push(event.source.url));
    assert.ok(messageHandler, 'message handler registered');
    for (const url of clientUrls) {
      messageHandler({ source: { url },
        data: { $controller$init: {} } });
    }
    assert.deepEqual(heard, clientUrls.slice(0, 1),
      'only the controller host sends a controller init');
    heard.length = 0;
    for (const url of clientUrls) {
      messageHandler({ source: { url },
        data: { $sw$initRemoteTransport: {} } });
      messageHandler({ source: { url },
        data: { $sw$setCookieDone: {} } });
    }
    messageHandler({ source: { url: '' },
      data: { $sw$initRemoteTransport: {} } });
    messageHandler({ source: { url: clientUrls[0] }, data: {} });
    messageHandler({ source: null,
      data: { $sw$setCookieDone: {} } });
    assert.deepEqual(heard,
      [...clientUrls.slice(0, 6).flatMap((url) => [url, url]), ''],
      'transport and acknowledgement senders stand narrowed');
  });


  it('R-UNIT-62: the shared shortcut table, suggestion list and tab record', () => {
    const fakeEl = () => ({
      children: [], attrs: {}, listeners: {}, hidden: false, value: '',
      classList: { toggle() {} },
      appendChild(child) { this.children.push(child); return child; },
      setAttribute(name, value) { this.attrs[name] = value; },
      removeAttribute(name) { delete this.attrs[name]; },
      addEventListener(type, fn) { this.listeners[type] = fn; },
      set textContent(value) {
        this._text = value;
        if (value === '') this.children = [];
      },
      get textContent() { return this._text || ''; },
    });
    const win = { crypto: webcrypto, addEventListener: () => {} };
    const context = pageRealm(win, {
      document: {
        baseURI: 'http://app.example/container.html',
        activeElement: null,
        createElement: () => fakeEl(),
        createTextNode: (text) => ({ text }),
      },
    });
    runScripts(context, ['common/config.js', 'common/permission-detail.js',
      'common/text.js', 'common/icons.js', 'common/shortcut-keys.js',
      'common/address-suggestions.js', 'protocol/validators.js',
      'protocol/ui-messages.js', 'container/tab-history.js',
      'container/tab-model.js']);
    const Y = win.Yoroxy;

    /* One Alt table for the interface and the internal pages. */
    const alt = (code, shiftKey = false) => plain(Y.shortcutKeys.altAction(
      { altKey: true, ctrlKey: false, metaKey: false, shiftKey, code }));
    assert.deepEqual(alt('KeyT'), { action: 'newTab', index: null });
    assert.deepEqual(alt('KeyT', true), { action: 'reopenClosed', index: null });
    assert.deepEqual(alt('KeyB', true), { action: 'bookmarkPage', index: null });
    assert.deepEqual(alt('Digit3'), { action: 'activateAt', index: 3 });
    assert.deepEqual(alt('KeyZ'), { action: 'toastAction', index: null });
    assert.equal(alt('KeyW', true), null, 'a shifted Alt chord outside T/B');
    assert.equal(Y.shortcutKeys.altAction(
      { altKey: true, ctrlKey: true, metaKey: false, shiftKey: false, code: 'KeyT' }),
    null, 'Ctrl beside Alt is not the chord');

    /* The zoom, interface zoom and find chords read the same
     * everywhere they are forwarded from. */
    assert.equal(Y.shortcutKeys.zoomAction(
      { ctrlKey: true, altKey: false, metaKey: false, key: '=', code: 'Equal' }),
    'zoomIn');
    assert.equal(Y.shortcutKeys.interfaceZoomAction(
      { altKey: true, ctrlKey: false, metaKey: false, key: '=', code: 'Equal' }),
    'interfaceZoomIn');
    assert.equal(Y.shortcutKeys.interfaceZoomAction(
      { altKey: true, ctrlKey: true, metaKey: false, key: '=', code: 'Equal' }),
    null, 'Ctrl beside Alt is not the chord');
    assert.equal(Y.shortcutKeys.findAction(
      { ctrlKey: true, altKey: false, metaKey: false, shiftKey: true, key: 'F', code: 'KeyF' }),
    null, 'Ctrl+Shift+F is not a find chord');

    /* One action list for both shortcut messages and the bridge
     * gate, named whole: a count alone would pass an action
     * renamed or swapped for another. */
    assert.deepEqual([...Y.uiMessages.SHORTCUT_ACTIONS].sort(), [
      'activateAt', 'back', 'bookmarkPage', 'closeActive',
      'escape', 'find', 'findNext', 'findPrev', 'focusAddress',
      'forward', 'home', 'interfaceZoomIn', 'interfaceZoomOut',
      'interfaceZoomReset', 'newTab', 'nextTab', 'openBookmarks',
      'openDownloads', 'openHistory', 'prevTab', 'print',
      'reload', 'reopenClosed', 'toastAction', 'zoomIn',
      'zoomOut', 'zoomReset',
    ]);
    const { validate } = Y.validators;
    assert.ok(validate(Y.uiMessages.FROM_CONTAINER,
      { type: 'ui:shortcut', action: 'activateAt', index: 9 }));
    assert.ok(!validate(Y.uiMessages.FROM_CONTAINER,
      { type: 'ui:shortcut', action: 'activateAt', index: null }),
    'activateAt carries its index');
    assert.ok(!validate(Y.uiMessages.FROM_CONTAINER,
      { type: 'ui:shortcut', action: 'newTab', index: 1 }),
    'no other action carries one');

    /* A replaced suggestion list's rows choose nothing: the click
     * names its own list, not whatever now sits at its index. */
    const input = fakeEl();
    input.value = 'ex';
    const list = fakeEl();
    const chosen = [];
    const suggestions = Y.addressSuggestions.create({
      input, list,
      onChoose: (item, newTab) => chosen.push([item.url, newTab]),
    });
    suggestions.render([
      { url: 'https://a.example/', title: 'A', source: 'Bookmark' },
      { url: 'https://b.example/', title: 'B', source: 'Closed tab' },
    ]);
    const staleClick = list.children[0].listeners.click;
    suggestions.render([
      { url: 'https://c.example/', title: 'C', source: 'Bookmark' },
    ]);
    staleClick({ ctrlKey: false, metaKey: false, shiftKey: false });
    assert.deepEqual(chosen, [], 'a stale row chooses nothing');
    assert.equal(suggestions.isOpen(), true, 'the new list still stands');
    list.children[0].listeners.click(
      { ctrlKey: true, metaKey: false, shiftKey: false });
    assert.deepEqual(chosen, [['https://c.example/', true]]);
    assert.equal(suggestions.isOpen(), false, 'choosing closes the list');

    /* loadState is the one loading fact; the rate-limit fields are
     * declared on the record, and clearPending clears the five
     * pending fields together. */
    const tab = Y.tabModel.createTabRecord({ id: 'tab-1', iframe: null });
    assert.ok(!('loading' in tab), 'no second loading fact');
    assert.deepEqual(plain(tab.downloadNoteTimes), []);
    assert.deepEqual(plain(tab.downloadTimes), []);
    assert.equal(tab.lastNavigationDownload, null);
    tab.pending = 'https://x.example/';
    tab.pendingKind = 'web';
    tab.pendingTitle = 'X';
    tab.pendingInternal = 'error';
    tab.pendingBeforeUnload = true;
    Y.tabModel.clearPending(tab);
    assert.deepEqual(
      [tab.pending, tab.pendingKind, tab.pendingTitle,
        tab.pendingInternal, tab.pendingBeforeUnload],
      [null, null, null, null, false]);
  });


  it('R-UNIT-63: storage that cannot be read is not empty storage', () => {
    const files = SETTINGS_FILES;
    const savedSettings = JSON.stringify({
      theme: 'dark',
      features: { bookmarks: true, closedTabs: false,
        sessionRestore: false, downloads: false },
      permissions: [{ origin: 'https://example.com',
        feature: 'camera', expiresAt: Date.now() + 86400000 }],
    });
    const savedBookmarks = JSON.stringify([
      { url: 'https://kept.example/', title: 'Kept', at: 1 },
    ]);
    const backing = new Map([
      ['yoroxy:settings', savedSettings],
      ['yoroxy:bookmarks', savedBookmarks],
    ]);
    // getItem alone refuses; writes and deletions would land.
    const storage = {
      getItem: () => { throw new Error('unreadable'); },
      setItem: (k, v) => { backing.set(k, String(v)); },
      removeItem: (k) => { backing.delete(k); },
      get length() { return backing.size; },
      key: (i) => [...backing.keys()][i] ?? null,
    };
    const S = loadWithStorage(storage, ...files).settings;
    assert.equal(S.loadError(), 'unreadable');
    assert.equal(S.load().theme, 'system', 'defaults are in use');
    assert.equal(S.isPersistent(), false);
    assert.equal(S.unreadableSettings(), null,
      'nothing can be copied out of a value that cannot be read');
    assert.equal(S.listAccessUnreadable('bookmarks'), true);
    // No ordinary change overwrites or deletes the unseen values.
    assert.equal(S.setTheme('light'), false);
    assert.equal(S.setSessionRestore(true), false);
    assert.equal(S.setSessionRestore(false), false);
    assert.equal(S.addBookmark('https://new.example/', 'New', null), null);
    assert.equal(
      S.grantPermissions('https://example.com', ['microphone'], null),
      null);
    assert.equal(backing.get('yoroxy:settings'), savedSettings);
    assert.equal(backing.get('yoroxy:bookmarks'), savedBookmarks);
    const exported = plain(S.exportData());
    assert.equal(exported.settingsUnreadable, true);
    assert.ok(exported.unreadableLists.includes('bookmarks'));
    // The confirmed discard replaces the settings with the
    // defaults and keeps the lists live; recording stays
    // refused while the list cannot be read.
    assert.equal(S.discardUnreadable(), true);
    assert.equal(S.loadError(), null);
    assert.equal(S.load().features.sessionRestore, true);
    assert.equal(backing.get('yoroxy:bookmarks'), savedBookmarks,
      'the unseen list was not deleted as stale');
    assert.equal(S.addBookmark('https://new.example/', 'New', null), null);
    assert.equal(backing.get('yoroxy:bookmarks'), savedBookmarks);
    assert.equal(S.discardUnreadableList('bookmarks'), true);
    assert.equal(backing.has('yoroxy:bookmarks'), false);
    assert.ok(S.addBookmark('https://new.example/', 'New', null),
      'recording resumes after the confirmed discard');
  });

  it('R-UNIT-64: a full quota is reported, and multi-key changes roll back whole', () => {
    const files = SETTINGS_FILES;
    const savedSettings = JSON.stringify({
      theme: 'dark',
      features: { bookmarks: true, closedTabs: true,
        sessionRestore: true, downloads: true },
    });
    const savedBookmarks = JSON.stringify([
      { url: 'https://kept.example/', title: 'Kept', at: 1 },
    ]);
    const savedSession = JSON.stringify({
      tabs: [{ url: 'https://kept.example/', title: 'Kept',
        pinned: false }],
      activeIndex: 0, at: 1,
    });
    const backing = new Map([
      ['yoroxy:settings', savedSettings],
      ['yoroxy:bookmarks', savedBookmarks],
      ['yoroxy:session', savedSession],
    ]);
    let quota = true;
    const storage = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => {
        if (quota) throw new Error('quota');
        backing.set(k, String(v));
      },
      // Deletions succeed under a full quota: the partial-landing
      // shape the transaction must not leave behind.
      removeItem: (k) => { backing.delete(k); },
      get length() { return backing.size; },
      key: (i) => [...backing.keys()][i] ?? null,
    };
    const S = loadWithStorage(storage, ...files).settings;
    assert.equal(S.addBookmark('https://new.example/', 'New', null)
      .persisted, false, 'a memory-only add says so');
    assert.equal(S.restoreBookmark(
      { url: 'https://back.example/', title: 'Back', at: 2 }, 0),
    'restored-unsaved',
    'a memory-only restore says so, not failure or silence');
    assert.ok(S.getBookmarks().some(
      (b) => b.url === 'https://back.example/'),
    'and the bookmark stands in this window');
    assert.equal(
      S.grantPermissions('https://example.com', ['camera'], null),
      'granted-unsaved',
      'a memory-only grant says so, not allow-once or saved');
    assert.ok(S.getPermissions().some(
      (g) => g.origin === 'https://example.com' &&
        g.feature === 'camera'),
    'and the grant stands in this window');
    // The other undo restores name a memory-only landing the
    // same way, as the bookmark restore above does.
    assert.equal(S.restoreClosedTab(
      { url: 'https://back.example/', title: 'Back', at: 2 }, 0),
    'restored-unsaved');
    assert.ok(S.getClosedTabs().some(
      (t) => t.url === 'https://back.example/'),
    'and the closed tab stands in this window');
    assert.equal(S.restoreDownload({
      id: 'dl-back', filename: 'back.txt', url: null,
      source: 'example.com', at: 2,
    }, 0), 'restored-unsaved');
    assert.ok(S.getDownloads().some((d) => d.id === 'dl-back'),
      'and the download stands in this window');
    assert.equal(S.restoreSessionTab(
      { url: 'https://back.example/', title: 'Back' }, 1, false),
    'restored-unsaved');
    assert.ok(S.getSession().tabs.some(
      (t) => t.url === 'https://back.example/'),
    'and the session tab stands in this window');
    // The same entries found already standing are not read
    // as saved: they stand in memory only, and a restore
    // that finds them there says so, as the restore that
    // put them there did. The grant likewise, whether it is
    // granted again or put back by an undo.
    assert.equal(S.restoreBookmark(
      { url: 'https://back.example/', title: 'Back', at: 2 }, 0),
    'restored-unsaved',
    'a standing memory-only bookmark is not a saved one');
    assert.equal(S.restoreClosedTab(
      { url: 'https://back.example/', title: 'Back', at: 2 }, 0),
    'restored-unsaved');
    assert.equal(S.restoreDownload({
      id: 'dl-back', filename: 'back.txt', url: null,
      source: 'example.com', at: 2,
    }, 0), 'restored-unsaved');
    const standingGrant = S.getPermissions().find(
      (g) => g.origin === 'https://example.com');
    assert.deepEqual(plain(S.restorePermissions([standingGrant])),
      { restored: 1, missing: 0, persisted: false },
      'a standing memory-only grant is not a saved one');
    // An engine restored under the full quota names the
    // memory-only landing, as the list restores do.
    const engine = S.addEngine(
      { name: 'Local', template: 'https://local.example/?q=%s' })
      .engine;
    assert.equal(S.deleteEngine(engine.id).ok, true);
    assert.equal(S.restoreEngine(engine, false, 0),
      'restored-unsaved');
    assert.equal(S.recordClosedTab('https://new.example/', 'New'),
      false);
    assert.equal(S.recordDownload(
      { filename: 'a.txt', url: null, source: 'example.com' })
      .persisted, false);
    assert.equal(S.saveSession(
      [{ url: 'https://new.example/', title: 'New' }], 0), false);
    // Turning session restore off must not delete the saved
    // session in storage while the shut gate cannot be saved
    // there.
    assert.equal(S.setSessionRestore(false), false);
    assert.equal(S.load().features.sessionRestore, true,
      'rolled back whole: the switch stands as it did');
    assert.equal(backing.get('yoroxy:session'), savedSession);
    assert.equal(backing.get('yoroxy:bookmarks'), savedBookmarks);
    assert.equal(backing.get('yoroxy:settings'), savedSettings);
    // Import applies whole or not at all; reset deletes first,
    // so under a quota that never frees it stands partial -
    // the confirmed deletions done, the settings write not -
    // and is reported so instead of not applying at all.
    const checked = S.validateImport({
      format: 'yoroxy-export', version: 1,
      settings: { theme: 'light' },
      bookmarks: [{ url: 'https://imported.example/',
        title: 'Imported', at: 2 }],
    });
    assert.equal(checked.ok, true, JSON.stringify(checked.errors));
    assert.deepEqual(plain(S.restoreData(checked.data)),
      { applied: false, persisted: false, partial: false });
    assert.equal(S.load().theme, 'dark');
    assert.equal(backing.get('yoroxy:bookmarks'), savedBookmarks);
    assert.deepEqual(plain(S.reset()),
      { applied: true, persisted: false, partial: true });
    assert.equal(backing.get('yoroxy:settings'), savedSettings,
      'the settings write did not land under the full quota');
    assert.equal(backing.has('yoroxy:bookmarks'), false,
      'the confirmed deletions stand');
    // With room again the same switch-off lands whole.
    quota = false;
    assert.equal(S.setSessionRestore(false), true);
    assert.equal(S.load().features.sessionRestore, false);
    assert.equal(backing.has('yoroxy:session'), false);
  });

  it('R-UNIT-65: damaged, oversize and unknown saved values are kept, not overwritten', () => {
    const files = SETTINGS_FILES;
    const backing = new Map([
      ['yoroxy:settings', JSON.stringify({
        features: { bookmarks: true, closedTabs: true,
          sessionRestore: true, downloads: true },
        permissions: [{ origin: 'https://example.com',
          feature: 'camera', expiresAt: 1e308 }],
      })],
      ['yoroxy:future-list', '[{"url":"https://future.example/"}]'],
    ]);
    const storage = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => { backing.set(k, String(v)); },
      removeItem: (k) => { backing.delete(k); },
      get length() { return backing.size; },
      key: (i) => [...backing.keys()][i] ?? null,
    };
    const Y = loadWithStorage(storage, ...files);
    const S = Y.settings;
    // A grant expiry stated years out stands at most 90 days.
    const grant = S.getPermissions()[0];
    assert.ok(grant.expiresAt <= Date.now() + 90 * 86400000);
    assert.ok(grant.expiresAt > Date.now() + 89 * 86400000);
    // Shape-correct lists whose entries this version would drop
    // are unreadable whole, never an empty list to overwrite.
    for (const raw of [
      '[1,2]',
      JSON.stringify([{ url: 'https://user:secret@example.com/',
        title: 'Creds', at: 1 }]),
      JSON.stringify([{ url: 'https://kept.example/',
        title: 'Kept', at: 1, futureField: true }]),
      JSON.stringify([{ url: 'https://example.com/' +
        'a'.repeat(9000), title: 'Long', at: 1 }]),
    ]) {
      backing.set('yoroxy:bookmarks', raw);
      assert.equal(S.unreadableList('bookmarks'), raw);
      assert.equal(S.addBookmark('https://new.example/', 'New', null), null);
      assert.equal(backing.get('yoroxy:bookmarks'), raw);
    }
    // Past the longest value this version writes: unreadable,
    // and not parsed for the readable projection either.
    const oversize = JSON.stringify([
      { url: 'https://example.com/' + 'a'.repeat(2000000),
        title: 'Huge', at: 1 },
    ]);
    backing.set('yoroxy:bookmarks', oversize);
    assert.equal(S.unreadableList('bookmarks'), oversize);
    assert.deepEqual(plain(S.getBookmarks()), []);
    assert.equal(S.discardUnreadableList('bookmarks'), true);
    // A session whose tabs are all unusable is kept the same way.
    const damagedSession = JSON.stringify({
      tabs: [{ url: 'javascript:alert(1)', title: 'Bad' }],
      activeIndex: 0, at: 1,
    });
    backing.set('yoroxy:session', damagedSession);
    assert.equal(S.unreadableList('sessionRestore'), damagedSession);
    assert.equal(S.saveSession(
      [{ url: 'https://new.example/', title: 'New' }], 0), false);
    assert.equal(backing.get('yoroxy:session'), damagedSession);
    // A saved value this version does not know is named, and
    // reset deletes it with the rest.
    assert.equal(S.unknownStoredKeyCount(), 1);
    assert.equal(S.reset().persisted, true);
    assert.equal(backing.has('yoroxy:future-list'), false);
    assert.equal(S.unknownStoredKeyCount(), 0);
  });

  it('R-UNIT-66: an unsaved change replaced by another window is a reported divergence', () => {
    const files = SETTINGS_FILES;
    const backing = new Map([
      ['yoroxy:settings', JSON.stringify({ theme: 'light' })],
    ]);
    let quota = true;
    const storage = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => {
        if (quota) throw new Error('quota');
        backing.set(k, String(v));
      },
      removeItem: (k) => { backing.delete(k); },
      get length() { return backing.size; },
      key: (i) => [...backing.keys()][i] ?? null,
    };
    const S = loadWithStorage(storage, ...files).settings;
    assert.equal(S.setTheme('dark'), false, 'held in memory only');
    assert.equal(S.load().theme, 'dark');
    assert.equal(S.storageDiverged(), false);
    // Another window saves meanwhile; this window's unsaved
    // change is replaced by the stored value, and that loss is
    // recorded instead of passing silently.
    backing.set('yoroxy:settings', JSON.stringify({ theme: 'system' }));
    assert.equal(S.load().theme, 'system');
    assert.equal(S.storageDiverged(), true);
    // Storage saving again does not by itself clear the
    // record; the next write that reaches storage does, so
    // the warning does not outlive the state it names.
    quota = false;
    assert.equal(S.storageDiverged(), true);
    assert.equal(S.setTheme('dark'), true);
    assert.equal(S.storageDiverged(), false);
  });

  it('R-UNIT-67: wasm compiles once, meta is read once, $io stays in specifiers, stacks clean in one pass', () => {
    const { encode, decode } = load('common/url-codec.js').urlCodec;
    let compiles = 0;
    class CountingModule extends WebAssembly.Module {
      constructor(...args) { compiles++; super(...args); }
    }
    const { SJ } = loadVendor({
      WebAssembly: Object.assign(Object.create(WebAssembly),
        { Module: CountingModule }),
    });
    const wasm = fs.readFileSync(
      new URL('../../../public/scramjet/scramjet.wasm', import.meta.url));
    SJ.setWasm(wasm);
    const { context, meta } = vendorContext(SJ, encode, decode);
    /* The wasm module compiles on the first rewrite and is reused;
     * setWasm drops the rewriters built on the old module, so the
     * next rewrite compiles afresh. */
    SJ.rewriteJs('var a = 1;', '(test)', context, meta, true);
    SJ.rewriteJs('var b = 2;', '(test)', context, meta, true);
    assert.equal(compiles, 1, 'the rewriter wasm compiles once');
    SJ.setWasm(wasm);
    SJ.rewriteJs('var c = 3;', '(test)', context, meta, true);
    assert.equal(compiles, 2, 'setWasm compiles the replacement afresh');

    /* A static import specifier carries $io codec-encoded; a
     * string literal containing the same pattern is the page's
     * data and keeps its value. */
    // Split so the import-graph reader does not take the sample
    // for an edge of this file.
    const imported = SJ.rewriteJs(
      'imp' + 'ort x from "./mod.js";', '(test)', context, meta, true);
    assert.ok(!imported.includes(
      '%24io=' + encodeURIComponent('https://example.com')),
      'no plain $io origin in the specifier: ' + imported);
    const literal = 'const s = "?%24module=module&%24io=' +
      'http%3A%2F%2Fexample.com";';
    assert.ok(SJ.rewriteJs(literal, '(test)', context, meta, true)
      .includes(literal), 'a string literal keeps its value');

    /* One markup rewrite reads the live base and referrer policy
     * once however many addresses it rewrites, a relative base
     * resolves against the document, and only the first base with
     * an href moves it. */
    let baseReads = 0;
    let policyReads = 0;
    const liveMeta = {
      origin: new URL('https://example.com/dir/page'),
      get base() {
        baseReads++;
        return new URL('https://example.com/dir/page');
      },
      get referrerPolicy() { policyReads++; return ''; },
      topFrameName: 'top', parentFrameName: 'parent',
    };
    const html = '<html><head><a href="a.html">1</a>' +
      '<base href="sub/"><a href="b.html">2</a>' +
      '<base href="other/"><a href="c.html">3</a></head><body>' +
      '<a href="x.html">x</a>'.repeat(50) + '</body></html>';
    const out = SJ.rewriteHtml(html, context, liveMeta, {
      loadScripts: false, inline: true,
      source: meta.origin.href, apisource: 'test',
    });
    assert.equal(baseReads, 1, 'the live base is read once');
    assert.equal(policyReads, 1, 'the referrer policy is read once');
    const realHrefs = [...out.matchAll(/href="http:\/\/app\.example\/sj\/ctrl\/frame\/([^"?]+)/g)]
      .map((m) => decode(m[1]));
    assert.equal(realHrefs[0], 'https://example.com/dir/a.html');
    assert.equal(realHrefs[1], 'https://example.com/dir/sub/b.html',
      'a relative base resolves against the document');
    assert.equal(realHrefs[2], 'https://example.com/dir/sub/c.html',
      'the second base does not move the first');

    /* The attribute rules apply in the table's order however
     * the attributes stand in the markup: an iframe's src is
     * judged with its sandbox attribute still standing (the
     * $so=2 mark) before the null rule takes sandbox off, in
     * both attribute orders. The query carrying that mark is
     * serialised as URLSearchParams serialises it, frame
     * names with a space, a plus and non-ASCII included. */
    const frameMeta = {
      origin: new URL('https://example.com/dir/page'),
      base: new URL('https://example.com/dir/page'),
      referrerPolicy: '',
      topFrameName: 'a b/日本', parentFrameName: 'p+q',
    };
    const frames = SJ.rewriteHtml(
      '<iframe sandbox="allow-scripts" src="/f"></iframe>' +
      '<iframe src="/g" sandbox></iframe>',
      context, frameMeta, {
        loadScripts: false, inline: true,
        source: meta.origin.href, apisource: 'test',
      });
    const frameSrcs = [...frames.matchAll(/<iframe[^>]* src="([^"]+)"/g)]
      .map((m) => m[1]);
    assert.equal(frameSrcs.length, 2, frames);
    const expectedQuery = new URLSearchParams([
      ['$tf', 'a b/日本'], ['$pf', 'p+q'], ['$iframe', '1'],
    ]).toString();
    for (const src of frameSrcs) {
      // The serializer writes the query's & separators as
      // &amp; in the attribute, as it writes any & there.
      assert.ok(src.includes(
        '?' + expectedQuery.replaceAll('&', '&amp;') + '&amp;'),
        'the frame query stands as URLSearchParams writes it: ' + src);
      assert.ok(src.includes('%24so=2'),
        'the sandbox mark stands in either attribute order: ' + src);
      assert.ok(!src.includes('example.com'),
        'no plain frame address stands: ' + src);
    }
    assert.ok(!/ sandbox=/.test(frames),
      'the sandbox attribute itself is taken off: ' + frames);
    assert.ok(frames.includes('scramjet-attr-sandbox='),
      'the sandbox original stands only as its stash: ' + frames);

    /* cleanErrors, lifted from the bundle and driven directly:
     * the message line stands even when it names a masked file,
     * masked frame lines drop, a $ pattern in the real address is
     * text rather than a replacement pattern, and a frame with no
     * file name is skipped. */
    const vendor = fs.readFileSync(
      new URL('../../../public/scramjet/scramjet.js', import.meta.url),
      'utf8');
    const start = vendor.indexOf('function o(e,t){\n/* Yoroxy patch: the stack is cleaned');
    assert.ok(start !== -1, 'the cleanErrors patch stands in the bundle');
    const end = vendor.indexOf('},2490(', start);
    const cleaner = vendor.slice(start, end);
    const target = { Error: {} };
    const install = new Function('e', 't', 'i',
      cleaner + '\nreturn o(e, t);');
    install({
      config: { maskedfiles: ['/scramjet/scramjet.js?v=abc'] },
      context: {},
      Trap: () => {},
    }, target, {
      v2: (file) => file.replace(
        'http://app.example/sj/ctrl/frame/~enc',
        () => "https://example.com/$&$'$$/page.js"),
    });
    const frame = (file) => ({ getFileName: () => file });
    const masked = 'http://app.example/scramjet/scramjet.js?v=abc';
    const proxied = 'http://app.example/sj/ctrl/frame/~enc';
    const error = {
      stack: [
        'Error: keep me ' + masked,
        '    at boom (' + proxied + ':3:5)',
        '    at inject (' + masked + ':1:1)',
        '    at boom (' + proxied + ':4:5)',
        '    at native (native)',
      ].join('\n'),
    };
    const cleaned = target.Error.prepareStackTrace(error, [
      frame(proxied), frame(masked), frame(proxied), frame(null),
      frame(undefined),
    ]);
    assert.equal(cleaned, [
      'Error: keep me ' + masked,
      "    at boom (https://example.com/$&$'$$/page.js:3:5)",
      "    at boom (https://example.com/$&$'$$/page.js:4:5)",
      '    at native (native)',
    ].join('\n'));
  });

  it('R-UNIT-68: site is the registrable domain (Public Suffix List), and a default-Lax cookie rides Lax-Allow-Unsafe alone', () => {
    const { SJ } = loadVendor();
    /* Multi-label public suffixes, private ones included, split
     * sites a last-two-labels rule merged; subdomains of one
     * registrable domain, www included, stay one site. */
    const sites = [
      ['https://a.co.uk', 'https://a.co.uk'],
      ['https://b.co.uk', 'https://b.co.uk'],
      ['https://www.a.co.uk', 'https://a.co.uk'],
      ['https://a.github.io', 'https://a.github.io'],
      ['https://x.a.github.io', 'https://a.github.io'],
      ['https://b.github.io', 'https://b.github.io'],
      ['https://www.example.com', 'https://example.com'],
      ['https://www.a.example.com', 'https://example.com'],
      ['https://b.example.com', 'https://example.com'],
      ['https://co.uk', 'https://co.uk'],
      ['http://localhost:8080', 'http://localhost'],
      ['http://127.0.0.1:8080', 'http://127.0.0.1'],
      /* Wildcard and exception rules: b.ck is a public suffix,
       * www.ck is registrable by exception. */
      ['https://a.b.ck', 'https://a.b.ck'],
      ['https://www.ck', 'https://www.ck'],
      ['https://a.www.ck', 'https://www.ck'],
      ['https://a.city.kawasaki.jp', 'https://city.kawasaki.jp'],
    ];
    for (const [origin, site] of sites) {
      assert.equal(SJ.yoroxySiteOfOrigin(origin), site, origin);
    }
    assert.equal(SJ.yoroxySiteOfOrigin('not a url'), null);
    assert.equal(SJ.yoroxySiteOfOrigin(null), null);

    /* The registrable-domain judge itself, lifted from the
     * bundle: a hostname handed to it directly in upper case
     * is judged as the lower-case host it names, not as a
     * different site the multi-label rules do not match. */
    const bundle = fs.readFileSync(
      new URL('../../../public/scramjet/scramjet.js', import.meta.url),
      'utf8');
    const pslStart = bundle.indexOf('let yoroxyPslData=');
    const pslEnd = bundle.indexOf('function yoroxySiteOfOrigin', pslStart);
    assert.ok(pslStart !== -1 && pslEnd !== -1,
      'the public suffix data and judge stand in the bundle');
    const registrable = new Function(
      bundle.slice(pslStart, pslEnd) +
      '\nreturn yoroxyRegistrableDomain;')();
    assert.equal(registrable('WWW.A.CO.UK'), 'a.co.uk');
    assert.equal(registrable('X.A.GITHUB.IO'), 'a.github.io');
    assert.equal(registrable('WWW.EXAMPLE.COM.'), 'example.com');
    assert.equal(registrable('www.a.co.uk'), 'a.co.uk');

    /* A cookie naming no SameSite is default-Lax: the
     * Lax-Allow-Unsafe set carries it and SameSite=None with
     * Secure, never an explicit Lax or Strict cookie. */
    const jar = new SJ.CookieJar();
    const url = new URL('https://example.com/');
    for (const cookie of [
      'c-default=x; Path=/',
      'c-lax=x; Path=/; SameSite=Lax',
      'c-strict=x; Path=/; SameSite=Strict',
      'c-none=x; Path=/; SameSite=None; Secure',
    ]) jar.setCookies(cookie, url);
    const names = (cookie) => cookie.split('; ').filter(Boolean)
      .map((part) => part.split('=')[0]).sort();
    assert.deepEqual(names(jar.getCookies(url, false, 'lax-unsafe')),
      ['c-default', 'c-none']);
    assert.deepEqual(names(jar.getCookies(url, false, 'lax')),
      ['c-default', 'c-lax', 'c-none']);
    assert.deepEqual(names(jar.getCookies(url, false, 'cross-site')),
      ['c-none']);
    assert.deepEqual(names(jar.getCookies(url, false, 'strict')),
      ['c-default', 'c-lax', 'c-none', 'c-strict']);
  });
  it('R-UNIT-72: removeMember judges presence by descriptor, a throwing getter stopping nothing after it', () => {
    const patch = fs.readFileSync(
      new URL('container/scramjet-patch.js', JS), 'utf8');
    const start = patch.indexOf('function removeMember(target, key) {');
    assert.ok(start !== -1, 'removeMember stands in the patch');
    const end = patch.indexOf('\n    }\n', start);
    assert.ok(end !== -1, 'removeMember body closes');
    const removeMember = new Function(
      'objectGetOwnPropertyDescriptor', 'objectGetPrototypeOf',
      'objectDefineProperty',
      patch.slice(start, end + 7) + '\nreturn removeMember;')(
      Object.getOwnPropertyDescriptor, Object.getPrototypeOf,
      Object.defineProperty);

    /* An own accessor whose getter throws, standing
     * non-configurable so deletion leaves it: the removal
     * reads no value, throws nothing, and the member after
     * it in the same section is still removed. */
    const proto = {};
    Object.defineProperty(proto, 'throwing', {
      configurable: false, enumerable: true,
      get() { throw new Error('getter read'); },
    });
    proto.after = function () {};
    removeMember(proto, 'throwing');
    removeMember(proto, 'after');
    assert.equal('after' in proto, false,
      'the removal after a throwing getter still runs');

    /* An inherited accessor is shadowed with undefined
     * without its getter running. */
    let reads = 0;
    const base = {};
    Object.defineProperty(base, 'inherited', {
      configurable: true, enumerable: true,
      get() { reads++; return {}; },
    });
    const child = Object.create(base);
    removeMember(child, 'inherited');
    assert.equal(reads, 0, 'the inherited getter never runs');
    assert.equal(child.inherited, undefined,
      'the inherited member stands shadowed undefined');
    assert.ok(Object.getOwnPropertyDescriptor(child, 'inherited'),
      'the shadow stands on the target itself');

    /* A member the browser does not have is left absent,
     * never defined into being; one standing undefined as
     * a non-configurable data member is left as it stands,
     * no shadow defined over it. */
    const bare = {};
    Object.defineProperty(bare, 'standing', {
      value: undefined, writable: true, enumerable: true,
      configurable: false,
    });
    removeMember(bare, 'absent');
    assert.equal('absent' in bare, false,
      'an absent member stays absent');
    removeMember(bare, 'standing');
    assert.deepEqual(
      Object.getOwnPropertyDescriptor(bare, 'standing'),
      { value: undefined, writable: true, enumerable: true,
        configurable: false },
      'a member standing undefined keeps its descriptor');
    removeMember(null, 'anything');
  });

  it('R-UNIT-73: an internal page forwards the shell chords, repeats included', () => {
    const posted = [];
    const listeners = {};
    const parent = {
      location: { href: 'http://app.example/container.html' },
      document: {
        getElementById: (id) => (id === 'ui' ? { tagName: 'IFRAME' } : {}),
      },
      postMessage: (m) => posted.push(m),
    };
    const page = {
      crypto: webcrypto,
      addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
      location: {
        pathname: '/internal/settings.html',
        origin: 'http://app.example',
        href: 'http://app.example/internal/settings.html',
      },
      parent,
    };
    const context = pageRealm(page, {
      setTimeout,
      clearTimeout,
      document: {
        baseURI: 'http://app.example/internal/settings.html',
        getElementById: () => null,
      },
    });
    runScripts(context, ['common/config.js', 'common/shortcut-keys.js',
      'common/shell-client.js']);
    const key = (ev) => {
      posted.length = 0;
      const event = {
        isTrusted: true, isComposing: false, keyCode: 0, repeat: false,
        altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
        key: '', code: '', preventDefault() {}, stopPropagation() {},
        ...ev,
      };
      for (const fn of listeners.keydown || []) fn(event);
      return posted.map((p) => p.action + (p.index ? ':' + p.index : ''))
        .join(',');
    };
    /* The zoom, interface-zoom and find chords are the shared
     * readers' (common/shortcut-keys.js); zoom and find-stepping
     * repeat on a held key, opening find, printing, reloading
     * and the Alt chords do not. */
    const cases = [
      [{ ctrlKey: true, key: '=', code: 'Equal' }, 'zoomIn'],
      [{ ctrlKey: true, key: '=', code: 'Equal', repeat: true }, 'zoomIn'],
      [{ ctrlKey: true, key: '0', code: 'Digit0' }, 'zoomReset'],
      [{ altKey: true, key: '-', code: 'Minus', repeat: true },
        'interfaceZoomOut'],
      [{ ctrlKey: true, key: 'f', code: 'KeyF' }, 'find'],
      [{ ctrlKey: true, key: 'f', code: 'KeyF', repeat: true }, ''],
      [{ ctrlKey: true, shiftKey: true, key: 'F', code: 'KeyF' }, ''],
      [{ ctrlKey: true, shiftKey: true, key: 'G', code: 'KeyG',
        repeat: true }, 'findPrev'],
      [{ key: 'F3', code: 'F3', shiftKey: true, repeat: true }, 'findPrev'],
      [{ ctrlKey: true, key: 'p', code: 'KeyP' }, 'print'],
      [{ ctrlKey: true, key: 'p', code: 'KeyP', repeat: true }, ''],
      [{ key: 'F5', code: 'F5' }, 'reload'],
      [{ key: 'F5', code: 'F5', repeat: true }, ''],
      [{ altKey: true, shiftKey: true, key: 'T', code: 'KeyT' },
        'reopenClosed'],
      [{ altKey: true, key: '3', code: 'Digit3' }, 'activateAt:3'],
      [{ ctrlKey: true, altKey: true, key: '=', code: 'Equal' }, ''],
    ];
    for (const [ev, want] of cases) {
      assert.equal(key(ev), want, JSON.stringify(ev));
    }
  });

  it('R-UNIT-74: an origin label decoding to a bidi or separator character stands in punycode', () => {
    const { displayOrigin, displayHost } = load(
      'common/text.js', 'common/origin-display.js').originDisplay;
    assert.equal(displayOrigin('https://example.com'),
      'https://example.com');
    assert.equal(displayOrigin('https://xn--wgv71a.example'),
      'https://\u65e5\u672c.example (https://xn--wgv71a.example)',
      'a plain internationalised label is shown decoded');
    assert.equal(displayHost('example.com'), 'example.com');
    assert.equal(displayHost('xn--wgv71a.example'),
      '\u65e5\u672c.example (xn--wgv71a.example)',
      'a host is shown decoded with the exact host after it, ' +
      'no scheme spelled for it');
    assert.equal(displayHost('xn--evil-ud7a.example'),
      'xn--evil-ud7a.example',
      'a bidi-decoding host label stands in punycode');
    assert.equal(displayHost('example.com', '8443'),
      'example.com:8443');
    assert.equal(displayHost('xn--wgv71a.example', '8443'),
      '\u65e5\u672c.example:8443 (xn--wgv71a.example:8443)',
      'a port stands on both spellings, not after the ' +
      'parenthesis where it would name the exact host alone');
    /* A subdomain label is its owner's to choose: one decoding
     * to a direction override, an isolate, a zero-width
     * character or a dot-equivalent separator is not decoded
     * into the prompt, where it would reorder or re-split the
     * exact origin beside it. */
    for (const origin of [
      'https://xn--evil-ud7a.example', // U+202E + evil
      'https://xn--ab-g4t.example', // a + U+202E + b
      'https://xn--x-wlnk.example', // U+2066 x U+2069
      'https://xn--evil-9oa4398b.example', // e-acute + U+200B + evil
      'https://xn--b-9fa5827a.example', // e-acute + U+3002 + b
    ]) {
      assert.equal(displayOrigin(origin), origin, origin);
    }
  });

  it('R-UNIT-75: persistence: a tombstone over a known absence is not unflushed, and a standing text flushes without a write', () => {
    // A deletion that lands over a value that could not be
    // read leaves a tombstone over a known absence: once
    // storage can be read again, nothing stands unflushed
    // under it, for the settings value and a list alike.
    const backing = new Map();
    let unreadable = false;
    const storage = {
      getItem: (k) => {
        if (unreadable) throw new Error('unreadable');
        return backing.has(k) ? backing.get(k) : null;
      },
      setItem: (k, v) => { backing.set(k, String(v)); },
      removeItem: (k) => { backing.delete(k); },
    };
    const Y = loadWithStorage(storage,
      'common/config.js', 'common/settings/persistence.js');
    const P = Y.settingsPersistence;
    assert.equal(P.isPersistent(), true);
    unreadable = true;
    assert.equal(P.discardRaw(), true,
      'the deletion reached storage');
    assert.equal(P.removeKey('yoroxy:bookmarks'), true);
    unreadable = false;
    assert.equal(P.readRaw(), null);
    assert.equal(P.readKey('yoroxy:bookmarks'), null);
    assert.equal(P.isPersistent(), true,
      'a tombstone over a known absence is not unflushed');

    // A text storage already holds is not written again,
    // for the settings value as for a list: the standing
    // flush answers saved without a setItem, and proves
    // nothing about the next write.
    let writes = 0;
    const quotaStorage = {
      getItem: (k) => (k === 'yoroxy:settings' ? 'same'
        : k === 'yoroxy:bookmarks' ? 'same-list' : null),
      setItem: () => { writes++; throw new Error('quota'); },
      removeItem: () => {},
    };
    const Y2 = loadWithStorage(quotaStorage,
      'common/config.js', 'common/settings/persistence.js');
    const P2 = Y2.settingsPersistence;
    const writesBefore = writes;
    assert.equal(P2.writeRaw('same'), true,
      'the standing settings text is saved as it stands');
    assert.equal(P2.writeKey('yoroxy:bookmarks', 'same-list'), true,
      'the standing list text likewise');
    assert.equal(writes, writesBefore,
      'neither standing flush attempted a write');
    assert.equal(P2.isPersistent(), false,
      'a standing flush does not prove writes land');
    assert.equal(P2.writeRaw('different'), false,
      'a different text is still attempted and refused');
  });

  it('R-UNIT-76: bookmark bar: Escape is the pending edit form layer wherever focus stands', () => {
    const elements = {};
    const makeElement = (id) => {
      const el = {
        id: id || '',
        children: [],
        hidden: false,
        disabled: false,
        value: '',
        title: '',
        className: '',
        tabIndex: 0,
        handlers: {},
        attrs: {},
        style: {},
        appendChild(child) { this.children.push(child); return child; },
        setAttribute(k, v) { this.attrs[k] = v; },
        getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
        removeAttribute(k) { delete this.attrs[k]; },
        addEventListener(type, fn) { this.handlers[type] = fn; },
        getBoundingClientRect: () => ({
          left: 0, right: 100, top: 0, bottom: 20,
          width: 100, height: 20,
        }),
        getClientRects: () => [{}],
        contains(other) {
          return other === this || this.children.includes(other);
        },
        focus() { documentFake.activeElement = this; },
        select() {},
        remove() {},
      };
      Object.defineProperty(el, 'textContent', {
        get() { return this._text || ''; },
        set(v) { this._text = v; if (v === '') this.children = []; },
      });
      return el;
    };
    const documentFake = {
      baseURI: 'http://app.example/shell-ui.html',
      activeElement: null,
      getElementById(id) {
        if (!elements[id]) elements[id] = makeElement(id);
        return elements[id];
      },
      createElement: () => makeElement(''),
      addEventListener: () => {},
    };
    const winHandlers = {};
    const win = {
      crypto: webcrypto,
      innerWidth: 1000,
      innerHeight: 700,
      addEventListener: (type, fn) => { winHandlers[type] = fn; },
    };
    const context = pageRealm(win, { document: documentFake });
    runScripts(context, ['common/config.js', 'ui/bookmark-bar.js']);
    const Y = win.Yoroxy;
    Y.icons = { svg: () => '' };
    Y.storedAddress = { storableUrl: (url) => url,
      bookmarkEditRefusalText: () => 'address refused' };
    let menuItems = null;
    let menuOpts = null;
    Y.ui.permissionPromptOpen = () => false;
    Y.ui.contextMenuKey = () => null;
    Y.ui.showContextMenu = (x, y, items, opts) => {
      menuItems = items; menuOpts = opts;
    };
    Y.ui.hideContextMenu = () => {};
    const sent = [];
    const bar = Y.ui.createBookmarkBar({
      send: (...args) => sent.push(args),
    });
    assert.equal(bar.closeEdit(), false,
      'no form standing: Escape is not the form layer');
    bar.setBookmarks([{ kind: 'bookmark', id: '',
      url: 'https://a.example/', title: 'A', parent: '' }]);
    const itemButton = elements['bookmark-items'].children[0];
    itemButton.handlers.contextmenu({
      preventDefault: () => {}, clientX: 0, clientY: 0,
    });
    // Delete deletes a saved entry and carries the danger
    // kind a deleting button carries; the items that delete
    // nothing do not.
    assert.equal(
      menuItems.filter((item) => item.danger)
        .map((item) => item.label).join(','),
      'Delete', 'only Delete is a danger menu item');
    menuItems.find((item) => item.label === 'Edit…').action();
    assert.equal(elements['bookmark-edit'].hidden, false,
      'the edit form stands');
    // Type a name and save, and the container does not
    // answer yet: the form is locked pending. Escape is
    // consumed by its layer - it neither closes the form
    // nor falls through to stopping the load - wherever
    // focus stands, as with focus in the form itself.
    elements['bookmark-edit-title'].value = 'A renamed';
    elements['bookmark-edit-title'].handlers.input();
    elements['bookmark-edit-save'].handlers.click();
    assert.equal(sent.length, 1, 'the save was sent');
    assert.equal(elements['bookmark-edit-title'].disabled, true,
      'the pending form is locked');
    documentFake.activeElement =
      documentFake.getElementById('address');
    assert.equal(bar.closeEdit(), true,
      'pending: Escape is the form layer');
    assert.equal(elements['bookmark-edit'].hidden, false,
      'and the form stands until the answer lands');
    // A late answer naming another bookmark (the star
    // popup's edit landing after this form opened) neither
    // closes this form nor names its refusal in it.
    bar.editResult({ ok: false, url: 'https://other.example/',
      address: '', message: 'That folder is no longer saved.' });
    assert.equal(elements['bookmark-edit'].hidden, false,
      'another bookmark\'s answer leaves the form standing');
    assert.equal(elements['bookmark-edit-title'].disabled, true,
      'and still pending its own answer');
    // The folder form does not replace the pending edit
    // form either: its answer's form stands locked.
    bar.setBookmarks([
      { kind: 'folder', id: 'dev', url: '', title: 'Dev',
        parent: '' },
      { kind: 'bookmark', id: '', url: 'https://a.example/',
        title: 'A', parent: '' },
    ]);
    elements['bookmark-items'].children[0].handlers.contextmenu({
      preventDefault: () => {}, clientX: 0, clientY: 0,
    });
    assert.equal(
      menuItems.filter((item) => item.danger)
        .map((item) => item.label).join(','),
      'Delete', 'only folder Delete is a danger menu item');
    menuItems.find((item) => item.label === 'Rename…').action();
    assert.equal(elements['bookmark-edit'].hidden, false,
      'renaming a folder does not hide the pending edit form');
    // The container's address refusal (the address was
    // bookmarked meanwhile) marks the address invalid, as
    // the form's own refusal does; a folder refusal does not.
    bar.editResult({ ok: false, url: 'https://a.example/',
      address: '', message: 'address refused' });
    assert.equal(elements['bookmark-edit'].hidden, false,
      'the refused edit form stands');
    assert.equal(
      elements['bookmark-edit-address'].getAttribute('aria-invalid'),
      'true', 'the address refusal marks the address invalid');
    bar.editResult({ ok: true, url: 'https://a.example/',
      address: 'https://a.example/', message: '' });
    assert.equal(elements['bookmark-edit'].hidden, true,
      'the answer closes the form');
    assert.equal(bar.closeEdit(), false,
      'no form standing again');
    // Move to folder: the folder the bookmark stands in is
    // checked, and choosing it again sends no move (which
    // would reorder it to that folder's end).
    bar.setBookmarks([
      { kind: 'folder', id: 'dev', url: '', title: 'Dev',
        parent: '' },
      { kind: 'folder', id: 'docs', url: '', title: 'Docs',
        parent: 'dev' },
      { kind: 'bookmark', id: '', url: 'https://a.example/',
        title: 'A', parent: 'dev' },
    ]);
    const devButton = elements['bookmark-items'].children[0];
    devButton.handlers.click({});
    const panel = elements['bookmark-panels'].children[0];
    const aRow = panel.children.find(
      (row) => row.__nodeKey === 'b:https://a.example/');
    aRow.handlers.contextmenu({
      preventDefault: () => {}, clientX: 0, clientY: 0,
    });
    menuItems.find(
      (item) => item.label === 'Move to folder…').action();
    const sentBefore = sent.length;
    const devItem = menuItems.find(
      (item) => item.label.trim() === 'Dev');
    assert.equal(devItem.checked, true,
      'the standing folder is checked');
    assert.equal(devItem.radio, true,
      'the standing folder is one radio choice of one');
    assert.equal(menuOpts.focusChecked, true,
      'the move menu opens on the standing folder');
    devItem.action();
    assert.equal(sent.length, sentBefore,
      'choosing the standing folder moves nothing');
    menuItems.find(
      (item) => item.label.trim() === 'Docs').action();
    assert.equal(sent.length, sentBefore + 1,
      'choosing another folder moves it there');
    // A new folder at the entry cap is refused in the
    // folder form, draft standing, as the popup refuses
    // it before offering a phantom folder: nothing is
    // sent for the container to refuse over a closed form.
    bar.setBookmarks(Array.from(
      { length: Y.config.MAX_BOOKMARKS }, (_, i) => ({
        kind: 'bookmark', id: '',
        url: `https://filler-${i}.example/`, title: 'F',
        parent: '',
      })));
    elements['bookmark-bar'].handlers.contextmenu({
      target: { closest: () => null },
      preventDefault: () => {}, clientX: 0, clientY: 0,
    });
    menuItems.find(
      (item) => item.label === 'Add folder…').action();
    assert.equal(elements['bookmark-folder-edit'].hidden, false,
      'the folder form stands');
    elements['bookmark-folder-name'].value = 'Draft folder';
    const sentAtCap = sent.length;
    elements['bookmark-folder-save'].handlers.click();
    assert.equal(sent.length, sentAtCap,
      'the capped folder save sends nothing');
    assert.equal(elements['bookmark-folder-edit'].hidden, false,
      'the capped folder form stands');
    assert.match(elements['bookmark-folder-error'].textContent,
      /bookmark limit is reached/,
      'the cap is named in the form');
    assert.equal(elements['bookmark-folder-name'].value,
      'Draft folder', 'with its draft');
    elements['bookmark-folder-cancel'].handlers.click();

    // The bar ground's menu hands focus back to a control
    // that can take it, never the bar itself: the control
    // focus stood on, or the bar's first item with focus
    // nowhere standing.
    const toasts = [];
    Y.ui.toast = (opts) => toasts.push(opts.message);
    bar.setBookmarks([{ kind: 'bookmark', id: '',
      url: 'https://a.example/', title: 'A', parent: '' }]);
    documentFake.activeElement =
      documentFake.getElementById('address');
    elements['bookmark-bar'].handlers.contextmenu({
      target: { closest: () => null },
      preventDefault: () => {}, clientX: 0, clientY: 0,
    });
    assert.equal(menuOpts.returnFocus.id, 'address',
      'the bar menu returns focus where it stood');
    documentFake.activeElement = null;
    elements['bookmark-bar'].handlers.contextmenu({
      target: { closest: () => null },
      preventDefault: () => {}, clientX: 0, clientY: 0,
    });
    assert.equal(menuOpts.returnFocus,
      elements['bookmark-items'].children[0],
      'with focus nowhere, the bar menu returns to its first item');
    // A list change under the bar menu closes it, as under
    // an item menu, instead of leaving it over a return
    // control the rebuild removed.
    let menuHidden = 0;
    Y.ui.contextMenuKey = () => 'bookmark-bar';
    Y.ui.hideContextMenu = () => { menuHidden++; };
    bar.setBookmarks([{ kind: 'bookmark', id: '',
      url: 'https://b.example/', title: 'B', parent: '' }]);
    assert.equal(menuHidden, 1,
      'a changed list closes the bar menu');
    Y.ui.contextMenuKey = () => null;

    // The star popup's draft stands when the list goes
    // unreadable under it: Done and Remove refuse in place
    // instead of closing over the refusal and losing the
    // typed name, as the edit and folder forms stand.
    bar.setBookmarks([{ kind: 'bookmark', id: '',
      url: 'https://a.example/', title: 'A', parent: '' }]);
    bar.openPopup('https://a.example/');
    elements['bookmark-popup-name'].value = 'Draft name';
    const sentBeforePopup = sent.length;
    bar.setBookmarks([{ kind: 'bookmark', id: '',
      url: 'https://a.example/', title: 'A', parent: '' }],
      'The saved bookmarks could not be read whole.');
    elements['bookmark-popup-done'].handlers.click();
    assert.equal(elements['bookmark-popup'].hidden, false,
      'the blocked popup stands on Done');
    assert.equal(elements['bookmark-popup-name'].value,
      'Draft name', 'with its draft');
    assert.equal(sent.length, sentBeforePopup,
      'the blocked Done sends no edit');
    elements['bookmark-popup-remove'].handlers.click();
    assert.equal(elements['bookmark-popup'].hidden, false,
      'the blocked popup stands on Remove');
    assert.equal(sent.length, sentBeforePopup,
      'the blocked Remove sends no delete');
    assert.ok(toasts.some((m) => m.includes('could not be read')),
      'the blocked popup names the refusal');
    bar.setBookmarks([{ kind: 'bookmark', id: '',
      url: 'https://a.example/', title: 'A', parent: '' }], '');
    elements['bookmark-popup-done'].handlers.click();
    assert.equal(elements['bookmark-popup'].hidden, true,
      'once readable, Done closes the popup');
    assert.equal(sent.length, sentBeforePopup + 1,
      'and the draft lands as one edit');

    // A panel placed for a larger window is clamped whole
    // into the window as it shrinks, anchor standing or not.
    bar.setBookmarks([
      { kind: 'folder', id: 'dev', url: '', title: 'Dev',
        parent: '' },
      { kind: 'bookmark', id: '', url: 'https://a.example/',
        title: 'A', parent: 'dev' },
    ]);
    elements['bookmark-items'].children[0].handlers.click({});
    const devPanel = elements['bookmark-panels'].children.at(-1);
    devPanel.offsetHeight = 50;
    devPanel.style.left = '500px';
    devPanel.style.top = '500px';
    win.innerWidth = 400;
    win.innerHeight = 300;
    winHandlers.resize();
    assert.equal(devPanel.style.left, '292px',
      'the panel stands whole in the narrower window');
    assert.equal(devPanel.style.top, '242px',
      'the panel stands whole in the shorter window');
    bar.setBookmarks([{ kind: 'bookmark', id: '',
      url: 'https://a.example/', title: 'A', parent: '' }]);
    bar.openPopup('https://a.example/');
    elements['bookmark-popup'].offsetWidth = 100;
    elements['bookmark-popup'].offsetHeight = 50;
    elements['bookmark-popup'].style.right = '500px';
    elements['bookmark-popup'].style.top = '500px';
    winHandlers.resize();
    assert.equal(elements['bookmark-popup'].style.right, '292px',
      'the popup stands whole in the narrower window');
    assert.equal(elements['bookmark-popup'].style.top, '242px',
      'the popup stands whole in the shorter window');
    // Its new-folder field makes it taller: it is clamped
    // whole again at once, not only at the next resize.
    elements['bookmark-popup'].offsetHeight = 290;
    elements['bookmark-popup-folder'].options = [];
    elements['bookmark-popup-new-folder'].handlers.click();
    assert.equal(elements['bookmark-popup'].style.top, '8px',
      'the taller popup stands whole in the window');
    elements['bookmark-popup-done'].handlers.click();

    // Editing a bookmark filed in a folder: cancelling
    // lands focus on that folder's bar button, not the
    // bar's first item, and any field's change takes a
    // standing refusal down, as in the manager's editor.
    bar.setBookmarks([
      { kind: 'bookmark', id: '', url: 'https://b.example/',
        title: 'B', parent: '' },
      { kind: 'folder', id: 'dev', url: '', title: 'Dev',
        parent: '' },
      { kind: 'bookmark', id: '', url: 'https://a.example/',
        title: 'A', parent: 'dev' },
    ]);
    elements['bookmark-edit-folder'].options = [];
    elements['bookmark-folder-parent'].options = [];
    const devBtn = elements['bookmark-items'].children[1];
    devBtn.handlers.click({});
    const aPanelRow = elements['bookmark-panels'].children.at(-1)
      .children.find((row) =>
        row.__nodeKey === 'b:https://a.example/');
    aPanelRow.handlers.contextmenu({
      preventDefault: () => {}, clientX: 0, clientY: 0,
    });
    menuItems.find((item) => item.label === 'Edit…').action();
    assert.equal(elements['bookmark-edit'].hidden, false,
      'the nested edit form stands');
    elements['bookmark-edit-error'].hidden = false;
    elements['bookmark-edit-error'].textContent = 'refused';
    elements['bookmark-edit-address']
      .setAttribute('aria-invalid', 'true');
    elements['bookmark-edit-folder'].handlers.change();
    assert.equal(elements['bookmark-edit-error'].hidden, true,
      'choosing a folder takes the refusal down');
    assert.equal(elements['bookmark-edit-address']
      .getAttribute('aria-invalid'), null,
    'and its invalid mark with it');
    // Escape in the edit form closes that form, even with
    // the star popup standing over another bookmark.
    bar.openPopup('https://b.example/');
    elements['bookmark-edit'].handlers.keydown({
      key: 'Escape', preventDefault: () => {},
      stopPropagation: () => {},
    });
    assert.equal(elements['bookmark-edit'].hidden, true,
      'Escape closes the edit form it stood in');
    assert.equal(elements['bookmark-popup'].hidden, false,
      'the standing popup is not the layer it took');
    assert.equal(documentFake.activeElement, devBtn,
      'cancelling a filed bookmark lands on its folder');
    elements['bookmark-popup-done'].handlers.click();

    // The folder form's save says Add for a new folder, as
    // the manager's editor does, and Save for a rename;
    // cancelling a nested rename lands on its parent.
    elements['bookmark-bar'].handlers.contextmenu({
      target: { closest: () => null },
      preventDefault: () => {}, clientX: 0, clientY: 0,
    });
    menuItems.find(
      (item) => item.label === 'Add folder…').action();
    assert.equal(elements['bookmark-folder-save'].textContent,
      'Add', 'a new folder is added, not saved');
    elements['bookmark-folder-cancel'].handlers.click();
    devBtn.handlers.contextmenu({
      preventDefault: () => {}, clientX: 0, clientY: 0,
    });
    menuItems.find((item) => item.label === 'Rename…').action();
    assert.equal(elements['bookmark-folder-save'].textContent,
      'Save', 'a rename is saved');
    elements['bookmark-folder-cancel'].handlers.click();
    assert.equal(documentFake.activeElement, devBtn,
      'cancelling a folder rename lands back on it');

    // Move to folder is a submenu: it says so, its panel
    // anchor names the panel it controls, and returning
    // from the submenu reopens the item menu on that item.
    devBtn.handlers.click({});
    const devPanel2 = elements['bookmark-panels'].children.at(-1);
    assert.equal(devPanel2.id, 'bookmark-panel-0',
      'the folder panel stands named');
    assert.equal(devBtn.getAttribute('aria-controls'),
      'bookmark-panel-0',
      'its anchor controls that panel');
    const aRow2 = devPanel2.children.find(
      (row) => row.__nodeKey === 'b:https://a.example/');
    aRow2.handlers.contextmenu({
      preventDefault: () => {}, clientX: 0, clientY: 0,
    });
    const moveItem = menuItems.find(
      (item) => item.label === 'Move to folder…');
    assert.equal(moveItem.submenu, true,
      'Move to folder opens a submenu and says so');
    moveItem.action();
    assert.equal(typeof menuOpts.onBack, 'function',
      'the submenu can return to its parent menu');
    menuOpts.onBack();
    assert.equal(menuOpts.focusLabel, 'Move to folder…',
      'returning lands focus back on the submenu item');

    // A typed draft is not thrown away by opening another
    // editor over it: the standing form keeps it.
    const bBtn = elements['bookmark-items'].children[0];
    bBtn.handlers.contextmenu({
      preventDefault: () => {}, clientX: 0, clientY: 0,
    });
    menuItems.find((item) => item.label === 'Edit…').action();
    elements['bookmark-edit-title'].value = 'Draft B';
    devBtn.handlers.contextmenu({
      preventDefault: () => {}, clientX: 0, clientY: 0,
    });
    menuItems.find((item) => item.label === 'Rename…').action();
    assert.equal(elements['bookmark-edit'].hidden, false,
      'the dirty edit form stands');
    assert.equal(elements['bookmark-edit-title'].value, 'Draft B',
      'with its draft');
    assert.equal(elements['bookmark-folder-edit'].hidden, true,
      'the folder form does not replace it');
    assert.ok(toasts.some((m) => m.includes('its draft stands')),
      'and the refusal is named');
    elements['bookmark-edit-cancel'].handlers.click();

    // The star popup's new folder, named and filed before
    // the container's answer comes back: the rename and
    // the filing are sent behind its creation, not dropped
    // for a folder the list has not shown yet, and no
    // false "no longer saved" is named.
    bar.openPopup('https://b.example/');
    assert.equal(
      elements['bookmark-btn'].getAttribute('aria-expanded'),
      'true', 'the star stands expanded over its popup');
    elements['bookmark-popup-folder'].options = [];
    const sentBeforeNewFolder = sent.length;
    elements['bookmark-popup-new-folder'].handlers.click();
    const created = sent.slice(sentBeforeNewFolder)
      .find((entry) => entry[0] === 'addFolder');
    assert.ok(created, 'the new folder creation was sent');
    elements['bookmark-popup-folder-name'].value = 'Typed folder';
    const toastsBeforeDone = toasts.length;
    elements['bookmark-popup-done'].handlers.click();
    const afterDone = sent.slice(sentBeforeNewFolder);
    assert.ok(afterDone.some((entry) =>
      entry[0] === 'renameFolder' &&
      entry[1].id === created[1].id &&
      entry[2].title === 'Typed folder'),
    'the typed folder name lands behind the creation');
    assert.ok(afterDone.some((entry) =>
      entry[0] === 'edit' &&
      entry[2].parent === created[1].id),
    'and the bookmark is filed into it');
    assert.ok(!toasts.slice(toastsBeforeDone)
      .some((m) => m.includes('no longer saved')),
    'with no false gone-folder refusal');
    assert.equal(
      elements['bookmark-btn'].getAttribute('aria-expanded'),
      'false', 'the star stands collapsed again');
  });

  it('R-UNIT-77: bookmark folders nest, move, delete with undo, and a pre-folder list reads as the bar', () => {
    const data = new Map();
    data.set('yoroxy:bookmarks', JSON.stringify([
      { url: 'https://a.example/', title: 'A', at: 1 },
      { url: 'https://b.example/', title: 'B', at: 2 },
    ]));
    const storage = {
      getItem: (k) => (data.has(k) ? data.get(k) : null),
      setItem: (k, v) => data.set(k, String(v)),
      removeItem: (k) => data.delete(k),
      key: (i) => [...data.keys()][i] ?? null,
      get length() { return data.size; },
    };
    const Y = loadWithStorage(storage, ...SETTINGS_FILES);
    const S = Y.settings;
    // The pre-folder list is the bar, in order.
    assert.deepEqual(plain(S.getBookmarkNodes()).map((n) => n.title),
      ['A', 'B']);
    const dev = S.createBookmarkFolder('Dev', null, 'dev');
    assert.equal(dev.id, 'dev');
    const docs = S.createBookmarkFolder('Docs', 'dev', 'docs');
    assert.equal(docs.parent, 'dev', 'folders nest');
    assert.equal(S.createBookmarkFolder('Again', null, 'dev'), null,
      'a folder id stands once');
    assert.equal(S.addBookmark('https://c.example/', 'C', 'docs').parent,
      'docs');
    assert.equal(S.addBookmark('https://c.example/', 'C2', null).existing,
      true, 'an address is bookmarked once, wherever it stands');
    // Move B into Dev, then reorder the bar.
    assert.equal(S.moveBookmarkNode(
      { url: 'https://b.example/' }, 'dev', 0), true);
    assert.deepEqual(plain(S.getBookmarkNodes())
      .filter((n) => (n.parent || '') === 'dev')
      .map((n) => n.title), ['B', 'Docs']);
    assert.equal(S.moveBookmarkNode({ folderId: 'dev' }, 'docs'), null,
      'a folder cannot move into its own subtree');
    assert.equal(S.moveBookmarkNode(
      { url: 'https://a.example/' }, 'missing'), null,
      'a move into no folder refuses');
    // Rename and sort.
    assert.equal(S.renameBookmarkFolder('docs', 'Guides').title,
      'Guides');
    S.addBookmark('https://z.example/', 'Zoo', null);
    assert.equal(S.sortBookmarks(null), true);
    assert.deepEqual(plain(S.getBookmarkNodes())
      .filter((n) => !n.parent).map((n) => n.title),
      ['Dev', 'A', 'Zoo'], 'sort puts folders first, then by name');
    // Delete a folder with its contents, then undo it whole.
    const deleted = S.deleteBookmarkFolder('dev');
    assert.equal(deleted.removed.length, 4);
    assert.deepEqual(plain(S.getBookmarks()).map((b) => b.title),
      ['A', 'Zoo']);
    assert.equal(S.restoreBookmarkNodes(deleted.removed), 'restored');
    assert.deepEqual(plain(S.getBookmarks())
      .map((b) => [b.title, b.parent || '']).sort(),
      [['A', ''], ['B', 'dev'], ['C', 'docs'], ['Zoo', '']],
      'the undo puts every bookmark back in its folder');
    assert.equal(S.featureCount('bookmarks'), 4,
      'the count is bookmarks, not folders');
    // Export carries the tree; import reads it back, and a
    // pre-folder export imports as the bar.
    const exported = plain(S.exportData());
    assert.equal(exported.bookmarks
      .filter((b) => b.folder).length, 2);
    const checked = S.validateImport(exported);
    assert.equal(checked.ok, true, JSON.stringify(checked.errors));
    assert.equal(checked.counts.bookmarks, 4);
    const legacy = S.validateImport({
      format: 'yoroxy-export', version: 1, settings: {},
      bookmarks: [{ url: 'https://old.example/', title: 'Old', at: 1 }],
      closedTabs: [], downloads: [], session: null,
    });
    assert.equal(legacy.ok, true, JSON.stringify(legacy.errors));
    assert.equal(legacy.data.bookmarks[0].parent, undefined);
    const cyclic = S.validateImport({
      format: 'yoroxy-export', version: 1, settings: {},
      bookmarks: [
        { id: 'x', folder: true, title: 'X', at: 1, parent: 'y' },
        { id: 'y', folder: true, title: 'Y', at: 1, parent: 'x' },
      ],
      closedTabs: [], downloads: [], session: null,
    });
    assert.equal(cyclic.ok, false, 'a folder cycle is refused');
    assert.equal(checked.counts.bookmarkFolders, 2,
      'the import counts folders beside bookmarks');
    // A folder carrying an address, and a bookmark carrying
    // a folder id, are refused rather than silently
    // dropping the stated field.
    for (const bad of [
      [{ id: 'x', folder: true, title: 'X', at: 1,
        url: 'https://x.example/' }],
      [{ url: 'https://x.example/', title: 'X', at: 1, id: 'x' }],
      [{ url: 'https://x.example/', title: 'X', at: 1,
        folder: false }],
    ]) {
      assert.equal(S.validateImport({
        format: 'yoroxy-export', version: 1, settings: {},
        bookmarks: bad, closedTabs: [], downloads: [],
        session: null,
      }).ok, false, JSON.stringify(bad));
    }
    // A folder undo whose id stands again over another
    // folder is not that folder restored.
    const gone = S.deleteBookmarkFolder('dev');
    S.createBookmarkFolder('Other', null, 'dev');
    assert.equal(S.restoreBookmarkNodes(gone.removed), null,
      'another folder under the id is not the undo restored');
    assert.equal(S.deleteBookmarkFolder('dev').removed.length >= 1,
      true);
    // A bulk merge at the cap whose snapshot names a child
    // before its folder roots the child instead of writing
    // a list whose parent names no folder (which would
    // read damaged and refuse every later change).
    const S2 = load(...SETTINGS_FILES).settings;
    for (let i = 0; i < 199; i++) {
      S2.addBookmark(`https://filler-${i}.example/`, 'F', null);
    }
    const merged = plain(S2.restoreFeature({
      feature: 'bookmarks',
      list: [
        { url: 'https://kid.example/', title: 'Kid', at: 1,
          parent: 'late' },
        { id: 'late', folder: true, title: 'Late', at: 1 },
      ],
    }, false));
    assert.deepEqual(merged,
      { restored: 1, missing: 1, persisted: true });
    const kid = plain(S2.getBookmarkNodes())
      .find((n) => n.url === 'https://kid.example/');
    assert.equal(kid.parent, undefined,
      'the child stands at the root, its folder missing');
    assert.equal(S2.listBlockedText('bookmarks'), '',
      'the merged list still reads whole');
    // Filing by edit lands at the folder's end, as drag,
    // Move to folder and the folder picker do - not at
    // the place the old flat position names.
    S.createBookmarkFolder('Tail', null, 'tail');
    S.addBookmark('https://d.example/', 'D', 'tail');
    S.updateBookmark('https://z.example/', {
      title: 'Zoo', url: 'https://z.example/', parent: 'tail',
    });
    assert.deepEqual(plain(S.getBookmarkNodes())
      .filter((n) => n.parent === 'tail').map((n) => n.title),
      ['D', 'Zoo'], 'an edit filing into a folder appends there');
  });
});
