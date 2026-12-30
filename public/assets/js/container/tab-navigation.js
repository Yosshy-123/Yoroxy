/*
 * Navigation of a single tab: turning a target into a displayed state and
 * loading it into the tab's iframe.
 *
 * Everything stateful is injected through `ctx`, so this module never reaches
 * into the tab manager:
 *   ctx = {
 *     nextToken():    () => number   next navigation token (race control)
 *     navigateWeb(tab, url, token, initiatorOrigin, referrer): Promise
 *                       load a real URL through the proxy;
 *                       initiatorOrigin names the page that asked
 *                       for the navigation, or null for one the
 *                       user asked for; referrer is that page as
 *                       the navigation's referrer source
 *                       ({ url, opaque }), or null
 *     refresh(tab):   recompute displayed fields from the iframe
 *     recordSameDocument(tab, changed, replace): record the frame's URL as a
 *                       same-document entry (a fragment step fires no load
 *                       event to do it); replace rewrites the current entry
 *     emit(type, payload)
 *   }
 * navigate(tab, target, ctx, opts): opts.replace makes the load
 * replace the tab's current history entry when it lands, instead
 * of pushing a new one.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var INTERNAL_TITLES = Y.tabModel.INTERNAL_TITLES;
  var clearPending = Y.tabModel.clearPending;

  function displayFor(desc) {
    switch (desc.kind) {
      case 'internal':
        return { kind: 'internal',
          url: 'yoroxy://' + desc.name + (desc.path ? '/' + desc.path : '') +
            (desc.search || '') + (desc.hash || ''),
          title: (desc.name === 'settings' && desc.path &&
            Y.tabModel.SETTINGS_TITLES[desc.path]) ||
            INTERNAL_TITLES[desc.name] || 'Untitled' };
      case 'error':
        return { kind: 'internal', url: 'yoroxy://error', title: INTERNAL_TITLES.error };
      case 'blank':
        return { kind: 'blank', url: 'about:blank', title: 'Untitled' };
      default:
        /* The displayed URL is capped; the full URL is what gets
         * loaded. Whether the cap cut it is carried with the
         * pending state: the capped form alone, exactly at the
         * cap, cannot be told from a whole address of that
         * length, and the view must mark only the cut one. */
        return { kind: 'web', url: Y.text.truncate(desc.url, C.MAX_BRIDGE_URL),
          truncated: desc.url.length > C.MAX_BRIDGE_URL, title: 'Loading…' };
    }
  }

  /*
   * How navigating from `curUrl` to `nextUrl` relates to the current
   * document: 'changed' when only the fragment differs (including removing
   * it), 'same' when the URLs are identical down to a non-empty fragment,
   * and null otherwise. The first two fire no load event - the browser
   * stays in the document - so nothing may wait for one; a fragment-free
   * identical URL does load again, hence null.
   */
  function fragmentStep(curUrl, nextUrl) {
    try {
      var cur = new URL(curUrl);
      var next = new URL(nextUrl);
      if (cur.origin !== next.origin || cur.pathname !== next.pathname ||
          cur.search !== next.search) return null;
      if (cur.hash !== next.hash) return 'changed';
      return next.hash !== '' ? 'same' : null;
    } catch (err) {
      return null;
    }
  }

  /*
   * Loads `absUrl` into the tab's frame. Returns the fragmentStep() result
   * when the frame stays in its document (no load event follows), else
   * false.
   */
  function load(tab, absUrl) {
    var frame = tab.iframe;
    var win;
    try { win = frame.contentWindow; } catch (err) { /* ignore */ }
    var fresh;
    try { fresh = !win || win.location.href === 'about:blank'; } catch (err) { fresh = false; }
    if (!fresh && win) {
      var fragment = fragmentStep(win.location.href, absUrl);
      try {
        win.location.assign(absUrl);
        return fragment || false;
      } catch (err) { /* fall back to src */ }
    }
    frame.src = absUrl;
    return false;
  }

  function normalize(target) {
    if (typeof target === 'string') {
      return target === 'about:blank' ? { kind: 'blank' } : { kind: 'web', url: target, via: 'url' };
    }
    return target;
  }

  function navigate(tab, target, ctx, opts) {
    var replace = !!(opts && opts.replace);
    var desc = normalize(target);
    if (!desc || desc.kind === 'none' || tab.closed) return;

    /* A web navigation that only changes the fragment of the page showing
     * (or removes it, or repeats it) stays in the document: the proxy load
     * fires no load event, so completion settles it instead of waiting. */
    var webFragment = null;
    if (desc.kind === 'web' && tab.loadState !== 'loading' && tab.kind === 'web' && tab.url) {
      webFragment = fragmentStep(tab.url, desc.url);
    }

    var disp = displayFor(desc);
    var token = ctx.nextToken();
    tab.lateLoad = null; // this navigation supersedes any timed-out one
    tab.fragmentRecorded = null;
    tab.navToken = token;
    /* The replacement mark names this navigation's token, and
     * every shell navigation rewrites it, so it can only ever
     * match this load's landing. */
    tab.replaceNavToken = replace ? token : 0;
    /* The href the frame shows as this navigation is requested: the
     * poller's baseline for telling a page-started same-document step
     * apart from the page simply still showing, while a web load waits
     * for the controller (tab-sync-poller.js). */
    try {
      var href = tab.iframe.contentWindow.location.href;
      tab.lastPolledHref = Y.tabSyncPoller.hrefKey(href);
    } catch (err) { /* the poller keeps its previous baseline */ }
    tab.awaiting = true;
    tab.wantBlank = desc.kind === 'blank';
    /* A timeout notice latched for the load this navigation
     * supersedes must not surface against the new one. */
    tab.loadTimeoutNotice = false;
    tab.loadState = 'loading';
    tab.loadStarted = performance.now();
    tab.pending = disp.url;
    tab.pendingUrlTruncated = !!disp.truncated;
    tab.pendingKind = disp.kind;
    /* Leaving a document with a beforeunload handler, the page may
     * cancel this navigation and stay: a cancelled navigation and a
     * slow load cannot be told apart from here (the old document is
     * alive and showing in both), so the tab keeps the showing
     * page's title instead of claiming the destination is loading,
     * and the mark lets Copy address and the timeout notice say no
     * more than is known. A fragment step never leaves the
     * document, handler or not. */
    tab.pendingBeforeUnload = !!tab.beforeUnload && tab.kind === 'web' &&
      !webFragment;
    tab.pendingTitle = tab.pendingBeforeUnload && tab.title
      ? tab.title : disp.title;
    tab.pendingInternal = disp.kind === 'internal' ? (desc.kind === 'error' ? 'error' : desc.name) : null;
    /* The page that asked for this navigation, where one did:
     * the entry its landing makes records it (tab-sync-poller.js),
     * even where the document steps before the commit is seen. */
    tab.pendingInitiatorOrigin = desc.kind === 'web'
      ? desc.initiatorOrigin || null : null;

    if (desc.kind === 'internal' || desc.kind === 'error') {
      var step = load(tab, Y.url.abs(Y.url.internalPath(desc)));
      if (step) {
        /* same-document navigation: no load event will follow */
        tab.awaiting = false;
        tab.loadState = desc.kind === 'error' ? 'failed' : 'loaded';
        clearPending(tab);
        if (ctx.recordSameDocument) ctx.recordSameDocument(tab, step === 'changed', replace);
      }
    } else if (desc.kind === 'blank') {
      load(tab, 'about:blank');
    } else {
      /* Only http(s) ever reaches the proxy, whatever the caller passed. */
      var webUrl = null;
      try {
        var parsed = new URL(desc.url);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') webUrl = parsed.href;
      } catch (err) { /* handled below */ }
      if (!webUrl) {
        /* The error page stands in for this navigation, so it
         * carries its replacement intent: a location.replace to
         * an unsupported scheme replaces the entry, it does not
         * push the error page over it. */
        navigate(tab, { kind: 'error', type: 'unsupported-scheme', scheme: '' },
          ctx, { replace: replace });
        return;
      }
      desc = { kind: 'web', url: webUrl, via: desc.via,
        initiatorOrigin: desc.initiatorOrigin || null,
        referrerUrl: desc.referrerUrl || null,
        opaqueInitiator: desc.opaqueInitiator === true };
      ctx.navigateWeb(tab, desc.url, token, desc.initiatorOrigin,
        desc.referrerUrl || desc.opaqueInitiator
          ? { url: desc.referrerUrl, opaque: desc.opaqueInitiator }
          : null).then(function () {
        /* The load itself is guarded where it happens; here a completion for
         * a tab that closed or navigated elsewhere must not touch state. */
        if (tab.closed || tab.navToken !== token) return;
        if (webFragment && tab.pending) {
          /* No load event is coming (see webFragment above). If one did
           * fire, pending is already clear and the entry is recorded. */
          tab.awaiting = false;
          tab.loadState = 'loaded';
          clearPending(tab);
          if (ctx.recordSameDocument) ctx.recordSameDocument(tab, webFragment === 'changed', replace);
        }
        if (ctx.refresh(tab)) ctx.emit('update', tab);
      }, function (err) {
        if (global.console) global.console.warn('[Yoroxy] proxy navigation failed: ' +
          (err && err.name || 'Error'));
        if (tab.closed || tab.navToken !== token) return;
        /* As above: the error page is this navigation's landing,
         * replacement intent included. */
        navigate(tab, { kind: 'error', type: 'sw-failed', url: desc.url },
          ctx, { replace: replace });
      });
    }
    ctx.refresh(tab);
    ctx.emit('update', tab);
  }

  Y.tabNavigation = { navigate: navigate };
})(window);
