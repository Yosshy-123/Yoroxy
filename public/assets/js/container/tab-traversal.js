/*
 * Back / Forward for one tab: turns a step in the tab's history
 * (tab-history.js) into a navigation.
 *
 *   var traversal = Y.tabTraversal.create({ navigate, refresh, emitUpdate,
 *                                           markNativeTraverse,
 *                                           clearNativeTraverse, settle });
 *   traversal.traverse(tab, delta)  -> false when there is no such entry
 *   traversal.cancel(tab)           -> give up a step still waiting to settle
 *   Y.tabTraversal.describeUrl(url) -> navigation descriptor that reopens a
 *                                      URL as shown in the address bar
 *
 *   navigate(tab, descriptor)   loads the descriptor in the tab
 *   onTruncated(tab)            a step whose entry is stored truncated
 *                               could not move natively (optional)
 *   refresh(tab)                re-reads the tab's state from its frame
 *   emitUpdate(tab)             tells listeners the tab changed
 *   markNativeTraverse(tab)     lets the frame's next history traversal run
 *                               natively (optional)
 *   clearNativeTraverse(tab)    withdraws that mark (optional)
 *   settle(tab, url)            records the step if the frame is already on
 *                               url without an event the shell saw (optional)
 *
 * Steps `delta` entries back (negative) or forward (positive). Repeated calls
 * before the first has settled compose (two quick Backs go two entries back).
 *
 * A step inside the document that is showing (an entry made by pushState or a
 * hash link) is first tried through the browser's own history, so the page
 * keeps its state; if that does not take (see nativeTraverse), or the step
 * leaves the document, the entry's URL is loaded.
 *
 * Each step carries the tab's traversal generation (tab.traversalToken). A
 * newer step, a navigation, Stop or a close advances it, and a waiting
 * step's timer or refusal then does nothing: it must not clear the newer
 * step's native-traversal mark or load its own entry over the newer state.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  var NATIVE_TRAVERSAL_WAIT_MS = 400;

  function describeUrl(url) {
    var desc = Y.url.resolve(url, null);
    return desc.kind === 'web' ? { kind: 'web', url: url, via: 'url' } : desc;
  }

  /*
   * Tries to make the frame move to `step` through its own session history.
   * Returns false when that is not possible at all. When it is attempted but
   * does not settle (browsers and windows differ in whether entries made by
   * pushState are traversable: in the launcher's about:blank window they are
   * not), `fallback` loads the entry's URL instead.
   */
  function nativeTraverse(tab, step, fallback, markNativeTraverse, clearNativeTraverse, generation) {
    var win = Y.tabRegistry.frameWindow(tab);
    if (!win) return false;
    var nav = null;
    try { nav = win.navigation; } catch (err) { /* ignore */ }
    var useNav = !!(nav && step.key && typeof nav.traverseTo === 'function');
    var useGo = !useNav && !!(step.delta && win.history && typeof win.history.go === 'function');
    if (!useNav && !useGo) return false;

    var settled = false;
    function current() {
      return generation === tab.traversalToken;
    }
    function clearMark() {
      if (clearNativeTraverse) clearNativeTraverse(tab);
    }
    function runFallback() {
      if (settled || !current()) return;
      settled = true;
      clearMark();
      fallback();
    }
    try {
      /* Marked only for the traversal started on the next line; the mark is
       * consumed by the patch, or cleared by runFallback / the wait below. */
      if (markNativeTraverse) markNativeTraverse(tab);
      if (useNav) {
        var result = nav.traverseTo(step.key);
        if (result) {
          if (result.committed && result.committed.catch) result.committed.catch(runFallback);
          if (result.finished && result.finished.catch) result.finished.catch(runFallback);
        }
      } else {
        win.history.go(step.delta);
      }
    } catch (err) {
      clearMark();
      return false;
    }
    setTimeout(function () {
      if (!current()) return; // superseded: the mark, if any, is not this step's
      /* The wait is over either way: a mark nobody consumed must not let a
       * later, page-started traversal slip through natively. */
      clearMark();
      runFallback();
    }, NATIVE_TRAVERSAL_WAIT_MS);
    return true;
  }

  function create(deps) {
    function cancel(tab) {
      if (!tab) return;
      tab.traversalToken = (tab.traversalToken || 0) + 1;
      if (tab.history) tab.history.cancelTraversal();
      if (deps.clearNativeTraverse) deps.clearNativeTraverse(tab);
    }

    function traverse(tab, delta) {
      if (!tab || tab.closed) return false;
      var step = tab.history.beginTraversal(delta);
      if (!step) return false;
      var desc = describeUrl(step.url);
      if (desc.kind === 'none') {
        cancel(tab);
        return false;
      }
      var generation = tab.traversalToken = (tab.traversalToken || 0) + 1;
      function load() {
        if (tab.closed || generation !== tab.traversalToken) return;
        // A native step may have landed without an event the shell saw yet
        // (no Navigation API in proxied documents); check before loading.
        if (deps.settle) deps.settle(tab, step.url);
        if (tab.history.pendingIndex() !== step.index) return; // settled or superseded
        if (deps.clearNativeTraverse) deps.clearNativeTraverse(tab);
        deps.navigate(tab, desc);
      }
      /* A truncated entry's stored URL is not the address that was
       * shown: loading it would reopen a different page. Move
       * through the frame's own history, which holds the whole
       * address, or not at all. */
      if (step.truncated) {
        var giveUp = function () {
          if (generation !== tab.traversalToken) return;
          cancel(tab);
          if (deps.onTruncated) deps.onTruncated(tab);
          deps.refresh(tab);
          deps.emitUpdate(tab);
        };
        if (nativeTraverse(tab, step, giveUp, deps.markNativeTraverse,
            deps.clearNativeTraverse, generation)) {
          deps.refresh(tab);
          deps.emitUpdate(tab);
          return true;
        }
        giveUp();
        return false;
      }
      if (step.sameDocument &&
          nativeTraverse(tab, step, load, deps.markNativeTraverse, deps.clearNativeTraverse, generation)) {
        deps.refresh(tab);
        deps.emitUpdate(tab);
        return true;
      }
      load();
      return true;
    }

    return { traverse: traverse, cancel: cancel };
  }

  Y.tabTraversal = { create: create, describeUrl: describeUrl };
})(window);
