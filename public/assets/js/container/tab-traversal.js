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
 *   markNativeTraverse(tab, delta)
 *                               lets the frame's history.go(delta) run
 *                               natively (optional)
 *   clearNativeTraverse(tab)    withdraws that mark (optional)
 *   settle(tab, url)            records the step if the frame is already on
 *                               url without an event the shell saw (optional)
 *   sameDocumentMove(tab, url, state)
 *                               moves the showing document to url without
 *                               loading it, settling the step; false when
 *                               it cannot (optional)
 *
 * Steps `delta` entries back (negative) or forward (positive). Repeated calls
 * before the first has settled compose (two quick Backs go two entries back).
 *
 * A step inside the document that is showing (an entry made by pushState or a
 * hash link) is first tried through the browser's own history, so the page
 * keeps its state; if that does not take (see nativeTraverse), the showing
 * document is moved to the entry's URL in place (sameDocumentMove), and
 * only when that cannot be done is the entry's URL loaded. A step that
 * leaves the document loads its URL. A further step taken
 * before a native step has settled composes on it - one more history.go()
 * of just that step's size, queued behind the first - instead of loading
 * the final entry's URL and losing the page. A step back the other
 * way is not issued until the step in flight lands: a browser drops
 * a history.go() that would undo a traversal still in flight, so
 * issuing it at once would lose the step entirely.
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
   * not), `fallback` makes the step instead.
   */
  /* `goDelta` is the history.go() size: the step's delta from the
   * committed entry, or - for a step composed on a native step still
   * in flight - just this step's size, since the browser applies
   * each queued go() to the entry the previous one landed on. A
   * Navigation API traversal names its entry by key either way. */
  function nativeTraverse(tab, step, fallback, markNativeTraverse, clearNativeTraverse, generation, goDelta) {
    var win = Y.tabRegistry.frameWindow(tab);
    if (!win) return false;
    var nav = null;
    try { nav = win.navigation; } catch (err) { /* ignore */ }
    var useNav = !!(nav && step.key && typeof nav.traverseTo === 'function');
    var useGo = !useNav && !!(goDelta && win.history && typeof win.history.go === 'function');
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
      /* Marked only for the history.go() started below, and only
       * for its exact delta: a Navigation API traversal does not
       * pass through the patch's history hook, so marking for it
       * would leave a window in which a page-started history move
       * could spend the mark. The mark is consumed by the patch,
       * or cleared by runFallback / the wait below. */
      if (useGo && markNativeTraverse) markNativeTraverse(tab, goDelta);
      if (useNav) {
        var result = nav.traverseTo(step.key);
        if (result) {
          if (result.committed && result.committed.catch) result.committed.catch(runFallback);
          if (result.finished && result.finished.catch) result.finished.catch(runFallback);
        }
      } else {
        win.history.go(goDelta);
      }
    } catch (err) {
      clearMark();
      return false;
    }
    /* A document whose native step has already landed once will
     * land this one too, however long its popstate handler takes:
     * no fixed wait may load the entry's URL over it. The wait is
     * only for a document not yet known to be traversable - in
     * the launcher's about:blank window it never lands, and the
     * fallback is the step. */
    if (!tab.nativeTraversalWorks) {
      setTimeout(function () {
        if (!current()) return; // superseded: the mark, if any, is not this step's
        /* The wait is over either way: a mark nobody consumed must not let a
         * later, page-started traversal slip through natively. */
        clearMark();
        runFallback();
      }, NATIVE_TRAVERSAL_WAIT_MS);
    }
    return true;
  }

  function create(deps) {
    /* Tabs whose step in flight is a native one a further step can
     * compose on: the step's net size so far, and a step back the
     * other way waiting for it to land (see above). A step that
     * settled leaves its entry until the next step or load;
     * composition is judged with the history's pending target,
     * which a settled step no longer has, so a stale entry
     * composes nothing. */
    var nativeInFlight = new WeakMap();
    function forgetNative(tab) {
      var flight = nativeInFlight.get(tab);
      if (flight && flight.timer !== null) clearTimeout(flight.timer);
      nativeInFlight.delete(tab);
    }
    function cancel(tab) {
      if (!tab) return;
      forgetNative(tab);
      tab.traversalToken = (tab.traversalToken || 0) + 1;
      if (tab.history) tab.history.cancelTraversal();
      if (deps.clearNativeTraverse) deps.clearNativeTraverse(tab);
    }

    function traverse(tab, delta) {
      if (!tab || tab.closed) return false;
      var wasPending = tab.history.pendingIndex() !== -1;
      var flight = wasPending ? nativeInFlight.get(tab) : null;
      var composing = !!flight;
      if (flight && (flight.deferred !== 0 ||
          (delta < 0) !== (flight.net < 0))) {
        /* Back the other way, or behind a step already waiting:
         * hold it until the step in flight settles, then take it
         * as a step of its own. The wait is watched on a short
         * timer, since settling is reported to the tab manager
         * (popstate, the poll), not here; a generation change -
         * a navigation, Stop, a close - drops the held step. */
        flight.deferred += delta;
        if (flight.timer === null) {
          var heldGeneration = tab.traversalToken;
          var watch = function () {
            flight.timer = null;
            if (tab.closed || heldGeneration !== tab.traversalToken) {
              forgetNative(tab);
              return;
            }
            if (tab.history.pendingIndex() !== -1) {
              flight.timer = setTimeout(watch, 50);
              return;
            }
            var held = flight.deferred;
            forgetNative(tab);
            if (held) traverse(tab, held);
          };
          flight.timer = setTimeout(watch, 50);
        }
        deps.refresh(tab);
        deps.emitUpdate(tab);
        return true;
      }
      var step = tab.history.beginTraversal(delta);
      if (!step) return false;
      var desc = describeUrl(step.url);
      /* The step loads as the navigation that made the entry
       * did: its initiator stands, so its cookies are judged
       * as a browser judges a step back to that entry. */
      if (desc.kind === 'web' && step.initiatorOrigin) {
        desc.initiatorOrigin = step.initiatorOrigin;
      }
      if (desc.kind === 'none') {
        cancel(tab);
        return false;
      }
      /* The step supersedes a timed-out shell load still standing
       * as tab.lateLoad: a native same-document step loads
       * nothing through the shell, so without this the late
       * load's record (its replacement intent included) would
       * attach to whatever document load came after the step. */
      tab.lateLoad = null;
      tab.replaceNavToken = 0;
      var generation = tab.traversalToken = (tab.traversalToken || 0) + 1;
      function load(nativeFailed) {
        if (tab.closed || generation !== tab.traversalToken) return;
        if (tab.pageTraversalCall && step.sameDocument &&
            desc.kind === 'web' && deps.sameDocumentMove) {
          setTimeout(function () { load(nativeFailed); }, 0);
          return;
        }
        forgetNative(tab);
        /* A native step may have landed without an event the
         * shell saw yet (no Navigation API in proxied
         * documents); check before loading. The check settles
         * nothing when the step's entry shares the committed
         * entry's address: the frame standing on that address
         * is then just as likely not to have moved, and the
         * in-place move below is what fires its popstate. */
        if (deps.settle && !tab.history.matchesCurrent(step.url)) {
          deps.settle(tab, step.url);
        }
        if (tab.history.pendingIndex() !== step.index) return; // settled or superseded
        if (deps.clearNativeTraverse) deps.clearNativeTraverse(tab);
        /* The native step did not land in this document (in the
         * launcher's about:blank window it never does): later steps
         * in it move in place at once instead of waiting out the
         * native wait again, with the address bar naming the entry
         * being left meanwhile. A new document resets this
         * (tab-manager.js onLoad). */
        if (nativeFailed) tab.nativeTraversalFails = true;
        /* A same-document step the browser would not traverse is
         * still a step inside the showing document: moving that
         * document to the entry's URL in place keeps the page (and
         * the forward entries) where loading the URL would reload
         * it - for a route only the page itself serves, onto an
         * error - and record the load over the step. */
        if (step.sameDocument && desc.kind === 'web' &&
            deps.sameDocumentMove &&
            deps.sameDocumentMove(tab, step.url, step.state)) {
          deps.refresh(tab);
          deps.emitUpdate(tab);
          return;
        }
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
        if ((!wasPending || composing) &&
            nativeTraverse(tab, step, giveUp, deps.markNativeTraverse,
              deps.clearNativeTraverse, generation,
              composing ? delta : step.delta)) {
          nativeInFlight.set(tab, {
            net: composing ? flight.net + delta : step.delta,
            deferred: 0, timer: null
          });
          deps.refresh(tab);
          deps.emitUpdate(tab);
          return true;
        }
        giveUp();
        return false;
      }
      if (step.sameDocument && !tab.nativeTraversalFails &&
          (!wasPending || composing) &&
          nativeTraverse(tab, step, function () { load(true); },
            deps.markNativeTraverse,
            deps.clearNativeTraverse, generation,
            composing ? delta : step.delta)) {
        nativeInFlight.set(tab, {
          net: composing ? flight.net + delta : step.delta,
          deferred: 0, timer: null
        });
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
