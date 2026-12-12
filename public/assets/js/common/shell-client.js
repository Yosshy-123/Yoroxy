/*
 * How an internal page (New Tab, Error, Settings) talks to the browser shell
 * that hosts it. Internal pages run in a tab's iframe, so the shell is their
 * parent window; they send it a message and it decides what to do.
 *
 *   Y.shellClient.submit(text)       "navigate this tab to what was typed"
 *   Y.shellClient.newTab()           "open a new tab"
 *   Y.shellClient.settingsChanged()  "settings were saved, re-read them"
 *   Y.shellClient.inShell()          true when hosted by the shell
 *
 * Each call returns true only when the message can actually reach the shell:
 * the parent window must be a shell document (the container page, or the
 * about:blank document the launcher writes it into) on this origin, and the
 * message must be one this page is allowed to send. Otherwise it returns
 * false and the caller runs its standalone fallback, so a page that merely
 * has some other parent window never reports a success that did not happen.
 * The messages carry no window references: the shell works out which tab
 * sent a message from the message's own source.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  /* Which internal page may send each message (null: any internal page). */
  var SENDER = {
    'yoroxy:submit': '/internal/newtab.html',
    'yoroxy:newTab': '/internal/error.html',
    'yoroxy:settingsChanged': null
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
        var u = new URL(href);
        if (u.origin !== global.location.origin || u.pathname !== '/container.html') return false;
      } catch (err) {
        return false;
      }
    }
    try {
      /* The shell document's own landmarks, so a same-origin about:blank
       * page that merely frames this page does not count as the shell. */
      var doc = parent.document;
      return !!(doc && doc.getElementById('ui') && doc.getElementById('content'));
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
    if (sender && global.location.pathname !== sender) return false;
    try {
      global.parent.postMessage(message, global.location.origin);
      return true;
    } catch (err) {
      return false;
    }
  }

  Y.shellClient = {
    inShell: inShell,
    submit: function (text) {
      text = String(text);
      /* The shell drops over-long submissions; report that up front so the
       * caller falls back instead of losing the input. */
      if (Y.config && text.length > Y.config.MAX_BRIDGE_URL) return false;
      return post({ type: 'yoroxy:submit', text: text });
    },
    newTab: function () { return post({ type: 'yoroxy:newTab' }); },
    settingsChanged: function () { return post({ type: 'yoroxy:settingsChanged' }); }
  };
})(window);
