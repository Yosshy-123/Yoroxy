/*
 * Unit tests for the tab registry and traversal scripts. No browser:
 * each script is evaluated in a bare vm context, as in browser-units.spec.mjs.
 *
 * R-UNIT-06  container/tab-registry.js   the list of tabs and its lookups
 * R-UNIT-07  container/tab-traversal.js  Back / Forward for one tab
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { pollUntil } from '../../support/stable.mjs';

const JS = new URL('../../../public/assets/js/', import.meta.url);

function load(...files) {
  const win = {};
  const context = vm.createContext({ window: win, console, URL, setTimeout, clearTimeout });
  for (const f of files) vm.runInContext(fs.readFileSync(new URL(f, JS), 'utf8'), context, { filename: fileURLToPath(new URL(f, JS)) });
  return win.Yoroxy;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ids = (reg) => Array.from(reg.list(), (t) => t.id); // an array of this realm, comparable by deepEqual

describe('tab registry', () => {
  it('R-UNIT-06: insertion position, lookups, window names, removal and moves', () => {
    const Y = load('common/config.js', 'container/tab-registry.js');
    const reg = Y.tabRegistry.create();
    for (const id of ['a', 'b', 'c']) reg.insert({ id }, {});
    assert.deepEqual(ids(reg), ['a', 'b', 'c'], 'no options: appended');

    reg.insert({ id: 'd' }, { index: 1 });
    reg.insert({ id: 'e' }, { index: 99 });
    reg.insert({ id: 'f' }, { index: -5 });
    assert.deepEqual(ids(reg), ['f', 'a', 'd', 'b', 'c', 'e'], 'an index is clamped into range');

    const reg2 = Y.tabRegistry.create();
    for (const id of ['a', 'b', 'c']) reg2.insert({ id }, {});
    reg2.insert({ id: 'x', openerId: 'a' }, { openerId: 'a' });
    reg2.insert({ id: 'y', openerId: 'a' }, { openerId: 'a' });
    assert.deepEqual(ids(reg2), ['a', 'x', 'y', 'b', 'c'], 'a spawned tab goes after the opener and the tabs it already spawned');
    reg2.insert({ id: 'z' }, { openerId: 'gone' });
    assert.equal(ids(reg2).at(-1), 'z', 'an unknown opener: appended');

    assert.equal(reg2.indexOf('b'), 3);
    assert.equal(reg2.indexOf('nope'), -1);
    assert.equal(reg2.find('b').id, 'b');
    assert.equal(reg2.find('nope'), null);

    const named = { id: 'n1', name: 'w', groupId: 'g1' };
    reg2.insert(named, {});
    assert.equal(reg2.findByName('w', 'g1'), named);
    assert.equal(reg2.findByName('w', 'g2'), null, 'a name only resolves inside its opener group');
    assert.equal(reg2.findByName('w'), null, 'no group, no resolution');
    assert.equal(reg2.findByName('other', 'g1'), null);
    assert.equal(reg2.findByName('constructor', 'g1'), null, 'names are not looked up in the prototype');
    const newer = { id: 'n2', name: 'w', groupId: 'g1' };
    reg2.insert(newer, {});
    assert.equal(reg2.findByName('w', 'g1'), named, 'a name already taken in the group keeps pointing at its first tab');
    reg2.remove('n1');
    assert.equal(reg2.findByName('w', 'g1'), newer, 'removing the owner promotes the next tab carrying the name');
    reg2.remove('n2');
    assert.equal(reg2.findByName('w', 'g1'), null, 'with no bearer left, the name resolves to nothing');

    // Renaming moves the mapping, promotes a same-named tab left
    // behind, and caps the stored name at 200 characters.
    const first = { id: 'r1', name: 'old', groupId: 'g1' };
    const second = { id: 'r2', name: 'old', groupId: 'g1' };
    reg2.insert(first, {});
    reg2.insert(second, {});
    reg2.rename(first, 'new');
    assert.equal(reg2.findByName('new', 'g1'), first, 'the new name resolves to the renamed tab');
    assert.equal(reg2.findByName('old', 'g1'), second, 'the old name promotes the tab still carrying it');
    reg2.rename(first, 'x'.repeat(250));
    assert.equal(first.name.length, 200, 'names are capped at 200 characters');
    assert.equal(reg2.findByName('x'.repeat(200), 'g1'), first);
    reg2.rename(first, null);
    assert.equal(first.name, null);
    assert.equal(reg2.findByName('x'.repeat(200), 'g1'), null, 'renaming to nothing drops the mapping');
    reg2.remove('r1');
    reg2.remove('r2');

    reg2.insert({ id: 'i1', kind: 'internal', internalName: 'settings' }, {});
    reg2.insert({ id: 'w1', kind: 'web', internalName: 'settings' }, {});
    assert.equal(reg2.findInternal('settings').id, 'i1');
    assert.equal(reg2.findInternal('newtab'), null);

    assert.equal(reg2.remove('nope'), -1);
    assert.equal(reg2.remove('x'), 1, 'remove returns the index the tab had');

    const reg3 = Y.tabRegistry.create();
    for (const id of ['a', 'b', 'c', 'd']) reg3.insert({ id }, {});
    assert.equal(reg3.move('a', 99), true);
    assert.deepEqual(ids(reg3), ['b', 'c', 'd', 'a'], 'moved past the end: last');
    assert.equal(reg3.move('a', -3), true);
    assert.deepEqual(ids(reg3), ['a', 'b', 'c', 'd'], 'moved before the start: first');
    assert.equal(reg3.move('c', 1), true);
    assert.deepEqual(ids(reg3), ['a', 'c', 'b', 'd']);
    assert.equal(reg3.move('nope', 0), false);
  });

  it('R-UNIT-06: pinned tabs lead the list and no insert or move crosses the boundary', () => {
    const Y = load('container/tab-registry.js');
    const reg = Y.tabRegistry.create();
    for (const id of ['a', 'b', 'c']) reg.insert({ id }, {});

    assert.equal(reg.setPinned('c', true), true);
    assert.deepEqual(ids(reg), ['c', 'a', 'b'], 'pinning moves the tab to the pinned region');
    assert.equal(reg.setPinned('c', true), false, 'pinning a pinned tab changes nothing');
    assert.equal(reg.pinnedCount(), 1);
    reg.insert({ id: 'p', pinned: true }, { index: 99 });
    assert.deepEqual(ids(reg), ['c', 'p', 'a', 'b'], 'a pinned insert lands at the end of the pinned region');
    reg.insert({ id: 'u' }, { index: 0 });
    assert.deepEqual(ids(reg), ['c', 'p', 'u', 'a', 'b'], 'an unpinned insert cannot enter the pinned region');
    reg.insert({ id: 'v', openerId: 'c' }, { openerId: 'c' });
    assert.deepEqual(ids(reg), ['c', 'p', 'v', 'u', 'a', 'b'], 'a tab spawned by a pinned tab opens after the pinned region');

    assert.equal(reg.move('a', 0), true);
    assert.deepEqual(ids(reg), ['c', 'p', 'a', 'v', 'u', 'b'], 'an unpinned move stops at the boundary');
    assert.equal(reg.move('c', 99), true);
    assert.deepEqual(ids(reg), ['p', 'c', 'a', 'v', 'u', 'b'], 'a pinned move stops at the boundary');

    assert.equal(reg.setPinned('p', false), true);
    assert.deepEqual(ids(reg), ['c', 'p', 'a', 'v', 'u', 'b'], 'unpinning lands at the start of the unpinned region');
    assert.equal(reg.setPinned('nope', true), false);
  });

  it('R-UNIT-06: tabForWindow finds the tab of a nested frame and stops on odd parents', () => {
    const Y = load('container/tab-registry.js');
    const reg = Y.tabRegistry.create();
    const top1 = {};
    const top2 = {};
    reg.insert({ id: 't1', iframe: { contentWindow: top1 } }, {});
    reg.insert({ id: 't2', iframe: { contentWindow: top2 } }, {});
    const nested = { parent: { parent: top2 } };
    assert.equal(reg.tabForWindow(top1).id, 't1');
    assert.equal(reg.tabForWindow(nested).id, 't2', 'a frame inside a frame of the tab');
    assert.equal(reg.tabForWindow({ parent: null }), null);
    const self = {};
    self.parent = self;
    assert.equal(reg.tabForWindow(self), null, 'a window that is its own parent ends the search');
    const hostile = { get parent() { throw new Error('cross-origin'); } };
    assert.equal(reg.tabForWindow(hostile), null, 'a parent that cannot be read ends the search');
    assert.equal(reg.tabForWindow(null), null);
    assert.equal(Y.tabRegistry.frameWindow({ iframe: { get contentWindow() { throw new Error('gone'); } } }), null);
    assert.equal(Y.tabRegistry.frameWindow({ iframe: { contentWindow: top1 } }), top1);
  });
});

describe('tab traversal', () => {
  function setup(win = {}) {
    const Y = load('common/config.js', 'common/stored-address.js', 'common/url-utils.js', 'container/tab-history.js', 'container/tab-registry.js', 'container/tab-traversal.js');
    const calls = { navigate: [], refresh: 0, update: 0 };
    const traversal = Y.tabTraversal.create({
      navigate: (_tab, desc) => calls.navigate.push(JSON.parse(JSON.stringify(desc))),
      refresh: () => { calls.refresh++; },
      emitUpdate: () => { calls.update++; },
    });
    const tab = { closed: false, history: Y.tabHistory.create(), iframe: { contentWindow: win } };
    return { Y, calls, traversal, tab };
  }

  it('R-UNIT-07: a step to another document loads its URL; no step, or a closed tab, does nothing', () => {
    const { calls, traversal, tab } = setup();
    assert.equal(traversal.traverse(tab, -1), false, 'empty history');
    tab.history.observe('https://a.test/', {});
    tab.history.observe('https://b.test/', {});
    // A timed-out load still standing is superseded by the step:
    // its record, replacement intent included, must not attach
    // to a landing after the traversal.
    tab.lateLoad = { url: 'https://b.test/', targetIndex: -1, replaceToken: 5 };
    tab.replaceNavToken = 5;
    assert.equal(traversal.traverse(tab, -1), true);
    assert.equal(tab.lateLoad, null, 'the step drops the late load');
    assert.equal(tab.replaceNavToken, 0, 'and its replacement mark');
    assert.deepEqual(calls.navigate, [{ kind: 'web', url: 'https://a.test/', via: 'url' }]);
    assert.equal(traversal.traverse(tab, -1), false, 'already heading for the first entry');
    assert.equal(calls.navigate.length, 1);
    assert.equal(traversal.traverse({ ...tab, closed: true }, 1), false, 'a closed tab');
  });

  it('R-UNIT-07: a step inside the document goes through the browser; the URL is loaded only if that does not settle', async () => {
    const keys = [];
    const win = { navigation: { traverseTo: (k) => { keys.push(k); return { committed: Promise.resolve(), finished: Promise.resolve() }; } } };
    const first = setup(win);
    first.tab.history.observe('https://a.test/', { key: 'k1' });
    first.tab.history.observe('https://a.test/#x', { sameDocument: true, key: 'k2' });
    // A native same-document step loads nothing through the
    // shell, so it too drops a standing late load.
    first.tab.lateLoad = { url: 'https://a.test/#x', targetIndex: -1, replaceToken: 5 };
    first.tab.replaceNavToken = 5;
    assert.equal(first.traversal.traverse(first.tab, -1), true);
    assert.equal(first.tab.lateLoad, null);
    assert.equal(first.tab.replaceNavToken, 0);
    assert.deepEqual(keys, ['k1'], 'the entry is traversed natively');
    assert.deepEqual([first.calls.refresh, first.calls.update, first.calls.navigate.length], [1, 1, 0], 'nothing is loaded yet');
    // Fixed wait past the 400ms native-traversal deadline
    // (NATIVE_TRAVERSAL_WAIT_MS in tab-traversal.js): the fallback is
    // time-based, so only elapsed time can show that it fired.
    await sleep(500);
    assert.deepEqual(first.calls.navigate, [{ kind: 'web', url: 'https://a.test/', via: 'url' }], 'it did not settle: the URL is loaded');

    const settled = setup({ navigation: { traverseTo: () => ({}) } });
    settled.tab.history.observe('https://a.test/', { key: 'k1' });
    settled.tab.history.observe('https://a.test/#x', { sameDocument: true, key: 'k2' });
    assert.equal(settled.traversal.traverse(settled.tab, -1), true);
    settled.tab.history.observe('https://a.test/', { type: 'traverse', sameDocument: true, key: 'k1' });
    // Same fixed wait past the 400ms deadline as above: a traversal that
    // settled in time must still not load the URL after it.
    await sleep(500);
    assert.equal(settled.calls.navigate.length, 0, 'it settled in time: nothing more to load');

    const rejected = setup({ navigation: { traverseTo: () => ({ committed: Promise.reject(new Error('no')), finished: Promise.resolve() }) } });
    rejected.tab.history.observe('https://a.test/', { key: 'k1' });
    rejected.tab.history.observe('https://a.test/#x', { sameDocument: true, key: 'k2' });
    rejected.traversal.traverse(rejected.tab, -1);
    await pollUntil(() => rejected.calls.navigate.length, (n) => n === 1, {
      timeoutMs: 5000,
      message: 'a refused traversal loads the URL at once',
    });
    assert.equal(rejected.calls.navigate.length, 1, 'a refused traversal loads the URL at once');
  });

  it('R-UNIT-07: without the Navigation API history.go is used, and with neither the URL is loaded', () => {
    const gone = [];
    const viaHistory = setup({ history: { go: (d) => gone.push(d) } });
    viaHistory.tab.history.observe('https://a.test/', {});
    viaHistory.tab.history.observe('https://a.test/#x', { sameDocument: true });
    assert.equal(viaHistory.traversal.traverse(viaHistory.tab, -1), true);
    assert.deepEqual(gone, [-1]);

    const neither = setup({});
    neither.tab.history.observe('https://a.test/', {});
    neither.tab.history.observe('https://a.test/#x', { sameDocument: true });
    assert.equal(neither.traversal.traverse(neither.tab, -1), true);
    assert.deepEqual(neither.calls.navigate, [{ kind: 'web', url: 'https://a.test/', via: 'url' }]);
  });

  it('R-UNIT-07: quick steps inside the document compose; an opposite step waits for the landing', async () => {
    const gone = [];
    const { calls, traversal, tab } = setup({ history: { go: (d) => gone.push(d) } });
    tab.history.observe('https://a.test/', {});
    tab.history.observe('https://a.test/#1', { sameDocument: true });
    tab.history.observe('https://a.test/#2', { sameDocument: true });
    tab.history.observe('https://a.test/#3', { sameDocument: true });
    // Three Backs before any lands: each is queued on the
    // browser's own history, none loads the URL.
    traversal.traverse(tab, -1);
    traversal.traverse(tab, -1);
    traversal.traverse(tab, -1);
    assert.deepEqual(gone, [-1, -1, -1]);
    assert.equal(calls.navigate.length, 0);
    // A Forward against the flight is held until it lands (the
    // browser drops an opposite go issued mid-traversal), then
    // issued as its own step.
    traversal.traverse(tab, 1);
    assert.deepEqual(gone, [-1, -1, -1], 'the opposite step is not issued yet');
    tab.history.observe('https://a.test/', { type: 'traverse', sameDocument: true });
    await pollUntil(() => gone.length, (n) => n === 4, {
      timeoutMs: 5000,
      message: 'the held Forward is issued once the flight lands',
    });
    assert.deepEqual(gone, [-1, -1, -1, 1]);
    assert.equal(calls.navigate.length, 0);

    // A document already known to traverse natively gets no
    // fallback deadline: a slow landing is not reloaded over.
    const known = setup({ history: { go: () => {} } });
    known.tab.history.observe('https://a.test/', {});
    known.tab.history.observe('https://a.test/#x', { sameDocument: true });
    known.tab.nativeTraversalWorks = true;
    known.traversal.traverse(known.tab, -1);
    await sleep(500);
    assert.equal(known.calls.navigate.length, 0);
  });

  it('R-UNIT-07: a same-document step the browser will not traverse moves in place, and later steps do not wait again', async () => {
    const Y = load('common/config.js', 'common/stored-address.js', 'common/url-utils.js', 'container/tab-history.js', 'container/tab-registry.js', 'container/tab-traversal.js');
    const gone = [];
    const moved = [];
    const navigated = [];
    const tab = {
      closed: false,
      history: Y.tabHistory.create(),
      iframe: { contentWindow: { history: { go: (d) => gone.push(d) } } },
    };
    const traversal = Y.tabTraversal.create({
      navigate: (_tab, desc) => navigated.push(desc.url),
      refresh: () => {},
      emitUpdate: () => {},
      sameDocumentMove: (_tab, url) => {
        moved.push(url);
        tab.history.observe(url, { type: 'traverse', sameDocument: true });
        return true;
      },
    });
    tab.history.observe('https://a.test/', {});
    tab.history.observe('https://a.test/#x', { sameDocument: true });
    // The native step never lands (the launcher's about:blank
    // window): the fallback moves the showing document in place
    // instead of loading the entry's URL over the step, so the
    // forward entry survives.
    assert.equal(traversal.traverse(tab, -1), true);
    await pollUntil(() => moved.length, (n) => n === 1, {
      timeoutMs: 5000,
      message: 'the fallback moves in place',
    });
    assert.deepEqual(moved, ['https://a.test/']);
    assert.deepEqual(navigated, [], 'nothing is loaded');
    assert.equal(tab.history.canGoForward(), true, 'forward survives');
    assert.equal(tab.nativeTraversalFails, true);
    // The next step in this document moves in place at once: no
    // native attempt, no wait with the address bar behind.
    assert.equal(traversal.traverse(tab, 1), true);
    assert.deepEqual(moved, ['https://a.test/', 'https://a.test/#x']);
    assert.deepEqual(gone, [-1], 'only the first step tried the browser');
    assert.deepEqual(navigated, []);
  });

  it('R-UNIT-07: describeUrl reopens web URLs as typed, and internal addresses as their page', () => {
    const { Y } = setup();
    assert.deepEqual(JSON.parse(JSON.stringify(Y.tabTraversal.describeUrl('https://a.test/p?q=1'))), { kind: 'web', url: 'https://a.test/p?q=1', via: 'url' });
    assert.equal(Y.tabTraversal.describeUrl('yoroxy://newtab').kind, 'internal');
    assert.equal(Y.tabTraversal.describeUrl('').kind, 'none');
  });
});
