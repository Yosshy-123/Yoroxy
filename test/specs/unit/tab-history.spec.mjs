/*
 * Unit tests for the per-tab navigation history (container/tab-history.js).
 * Pure logic, so no browser: the module is evaluated in a bare vm context.
 * Test IDs: T-06u.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const configUrl = new URL('../../../public/assets/js/common/config.js', import.meta.url);
const textUrl = new URL('../../../public/assets/js/common/text.js', import.meta.url);
const sourceUrl = new URL('../../../public/assets/js/container/tab-history.js', import.meta.url);
const configSource = fs.readFileSync(configUrl, 'utf8');
const textSource = fs.readFileSync(textUrl, 'utf8');
const source = fs.readFileSync(sourceUrl, 'utf8');

function newHistory(snapshot) {
  const win = {};
  const context = vm.createContext({ window: win, structuredClone });
  // tab-history.js reads its URL cap from config.js at load time and
  // truncates with common/text.js, as in the container bundle, so
  // both load first.
  // Real paths as filenames, so a failure names the real file.
  vm.runInContext(configSource, context, { filename: fileURLToPath(configUrl) });
  vm.runInContext(textSource, context, { filename: fileURLToPath(textUrl) });
  vm.runInContext(source, context, { filename: fileURLToPath(sourceUrl) });
  return win.Yoroxy.tabHistory.create(snapshot);
}

const state = (h) => [h.canGoBack(), h.canGoForward()];
/* the URL a traversal step heads for (or null when there is none) */
const url = (step) => (step ? step.url : null);

