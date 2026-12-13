/*
 * How an internal page (New Tab, Error, Settings) talks to the browser shell
 * that hosts it. Internal pages run in a tab's iframe, so the shell is their
 * parent window; they send it a message and it decides what to do.
 *
 *   Y.shellClient.submit(text)       "navigate this tab to what was typed"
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
    'yoroxy:submit': ['/internal/newtab.html', '/internal/error.html'],
    'yoroxy:newTab': '/internal/error.html',
    'yoroxy:settingsChanged': null,
    'yoroxy:suggestions': ['/internal/newtab.html', '/internal/settings.html'],
    'yoroxy:historyList': '/internal/settings.html',
    'yoroxy:openHistory': '/internal/settings.html'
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
    submit: function (text) {
      text = String(text);
      /* The shell drops over-long submissions; report that up front so the
       * caller can keep the input and say so instead of losing it. */
      if (text.length > maxSubmitLength()) return false;
      return post({ type: 'yoroxy:submit', text: text });
    },
    newTab: function () { return post({ type: 'yoroxy:newTab' }); },
    settingsChanged: function () { return post({ type: 'yoroxy:settingsChanged' }); },
    suggestions: function (text) {
      return request('yoroxy:suggestions', { text: String(text).slice(0, 512) });
    },
    historyList: function () { return request('yoroxy:historyList', {}); },
    openHistory: function (tabId, delta) {
      return post({ type: 'yoroxy:openHistory', tabId: String(tabId), delta: delta });
    }
  };
})(window);
