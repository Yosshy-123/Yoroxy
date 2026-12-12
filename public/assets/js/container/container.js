/*
 * The container (container.html): the thin, logic-bearing half of the browser
 * shell. It owns the tabs (their iframes, history, state) and the two bridges
 * of the tab pages, and it drives the browser interface, which lives in a
 * sandboxed iframe (shell-ui.html) and is reached only through the
 * validated messages of ui-channel.js:
 *
 *   to the interface    tab state, layout, toasts, focus requests
 *   from the interface  what the user did (new tab, switch, close, type an
 *                       address...) and where the interface is on screen
 *
 * The interface fills the whole window. The tab pages (#content) sit ABOVE it,
 * exactly over the hole the interface leaves, so that the hole is hit-tested,
 * scrolled and painted by the tab page and not by the interface frame. (A
 * clip-path on the interface frame is not an option: with a clip that is not a
 * single rectangle, Chromium no longer delivers wheel scrolling to the page
 * underneath.) Where the hole is, and whether the interface currently needs to
 * be on top of the pages (a context menu or the drawer is open: "modal"), is
 * what the interface reports ("ui:geometry").
 *
 * This file runs either in a real /container.html document or inside an
 * about:blank window (see index.html). Do not use location.reload()
 * here (it would discard the written document), and derive this app's
 * origin from the base URL (Y.url.appOrigin), not from the document's
 * own URL, which in the about:blank window names no origin at all.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

  function $(id) {
    return document.getElementById(id);
  }

  /*
   * Runs an independent start-up step (a bridge, a settings subscription):
   * its failure is logged and the shell still starts, instead of the step
   * taking the first tab and the interface wiring down with it. The core
   * wiring (tabs, channel) is not run through this: without it there is
   * no shell to continue with.
   */
  function tryStep(label, fn) {
    try {
      fn();
    } catch (err) {
      console.error('[Yoroxy] ' + label + ' failed', err);
    }
  }

  /* ------------------------------------------------------------- wiring */

  var shellBridge = null;
  var scramjet = Y.containerScramjet.create({
    getShell: function () { return shellBridge; }
  });
  var contentEl = $('content');
  var tabs = Y.createTabManager({ content: contentEl, scramjet: scramjet });
  var uiFrame = $('ui');

  /* ---- to the interface: views of tabs (what the tab bar and toolbar need) ---- */

  var viewOf = Y.tabView.viewOf;

  function activeId() {
    var active = tabs.getActive();
    return active ? active.id : null;
  }

  /*
   * Tab-list sends are batched: creating, navigating and activating a tab
   * each ask for one within the same task, and the interface only needs the
   * final list. Requests in one microtask become a single send, of the
   * strongest type asked for ('ui:active' also re-syncs the toolbar).
   */
  var pendingTabsType = null;
  var tabsSendScheduled = false;
  function sendTabs(type) {
    if (type === 'ui:active' || pendingTabsType === null) pendingTabsType = type;
    if (tabsSendScheduled) return;
    tabsSendScheduled = true;
    var flush = function () {
      tabsSendScheduled = false;
      var sendType = pendingTabsType;
      pendingTabsType = null;
      channel.send({ type: sendType, tabs: tabs.getTabs().map(viewOf), activeId: activeId() });
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(flush);
    else setTimeout(flush, 0);
  }

  /* ---- toasts: shown by the interface; an action comes back as a message ---- */

  var toasts = Y.toastRegistry.create(function (msg) { channel.send(msg); });
  var toast = toasts.toast;

  /* ---- actions the interface asks for ---- */

  function focusContent(tab) {
    if (!tab) return;
    try { tab.iframe.focus(); } catch (err) { /* ignore */ }
  }

  /* Set while submitText creates a tab, so the generic limit toast does not
   * repeat the specific one below. The limit event fires synchronously. */
  var suppressLimitToast = false;

  function submitText(text, tab, newTab) {
    var desc = Y.url.resolve(text, Y.settings.load());
    if (desc.kind === 'none') return;
    if (newTab) {
      suppressLimitToast = true;
      var created = tabs.createTab({ target: desc, active: true, origin: 'user', index: tabs.indexOf(tab.id) + 1 });
      suppressLimitToast = false;
      if (!created) {
        /* At the tab limit the typed address must not just vanish: it stays
         * in the address bar, and the toast can open it in this tab. */
        toast({
          message: 'Tab limit reached (' + C.MAX_TABS + '). The address was not opened.',
          actionLabel: 'Open here',
          timeout: 10000,
          onAction: function () {
            if (!tab.closed) {
              tabs.navigate(tab, desc);
              focusContent(tab);
            }
          }
        });
        focusAddress();
        return;
      }
    } else {
      tabs.navigate(tab, desc);
    }
    focusContent(tabs.getActive());
  }

  function focusAddress() {
    try { uiFrame.focus(); } catch (err) { /* ignore */ }
    channel.send({ type: 'ui:focusAddress' });
  }

  function newTab() {
    var tab = tabs.createTab({ target: { kind: 'internal', name: 'newtab' }, active: true, origin: 'user' });
    if (tab) focusAddress();
  }

  function openSettings() {
    var existing = tabs.findInternal('settings');
    if (existing) tabs.activate(existing.id);
    else tabs.createTab({ target: { kind: 'internal', name: 'settings' }, active: true, origin: 'user' });
  }

  function withActive(fn) {
    var active = tabs.getActive();
    if (active) fn(active);
  }

  function contextAction(id, action) {
    var tab = tabs.find(id);
    if (!tab) return;
    if (action === 'reload') tabs.reload(tab);
    else if (action === 'duplicate') tabs.duplicate(id);
    else if (action === 'close') tabs.close(id);
    else if (action === 'closeOthers') tabs.closeOthers(id);
    else if (action === 'closeAfter') tabs.closeAfter(id);
  }

  /* ---- where the interface is: place the tab pages, stack the interface ---- */

  /* Resolved on the first geometry applied, whether the interface reported
   * it or the fallback below supplied it. */
  var firstGeometry = null;
  var GEOMETRY_FALLBACK_MS = 3000;

  function px(n) {
    return Math.round(n * 100) / 100 + 'px';
  }

  /*
   * The tab pages are placed over the hole. The interface frame is underneath
   * them (never clipped) except while it is "modal": then it is put on top,
   * unclipped, and the pages cannot be reached until the menu / drawer closes.
   * Until the first geometry is applied the pages have no place to be:
   * #content carries no "is-placed" class and the stylesheet keeps it
   * hidden and unreachable (".content:not(.is-placed)"), so it cannot cover
   * the interface at its unplaced full-window size.
   */
  function applyGeometry(geometry) {
    var c = geometry.content;

    contentEl.style.left = px(c.x);
    contentEl.style.top = px(c.y);
    contentEl.style.width = px(c.w);
    contentEl.style.height = px(c.h);
    contentEl.classList.add('is-placed');

    uiFrame.classList.toggle('is-modal', !!geometry.modal);
    if (firstGeometry) {
      var resolve = firstGeometry;
      firstGeometry = null;
      resolve();
    }
  }

  /*
   * Builds the controller (host document, transport, wasm) in idle time so
   * the first web navigation does not pay the whole start-up. It starts
   * only once the interface has announced itself ("ui:ready") and reported
   * its first geometry, so it never competes with the shell's own start-up;
   * the delay and the idle wait keep it off that path, a hidden shell waits
   * until it is shown, and a data-saver connection skips it altogether.
   * Failure is silent here: the first navigation retries and surfaces the
   * error.
   */
  var uiReady = false;
  var geometryReported = false;
  var prewarmStarted = false;

  function saveData() {
    try {
      var connection = global.navigator && global.navigator.connection;
      return !!(connection && connection.saveData);
    } catch (err) {
      return false;
    }
  }

  /*
   * `startupOver` is the geometry fallback below: the interface has had
   * its chance to announce itself and report geometry, so the prewarm no
   * longer competes with start-up even if one of those never arrived.
   * Without it, a shell whose interface never reports geometry would
   * never prewarm at all.
   */
  function maybePrewarmController(startupOver) {
    if (prewarmStarted) return;
    if (!startupOver && (!uiReady || !geometryReported)) return;
    prewarmStarted = true;
    if (saveData()) return;
    schedulePrewarm();
  }

  function schedulePrewarm() {
    var warm = function () {
      if (document.hidden) {
        document.addEventListener('visibilitychange', function onVisible() {
          if (document.hidden) return;
          document.removeEventListener('visibilitychange', onVisible);
          schedulePrewarm();
        });
        return;
      }
      if (saveData()) return;
      scramjet.ensure().catch(function () { /* surfaced on first navigation */ });
    };
    setTimeout(function () {
      if (typeof global.requestIdleCallback === 'function') {
        global.requestIdleCallback(warm, { timeout: C.CONTROLLER_PREWARM_IDLE_TIMEOUT_MS });
      } else {
        setTimeout(warm, 0);
      }
    }, C.CONTROLLER_PREWARM_DELAY_MS);
  }

  /* ------------------------------------------------------- permissions */

  /*
   * Site permission prompts. Every powerful-feature request the Scramjet
   * patch intercepts (camera, microphone, geolocation, device pickers,
   * passkeys, DRM, ... - the full list is the settings schema's
   * PERMISSION_FEATURES) reaches the shell through the bridge
   * (bridge-proxy.js), which resolves the requesting window to its tab
   * and supplies the requesting document's real origin; the origin is
   * derived there, never taken from a page-supplied string. The bridge
   * calls:
   *
   *   requestPermission({ tab, origin, features, document })
   *     -> Promise<boolean>
   *
   * `tab` is the tab record, `origin` the real origin
   * ("https://example.com"), `document` the requesting document (a frame
   * inside the tab may ask; omitted means the tab's top document), and
   * `features` a non-empty subset of PERMISSION_FEATURES, at most
   * C.MAX_PERMISSION_FEATURES of them. The promise never rejects: every
   * failure - malformed request, tab gone, dialog unanswered - is a
   * denial.
   *
   * The user decides in the interface, over the channel:
   *   container -> interface  ui:permissionRequest { id, origin, features }
   *   interface -> container  ui:permissionDecision { id, decision }
   *                           decision: 'allow' | 'always' | 'block'
   *   container -> interface  ui:permissionCancel  { id }
   *                           (the request was withdrawn: tab closed or
   *                           navigated, or the dialog timed out)
   * Ids are "perm-<n>", one outstanding dialog at a time, like toast
   * ids. Requests queue in order; an identical request (same tab, origin
   * and feature set) joins the dialog already queued or showing instead
   * of opening another. A request whose tab has closed or navigated away
   * from the page that asked - checked when it is shown and again when
   * the answer arrives - is denied, and an "always" answer for it saves
   * nothing.
   *
   * "Always allow" is stored by the settings store
   * (common/settings/store.js, in this bundle) as
   *   settings.permissions = [ { origin, feature }, ... ]
   * at most the schema's MAX_PERMISSIONS entries. The store is read
   * fresh for every request (and again as a queued dialog would show),
   * so revoking a grant in Settings takes effect on the next request
   * and a damaged value simply prompts again. At the cap a new "always"
   * answer is not stored and behaves as allow-once. Proxied pages cannot
   * read or write the grants: their storage is the proxy's per-site
   * namespace, not this origin's localStorage.
   */
  var PERMISSION_FEATURES = Y.settingsSchema.PERMISSION_FEATURES;
  var MAX_PERMISSION_QUEUE = 8;
  var PERMISSION_DIALOG_TIMEOUT_MS = 120000;
  var permissionSeq = 0;
  var permissionQueue = [];
  var permissionActive = null;

  function validPermissionOrigin(origin) {
    return Y.settingsSchema.isPermissionOrigin(origin);
  }

  /* The canonical form of a feature list, or null when it is not a
   * non-empty subset of PERMISSION_FEATURES within the size cap the
   * bridge and the protocol validator enforce. */
  function normalizePermissionFeatures(features) {
    if (!Array.isArray(features) || !features.length ||
        features.length > C.MAX_PERMISSION_FEATURES) return null;
    var wanted = Object.create(null);
    for (var i = 0; i < features.length; i++) {
      if (PERMISSION_FEATURES.indexOf(features[i]) === -1) return null;
      wanted[features[i]] = true;
    }
    return PERMISSION_FEATURES.filter(function (f) { return wanted[f]; });
  }

  /* The stored always-allow entries, read fresh from the store on every
   * call so a revocation in Settings applies to the very next request.
   * The store sanitises on load, so every entry is already well-formed,
   * deduplicated and within the cap. */
  function alwaysAllowEntries() {
    try {
      return Y.settings.getPermissions();
    } catch (err) {
      return []; /* damaged settings prompt again */
    }
  }

  /* Remember an "always" answer through the store. False when it could
   * not be stored (the grant cap, damaged settings): the answer then
   * stands as allow-once. */
  function saveAlwaysAllow(origin, features) {
    try {
      return Y.settings.grantPermissions(origin, features);
    } catch (err) {
      return false;
    }
  }

  /* The tab still shows the page that asked: same tab, same document
   * (a reload or a navigation to the same URL is a different document),
   * same displayed URL (a same-document step is a navigation too). */
  function permissionTabCurrent(entry) {
    if (tabs.find(entry.tab.id) !== entry.tab || entry.tab.closed ||
        entry.tab.kind !== 'web' || entry.tab.url !== entry.tabUrl) {
      return false;
    }
    try {
      var doc = entry.tabDocument;
      return !!(doc.defaultView && doc.location.href === entry.documentUrl);
    } catch (err) {
      return false;
    }
  }

  function settlePermission(entry, decision) {
    if (permissionActive !== entry) return;
    permissionActive = null;
    clearTimeout(entry.timer);
    var granted = (decision === 'allow' || decision === 'always') &&
      permissionTabCurrent(entry);
    if (granted && decision === 'always') {
      saveAlwaysAllow(entry.origin, entry.features);
    }
    entry.waiters.forEach(function (resolve) { resolve(granted); });
    pumpPermissionQueue();
  }

  function cancelPermission(entry) {
    if (permissionActive !== entry) return;
    try {
      channel.send({ type: 'ui:permissionCancel', id: entry.id });
    } catch (err) { /* interface gone or protocol without the message */ }
    settlePermission(entry, 'block');
  }

  /* Withdraws the showing dialog, and drops queued requests, whose tab
   * has closed or navigated since asking. */
  function invalidateStalePermissions() {
    permissionQueue = permissionQueue.filter(function (entry) {
      if (permissionTabCurrent(entry)) return true;
      entry.waiters.forEach(function (resolve) { resolve(false); });
      return false;
    });
    if (permissionActive && !permissionTabCurrent(permissionActive)) {
      cancelPermission(permissionActive);
    }
  }

  function pumpPermissionQueue() {
    if (permissionActive) return;
    while (permissionQueue.length) {
      var entry = permissionQueue.shift();
      if (!permissionTabCurrent(entry)) {
        entry.waiters.forEach(function (resolve) { resolve(false); });
        continue;
      }
      /* Always-allow is re-read as the dialog would show: an entry saved
       * or revoked while this request queued decides it here. */
      var entries = alwaysAllowEntries();
      entry.features = entry.features.filter(function (feature) {
        return !entries.some(function (e) {
          return e.origin === entry.origin && e.feature === feature;
        });
      });
      if (!entry.features.length) {
        entry.waiters.forEach(function (resolve) { resolve(true); });
        continue;
      }
      permissionActive = entry;
      entry.timer = setTimeout(function () {
        cancelPermission(entry);
      }, PERMISSION_DIALOG_TIMEOUT_MS);
      try {
        channel.send({
          type: 'ui:permissionRequest',
          id: entry.id,
          origin: entry.origin,
          features: entry.features.slice()
        });
      } catch (err) {
        /* No interface to ask (or no such message in its protocol):
         * deny rather than leave the page waiting. */
        settlePermission(entry, 'block');
      }
      return;
    }
  }

  function onPermissionDecision(m) {
    if (!permissionActive || m.id !== permissionActive.id) return;
    if (m.decision !== 'allow' && m.decision !== 'always' &&
        m.decision !== 'block') return;
    settlePermission(permissionActive, m.decision);
  }

  function requestPermission(req) {
    return new Promise(function (resolve) {
      var tab = req && req.tab;
      var features = req && normalizePermissionFeatures(req.features);
      if (!tab || typeof tab.id !== 'string' || tabs.find(tab.id) !== tab ||
          tab.closed || tab.kind !== 'web' ||
          !validPermissionOrigin(req.origin) || !features) {
        resolve(false);
        return;
      }
      var entries = alwaysAllowEntries();
      var ask = features.filter(function (feature) {
        return !entries.some(function (e) {
          return e.origin === req.origin && e.feature === feature;
        });
      });
      if (!ask.length) {
        resolve(true);
        return;
      }
      var tabDocument = null;
      var documentUrl = null;
      try {
        tabDocument = req.document || tab.iframe.contentDocument;
        documentUrl = tabDocument && tabDocument.location.href;
      } catch (err) { /* denied below */ }
      if (!tabDocument || !documentUrl) {
        resolve(false);
        return;
      }
      var key = tab.id + '\n' + req.origin + '\n' + documentUrl + '\n' +
        ask.join(',');
      var existing = permissionActive && permissionActive.key === key
        ? permissionActive
        : permissionQueue.filter(function (e) { return e.key === key; })[0];
      if (existing) {
        existing.waiters.push(resolve);
        return;
      }
      if (permissionQueue.length + (permissionActive ? 1 : 0) >=
          MAX_PERMISSION_QUEUE) {
        resolve(false);
        return;
      }
      permissionQueue.push({
        id: 'perm-' + (++permissionSeq),
        key: key,
        tab: tab,
        tabUrl: tab.url,
        tabDocument: tabDocument,
        documentUrl: documentUrl,
        origin: req.origin,
        features: ask,
        waiters: [resolve],
        timer: null
      });
      pumpPermissionQueue();
    });
  }

  /* ---- the channel ---- */

  var channel = Y.uiChannel.createContainerEnd({
    frame: uiFrame,
    handlers: {
      'ui:ready': function () {
        uiReady = true;
        Y.tabView.resetFavicons(tabs.getTabs());
        sendLayout();
        sendTabs('ui:active');
        maybePrewarmController();
      },
      'ui:geometry': function (m) {
        geometryReported = true;
        applyGeometry(m);
        maybePrewarmController();
      },
      'ui:new': newTab,
      'ui:activate': function (m) { if (tabs.find(m.id)) tabs.activate(m.id); },
      'ui:close': function (m) { if (tabs.find(m.id)) tabs.close(m.id); },
      'ui:move': function (m) { if (tabs.find(m.id)) tabs.move(m.id, Math.min(m.index, tabs.getTabs().length - 1)); },
      'ui:context': function (m) { contextAction(m.id, m.action); },
      'ui:back': function () { withActive(tabs.back); },
      'ui:forward': function () { withActive(tabs.forward); },
      'ui:reload': function () { withActive(tabs.reload); },
      'ui:stop': function () { withActive(tabs.stop); },
      'ui:home': function () { withActive(function (t) { tabs.navigate(t, { kind: 'internal', name: 'newtab' }); }); },
      'ui:settings': openSettings,
      'ui:submit': function (m) { withActive(function (t) { submitText(m.text, t, m.newTab); }); },
      'ui:toastAction': function (m) { toasts.onAction(m.id); },
      /* A toast is gone (closed, expired, acted on): drop its action. */
      'ui:toastDismiss': function (m) { toasts.onDismiss(m.id); },
      'ui:permissionDecision': onPermissionDecision
    }
  });

  /* Only now, with the listener in place (see container.html). */
  uiFrame.src = Y.url.abs('/shell-ui.html');

  /* ------------------------------------------------------------ settings */

  function sendLayout() {
    channel.send({ type: 'ui:layout', layout: Y.settings.load().tabLayout });
  }

  tryStep('settings subscription', function () {
    Y.settings.onChange(sendLayout); // storage events from other windows
  });

  /* ------------------------------------------------------------ tab events */

  tabs.on('tabs', function () {
    invalidateStalePermissions();
    sendTabs('ui:tabs');
  });
  tabs.on('active', function () { sendTabs('ui:active'); });
  tabs.on('update', function (tab) {
    if (tab.closed) return;
    invalidateStalePermissions();
    channel.send({ type: 'ui:update', tab: viewOf(tab), activeId: activeId() });
  });
  tabs.on('limit', function () {
    if (suppressLimitToast) return;
    toast({ message: 'Tab limit reached (' + C.MAX_TABS + '). Close a tab to open a new one.' });
  });
  tabs.on('focusAddress', focusAddress);

  /* --------------------------------------------------------------- bridge */

  /* For proxied pages (called by the Scramjet patch): tab requests only.
   * Read-only, so a page cannot swap it. */
  tryStep('proxy bridge', function () {
    shellBridge = Y.createBridgeProxy({
      tabs: tabs, toast: toast, requestPermission: requestPermission
    });
    Object.defineProperty(global, '__yoroxyShell', {
      value: shellBridge,
      writable: false,
      configurable: false,
      enumerable: false
    });
  });

  /* For the New Tab / Error / Settings pages: validated postMessage requests. */
  tryStep('internal bridge', function () {
    Y.createBridgeInternal({
      tabs: tabs,
      submitText: function (text, tab) { submitText(text, tab, false); },
      newTab: newTab,
      settingsChanged: sendLayout
    });
  });

  /* ------------------------------------------------------- leaving the shell */

  /*
   * The shell's tabs exist only in this window: reloading or closing it
   * discards every tab, on both routes (the injected about:blank shell
   * cannot even be reloaded back into existence). Ask first, but only
   * when something would actually be lost - more than one tab, or a web
   * page showing or loading - so leaving a fresh New Tab shell stays
   * silent. A proxied page's own beforeunload handler is not replaced by
   * this: the browser shows a single confirmation for the window either
   * way, and this only ensures there is one when the page has none.
   */
  global.addEventListener('beforeunload', function (event) {
    var list = tabs.getTabs();
    var wouldLose = list.length > 1 || list.some(function (tab) {
      return tab.kind === 'web' || tab.pendingKind === 'web';
    });
    if (!wouldLose) return;
    event.preventDefault();
    event.returnValue = '';
  });

  /* ---------------------------------------------------------------- boot */

  /* Test hook: boot-seal.js removes the whole Yoroxy namespace (this included)
   * once the page has started, unless the page was served in test mode. */
  Y.shell = { tabs: tabs };

  /* Registration only; the controller itself is built by the prewarm above
   * or by the first web navigation. A synchronous failure is treated like
   * the asynchronous one: surfaced as an error page on first navigation. */
  Promise.resolve()
    .then(function () { return tabs.ensureSW(); })
    .catch(function () { /* surfaced as an error page on first navigation */ });

  /* The first tab is created once the interface has said where the pages go,
   * so that it loads at its real size. */
  /*
   * A standalone internal page hands its destination over as goto=<url>
   * (a proxied page only works while a shell window owns it). Both the
   * query (?goto=) and the fragment (#goto=) spellings are read, so the
   * handover works whichever of them a given route to the shell document
   * preserves: a shell written into an about:blank window inherits the
   * launcher's URL, and browsers differ in which parts of that URL the
   * written document ends up with.
   */
  function initialTarget() {
    try {
      var goto = new URLSearchParams(global.location.search).get('goto');
      if (!goto && global.location.hash.length > 1) {
        goto = new URLSearchParams(global.location.hash.slice(1)).get('goto');
      }
      if (goto && goto.length <= C.MAX_BRIDGE_URL && /^https?:\/\//i.test(goto)) {
        return { kind: 'web', url: new URL(goto).href, via: 'url' };
      }
    } catch (err) { /* ignore */ }
    return { kind: 'internal', name: 'newtab' };
  }

  /* If the interface never reports geometry (it failed to load), start with
   * the content area filling the window rather than staying blank; a later
   * real report still repositions everything. */
  var geometryTimer = setTimeout(function () {
    if (!firstGeometry) return;
    applyGeometry({
      content: { x: 0, y: 0, w: global.innerWidth || 0, h: global.innerHeight || 0 },
      modal: false
    });
    /* Start-up is over either way: do not leave the prewarm waiting on an
     * interface announcement or geometry report that never came. */
    maybePrewarmController(true);
  }, GEOMETRY_FALLBACK_MS);
  new Promise(function (resolve) { firstGeometry = resolve; }).then(function () {
    clearTimeout(geometryTimer);
    var target = initialTarget();
    tabs.createTab({ target: target, active: true, origin: 'user' });
    if (target.kind === 'internal') focusAddress();
  });
})(window);
