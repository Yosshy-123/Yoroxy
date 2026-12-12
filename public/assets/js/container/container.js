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
 * about:blank window (see index.html). Do not use location.origin or
 * location.reload() here.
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

  function maybePrewarmController() {
    if (prewarmStarted || !uiReady || !geometryReported) return;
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
      'ui:toastDismiss': function (m) { toasts.onDismiss(m.id); }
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

  tabs.on('tabs', function () { sendTabs('ui:tabs'); });
  tabs.on('active', function () { sendTabs('ui:active'); });
  tabs.on('update', function (tab) {
    if (tab.closed) return;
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
    shellBridge = Y.createBridgeProxy({ tabs: tabs, toast: toast });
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
  /* A standalone internal page hands its destination over as ?goto=<url>
   * (a proxied page only works while a shell window owns it). */
  function initialTarget() {
    try {
      var goto = new URLSearchParams(global.location.search).get('goto');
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
  }, GEOMETRY_FALLBACK_MS);
  new Promise(function (resolve) { firstGeometry = resolve; }).then(function () {
    clearTimeout(geometryTimer);
    var target = initialTarget();
    tabs.createTab({ target: target, active: true, origin: 'user' });
    if (target.kind === 'internal') focusAddress();
  });
})(window);