describe('tab history', () => {
  it('T-06u1: starts empty and records navigations', () => {
    const h = newHistory();
    assert.deepEqual(state(h), [false, false]);
    assert.equal(url(h.beginTraversal(-1)), null);
    h.observe('a');
    assert.deepEqual(state(h), [false, false]);
    h.observe('b');
    assert.deepEqual(state(h), [true, false]);
  });

  it('T-06u2: ignores an empty URL and the URL it is already at (reload)', () => {
    const h = newHistory();
    h.observe('a');
    h.observe('');
    h.observe('a');
    assert.deepEqual(state(h), [false, false]);
  });

  it('T-06u3: back / forward move through entries and report the target URL', () => {
    const h = newHistory();
    ['a', 'b', 'c'].forEach((u) => h.observe(u));
    assert.equal(url(h.beginTraversal(-1)), 'b');
    h.observe('b');
    assert.deepEqual(state(h), [true, true]);
    assert.equal(url(h.beginTraversal(-1)), 'a');
    h.observe('a');
    assert.deepEqual(state(h), [false, true]);
    assert.equal(url(h.beginTraversal(1)), 'b');
    h.observe('b');
    assert.equal(url(h.beginTraversal(1)), 'c');
    h.observe('c');
    assert.deepEqual(state(h), [true, false]);
  });

  it('T-06u4: a traversal that redirects replaces the entry instead of adding one', () => {
    const h = newHistory();
    ['a', 'b'].forEach((u) => h.observe(u));
    assert.equal(url(h.beginTraversal(-1)), 'a');
    h.observe('a-redirected');
    assert.deepEqual(state(h), [false, true]);
    assert.equal(url(h.beginTraversal(1)), 'b');
  });

  it('T-06u5: a new navigation after going back drops the forward entries', () => {
    const h = newHistory();
    ['a', 'b', 'c'].forEach((u) => h.observe(u));
    h.beginTraversal(-1);
    h.observe('b');
    h.observe('d');
    assert.deepEqual(state(h), [true, false]);
    assert.equal(url(h.beginTraversal(-1)), 'b');
  });

  it('T-06u6: returning to an earlier URL by navigating is a new entry, not a back step', () => {
    const h = newHistory();
    ['a', 'b', 'a'].forEach((u) => h.observe(u));
    assert.deepEqual(state(h), [true, false]);
    assert.equal(url(h.beginTraversal(-1)), 'b');
  });

  it('T-06u7: repeated traversal requests before the load settles compose', () => {
    const h = newHistory();
    ['a', 'b', 'c', 'd'].forEach((u) => h.observe(u));
    assert.equal(url(h.beginTraversal(-1)), 'c');
    assert.deepEqual(state(h), [true, true]); // measured from the target, before anything settled
    assert.equal(url(h.beginTraversal(-1)), 'b');
    assert.equal(url(h.beginTraversal(-1)), 'a');
    assert.deepEqual(state(h), [false, true]);
    assert.equal(url(h.beginTraversal(-1)), null); // already heading for the first entry
    h.observe('a');
    assert.deepEqual(state(h), [false, true]);
    assert.equal(url(h.beginTraversal(1)), 'b');
  });

  it('T-06u8: Back availability follows the position, not the loading state', () => {
    const h = newHistory();
    ['a', 'b'].forEach((u) => h.observe(u));
    h.beginTraversal(-1);
    assert.deepEqual(state(h), [false, true]); // at the start as soon as the step began
    h.cancelTraversal();
    assert.deepEqual(state(h), [true, false]);
  });

  it('T-06u9: a step reports its distance from the committed entry', () => {
    const h = newHistory();
    ['a', 'b', 'c'].forEach((u) => h.observe(u));
    assert.equal(h.beginTraversal(-2).delta, -2);
    h.cancelTraversal();
    h.beginTraversal(-1);
    assert.equal(h.beginTraversal(-1).delta, -2); // second step while the first is in flight
  });

  it('T-06u10: entries made without a page load share a document; a step between them is same-document', () => {
    const h = newHistory();
    h.observe('/spa');
    h.observe('/spa/one', { sameDocument: true, key: 'k1' });
    h.observe('/spa/two', { sameDocument: true, key: 'k2' });
    const back = h.beginTraversal(-1);
    assert.deepEqual([back.url, back.key, back.sameDocument], ['/spa/one', 'k1', true]);
    h.observe('/spa/one', { type: 'traverse', sameDocument: true, key: 'k1' });
    assert.deepEqual(state(h), [true, true]);
    h.cancelTraversal();
    h.observe('/other'); // a new document
    assert.equal(h.beginTraversal(-1).sameDocument, false); // leaves the document /spa/one was in
    h.cancelTraversal();
    assert.equal(h.beginTraversal(-2).sameDocument, false);
  });

  it('T-06u11: steps while one is in flight compose on the same document', () => {
    const h = newHistory();
    h.observe('/spa');
    h.observe('/spa/one', { sameDocument: true });
    h.observe('/spa/two', { sameDocument: true });
    assert.equal(h.beginTraversal(-1).sameDocument, true);
    // A second quick step still targets the standing document:
    // it composes on the browser's history instead of loading.
    assert.equal(h.beginTraversal(-1).sameDocument, true);
    // The intermediate landing is progress toward the target,
    // not a navigation of the page's own.
    assert.equal(h.pendingProgress('/spa/one'), true);
    assert.equal(h.pendingProgress('/spa'), false, 'the target itself settles, it is not progress');
    assert.equal(h.pendingProgress('/elsewhere'), false);
    // Back then Forward cancels out on the standing entry.
    h.observe('/spa', { type: 'traverse', sameDocument: true });
    assert.equal(h.beginTraversal(1).sameDocument, true);
    assert.equal(h.beginTraversal(-1).sameDocument, true);
    assert.equal(h.pendingProgress('/spa/one'), true, 'either neighbour is the excursion');
  });

  it('T-06u12: a replacement rewrites the current entry, a reload changes nothing', () => {
    const h = newHistory();
    h.observe('a');
    h.observe('b');
    h.observe('b2', { type: 'replace' }); // location.replace, a redirect
    assert.deepEqual(state(h), [true, false]);
    assert.equal(url(h.beginTraversal(-1)), 'a');
    h.observe('a');
    assert.equal(url(h.beginTraversal(1)), 'b2');
    h.observe('b2');
    h.observe('b2', { type: 'reload' });
    assert.deepEqual(state(h), [true, false]);
  });

  it('T-06u13: a move made by someone else (page history.back, the browser) moves the position', () => {
    const h = newHistory();
    ['a', 'b', 'c'].forEach((u) => h.observe(u));
    h.observe('b', { type: 'traverse' }); // not through beginTraversal
    assert.deepEqual(state(h), [true, true]);
    h.observe('a', { type: 'traverse' });
    assert.deepEqual(state(h), [false, true]);
    assert.equal(url(h.beginTraversal(1)), 'b'); // nothing was pushed or dropped
    h.cancelTraversal();
    h.observe('c', { type: 'traverse' });
    assert.deepEqual(state(h), [true, false]);
  });

  it('T-06u14: a traverse that matches no entry is a new entry', () => {
    const h = newHistory();
    ['a', 'b'].forEach((u) => h.observe(u));
    h.observe('zzz', { type: 'traverse' });
    assert.deepEqual(state(h), [true, false]);
    assert.equal(url(h.beginTraversal(-1)), 'b');
  });

  it('T-06u15: the same URL twice in a stack stays two distinct entries', () => {
    const h = newHistory();
    h.observe('a');
    h.observe('b');
    h.observe('a');
    assert.deepEqual(state(h), [true, false]);
    assert.equal(url(h.beginTraversal(-1)), 'b');
    h.observe('b');
    assert.equal(url(h.beginTraversal(-1)), 'a');
    h.observe('a');
    assert.deepEqual(state(h), [false, true], 'the first "a" is a different entry from the last one');
  });

  it('T-06u16: a snapshot starts a new history at the same position (duplicate tab)', () => {
    const h = newHistory();
    ['a', 'b', 'c'].forEach((u) => h.observe(u));
    h.beginTraversal(-1);
    h.observe('b');
    const copy = newHistory(h.snapshot());
    assert.deepEqual(state(copy), [true, true]);
    assert.equal(url(copy.beginTraversal(-1)), 'a');
    copy.observe('a');
    assert.deepEqual(state(h), [true, true]); // the original is untouched
    copy.observe('b'); // loading the duplicate's current URL is not a new entry
  });

  it('T-06u17: a cancelled traversal leaves the position unchanged', () => {
    const h = newHistory();
    ['a', 'b'].forEach((u) => h.observe(u));
    assert.equal(url(h.beginTraversal(-1)), 'a');
    h.cancelTraversal();
    h.observe('c');
    assert.deepEqual(state(h), [true, false]);
    assert.equal(url(h.beginTraversal(-1)), 'b');
  });

  it('T-06u18: cannot go past either end', () => {
    const h = newHistory();
    ['a', 'b'].forEach((u) => h.observe(u));
    assert.equal(url(h.beginTraversal(1)), null);
    assert.equal(url(h.beginTraversal(-2)), null);
  });

  it('T-06u19: identity judgements use the full URL, past any display cap', () => {
    const h = newHistory();
    const long = 'https://a.test/' + 'x'.repeat(9000) + '?a=1';
    const other = 'https://a.test/' + 'x'.repeat(9000) + '?a=2';
    h.observe(long);
    h.observe('https://b.test/');
    assert.equal(h.matchesCurrent('https://b.test/'), true);
    assert.equal(h.matchesCurrent(long), false);
    const step = h.beginTraversal(-1);
    assert.equal(step.url, long, 'the entry keeps the URL past the display cap');
    assert.equal(h.matchesPending(long), true, 'the step target is itself, however long');
    assert.equal(h.matchesPending(other), false,
      'a URL differing only past the display cap is a different URL');
    assert.equal(h.matchesPending(long.slice(0, 8192)), false,
      'the capped display form is not the URL');
    assert.equal(h.matchesAt(step.index, long), true);
    assert.equal(h.matchesAt(step.index, other), false);
  });

  it('T-06u20: entries keep their history state, cloned, and a forced entry stacks on the same URL', () => {
    const h = newHistory();
    h.observe('a', { state: null });
    const pushed = { step: 'route' };
    h.observe('b', { state: pushed });
    pushed.step = 'mutated';
    const back = h.beginTraversal(-1);
    assert.equal(back.url, 'a');
    assert.equal(back.state, null);
    const forward = h.beginTraversal(1);
    assert.equal(forward.url, 'b');
    assert.deepEqual(forward.state, { step: 'route' },
      'the entry state is the state as pushed, not as later mutated');
    // A replaceState refreshes the current entry's state.
    h.observe('b', { type: 'replace', state: { step: 'replaced' } });
    h.beginTraversal(-1);
    assert.deepEqual(h.beginTraversal(1).state, { step: 'replaced' });
    h.observe('b'); // the traversal lands
    // A new document at the same URL is its own entry when forced.
    h.observe('b', { entry: true, state: null });
    assert.equal(url(h.beginTraversal(-1)), 'b');
    assert.equal(url(h.beginTraversal(-1)), 'a');
  });

  it('T-06u21: a report from the committed entry while a step is in flight keeps the step', () => {
    const h = newHistory();
    h.observe('a', { state: { n: 0 } });
    h.observe('b', { sameDocument: true, state: { n: 1 } });
    h.observe('c', { sameDocument: true, state: { n: 2 } });
    assert.equal(url(h.beginTraversal(-1)), 'b');
    // Same tick as the step: pushState from c. The step lands on
    // b and the pushed entry joins the forward chain behind c.
    h.observe('x', { type: 'push', sameDocument: true, fromCommitted: true, state: { n: 99 } });
    assert.equal(h.pendingIndex(), 1, 'the step still stands');
    h.observe('b', { type: 'traverse', sameDocument: true });
    assert.equal(h.snapshot().urls.join(','), 'a,b,c,x');
    assert.equal(url(h.beginTraversal(1)), 'c');
    h.observe('c', { type: 'traverse', sameDocument: true });
    const fwd = h.beginTraversal(1);
    assert.deepEqual([fwd.url, fwd.state], ['x', { n: 99 }]);
    h.observe('x', { type: 'traverse', sameDocument: true });
    // Replace from the committed entry rewrites it; the step stands.
    assert.equal(url(h.beginTraversal(-1)), 'c');
    h.observe('y', { type: 'replace', sameDocument: true, fromCommitted: true, state: { n: 100 } });
    assert.equal(h.pendingIndex(), 2);
    h.observe('c', { type: 'traverse', sameDocument: true });
    const fwd2 = h.beginTraversal(1);
    assert.deepEqual([fwd2.url, fwd2.state], ['y', { n: 100 }]);
    h.cancelTraversal();
    // A push from the committed entry truncates a forward step's target.
    assert.equal(url(h.beginTraversal(-1)), 'b');
    h.observe('b', { type: 'traverse', sameDocument: true });
    assert.equal(url(h.beginTraversal(1)), 'c');
    h.observe('z', { type: 'push', sameDocument: true, fromCommitted: true, state: { n: 101 } });
    assert.equal(h.pendingIndex(), -1, 'the forward step died with its target');
    assert.equal(h.snapshot().urls.join(','), 'a,b,z');
    assert.deepEqual(state(h), [true, false]);
  });

  it('T-06u22: a report from the landed target settles the step, then records from there', () => {
    const h = newHistory();
    h.observe('a', { state: { n: 0 } });
    h.observe('b', { sameDocument: true, state: { n: 1 } });
    h.observe('c', { sameDocument: true, state: { n: 2 } });
    assert.equal(url(h.beginTraversal(-1)), 'b');
    // A popstate handler push: c is truncated, x stands after b.
    h.observe('x', { type: 'push', sameDocument: true, landedUrl: 'b', state: { n: 99 } });
    assert.equal(h.snapshot().urls.join(','), 'a,b,x');
    assert.deepEqual(state(h), [true, false]);
    assert.equal(url(h.beginTraversal(-1)), 'b');
    h.observe('b', { type: 'traverse', sameDocument: true });
    // A popstate handler replace rewrites the landed entry.
    assert.equal(url(h.beginTraversal(1)), 'x');
    h.observe('y', { type: 'replace', sameDocument: true, landedUrl: 'x', state: { n: 100 } });
    assert.equal(h.snapshot().urls.join(','), 'a,b,y');
    assert.deepEqual(h.currentState(), { n: 100 });
  });

  it('T-06u23: a snapshot with states starts a copy sharing them, cloned only for the page', () => {
    const h = newHistory();
    h.observe('a', { state: { n: 0 } });
    h.observe('b', { sameDocument: true, state: { n: 1 } });
    const snap = h.snapshot(true);
    const copy = newHistory(snap);
    assert.deepEqual(copy.currentState(), { n: 1 });
    // The stored objects are shared, not cloned per snapshot or
    // copy: closing and reopening an unchanged tab keeps one
    // copy of its states however many records name it.
    assert.equal(snap.states[1], h.restoreState());
    assert.equal(copy.restoreState(), snap.states[1]);
    const reopened = newHistory(copy.snapshot(true));
    assert.equal(reopened.restoreState(), snap.states[1]);
    // What a page is handed is a clone: mutating it rewrites
    // no entry, in the copy or the source.
    const handed = copy.currentState();
    handed.n = 42;
    assert.deepEqual(copy.currentState(), { n: 1 });
    assert.deepEqual(h.currentState(), { n: 1 });
    const step = copy.beginTraversal(-1);
    assert.equal(url(step), 'a');
    step.state.n = 42;
    assert.deepEqual(copy.restoreState(), { n: 0 },
      'the traversal target state as stored, not as mutated');
    // A snapshot without states carries none.
    assert.equal(newHistory(h.snapshot()).currentState(), null);
  });

  it('T-06u24: regrouping the current entry separates it from the old document', () => {
    const h = newHistory();
    h.observe('/doc');
    h.observe('/doc/route', { sameDocument: true, state: { n: 1 } });
    // The route entry reloads and pushes during the load.
    h.regroupCurrent();
    h.observe('/doc/next', { sameDocument: true, state: { n: 2 } });
    const back = h.beginTraversal(-1);
    assert.deepEqual([back.url, back.sameDocument], ['/doc/route', true],
      'the pushed entry shares the reloaded document');
    h.observe('/doc/route', { type: 'traverse', sameDocument: true });
    const back2 = h.beginTraversal(-1);
    assert.deepEqual([back2.url, back2.sameDocument], ['/doc', false],
      'the entry before the reload loads again');
  });
});
