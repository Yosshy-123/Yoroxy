/*
 * Receives the messages the internal pages (New Tab, History,
 * Bookmarks, Downloads, Settings, Version, Error) send
 * through common/shell-client.js and carries them out.
 *
 * Every message is checked before anything happens; anything that fails a
 * check is dropped silently:
 *
 *   1. event.origin is this app's origin;
 *   2. event.source is the window of one of the shell's tabs (its top frame,
 *      not a frame nested inside the page) - the tab to act on is found from
 *      the source itself; the message never names a window;
 *   3. that tab is showing the internal page allowed to send this message
 *      right now (a proxied page that took the tab over is not);
 *   4. the message is a plain object whose type is on the list below and
 *      whose fields are exactly the expected ones, with the expected types
 *      (the rules are those of protocol/validators.js).
 *
 *   yoroxy:submit { text, newTab }
 *                              from New Tab, Error (the retry address),
 *                              History, Bookmarks, Downloads, Settings
 *                              or Version (a saved page, a download to
 *                              fetch again, or another internal page);
 *                              text: string, at most MAX_BRIDGE_URL
 *                              characters
 *   yoroxy:restoreSession { tabs, activeIndex }
 *                              only from History; the saved session's
 *                              tabs, at most MAX_TABS of them
 *   yoroxy:newTab              only from /internal/error.html
 *   yoroxy:settingsChanged     from any internal page; the shell only re-reads
 *                              the saved settings
 *   yoroxy:suggestions { id, text }
 *                              from New Tab / Settings; answered with a
 *                              'yoroxy:response' naming the id
 *   yoroxy:historyList { id }  from History; answered the same way
 *   yoroxy:openHistory { tabId, delta }
 *                              from History; bring that tab forward and
 *                              step it through its history
 *   yoroxy:shortcut { action, index }
 *                              from any internal page; a shell shortcut
 *                              pressed with focus in that page, carried
 *                              out only for the active tab
 *   yoroxy:back                only from /internal/error.html; step the
 *                              tab back to the page before the error
 *
 * A source window may send at most MAX_MESSAGES_PER_SECOND messages (counted
 * before validation, so malformed floods are dropped as cheaply as valid
 * ones), and settingsChanged reports are coalesced: at most one re-read per
 * SETTINGS_COALESCE_MS, with a trailing one if more arrived meanwhile.
 *
 * deps: { tabs, submitText(text, tab, newTab), restoreSession?(tabs, activeIndex),
 *         newTab(), settingsChanged(),
 *         suggestions?(text) -> data, historyList?() -> data,
 *         openHistory?(tabId, delta), shortcut?(tab, action, index),
 *         back?(tab) }
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var V = Y.validators.V;

  /* Which message exists, which internal page may send it, and its fields. */
  var ANY_INTERNAL = null;
  var FROM = {
    'yoroxy:submit': ['newtab', 'error', 'settings', 'history',
      'bookmarks', 'downloads', 'version'],
    'yoroxy:restoreSession': 'history',
    'yoroxy:newTab': 'error',
    'yoroxy:settingsChanged': ANY_INTERNAL,
    'yoroxy:suggestions': ['newtab', 'settings'],
    'yoroxy:historyList': 'history',
    'yoroxy:openHistory': 'history',
    'yoroxy:shortcut': ANY_INTERNAL,
    'yoroxy:back': 'error'
  };
  var REQUEST_ID = function (v) {
    return typeof v === 'string' && /^req-\d{1,9}$/.test(v)
      ? Y.validators.ok(v) : Y.validators.NO;
  };
  var TAB_ID = function (v) {
    return typeof v === 'string' && /^tab-\d{1,9}$/.test(v)
      ? Y.validators.ok(v) : Y.validators.NO;
  };
  var SHAPES = {
    'yoroxy:submit': { text: V.str(C.MAX_BRIDGE_URL), newTab: V.bool },
    'yoroxy:restoreSession': {
      tabs: V.list(V.obj({
        url: V.str(C.MAX_STORED_URL), title: V.str(200),
        pinned: V.optional(V.bool)
      }), C.MAX_TABS),
      activeIndex: V.int(0, C.MAX_TABS - 1)
    },
    'yoroxy:newTab': {},
    'yoroxy:settingsChanged': {},
    'yoroxy:suggestions': { id: REQUEST_ID, text: V.str(512) },
    'yoroxy:historyList': { id: REQUEST_ID },
    'yoroxy:openHistory': { tabId: TAB_ID, delta: V.int(-200, 200) },
    'yoroxy:shortcut': Y.validators.entry(
      {
        action: V.oneOf(['newTab', 'closeActive', 'focusAddress',
          'activateAt', 'back', 'forward', 'reload', 'home',
          'openHistory', 'openBookmarks', 'openDownloads', 'bookmarkPage',
          'reopenClosed', 'nextTab', 'prevTab', 'zoomIn', 'zoomOut',
          'zoomReset', 'find', 'findNext', 'findPrev']),
        index: V.nullable(V.int(1, 9))
      },
      function (msg) {
        return msg.action === 'activateAt'
          ? msg.index !== null
          : msg.index === null;
      }
    ),
    'yoroxy:back': {}
  };

  var MAX_MESSAGES_PER_SECOND = 30;
  var MESSAGE_WINDOW_MS = 1000;
  var SETTINGS_COALESCE_MS = 100;

  function createBridgeInternal(deps) {
    var tabs = deps.tabs;
    var appOrigin = Y.url.appOrigin();
    var buckets = new WeakMap(); // source window -> { start, count }
    var settingsTimer = null;
    var settingsDirty = false;

    /* True when this source is within its message budget. Every message
     * from the source counts, valid or not. */
    function withinBudget(source) {
      var now = performance.now();
      var bucket = buckets.get(source);
      if (!bucket || now - bucket.start >= MESSAGE_WINDOW_MS) {
        buckets.set(source, { start: now, count: 1 });
        return true;
      }
      bucket.count++;
      return bucket.count <= MAX_MESSAGES_PER_SECOND;
    }

    function settingsChanged() {
      if (settingsTimer !== null) {
        settingsDirty = true;
        return;
      }
      deps.settingsChanged();
      settingsTimer = setTimeout(function () {
        settingsTimer = null;
        if (settingsDirty) {
          settingsDirty = false;
          settingsChanged();
        }
      }, SETTINGS_COALESCE_MS);
    }

    /* The tab whose top frame is `source`, or null. */
    function tabOfSource(source) {
      var list = tabs.getTabs();
      for (var i = 0; i < list.length; i++) {
        try {
          if (list[i].iframe.contentWindow === source) return list[i];
        } catch (err) { /* ignore */ }
      }
      return null;
    }

    /* Name of the internal page the source is showing right now, or null. */
    function internalPageOf(source) {
      try {
        var loc = Y.url.fromLocation(source.location.href);
        return loc.kind === 'internal' ? loc.name : null;
      } catch (err) {
        return null;
      }
    }

    function onMessage(ev) {
      if (ev.origin !== appOrigin || !ev.source) return;
      if (!withinBudget(ev.source)) return;
      var msg = Y.validators.validate(SHAPES, ev.data);
      if (!msg) return;

      var tab = tabOfSource(ev.source);
      if (!tab || tab.closed) return;
      var page = internalPageOf(ev.source);
      var from = FROM[msg.type];
      if (!page || (from !== ANY_INTERNAL &&
          (Array.isArray(from) ? from.indexOf(page) === -1 : from !== page))) return;

      switch (msg.type) {
        case 'yoroxy:submit':
          deps.submitText(msg.text, tab, msg.newTab);
          break;
        case 'yoroxy:restoreSession':
          if (deps.restoreSession) {
            deps.restoreSession(msg.tabs, msg.activeIndex);
          }
          break;
        case 'yoroxy:newTab':
          deps.newTab();
          break;
        case 'yoroxy:settingsChanged':
          settingsChanged();
          break;
        case 'yoroxy:suggestions':
        case 'yoroxy:historyList': {
          var data;
          try {
            data = msg.type === 'yoroxy:suggestions'
              ? (deps.suggestions ? deps.suggestions(msg.text) : null)
              : (deps.historyList ? deps.historyList() : null);
          } catch (err) { data = null; }
          try {
            ev.source.postMessage(
              { type: 'yoroxy:response', id: msg.id, data: data }, appOrigin);
          } catch (err) { /* the page went away */ }
          break;
        }
        case 'yoroxy:openHistory':
          if (deps.openHistory) deps.openHistory(msg.tabId, msg.delta);
          break;
        case 'yoroxy:shortcut':
          if (deps.shortcut) deps.shortcut(tab, msg.action, msg.index);
          break;
        case 'yoroxy:back':
          if (deps.back) deps.back(tab);
          break;
      }
    }

    global.addEventListener('message', onMessage);
  }

  Y.createBridgeInternal = createBridgeInternal;
})(window);
