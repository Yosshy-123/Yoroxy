/*
 * TabManager: owns the tabs and their <iframe>s.
 *
 * - Every tab is a same-origin iframe inside #content. Inactive tabs stay
 *   alive (hidden with visibility, never display:none).
 * - The displayed URL / title / favicon / loading state of a tab is derived
 *   from the iframe's real location (all frames are same-origin).
 * - Navigations are described by descriptors from Yoroxy.url.resolve()
 *   (or a plain real URL string, or 'about:blank').
 *
 * Events: 'tabs' (list changed), 'active' (active tab changed),
 *         'update' (tab fields changed), 'limit' (MAX_TABS reached).
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

  var Model = Y.tabModel;
  var Nav = Y.tabNavigation;
  var Favicon = Y.tabFavicon;
  var Poller = Y.tabSyncPoller;

  /*
   * opts: { content: HTMLElement, scramjet: container-scramjet instance }
   */
  function createTabManager(opts) {
    var content = opts.content;
    var registry = Y.tabRegistry.create();
    var tabs = registry.list(); // the live array, in tab-bar order
    var activeId = null;
    var seq = 0;
    var navSeq = 0;
    var handlers = {};

    /* ---------------------------------------------------------- events */
    function on(type, fn) {
      (handlers[type] = handlers[type] || []).push(fn);
    }
    function emit(type, payload) {
      (handlers[type] || []).slice().forEach(function (fn) {
        try { fn(payload); } catch (err) { console.error('[Yoroxy] handler failed', err); }
      });
    }

    /* ------------------------------------------------------------- proxy */
    /* Registration only: building the controller (and loading its transport)
     * waits for the first web navigation. */
    function ensureSW() {
      var register = opts.scramjet.registerSW || opts.scramjet.ensure;
      return register.call(opts.scramjet);
    }

    /* ----------------------------------------------------------- lookups */
    var indexOf = registry.indexOf;
    var find = registry.find;
    var findByName = registry.findByName;
    var findInternal = registry.findInternal;
    var tabForWindow = registry.tabForWindow;
    var frameWindow = Y.tabRegistry.frameWindow;

    function getActive() {
      return find(activeId);
    }

    /* ---------------------------------------------------------- creating */

    /*
     * Closed tabs' iframe elements, kept for reuse. A Scramjet frame is bound
     * to its element and the controller offers no way to drop one, so a fresh
     * element per tab would accumulate frames without bound; reusing the
     * element reuses its frame, and the pool caps the total at MAX_TABS.
     */
    var iframePool = [];

    function obtainIframe(id) {
      var iframe = iframePool.pop() || document.createElement('iframe');
      iframe.className = 'tab-frame';
      iframe.name = 'yoroxy-' + id;
      iframe.title = 'Tab content';
      /* Deliberately not sandboxed: same-origin access is required. */
      iframe.setAttribute('allow', 'fullscreen; autoplay; clipboard-write; picture-in-picture');
      iframe.setAttribute('data-tab-id', id);
      iframe.removeAttribute('src');
      if (!iframe.__yoroxyLoadWired) {
        iframe.__yoroxyLoadWired = true;
        iframe.addEventListener('load', function () {
          var current = iframe.__yoroxyTab;
          if (current && !current.closed) onLoad(current);
        });
      }
      return iframe;
    }

    function releaseIframe(tab) {
      var iframe = tab.iframe;
      iframe.__yoroxyTab = null;
      iframe.classList.remove('is-active');
      iframe.removeAttribute('name');
      iframe.removeAttribute('data-tab-id');
      iframe.title = '';
      try { iframe.src = 'about:blank'; } catch (err) { /* ignore */ }
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      if (iframePool.length < C.MAX_TABS) iframePool.push(iframe);
    }

    /* The descriptor a new tab may start from, re-checked at this boundary:
     * only known internal pages, blank, error pages and http(s) URLs. */
    function validateTarget(target) {
      if (typeof target === 'string') {
        if (target === 'about:blank') return { kind: 'blank' };
        target = { kind: 'web', url: target, via: 'url' };
      }
      if (!target || typeof target !== 'object') return { kind: 'internal', name: 'newtab' };
      if (target.kind === 'internal') {
        return Model.INTERNAL_TITLES[target.name]
          ? target
          : { kind: 'error', type: 'not-found', name: String(target.name || '') };
      }
      if (target.kind === 'blank' || target.kind === 'error') return target;
      if (target.kind === 'web') {
        try {
          var url = new URL(target.url);
          if (url.protocol === 'http:' || url.protocol === 'https:') {
            return { kind: 'web', url: url.href, via: target.via || 'url' };
          }
          return { kind: 'error', type: 'unsupported-scheme', scheme: url.protocol.replace(':', '') };
        } catch (err) {
          return { kind: 'error', type: 'not-found', name: '' };
        }
      }
      return { kind: 'internal', name: 'newtab' };
    }
    /*
     * o: { target, active = true, openerId, origin = 'user', name, index, history }
     *   history: a tab history snapshot to start from (duplicate)
     * Returns the tab, or null when MAX_TABS is reached.
     */
    function createTab(o) {
      o = o || {};
      if (tabs.length >= C.MAX_TABS) {
        emit('limit');
        return null;
      }
      var id = 'tab-' + (++seq);
      var iframe = obtainIframe(id);

      var tab = Model.createTabRecord({ id: id, iframe: iframe, openerId: o.openerId, origin: o.origin, name: o.name });
      if (o.history) tab.history = Y.tabHistory.create(o.history); // a duplicate starts with its source's entries
      iframe.__yoroxyTab = tab;

      registry.insert(tab, o);
      content.appendChild(iframe);

      emit('tabs');
      navigate(tab, validateTarget(o.target || { kind: 'internal', name: 'newtab' }));
      if (o.active !== false) activate(id);
      return tab;
    }

    /* -------------------------------------------------------- navigating */
    var navCtx = {
      nextToken: function () { return ++navSeq; },
      /* Web navigations resolve the controller host asynchronously. They run
       * one at a time per tab, and a queued one whose tab has closed or moved
       * on to a newer navigation never loads at all. */
      navigateWeb: function (tab, url, token) {
        var run = function () {
          if (tab.closed || tab.navToken !== token) return null;
          return opts.scramjet.navigate(tab, url);
        };
        var chain = (tab.webNavChain || Promise.resolve()).then(run, run);
        tab.webNavChain = chain.then(function () {}, function () {});
        return chain;
      },
      refresh: function (tab) { return Poller.refresh(tab); },
      emit: emit
    };

    function navigate(tab, target) {
      tab.replaceNext = false;
      tab.history.cancelTraversal();
      Nav.navigate(tab, target, navCtx);
    }

    function onFaviconChange(tab) {
      emit('update', tab);
    }

    /* ---------------------------------------------------------- syncing */
    function onLoad(tab) {
      if (tab.closed) return;
      var win = null;
      var href = '';
      try {
        win = tab.iframe.contentWindow;
        href = win.location.href;
      } catch (err) { /* ignore */ }

      /* the initial about:blank load that precedes our first navigation */
      if (tab.awaiting && href === 'about:blank' && !tab.wantBlank) return;

      /* A load the shell itself started (address bar, Back / Forward, ...) is the
       * entry that navigation was for, even if the page then redirected itself
       * with location.replace before the load event: the browser calls that a
       * replacement, but of an entry the shell has not recorded yet. Only a
       * load the page started on its own is believed when it says "replace". */
      var startedByShell = !!tab.pending;
      /* The page said its next load replaces it (a meta refresh, see
       * scramjet-patch.js): in a window that records no session history the
       * browser cannot tell. */
      var replaceAsked = tab.replaceNext;
      tab.replaceNext = false;

      tab.awaiting = false;
      tab.wantBlank = false;
      tab.loading = false;
      tab.pending = null;

      var doc = null;
      try { doc = win ? win.document : null; } catch (err) { /* ignore */ }
      if (win && doc && tab.listenedDocument !== doc) {
        /* Per-document listeners, attached once per document however many
         * load events it fires. */
        tab.listenedDocument = doc;
        try {
          win.addEventListener('pagehide', function () {
            if (tab.closed || tab.iframe.__yoroxyTab !== tab) return;
            tab.loading = true;
            tab.loadStarted = Date.now();
            emit('update', tab);
          });
        } catch (err) { /* ignore */ }
        watchNavigation(tab, win);
      }

      Poller.recordNavigation(tab, startedByShell ? 'push' : (replaceAsked ? 'replace' : undefined), 'load');
      Poller.refresh(tab);
      Favicon.updateFaviconWithRetry(tab, onFaviconChange);
      emit('update', tab);
    }

    /* Same-document navigations (pushState, replaceState, hash links) fire no
     * load event; the document's Navigation API reports them. It is
     * per-document, so this runs again for every load. Without a Navigation
     * API the poller records them instead (tab.navigationEvents). */
    function watchNavigation(tab, win) {
      var nav = null;
      try { nav = win.navigation; } catch (err) { /* ignore */ }
      tab.navigationEvents = !!(nav && nav.addEventListener);
      if (!tab.navigationEvents) return;
      nav.addEventListener('currententrychange', function (event) {
        if (tab.closed) return;
        Poller.recordNavigation(tab, event.navigationType, 'event');
        if (Poller.refresh(tab)) emit('update', tab);
      });
    }

    var pollerTimer = Poller.startSyncPoller(
      function () { return tabs; },
      function () { return activeId; },
      function (tab) { emit('update', tab); }
    );

    /* --------------------------------------------------------- operations */
    function activate(id) {
      var tab = find(id);
      if (!tab) return;
      activeId = id;
      tabs.forEach(function (t) {
        t.iframe.classList.toggle('is-active', t.id === id);
      });
      Poller.refresh(tab);
      emit('active', tab);
    }

    function close(id) {
      var tab = find(id);
      if (!tab) return;
      var wasActive = tab.id === activeId;
      var i = registry.remove(id);
      tab.closed = true;
      tab.navToken = ++navSeq; // invalidate any queued web navigation
      clearNativeTraverse(tab);
      if (tab.webNavChain) {
        /* An in-flight navigation may still load into the element; pool it
         * only once that has settled (releaseIframe resets it). */
        var iframe = tab.iframe;
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        iframe.__yoroxyTab = null;
        tab.webNavChain.then(function () { releaseIframe(tab); });
      } else {
        releaseIframe(tab);
      }

      if (tabs.length === 0) {
        activeId = null;
        createTab({ target: { kind: 'internal', name: 'newtab' }, active: true, origin: 'user' });
        return;
      }
      emit('tabs');
      if (wasActive) activate(tabs[Math.min(i, tabs.length - 1)].id);
    }

    function move(id, toIndex) {
      if (registry.move(id, toIndex)) emit('tabs');
    }

    function duplicate(id) {
      var src = find(id);
      if (!src) return null;
      var desc = Y.tabTraversal.describeUrl(src.url);
      if (desc.kind === 'none') desc = { kind: 'internal', name: 'newtab' };
      return createTab({ target: desc, active: true, origin: 'user', index: indexOf(id) + 1, history: src.history.snapshot() });
    }

    function closeOthers(id) {
      tabs.slice().forEach(function (t) { if (t.id !== id) close(t.id); });
      if (find(id)) activate(id);
    }

    function closeAfter(id) {
      var i = indexOf(id);
      if (i === -1) return;
      tabs.slice(i + 1).forEach(function (t) { close(t.id); });
    }

    function reload(tab) {
      var win = frameWindow(tab);
      if (!win) return;
      tab.loading = true;
      tab.loadStarted = Date.now();
      try {
        win.location.reload();
      } catch (err) { /* the frame went away while closing: nothing to reload */ }
      emit('update', tab);
    }

    function stop(tab) {
      var win = frameWindow(tab);
      try { if (win) win.stop(); } catch (err) { /* ignore */ }
      tab.loading = false;
      tab.pending = null;
      tab.awaiting = false;
      tab.history.cancelTraversal();
      Poller.refresh(tab);
      emit('update', tab);
    }

    /* Windows whose next history traversal the shell itself starts (a
     * same-document Back / Forward step): the patch must let that one run
     * natively instead of routing it back to the shell. */
    /* window -> the document the mark was made for. A mark is only honoured
     * in that document, and is cleared when the step settles, falls back or
     * times out (tab-traversal.js) and when the tab closes. */
    var nativeTraverseMarks = new WeakMap();
    function markNativeTraverse(tab) {
      var win = frameWindow(tab);
      if (!win) return;
      var doc = null;
      try { doc = win.document; } catch (err) { /* ignore */ }
      nativeTraverseMarks.set(win, doc);
    }
    function clearNativeTraverse(tab) {
      var win = frameWindow(tab);
      if (win) nativeTraverseMarks.delete(win);
    }
    function consumeNativeTraverse(win) {
      if (!nativeTraverseMarks.has(win)) return false;
      var doc = nativeTraverseMarks.get(win);
      nativeTraverseMarks.delete(win);
      try {
        return !doc || win.document === doc;
      } catch (err) {
        return false;
      }
    }

    var traversal = Y.tabTraversal.create({
      navigate: function (tab, desc) { Nav.navigate(tab, desc, navCtx); },
      refresh: function (tab) { return Poller.refresh(tab); },
      emitUpdate: function (tab) { emit('update', tab); },
      markNativeTraverse: markNativeTraverse,
      clearNativeTraverse: clearNativeTraverse,
      settle: function (tab, expectedUrl) {
        try {
          var href = tab.iframe.contentWindow.location.href;
          if (Y.url.fromLocation(href).url === expectedUrl) {
            Poller.recordNavigation(tab, undefined, 'poll');
          }
        } catch (err) { /* ignore */ }
      }
    });
    var traverse = traversal.traverse;

    return {
      on: on,
      ensureSW: ensureSW,
      createTab: createTab,
      navigate: navigate,
      activate: activate,
      close: close,
      move: move,
      duplicate: duplicate,
      closeOthers: closeOthers,
      closeAfter: closeAfter,
      reload: reload,
      stop: stop,
      back: function (tab) { traverse(tab, -1); },
      forward: function (tab) { traverse(tab, 1); },
      go: traverse,
      replaceNext: function (tab) { if (tab && !tab.closed) tab.replaceNext = true; },
      find: find,
      indexOf: indexOf,
      getTabs: function () { return tabs.slice(); },
      getActive: getActive,
      framePrefix: function (tab) { return opts.scramjet.ensureFrame(tab); },
      findByName: findByName,
      findInternal: findInternal,
      tabForWindow: tabForWindow,
      consumeNativeTraverse: consumeNativeTraverse,
      noteHistory: function (tab, type) {
        if (!tab || tab.closed) return;
        Poller.noteHistory(tab, type);
        if (Poller.refresh(tab)) emit('update', tab);
      },
      /* Stops the background poller. The tabs themselves are left as they are
       * (close them first if they should go): for a manager that is discarded,
       * such as in a test, so its interval does not keep running. */
      destroy: function () { clearInterval(pollerTimer); }
    };
  }

  Y.createTabManager = createTabManager;
})(window);
