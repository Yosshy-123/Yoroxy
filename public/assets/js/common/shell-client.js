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
 *   Y.shellClient.newTab()           "open a new tab"
 *   Y.shellClient.settingsChanged()  "settings were saved, re-read them"
 *   Y.shellClient.suggestions(text)  Promise of address suggestions
 *                                    from bookmarks, closed tabs and
 *                                    open tabs' history (never sent
 *                                    anywhere else)
 *   Y.shellClient.historyList()      Promise of the open tabs and
 *                                    their history entries
 *   Y.shellClient.openHistory(tabId, delta)
 *                                    bring a tab forward and step it
 *                                    through its history
 *   Y.shellClient.back()             step this tab back (Error page)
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

  /*
   * The longest text submit() will send: config.MAX_BRIDGE_URL where the
   * page loads config.js. The Error page does not, so the value is repeated
   * here; the two must stay equal, because the shell drops longer texts.
   */
  function maxSubmitLength() {
    return (Y.config && Y.config.MAX_BRIDGE_URL) || 32768;
  }

  /* Which internal pages may send each message (null: any internal page). */
  var SENDER = {
    'yoroxy:submit': ['/internal/newtab.html', '/internal/error.html',
      '/internal/settings.html', '/internal/history.html',
      '/internal/bookmarks.html', '/internal/downloads.html',
      '/internal/version.html'],
    'yoroxy:restoreSession': '/internal/history.html',
    'yoroxy:newTab': '/internal/error.html',
    'yoroxy:settingsChanged': null,
    'yoroxy:suggestions': ['/internal/newtab.html', '/internal/settings.html'],
    'yoroxy:historyList': '/internal/history.html',
    'yoroxy:openHistory': '/internal/history.html',
    'yoroxy:shortcut': null,
    'yoroxy:back': '/internal/error.html'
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
  global.addEventListener('message', function (ev) {
    if (ev.origin !== global.location.origin) return;
    if (!global.parent || ev.source !== global.parent) return;
    var msg = ev.data;
    if (!msg || msg.type !== 'yoroxy:response' ||
        typeof msg.id !== 'string') return;
    var pending = pendingRequests[msg.id];
    if (!pending) return;
    delete pendingRequests[msg.id];
    clearTimeout(pending.timer);
    pending.resolve(msg.data === undefined ? null : msg.data);
  });

  function request(type, fields) {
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
        }, 2000)
      };
      if (!post(message)) {
        clearTimeout(pendingRequests[id].timer);
        delete pendingRequests[id];
        resolve(null);
      }
    });
  }

  Y.shellClient = {
    inShell: inShell,
    /* Exposed so a caller can tell "too long" apart from "no shell". */
    get maxSubmitLength() { return maxSubmitLength(); },
    submit: function (text, newTab) {
      text = String(text);
      /* The shell drops over-long submissions; report that up front so the
       * caller can keep the input and say so instead of losing it. */
      if (text.length > maxSubmitLength()) return false;
      return post({ type: 'yoroxy:submit', text: text, newTab: !!newTab });
    },
    restoreSession: function (tabs, activeIndex) {
      return post({
        type: 'yoroxy:restoreSession',
        tabs: (tabs || []).map(function (tab) {
          return { url: String(tab.url), title: String(tab.title || ''),
            pinned: !!tab.pinned };
        }),
        activeIndex: activeIndex || 0
      });
    },
    newTab: function () { return post({ type: 'yoroxy:newTab' }); },
    settingsChanged: function () { return post({ type: 'yoroxy:settingsChanged' }); },
    suggestions: function (text) {
      return request('yoroxy:suggestions', { text: String(text).slice(0, 512) });
    },
    historyList: function () { return request('yoroxy:historyList', {}); },
    openHistory: function (tabId, delta) {
      return post({ type: 'yoroxy:openHistory', tabId: String(tabId), delta: delta });
    },
    back: function () { return post({ type: 'yoroxy:back' }); }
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
      var action = null;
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
      } else if (ev.repeat) {
        return;
      } else if (ev.code === 'F5' && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
        action = 'reload';
      } else {
        if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
        if (ev.shiftKey && ev.code !== 'KeyT' && ev.code !== 'KeyB') return;
        if (ev.code === 'KeyT') action = ev.shiftKey ? 'reopenClosed' : 'newTab';
        else if (ev.code === 'KeyW') action = 'closeActive';
        else if (ev.code === 'KeyL' || ev.code === 'KeyD') action = 'focusAddress';
        else if (ev.code === 'KeyR') action = 'reload';
        else if (ev.code === 'KeyB') action = ev.shiftKey ? 'bookmarkPage' : 'openBookmarks';
        else if (ev.code === 'KeyH') action = 'openHistory';
        else if (ev.code === 'KeyJ') action = 'openDownloads';
        else if (ev.code === 'ArrowLeft') action = 'back';
        else if (ev.code === 'ArrowRight') action = 'forward';
        else if (ev.code === 'Home') action = 'home';
        else if (ev.code === 'PageDown') action = 'nextTab';
        else if (ev.code === 'PageUp') action = 'prevTab';
        else if (/^Digit[1-9]$/.test(ev.code || '')) {
          action = 'activateAt';
          index = Number(ev.code.slice(5));
        }
      }
      if (!action) return;
      if (forwardShortcut(action, index)) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    }, true);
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
