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
 *   yoroxy:openSaved { tab }   only from History; one saved row
 *                              opened on its own, under its
 *                              restrictions, no session restored
 *   yoroxy:openAll { urls }    only from Bookmarks; the addresses to
 *                              open in new tabs, in order, at most
 *                              MAX_BOOKMARKS of them
 *   yoroxy:newTab              only from /internal/error.html
 *   yoroxy:settingsChanged     from any internal page; the shell re-reads
 *                              the saved settings and forwards a re-read
 *                              notice to the other internal tabs, whose
 *                              storage event a write that never reached
 *                              storage (unavailable, full quota) does
 *                              not fire
 *   yoroxy:suggestions { id, text }
 *                              from New Tab; answered with a
 *                              'yoroxy:response' naming the id
 *   yoroxy:historyList { id, query }
 *                              from History; answered the same way.
 *                              The query searches each open tab's
 *                              whole history in the shell
 *   yoroxy:openHistory { tabId, index, url }
 *                              from History; bring that tab forward and
 *                              step it through its history
 *   yoroxy:shortcut { action, index }
 *                              from any internal page; a shell shortcut
 *                              pressed with focus in that page, carried
 *                              out only for the active tab
 *   yoroxy:back                only from /internal/error.html; step the
 *                              tab back to the page before the error
 *   yoroxy:deleteCookies { id, host }
 *                              only from Settings; answered with the
 *                              number of the host's cookies the
 *                              controller deleted (every site's,
 *                              with an empty host), or null
 *
 * A source window may send at most MAX_MESSAGES_PER_SECOND messages (counted
 * before validation, so malformed floods are dropped as cheaply as valid
 * ones), and settingsChanged reports are coalesced: at most one re-read per
 * SETTINGS_COALESCE_MS, with a trailing one if more arrived meanwhile.
 *
 * deps: { tabs, submitText(text, tab, newTab), restoreSession?(tabs, activeIndex),
 *         openSaved?(tab),
 *         openAll?(urls), newTab(), settingsChanged(tab),
 *         suggestions?(text) -> data, historyList?(query) -> data,
 *         openHistory?(tabId, index, url),
 *         shortcut?(tab, action, index),
 *         back?(tab), deleteCookies?(host) -> count | Promise<count> }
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
    'yoroxy:openSaved': 'history',
    'yoroxy:openAll': 'bookmarks',
    'yoroxy:newTab': 'error',
    'yoroxy:settingsChanged': ANY_INTERNAL,
    'yoroxy:suggestions': 'newtab',
    'yoroxy:historyList': 'history',
    'yoroxy:openHistory': 'history',
    'yoroxy:shortcut': ANY_INTERNAL,
    'yoroxy:back': 'error',
    'yoroxy:deleteCookies': 'settings'
  };
  var REQUEST_ID = function (v) {
    return typeof v === 'string' && /^req-\d{1,9}$/.test(v)
      ? Y.validators.ok(v) : Y.validators.NO;
  };
  /* The tab id shape stands in protocol/ui-messages.js,
   * which this bundle loads first, as the shortcut entry
   * below is read from there. */
  var TAB_ID = Y.uiMessages.TAB_ID;
  var SAVED_TAB = V.obj({
    url: V.str(C.MAX_STORED_URL), title: V.str(C.MAX_STORED_TITLE),
    pinned: V.bool,
    sandboxRestrictions: V.nullable(
      V.list(V.list(V.str(64), 32), 32))
  });
  var SHAPES = {
    'yoroxy:submit': { text: V.str(C.MAX_BRIDGE_URL), newTab: V.bool },
    'yoroxy:restoreSession': {
      tabs: V.list(SAVED_TAB, C.MAX_TABS),
      activeIndex: V.int(-1, C.MAX_TABS - 1) // -1: no saved tab was active
    },
    'yoroxy:openSaved': { tab: SAVED_TAB },
    'yoroxy:openAll': {
      urls: V.list(V.str(C.MAX_STORED_URL), C.MAX_BOOKMARKS)
    },
    'yoroxy:newTab': {},
    'yoroxy:settingsChanged': {},
    'yoroxy:suggestions': { id: REQUEST_ID,
      text: V.str(C.MAX_SUGGESTION_QUERY) },
    'yoroxy:historyList': { id: REQUEST_ID,
      query: V.str(C.MAX_HISTORY_QUERY) },
    'yoroxy:openHistory': {
      tabId: TAB_ID, index: V.int(0, C.MAX_TAB_HISTORY_ENTRIES - 1),
      url: V.str(C.MAX_HISTORY_LIST_URL)
    },
    'yoroxy:shortcut': Y.uiMessages.SHORTCUT,
    'yoroxy:back': {},
    /* A host name as URL.hostname spells it (punycode, bracketed
     * IPv6): at most 253 characters, no spaces or separators that
     * would make it anything but a host. */
    'yoroxy:deleteCookies': {
      id: REQUEST_ID,
      host: V.str(253)
    }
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

    /* The tab that reported the change has already rendered it;
     * it is named so the shell forwards its re-read notice to
     * the other internal tabs only. A coalesced report keeps
     * the newest reporter: an earlier one getting the notice
     * too is a re-read of the same state, not a wrong one. */
    var settingsReporter = null;
    function settingsChanged(tab) {
      settingsReporter = tab || null;
      if (settingsTimer !== null) {
        settingsDirty = true;
        return;
      }
      deps.settingsChanged(settingsReporter);
      settingsTimer = setTimeout(function () {
        settingsTimer = null;
        if (settingsDirty) {
          settingsDirty = false;
          settingsChanged(settingsReporter);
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
        case 'yoroxy:openSaved':
          if (deps.openSaved) deps.openSaved(msg.tab);
          break;
        case 'yoroxy:openAll':
          if (deps.openAll) deps.openAll(msg.urls);
          break;
        case 'yoroxy:newTab':
          deps.newTab();
          break;
        case 'yoroxy:settingsChanged':
          settingsChanged(tab);
          break;
        case 'yoroxy:suggestions':
        case 'yoroxy:historyList': {
          var data;
          try {
            data = msg.type === 'yoroxy:suggestions'
              ? (deps.suggestions ? deps.suggestions(msg.text) : null)
              : (deps.historyList ? deps.historyList(msg.query) : null);
          } catch (err) { data = null; }
          try {
            ev.source.postMessage(
              { type: 'yoroxy:response', id: msg.id, data: data }, appOrigin);
          } catch (err) { /* the page went away */ }
          break;
        }
        case 'yoroxy:openHistory':
          if (deps.openHistory) {
            deps.openHistory(msg.tabId, msg.index, msg.url);
          }
          break;
        case 'yoroxy:shortcut':
          if (deps.shortcut) deps.shortcut(tab, msg.action, msg.index);
          break;
        case 'yoroxy:back':
          if (deps.back) deps.back(tab);
          break;
        case 'yoroxy:deleteCookies': {
          /* The deletion answers asynchronously: the tab may
           * have navigated meanwhile, and the answer belongs
           * to the Settings document that asked, not to
           * whatever stands in the tab now (a fresh Settings
           * document could even reuse the request id). */
          var askingDoc = null;
          try { askingDoc = ev.source.document; }
          catch (err) { /* judged by page and tab below */ }
          var answer = function (data) {
            if (tab.closed || tabOfSource(ev.source) !== tab ||
                internalPageOf(ev.source) !== 'settings') return;
            try {
              if (askingDoc && ev.source.document !== askingDoc) return;
            } catch (err) { return; }
            try {
              ev.source.postMessage(
                { type: 'yoroxy:response', id: msg.id, data: data },
                appOrigin);
            } catch (err) { /* the page went away */ }
          };
          if (!deps.deleteCookies ||
              (msg.host !== '' &&
                !/^[a-z0-9._[\]:-]+$/i.test(msg.host))) {
            answer(null);
            break;
          }
          Promise.resolve()
            .then(function () { return deps.deleteCookies(msg.host); })
            .then(function (count) {
              answer(typeof count === 'number' ? count : null);
            }, function () { answer(null); });
          break;
        }
      }
    }

    global.addEventListener('message', onMessage);
  }

  Y.createBridgeInternal = createBridgeInternal;
})(window);
