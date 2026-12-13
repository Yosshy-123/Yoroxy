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
    getShell: function () { return shellBridge; },
    /* A controller that had started is gone (container-scramjet.js):
     * pages already loaded through it keep showing, but their requests
     * now route to a controller that no longer exists. Say so, once per
     * burst, instead of leaving the tabs silently broken; the next
     * navigation rebuilds the controller, and reloading a tab puts it
     * on the new one. */
    onHostLost: function () {
      if (!tabs || !toast) return;
      var anyWeb = tabs.getTabs().some(function (tab) { return tab.kind === 'web'; });
      if (!anyWeb) return;
      toast({
        message: 'The proxy controller restarted. Pages already open may need to be reloaded.',
        actionLabel: 'Reload active tab',
        timeout: 10000,
        dedupeKey: 'controller-lost',
        onAction: function () {
          var active = tabs.getActive();
          if (active && !active.closed && active.kind === 'web') tabs.reload(active);
        }
      });
    }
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
  /*
   * Sending to the interface, gated on the interface document being the
   * one this shell loaded. The interface frame has no name, so no page
   * can aim a navigation at it by name; a load of the frame beyond the
   * loads this shell itself started means the document was replaced
   * anyway (see the load listener at the channel below), and from then
   * until the restored interface announces itself again nothing is sent
   * to the frame - tab state must not reach a document that is not the
   * interface - and nothing it sends is acted on. Toasts raised in the
   * meantime are held for the restored interface; tab state, layout and
   * focus requests are not, because the restored interface is sent all
   * of those fresh when it announces itself. A permission cancel is
   * held too: the channel counts the request outstanding until the
   * cancel is sent, and the restored interface simply has no such
   * dialog to close.
   */
  var uiSwapped = false;
  /* The token in the URL query of the interface document this
   * shell last loaded (loadUi below): its 'ui:ready' must name it. */
  var uiToken = null;
  var uiSendQueue = [];
  var MAX_UI_SEND_QUEUE = 32;
  function sendToUi(msg) {
    if (!uiSwapped) {
      channel.send(msg);
      return;
    }
    if (msg.type !== 'ui:toast' && msg.type !== 'ui:permissionCancel') return;
    uiSendQueue.push(msg);
    while (uiSendQueue.length > MAX_UI_SEND_QUEUE) uiSendQueue.shift();
  }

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
      sendToUi({ type: sendType, tabs: tabs.getTabs().map(viewOf), activeId: activeId() });
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(flush);
    else setTimeout(flush, 0);
  }

  /* ---- toasts: shown by the interface; an action comes back as a message ---- */

  var toasts = Y.toastRegistry.create(sendToUi);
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
      var created;
      try {
        created = tabs.createTab({ target: desc, active: true, origin: 'user', index: tabs.indexOf(tab.id) + 1 });
      } finally {
        suppressLimitToast = false;
      }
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
    sendToUi({ type: 'ui:focusAddress' });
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

  /* A connection that asks for less data, or is slow enough that the
   * controller's wasm would compete with the first page the user
   * actually asked for, skips the prewarm; the first navigation builds
   * the controller then, as it would without a prewarm. */
  function connectionSaver() {
    try {
      var connection = global.navigator && global.navigator.connection;
      if (!connection) return false;
      if (connection.saveData) return true;
      return connection.effectiveType === 'slow-2g' ||
        connection.effectiveType === '2g';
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
    if (connectionSaver()) return;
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
      if (connectionSaver()) return;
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
   * passkeys, DRM, ... - the full list is config PERMISSION_FEATURES)
   * reaches the shell through the bridge
   * (bridge-proxy.js), which resolves the requesting window to its tab
   * and supplies the requesting document's real origin; the origin is
   * derived there, never taken from a page-supplied string. The bridge
   * calls:
   *
   *   requestPermission({ tab, origin, features, detail, document })
   *     -> Promise<boolean>
   *
   * `tab` is the tab record, `origin` the real origin
   * ("https://example.com"), `document` the requesting document (a frame
   * inside the tab may ask; omitted means the tab's top document), and
   * `features` a non-empty subset of PERMISSION_FEATURES, at most
   * C.MAX_PERMISSION_FEATURES of them. `detail` is the granularity
   * inside the one feature the request names (config.js
   * Y.permissionDetail), or null; it is part of the request's identity
   * everywhere below - the joining of identical requests, the block
   * cooldown and the stored grant - so a decision for one form of a
   * feature never answers for another. The promise never rejects: every
   * failure - malformed request, tab gone, dialog unanswered - is a
   * denial.
   *
   * The user decides in the interface, over the channel:
   *   container -> interface  ui:permissionRequest { id, origin, features, detail }
   *   interface -> container  ui:permissionDecision { id, decision }
   *                           decision: 'allow' | 'always' | 'block'
   *   container -> interface  ui:permissionCancel  { id }
   *                           (the request was withdrawn: tab closed or
   *                           navigated, or the dialog timed out)
   * Ids are "perm-<n>", one outstanding dialog at a time, like toast
   * ids. Requests queue in order; an identical request (same tab, same
   * requesting document, origin, feature set and detail) joins the dialog
   * already queued or showing instead of opening another. A dialog is
   * only shown for the active tab: a request from a background tab is
   * held in the queue until its tab is brought forward, so the prompt
   * is never attributed to whichever tab happens to be showing. A
   * request whose asking document is gone - the tab closed, its top
   * document replaced, or the requesting document itself replaced or
   * no longer on the origin that asked, checked when it is shown and
   * again when the answer arrives - is denied, and an "always" answer
   * for it saves nothing. A same-document step (pushState, a hash link)
   * in the top document or the requesting frame is not the document
   * going away and does not stale the request.
   *
   * A "block" answer also starts a cooldown: for
   * PERMISSION_BLOCK_COOLDOWN_MS the same origin asking for any of the
   * blocked features in the same form is denied without a dialog, in
   * memory only, so a site cannot wear the user down by asking again
   * at once. A dialog that times out or is withdrawn is not a block
   * and starts none.
   *
   * "Always allow" is stored by the settings store
   * (common/settings/store.js, in this bundle) as
   *   settings.permissions = [ { origin, feature, detail? }, ... ]
   * where an entry covers a request only when its detail is exactly
   * the request's (an entry with no detail covers a request with
   * none).
   * at most the schema's MAX_PERMISSIONS entries. The store is read
   * fresh for every request (and again as a queued dialog would show),
   * so revoking a grant in Settings takes effect on the next request
   * and a damaged value simply prompts again. At the cap a new "always"
   * answer is not stored, behaves as allow-once, and the user is told
   * it was not saved. Proxied pages cannot
   * read or write the grants: their storage is the proxy's per-site
   * namespace, not this origin's localStorage.
   */
  var PERMISSION_FEATURES = C.PERMISSION_FEATURES;
  var MAX_PERMISSION_QUEUE = 8;
  var PERMISSION_DIALOG_TIMEOUT_MS = 120000;
  var PERMISSION_BLOCK_COOLDOWN_MS = 5 * 60 * 1000;
  var MAX_PERMISSION_COOLDOWNS = 512;
  var permissionSeq = 0;
  var permissionQueue = [];
  var permissionActive = null;
  var permissionCooldowns = Object.create(null); // origin + feature + detail -> expiry
  var permissionCooldownOrder = [];

  function cooldownKey(origin, feature, detail) {
    return origin + '\n' + feature + '\n' + Y.permissionDetail.key(detail);
  }

  /* True when any of `features`, in the form `detail` names, is in its
   * block cooldown for `origin`. Expired entries are dropped as they
   * are met. */
  function inBlockCooldown(origin, features, detail) {
    var now = performance.now();
    var cooled = false;
    features.forEach(function (feature) {
      var key = cooldownKey(origin, feature, detail);
      var until = permissionCooldowns[key];
      if (!until) return;
      if (until > now) cooled = true;
      else delete permissionCooldowns[key];
    });
    return cooled;
  }

  function noteBlockCooldown(origin, features, detail) {
    var until = performance.now() + PERMISSION_BLOCK_COOLDOWN_MS;
    features.forEach(function (feature) {
      var key = cooldownKey(origin, feature, detail);
      if (!permissionCooldowns[key]) permissionCooldownOrder.push(key);
      permissionCooldowns[key] = until;
    });
    while (permissionCooldownOrder.length > MAX_PERMISSION_COOLDOWNS) {
      delete permissionCooldowns[permissionCooldownOrder.shift()];
    }
  }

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

  /* The features of a request that still need asking about: a stored
   * entry covers a feature only when its detail is exactly the
   * request's, so a grant for MIDI without sysex does not cover a
   * request with it, and the reverse. */
  function uncoveredFeatures(entries, origin, features, detail) {
    var detailKey = Y.permissionDetail.key(detail);
    return features.filter(function (feature) {
      return !entries.some(function (e) {
        return e.origin === origin && e.feature === feature &&
          Y.permissionDetail.key(e.detail || null) === detailKey;
      });
    });
  }

  /* Remember an "always" answer through the store. False when it could
   * not be stored (the grant cap, the stored-detail caps, damaged
   * settings): the answer then stands as allow-once. */
  function saveAlwaysAllow(origin, features, detail) {
    try {
      return Y.settings.grantPermissions(origin, features, detail);
    } catch (err) {
      return false;
    }
  }

  /* The real origin of a document inside a tab, decoded from its
   * proxied location, or null when it is not a proxied web page. As
   * in bridge-proxy.js requestingOrigin, the origin is decoded from
   * the proxied path itself: a proxied form that does not decode, and
   * any other page on this app's origin, yields null rather than this
   * app's origin. */
  function documentOrigin(doc) {
    try {
      var here = new URL(doc.location.href);
      if (here.origin !== Y.url.appOrigin()) return null;
      var decoded = Y.url.decodeProxyPath(here.pathname, '', '');
      if (!decoded) return null;
      var u = new URL(decoded);
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
    } catch (err) {
      return null;
    }
  }

  /* The asking document is still there to be granted: same tab, same
   * top document, and the requesting document itself - which may be a
   * frame inside the tab - still inside that tab and still on the
   * origin that asked. Identity, not URL: a reload or a navigation to
   * the same URL is a different document, and a same-document step
   * keeps the document it started in. */
  function permissionTabCurrent(entry) {
    if (tabs.find(entry.tab.id) !== entry.tab || entry.tab.closed ||
        entry.tab.kind !== 'web') {
      return false;
    }
    try {
      if (entry.tab.iframe.contentDocument !== entry.topDocument) return false;
      var win = entry.document && entry.document.defaultView;
      if (!win) return false;
      var top = entry.tab.iframe.contentWindow;
      var w = win;
      var inside = false;
      for (var depth = 0; w && depth < 32; depth++) {
        if (w === top) { inside = true; break; }
        if (!w.parent || w.parent === w) break;
        w = w.parent;
      }
      return inside && documentOrigin(entry.document) === entry.origin;
    } catch (err) {
      return false;
    }
  }

  /* `userDecided` marks an answer the user actually gave, as opposed
   * to a withdrawal or timeout settled as a denial: only a user's
   * "block" starts the cooldown. */
  function settlePermission(entry, decision, userDecided) {
    if (permissionActive !== entry) return;
    permissionActive = null;
    clearTimeout(entry.timer);
    var current = permissionTabCurrent(entry);
    var granted = (decision === 'allow' || decision === 'always') && current;
    if (decision === 'block' && userDecided) {
      noteBlockCooldown(entry.origin, entry.features, entry.detail);
    }
    if (granted && decision === 'always' &&
        !saveAlwaysAllow(entry.origin, entry.features, entry.detail)) {
      toast({
        message: 'Always allow could not be saved, so this site will ask again next time.',
        timeout: 10000,
        dedupeKey: 'permission-save'
      });
    }
    entry.waiters.forEach(function (resolve) { resolve(granted); });
    pumpPermissionQueue();
  }

  function cancelPermission(entry) {
    if (permissionActive !== entry) return;
    try {
      sendToUi({ type: 'ui:permissionCancel', id: entry.id });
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
    if (permissionActive || uiSwapped) return;
    for (var i = 0; i < permissionQueue.length; i++) {
      var entry = permissionQueue[i];
      /* Held until its tab is the active one (see the note above);
       * later requests for the active tab are not held behind it. */
      if (entry.tab !== tabs.getActive()) continue;
      permissionQueue.splice(i, 1);
      i--;
      if (!permissionTabCurrent(entry) ||
          inBlockCooldown(entry.origin, entry.features, entry.detail)) {
        entry.waiters.forEach(function (resolve) { resolve(false); });
        continue;
      }
      /* Always-allow is re-read as the dialog would show: an entry saved
       * or revoked while this request queued decides it here. */
      var entries = alwaysAllowEntries();
      entry.features = uncoveredFeatures(
        entries, entry.origin, entry.features, entry.detail);
      if (!entry.features.length) {
        entry.waiters.forEach(function (resolve) { resolve(true); });
        continue;
      }
      permissionActive = entry;
      entry.timer = setTimeout(function () {
        cancelPermission(entry);
      }, PERMISSION_DIALOG_TIMEOUT_MS);
      try {
        sendToUi({
          type: 'ui:permissionRequest',
          id: entry.id,
          origin: entry.origin,
          features: entry.features.slice(),
          detail: entry.detail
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
    settlePermission(permissionActive, m.decision, true);
  }

  function requestPermission(req) {
    return new Promise(function (resolve) {
      var tab = req && req.tab;
      var features = req && normalizePermissionFeatures(req.features);
      /* The bridge already validated the detail; it is read through
       * the one definition again here, so the queue, the prompt and
       * the stored grant all name the canonical form. */
      var detail = features
        ? Y.permissionDetail.normalize(
          req.detail === undefined ? null : req.detail, features)
        : undefined;
      if (!tab || typeof tab.id !== 'string' || tabs.find(tab.id) !== tab ||
          tab.closed || tab.kind !== 'web' ||
          !validPermissionOrigin(req.origin) || !features ||
          detail === undefined) {
        resolve(false);
        return;
      }
      var entries = alwaysAllowEntries();
      var ask = uncoveredFeatures(entries, req.origin, features, detail);
      if (!ask.length) {
        resolve(true);
        return;
      }
      if (inBlockCooldown(req.origin, ask, detail)) {
        resolve(false);
        return;
      }
      var topDocument = null;
      var document = null;
      try {
        topDocument = tab.iframe.contentDocument;
        document = req.document || topDocument;
      } catch (err) { /* denied below */ }
      /* The document handed over must be the one on the origin asking,
       * inside this tab: the entry below is judged by its identity. */
      var probe = {
        tab: tab, origin: req.origin,
        topDocument: topDocument, document: document
      };
      if (!topDocument || !document || !permissionTabCurrent(probe)) {
        resolve(false);
        return;
      }
      var key = tab.id + '\n' + req.origin + '\n' + ask.join(',') + '\n' +
        Y.permissionDetail.key(detail);
      var sameRequest = function (e) {
        return e.key === key && e.document === document;
      };
      var existing = permissionActive && sameRequest(permissionActive)
        ? permissionActive
        : permissionQueue.filter(sameRequest)[0];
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
        topDocument: topDocument,
        document: document,
        origin: req.origin,
        features: ask,
        detail: detail,
        waiters: [resolve],
        timer: null
      });
      pumpPermissionQueue();
    });
  }

  /* ---- the channel ---- */

  var uiHandlers = {
    'ui:ready': function () {
      if (uiSwapped) {
        /* The restored interface: held toasts and cancels go out, then
         * the fresh layout and tab state below supersede anything the
         * replaced document was shown. */
        uiSwapped = false;
        var held = uiSendQueue;
        uiSendQueue = [];
        held.forEach(function (msg) {
          try { channel.send(msg); } catch (err) { /* stale id: dropped */ }
        });
      }
      Y.tabView.resetFavicons(tabs.getTabs());
      sendLayout();
      sendTabs('ui:active');
      pumpPermissionQueue();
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
  };

  /*
   * Which document in the interface frame is the interface. The
   * channel cannot tell documents apart - a sandboxed frame keeps
   * its opaque origin and its window across documents - so the
   * announcement is what names it: loadUi puts a fresh token in the
   * query of the interface URL it loads (a query, so loading it
   * again is a document load, never a fragment change), and only a
   * 'ui:ready' naming that token, arriving while no interface is
   * currently accepted, is accepted. That ordering closes the
   * races around a replacement: a document swapped in before the interface ever
   * announced itself, or after it did but before the frame's load
   * event is seen here, either cannot name the token or announces
   * itself a second time, and both are treated as the replacement
   * they are (uiDocumentReplaced below: gate, withdraw, reload).
   * While a restore is already loading (uiSwapped), a wrong-token
   * announcement is only dropped: reloading again on each one would
   * let the replaced document keep the interface from ever loading.
   * Nothing else the frame sends is acted on before an announcement
   * is accepted, or while the document is replaced: geometry,
   * decisions and actions only ever follow an accepted 'ui:ready'
   * from the genuine interface, in that order.
   */
  function acceptUiReady(m) {
    if (!uiReady && uiToken && m.token === uiToken) {
      uiReady = true;
      return true;
    }
    if (!uiSwapped) uiDocumentReplaced();
    return false;
  }

  var gatedHandlers = {};
  Object.keys(uiHandlers).forEach(function (type) {
    gatedHandlers[type] = function (m) {
      if (type !== 'ui:ready' && (!uiReady || uiSwapped)) return;
      uiHandlers[type](m);
    };
  });

  var channel = Y.uiChannel.createContainerEnd({
    frame: uiFrame,
    handlers: gatedHandlers,
    acceptReady: acceptUiReady
  });

  /*
   * Loading the interface, and noticing its document being replaced.
   * The frame has no name (container.html), so no page can navigate it
   * by name; if a load nevertheless arrives that this shell did not
   * start - the second load of the frame, or any later one that is not
   * a restore below - the document in the frame is not the interface:
   * the channel is gated (uiSwapped), the modal stacking and the toast
   * actions the old interface held are dropped, a showing permission
   * dialog is withdrawn, and the interface document is loaded again.
   * The restored interface announces itself with 'ui:ready' naming
   * the token loadUi gave it, which lifts the gate; an announcement
   * that cannot name it, or a second one from a document already
   * accepted, is a replacement too (acceptUiReady above). A load
   * this shell started is counted in
   * expectedUiLoads and is never a replacement, unless the frame's
   * address says otherwise: a document loaded from a srcdoc attribute
   * or from any src but the interface's own is a replacement even
   * while a restore is outstanding, because it superseded that
   * restore. Loading the interface therefore sets src first and then
   * removes any srcdoc attribute: srcdoc takes precedence over src,
   * so removing it is what navigates the frame back, to the src just
   * set.
   */
  var uiLoads = 0;
  var expectedUiLoads = 0;
  function newUiToken() {
    var bytes = new Uint8Array(16);
    try {
      global.crypto.getRandomValues(bytes);
    } catch (err) {
      for (var i = 0; i < bytes.length; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    return Array.prototype.map.call(bytes, function (b) {
      return (b < 16 ? '0' : '') + b.toString(16);
    }).join('');
  }
  function loadUi() {
    expectedUiLoads++;
    uiToken = newUiToken();
    uiFrame.src = Y.url.abs('/shell-ui.html') + '?' + uiToken;
    uiFrame.removeAttribute('srcdoc');
  }
  /* The document in the frame is not the interface: gate the
   * channel, drop what the old interface held, withdraw a showing
   * permission dialog, and load the interface again. */
  function uiDocumentReplaced() {
    uiSwapped = true;
    uiReady = false;
    uiFrame.classList.remove('is-modal');
    toasts.clear();
    if (permissionActive) cancelPermission(permissionActive);
    /* Any restore this superseded will never arrive. */
    expectedUiLoads = 0;
    loadUi();
  }
  uiFrame.addEventListener('load', function () {
    uiLoads++;
    var foreignAddress = uiFrame.hasAttribute('srcdoc') ||
      (uiFrame.getAttribute('src') !== null &&
        uiFrame.getAttribute('src') !==
          Y.url.abs('/shell-ui.html') + '?' + uiToken);
    if (!foreignAddress && expectedUiLoads > 0) {
      expectedUiLoads--;
      return;
    }
    if (!foreignAddress && uiLoads < 2) return;
    uiDocumentReplaced();
  });

  /* Only now, with the listener in place (see container.html). */
  loadUi();

  /* ------------------------------------------------------------ settings */

  function sendLayout() {
    sendToUi({ type: 'ui:layout', layout: Y.settings.load().tabLayout });
  }

  tryStep('settings subscription', function () {
    Y.settings.onChange(sendLayout); // storage events from other windows
  });

  /* ------------------------------------------------------------ tab events */

  tabs.on('tabs', function () {
    invalidateStalePermissions();
    sendTabs('ui:tabs');
  });
  tabs.on('active', function () {
    sendTabs('ui:active');
    /* A permission request held for the tab just brought forward can
     * show now. */
    pumpPermissionQueue();
  });
  tabs.on('update', function (tab) {
    if (tab.closed) return;
    invalidateStalePermissions();
    sendToUi({ type: 'ui:update', tab: viewOf(tab), activeId: activeId() });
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
      tabs: tabs, toast: toast, requestPermission: requestPermission,
      /* A shortcut pressed inside the active tab's page goes to the
       * interface, which performs it as it performs the same shortcut
       * pressed with focus in the interface itself. While the
       * interface document is replaced nothing is sent to it, and the
       * shortcut is not taken. */
      shortcut: function (action, index) {
        if (uiSwapped) return false;
        sendToUi({ type: 'ui:shortcut', action: action, index: index });
        return true;
      }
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
   * when something would actually be lost: a web page showing or
   * loading in any tab, or more than one tab that is not a fresh New
   * Tab page. A shell of New Tab pages, and a single internal page
   * (Settings saves as it goes), lose nothing by leaving and stay
   * silent. A proxied page's own beforeunload handler is not replaced by
   * this: the browser shows a single confirmation for the window either
   * way, and this only ensures there is one when the page has none.
   */
  global.addEventListener('beforeunload', function (event) {
    var list = tabs.getTabs();
    var wouldLose = list.some(function (tab) {
      return tab.kind === 'web' || tab.pendingKind === 'web';
    }) || list.filter(function (tab) {
      return !(tab.kind === 'internal' && tab.internalName === 'newtab' &&
        !tab.pending);
    }).length > 1;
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
  /* Removes goto from this window's own URL once it has been read: the
   * address it carries may hold credentials, and neither they nor an
   * unusable value belong in the shell window's address bar or its
   * history entry for the life of the shell. Best effort: a written
   * about:blank document may refuse the rewrite. */
  function stripGotoParam() {
    try {
      var u = new URL(global.location.href);
      var changed = false;
      if (u.searchParams.has('goto')) {
        u.searchParams.delete('goto');
        changed = true;
      }
      if (u.hash.length > 1) {
        var hash = new URLSearchParams(u.hash.slice(1));
        if (hash.has('goto')) {
          hash.delete('goto');
          var rest = hash.toString();
          u.hash = rest ? '#' + rest : '';
          changed = true;
        }
      }
      if (changed) global.history.replaceState(null, '', u.href);
    } catch (err) { /* the parameter stays; nothing else depends on it */ }
  }

  function initialTarget() {
    var goto = null;
    try {
      goto = new URLSearchParams(global.location.search).get('goto');
      if (!goto && global.location.hash.length > 1) {
        goto = new URLSearchParams(global.location.hash.slice(1)).get('goto');
      }
    } catch (err) { /* no handover address */ }
    if (goto) stripGotoParam();
    /* Only an http(s) address within the bridge cap is handed over;
     * anything else - another scheme, an over-long or unparseable
     * value - starts on a New Tab page instead of navigating. */
    try {
      if (goto && goto.length <= C.MAX_BRIDGE_URL && /^https?:\/\//i.test(goto)) {
        return { kind: 'web', url: new URL(goto).href, via: 'url' };
      }
    } catch (err) { /* unparseable: New Tab below */ }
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
