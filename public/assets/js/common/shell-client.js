/*
 * How an internal page (New Tab, History, Bookmarks, Downloads,
 * Settings, Version, Error) talks to the browser shell
 * that hosts it. Internal pages run in a tab's iframe, so the shell is their
 * parent window; they send it a message and it decides what to do.
 *
 *   Y.shellClient.submit(text, newTab?)
 *                                    "navigate this tab to what was typed"
 *                                    (or a new tab, with newTab)
 *   Y.shellClient.restoreSession(tabs, activeIndex)
 *                                    "open these saved-session tabs"
 *   Y.shellClient.openSaved(tab)     "open this one saved tab
 *                                    under its restrictions"
 *   Y.shellClient.openAll(urls)      "open these bookmark addresses
 *                                    in new tabs, in this order"
 *   Y.shellClient.newTab()           "open a new tab"
 *   Y.shellClient.settingsChanged()  "settings were saved, re-read them"
 *   Y.shellClient.suggestions(text)  Promise of address suggestions
 *                                    from bookmarks, closed tabs and
 *                                    open tabs' history (never sent
 *                                    anywhere else)
 *   Y.shellClient.historyList(query) Promise of the open tabs and
 *                                    their history entries; a query
 *                                    searches each tab's whole
 *                                    history in the shell
 *   Y.shellClient.openHistory(tabId, index, url)
 *                                    bring a tab forward and step it
 *                                    through its history to the entry
 *                                    at `index` naming `url`
 *   Y.shellClient.back()             step this tab back (Error page)
 *   Y.shellClient.onReRead(cb)       cb runs when the shell asks
 *                                    this page to re-read what it
 *                                    shows (the History page's
 *                                    open-tabs list, when its tab
 *                                    is brought forward or another
 *                                    tab lands or closes)
 *   Y.shellClient.deleteCookies(host) Promise of how many of the
 *                                    host's cookies the shell's
 *                                    controller held and deleted,
 *                                    or null when no shell answered
 *                                    (Settings site-data deletion)
 *
 * The shell's keyboard shortcuts and the mouse back / forward
 * buttons are forwarded to the shell while focus is in an internal
 * page, exactly as the patch forwards them from a proxied page, so
 * they work on every tab. Nothing is installed on a standalone page,
 * where the browser's own shortcuts apply.
 *   Y.shellClient.inShell()          true when hosted by the shell
 *
 * Each call returns true only when the message can actually reach the shell:
 * the parent window must be a shell document (the container page, or the
 * about:blank document the launcher writes it into) on this origin, and the
 * message must be one this page is allowed to send. Otherwise it returns
 * false, so a page that merely has some other parent window never reports a
 * success that did not happen. A standalone page then runs its fallback; a
 * page inside the shell (inShell()) must not: navigating its own frame would
 * replace the tab's page instead of asking the shell to navigate, so it
 * keeps the input and reports the failure instead.
 * The messages carry no window references: the shell works out which tab
 * sent a message from the message's own source.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  /* Every bundle loads config.js before this file, as it does before
   * every other module that reads the shared constants. */
  var C = Y.config;

  /* Which internal pages may send each message (null: any internal page). */
  var SENDER = {
    'yoroxy:submit': ['/internal/newtab.html', '/internal/error.html',
      '/internal/settings.html', '/internal/history.html',
      '/internal/bookmarks.html', '/internal/downloads.html',
      '/internal/version.html'],
    'yoroxy:restoreSession': '/internal/history.html',
    'yoroxy:openSaved': '/internal/history.html',
    'yoroxy:openAll': '/internal/bookmarks.html',
    'yoroxy:newTab': '/internal/error.html',
    'yoroxy:settingsChanged': null,
    'yoroxy:suggestions': '/internal/newtab.html',
    'yoroxy:historyList': '/internal/history.html',
    'yoroxy:openHistory': '/internal/history.html',
    'yoroxy:shortcut': null,
    'yoroxy:back': '/internal/error.html',
    'yoroxy:deleteCookies': '/internal/settings.html'
  };

  function parentIsShell() {
    var parent = global.parent;
    if (!parent || parent === global) return false;
    var href;
    try {
      /* Throws for a cross-origin parent, which cannot be the shell. */
      href = parent.location.href;
    } catch (err) {
      return false;
    }
    if (href !== 'about:blank') {
      try {
        /* The shell document's URL is not an identifier: the container page
         * is '/container.html', but the launcher writes the same document
         * into an about:blank window whose URL is the launcher's own, under
         * whichever spelling the launcher was opened ('/', '/index.html',
         * ...), or 'about:blank' itself. Same origin plus the landmarks
         * below are what identify it, on every route. */
        if (new URL(href).origin !== global.location.origin) return false;
      } catch (err) {
        return false;
      }
    }
    try {
      /* The shell document's own landmarks: the interface frame and the
       * tab-pages container, so a same-origin page that merely frames this
       * page does not count as the shell. The landmarks identify the shell;
       * they are not a security boundary, and none is needed here: a
       * same-origin page framing this one can already read its document,
       * and the shell itself validates every message's origin, source tab
       * and sending page before acting on it, so a message delivered to a
       * page imitating these landmarks cannot act on a real shell. */
      var doc = parent.document;
      var ui = doc && doc.getElementById('ui');
      var content = doc && doc.getElementById('content');
      return !!(ui && ui.tagName === 'IFRAME' && content);
    } catch (err) {
      return false;
    }
  }

  function inShell() {
    return parentIsShell();
  }

  function post(message) {
    if (!parentIsShell()) return false;
    var sender = SENDER[message.type];
    if (sender && (Array.isArray(sender)
        ? sender.indexOf(global.location.pathname) === -1
        : global.location.pathname !== sender)) return false;
    try {
      global.parent.postMessage(message, global.location.origin);
      return true;
    } catch (err) {
      return false;
    }
  }

  /* Requests the shell answers: the reply is a 'yoroxy:response'
   * message from the parent naming the request id. A request that
   * cannot reach the shell, or is not answered in time, resolves
   * null - the caller shows nothing rather than waiting. */
  var requestSeq = 0;
  var pendingRequests = Object.create(null);
  /* Listeners for the shell's re-read notice. Hiding a tab
   * frame fires no visibilitychange or pageshow in its
   * document, so a page whose contents other tabs can move
   * (History) cannot notice a tab switch, another tab landing,
   * or a tab closing itself. */
  var reReadListeners = [];
  global.addEventListener('message', function (ev) {
    if (ev.origin !== global.location.origin) return;
    if (!global.parent || ev.source !== global.parent) return;
    var msg = ev.data;
    if (msg && msg.type === 'yoroxy:reRead') {
      reReadListeners.slice().forEach(function (cb) { cb(); });
      return;
    }
    if (!msg || msg.type !== 'yoroxy:response' ||
        typeof msg.id !== 'string') return;
    var pending = pendingRequests[msg.id];
    if (!pending) return;
    delete pendingRequests[msg.id];
    clearTimeout(pending.timer);
    pending.resolve(msg.data === undefined ? null : msg.data);
  });

  function request(type, fields, timeoutMs) {
    return new Promise(function (resolve) {
      var id = 'req-' + (++requestSeq);
      var message = fields || {};
      message.type = type;
      message.id = id;
      pendingRequests[id] = {
        resolve: resolve,
        timer: setTimeout(function () {
          delete pendingRequests[id];
          resolve(null);
        }, timeoutMs || 2000)
      };
      if (!post(message)) {
        clearTimeout(pendingRequests[id].timer);
        delete pendingRequests[id];
        resolve(null);
      }
    });
  }

  function savedTabMessage(tab) {
    return { url: String(tab.url), title: String(tab.title || ''),
      pinned: !!tab.pinned,
      sandboxRestrictions: Array.isArray(tab.sandboxRestrictions)
        ? tab.sandboxRestrictions : null };
  }

  Y.shellClient = {
    inShell: inShell,
    /* Exposed so a caller can tell "too long" apart from "no shell". */
    get maxSubmitLength() { return C.MAX_BRIDGE_URL; },
    submit: function (text, newTab) {
      text = String(text);
      /* The shell drops over-long submissions; report that up front so the
       * caller can keep the input and say so instead of losing it. */
      if (text.length > C.MAX_BRIDGE_URL) return false;
      return post({ type: 'yoroxy:submit', text: text, newTab: !!newTab });
    },
    restoreSession: function (tabs, activeIndex) {
      return post({
        type: 'yoroxy:restoreSession',
        tabs: (tabs || []).map(savedTabMessage),
        activeIndex: typeof activeIndex === 'number' ? activeIndex : -1
      });
    },
    openSaved: function (tab) {
      return post({
        type: 'yoroxy:openSaved',
        tab: savedTabMessage(tab)
      });
    },
    openAll: function (urls) {
      return post({
        type: 'yoroxy:openAll',
        urls: (urls || []).map(function (url) { return String(url); })
      });
    },
    newTab: function () { return post({ type: 'yoroxy:newTab' }); },
    settingsChanged: function () { return post({ type: 'yoroxy:settingsChanged' }); },
    suggestions: function (text) {
      return request('yoroxy:suggestions',
        { text: String(text).slice(0, C.MAX_SUGGESTION_QUERY) });
    },
    historyList: function (query) {
      return request('yoroxy:historyList',
        { query: String(query || '').slice(0, C.MAX_HISTORY_QUERY) });
    },
    openHistory: function (tabId, index, url) {
      return post({
        type: 'yoroxy:openHistory', tabId: String(tabId),
        index: index, url: String(url || '')
      });
    },
    back: function () { return post({ type: 'yoroxy:back' }); },
    onReRead: function (cb) {
      if (typeof cb === 'function') reReadListeners.push(cb);
    },
    /* No host deletes every site's cookies. The wait covers a
     * controller start (the shell starts one when none has, so
     * the deletion propagates either way), which the usual
     * request wait would cut off and report as no answer. */
    deleteCookies: function (host) {
      return request('yoroxy:deleteCookies',
        { host: host ? String(host) : '' }, 20000);
    }
  };

  /* The chords of ui/shortcuts.js, forwarded from inside an internal
   * page. The shell decides whether the shortcut runs (a permission
   * prompt or the context menu may own the interface); this page
   * only stops the browser's own handling of the chord - the mouse
   * buttons would otherwise traverse this frame's history behind the
   * shell's back, and F5 would reload this document alone. */
  if (inShell()) {
    var forwardShortcut = function (action, index) {
      return post({
        type: 'yoroxy:shortcut', action: action,
        index: index == null ? null : index
      });
    };
    global.addEventListener('keydown', function (ev) {
      if (!ev.isTrusted || ev.isComposing || ev.keyCode === 229) return;
      var action;
      var index = null;
      if (ev.ctrlKey && !ev.altKey && !ev.metaKey &&
          (ev.key === '+' || ev.key === '=' || ev.code === 'NumpadAdd' ||
           ev.key === '-' || ev.key === '_' ||
           ev.code === 'NumpadSubtract' ||
           ev.key === '0' || ev.code === 'Numpad0')) {
        /* Zoom, as ui/shortcuts.js reads it; Alt or Meta beside
         * Ctrl is not a zoom chord, and a held key repeats. */
        action = ev.key === '+' || ev.key === '=' ||
            ev.code === 'NumpadAdd' ? 'zoomIn'
          : ev.key === '0' || ev.code === 'Numpad0' ? 'zoomReset'
          : 'zoomOut';
      } else if (ev.altKey && !ev.ctrlKey && !ev.metaKey &&
          (ev.key === '+' || ev.key === '=' || ev.code === 'NumpadAdd' ||
           ev.key === '-' || ev.key === '_' ||
           ev.code === 'NumpadSubtract' ||
           ev.key === '0' || ev.code === 'Numpad0')) {
        /* Interface zoom, the Alt form of the zoom chord above;
         * a held key repeats. */
        action = ev.key === '+' || ev.key === '=' ||
            ev.code === 'NumpadAdd' ? 'interfaceZoomIn'
          : ev.key === '0' || ev.code === 'Numpad0'
            ? 'interfaceZoomReset'
          : 'interfaceZoomOut';
      } else if (ev.code === 'F3' && !ev.ctrlKey && !ev.altKey &&
          !ev.metaKey) {
        /* Find next / previous; a held key repeats. */
        action = ev.shiftKey ? 'findPrev' : 'findNext';
      } else if (ev.ctrlKey && !ev.altKey && !ev.metaKey &&
          typeof ev.key === 'string' &&
          (ev.key.toLowerCase() === 'f' && !ev.shiftKey ||
           ev.key.toLowerCase() === 'g')) {
        /* Find in page and find next / previous, as
         * ui/shortcuts.js reads them. Opening does not repeat;
         * stepping does. */
        if (ev.key.toLowerCase() === 'f') {
          if (ev.repeat) return;
          action = 'find';
        } else {
          action = ev.shiftKey ? 'findPrev' : 'findNext';
        }
      } else if (ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey &&
          ev.code === 'KeyP') {
        if (ev.repeat) return;
        action = 'print';
      } else if (ev.repeat) {
        return;
      } else if (ev.code === 'F5' && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
        action = 'reload';
      } else {
        var alt = Y.shortcutKeys.altAction(ev);
        if (!alt) return;
        action = alt.action;
        index = alt.index;
      }
      if (!action) return;
      /* A confirmation dialog open in this page owns the keyboard:
       * Alt+Z must not run a toast action (an Undo, say) behind a
       * destructive-action prompt the user has not answered. The
       * chord is left to the dialog, not forwarded. */
      if (action === 'toastAction') {
        var confirm = global.document &&
          global.document.getElementById('confirm-dialog');
        if (confirm && confirm.open) return;
      }
      if (forwardShortcut(action, index)) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    }, true);
    /* Escape is this page's first, as in a proxied page: the
     * bubble phase lets the page's own handlers claim it (a
     * confirmation dialog open here owns it outright), and an
     * unclaimed Escape closes the shell's layers - the drawer,
     * the find bar, a panel, or stops loading. */
    global.addEventListener('keydown', function (ev) {
      if (!ev.isTrusted || ev.isComposing || ev.keyCode === 229 ||
          ev.repeat || ev.defaultPrevented) return;
      if (ev.key !== 'Escape' || ev.altKey || ev.ctrlKey ||
          ev.metaKey || ev.shiftKey) return;
      var confirm = global.document &&
        global.document.getElementById('confirm-dialog');
      if (confirm && confirm.open) return;
      if (forwardShortcut('escape', null)) ev.preventDefault();
    });
    global.addEventListener('mousedown', function (ev) {
      if (ev.isTrusted && (ev.button === 3 || ev.button === 4)) ev.preventDefault();
    }, true);
    global.addEventListener('auxclick', function (ev) {
      if (!ev.isTrusted || (ev.button !== 3 && ev.button !== 4)) return;
      ev.preventDefault();
      if (forwardShortcut(ev.button === 3 ? 'back' : 'forward', null)) {
        ev.stopPropagation();
      }
    }, true);
  }
})(window);
