/*
 * The shell-side handle behind a proxied page's window.open() result.
 *
 * This object itself never reaches the page: the Scramjet patch wraps it in
 * a facade created in the page's realm (scramjet-patch.js), because handing
 * over a shell-realm object would give the page the shell realm's Function
 * constructor through e.g. handle.location.assign.constructor. The facade
 * delegates to the methods here through closures the page cannot inspect.
 *
 * A facade is used instead of the tab's real Window: the real one would let
 * `w.location = url` leave the proxy, because it is not hooked by Scramjet.
 * Location changes are routed through the shell instead, which encodes
 * them. There is deliberately NO `document` (and nothing else that is a
 * window, document or element of the shell or of the tab).
 *
 *   Y.windowHandle.isValidUrl(url)
 *   Y.windowHandle.createFactory({ tabs, guard })
 *     -> make(tab, openerTab, requestedUrl, openerWin) -> handle
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

  /* The native length getter of this realm, which answers a
   * tab window's child-frame count as the browser holds it:
   * the tab document's own length property stands replaceable
   * by its page, so reading it off the window would answer a
   * value the page claimed, not the count. */
  var nativeLengthDesc = Object.getOwnPropertyDescriptor(global, 'length');
  var nativeLengthGetter = nativeLengthDesc && nativeLengthDesc.get
    ? nativeLengthDesc.get : null;

  /* Absolute http(s) URL (or about:blank) within the length limit. */
  function isValidUrl(u) {
    if (typeof u !== 'string' || u.length === 0 || u.length > C.MAX_BRIDGE_URL) return false;
    if (u === 'about:blank') return true;
    try {
      var p = new URL(u).protocol;
      return p === 'http:' || p === 'https:';
    } catch (err) {
      return false;
    }
  }

  function createWindowHandleFactory(deps) {
    var tabs = deps.tabs;
    var guard = deps.guard;

    function make(tab, openerTab, requestedUrl, openerWin) {
      /* The caller has already started the shell load for
       * requestedUrl (a fresh tab's, or a reused named tab's
       * navigation): naming it now binds the guard's redirect
       * learning to that load's landing, and to nothing the tab
       * held before or is taken to later. */
      if (requestedUrl) guard.trustOrigin(tab, requestedUrl, openerTab);

      /* The real address of the document standing in `win`
       * now, decoded from its proxied location, or null when
       * it is not a proxied web page. */
      function documentUrl(win) {
        try {
          var here = new URL(win.location.href);
          if (here.origin === Y.url.appOrigin()) {
            var decoded = Y.url.decodeProxyPath(here.pathname, '', '');
            if (decoded) {
              var u = new URL(decoded);
              if (u.protocol === 'http:' || u.protocol === 'https:') {
                return u.href;
              }
            }
          }
        } catch (err) { /* no proxied document stands there */ }
        return null;
      }

      /* Relative URLs resolve against the document standing in
       * the tab now, as they would for a real Window - never
       * tab.url, which names the pending destination while a
       * load is in flight and the old document still stands.
       * With no web document standing (a fresh blank tab still
       * loading, an internal page), the opener's URL is the
       * base, as an about:blank document inherits its
       * creator's. */
      function resolve(value) {
        var frameWin = null;
        try { frameWin = tab.iframe.contentWindow; }
        catch (err) { /* no document stands in the tab */ }
        var current = documentUrl(frameWin);
        var base = current ||
          (!tab.pending && /^https?:/i.test(tab.url) ? tab.url
            : (openerTab && !openerTab.pending &&
                /^https?:/i.test(openerTab.url)
              ? openerTab.url : undefined));
        try {
          var abs = new URL(String(value), base).href;
          return isValidUrl(abs) ? abs : null;
        } catch (err) {
          return null;
        }
      }

      /* The load is started first and named to the guard second,
       * so the guard binds its redirect learning to this load's
       * landing identity (postmessage-guard.js). The opener itself
       * chose the destination either way. */
      /* The origin of the document holding this handle, decoded
       * from its proxied location, so a navigation it asks for
       * carries cookies as a browser carries them for one that
       * document started. The opener tab's top origin stands
       * where the holding document cannot be read, unless that
       * tab is loading: its url then names the pending
       * destination, not a document that asked for anything. */
      function initiatorOrigin() {
        var here = documentUrl(openerWin);
        if (here) return new URL(here).origin;
        try {
          return openerTab && !openerTab.pending &&
              /^https?:/i.test(openerTab.url)
            ? new URL(openerTab.url).origin : null;
        } catch (err) {
          return null;
        }
      }

      function targetOf(abs) {
        var initiator = initiatorOrigin();
        return initiator
          ? { kind: 'web', url: abs, via: 'url', initiatorOrigin: initiator }
          : abs;
      }

      function go(value) {
        var abs = resolve(value);
        if (!abs || tab.closed) return;
        tabs.navigate(tab, targetOf(abs));
        guard.trustOrigin(tab, abs, openerTab);
      }

      /* location.replace(): the load replaces the tab's current
       * history entry. It goes through the shell like go() - with
       * the replacement asked of the shell navigation itself - so
       * its landing carries the same shell-load identity, and
       * Stop, superseding and the address bar treat it as the
       * load it is. The price over assigning the frame directly
       * is the shell navigation's own path (the controller queue,
       * the pending destination showing while it loads). */
      function replace(value) {
        var abs = resolve(value);
        if (!abs || tab.closed) return;
        tabs.navigate(tab, targetOf(abs), { replace: true });
        guard.trustOrigin(tab, abs, openerTab);
      }

      /* The address of the document standing in the tab now,
       * as a real Window's location reads it: the decoded
       * proxied address, 'about:blank' for a blank document,
       * and '' where no web document stands (an internal page).
       * Never tab.url: while a load is in flight it names the
       * pending destination the opener has not committed to,
       * and settled it is the display form (password stripped,
       * capped), neither of which the standing document's
       * location is. The facade judges whether the opener may
       * read it from this same value. */
      function currentUrl() {
        var frameWin = null;
        try { frameWin = tab.iframe.contentWindow; }
        catch (err) { /* no document stands in the tab */ }
        var doc = documentUrl(frameWin);
        if (doc) return doc;
        try {
          if (frameWin && frameWin.location.href === 'about:blank') {
            return 'about:blank';
          }
        } catch (err) { /* no blank document stands there */ }
        return '';
      }

      var loc = {
        assign: go,
        replace: replace,
        reload: function () { if (!tab.closed) tabs.reload(tab); },
        toString: function () { return currentUrl(); }
      };
      Object.defineProperty(loc, 'href', {
        get: currentUrl,
        set: go,
        enumerable: true
      });
      ['origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash']
        .forEach(function (key) {
          Object.defineProperty(loc, key, {
            get: function () {
              try { return new URL(currentUrl())[key]; } catch (err) { return ''; }
            },
            enumerable: true
          });
        });

      var handle = {
        focus: function () { if (!tab.closed) tabs.activate(tab.id); },
        blur: function () {},
        /* Like a browser: only a tab a script or a link opened may be
         * closed through its handle. */
        close: function () {
          if (!tab.closed && (tab.origin === 'script' || tab.origin === 'link')) {
            tabs.close(tab.id);
          }
        },
        postMessage: function (message, targetOrigin, transfer) {
          if (tab.closed) return;
          if (targetOrigin && typeof targetOrigin === 'object') {
            if (transfer === undefined) transfer = targetOrigin.transfer;
          }
          var win = Y.tabRegistry.frameWindow(tab);
          if (!win) return;
          /* Check and send in one synchronous step: the receiving
           * document cannot change between them. */
          var send = function () {
            /* The tab's iframe always lives on this app's own origin (the
               proxied site is served under the proxy prefix), so that origin
               is the only targetOrigin the browser will accept. Do NOT derive
               it from tab.url: that is the proxied site's URL, which never
               matches and makes the browser drop every message. The
               origin comes from the base URL (Y.url.appOrigin): in the
               launcher's about:blank window the document's own URL
               names no origin. */
            win.postMessage(message, Y.url.appOrigin(), transfer);
          };
          try {
            guard.deliver(tab, openerTab, targetOrigin, send);
          } catch (err) {
            /* An uncloneable message throws to the sender, as the native
             * postMessage does; the patch converts it to the page realm.
             * Anything else is a bug worth seeing. */
            if (err && err.name === 'DataCloneError') throw err;
            console.warn('[Yoroxy] postMessage to a window handle failed: ' +
              (err && err.name || 'Error'));
          }
        }
      };
      var locationAccessor = { get: function () { return loc; }, set: go, enumerable: false };
      Object.defineProperty(handle, 'location', locationAccessor);
      Object.defineProperty(handle, 'closed', { get: function () { return tab.closed; } });
      Object.defineProperty(handle, 'name', {
        get: function () { return tab.name || ''; },
        set: function (value) {
          /* A closed tab keeps the name it had: renaming it would claim
           * the name for a tab that no longer exists. */
          if (tab.closed) return;
          tabs.rename(tab, String(value).slice(0, C.MAX_WINDOW_NAME));
          /* The page reads its own window.name, and a form target
           * naming it finds the frame by it: both follow the
           * claim, as they do when the page renames itself. */
          try {
            tab.iframe.contentWindow.name = tab.name || '';
          } catch (err) { /* the next document reads the claim */ }
          tab.lastWindowName = tab.name || '';
        }
      });
      /* The child-frame count of the document standing in the
       * tab now, as a real Window's length reads it; a closed
       * tab, whose element stands pooled or reused, counts
       * nothing. The page-realm facade answers the same count
       * with the indexed and named child access beside it. */
      Object.defineProperty(handle, 'length', {
        get: function () {
          if (tab.closed || !nativeLengthGetter ||
              tab.iframe.__yoroxyTab !== tab) return 0;
          var win = Y.tabRegistry.frameWindow(tab);
          if (!win) return 0;
          try { return nativeLengthGetter.call(win); }
          catch (err) { return 0; }
        }
      });
      Object.defineProperty(handle, 'frames', { get: function () { return handle; } });
      Object.defineProperty(handle, 'opener', { get: function () { return null; } });
      /* Internal, for the page-realm facade's closures alone: the
       * tab's real window, its id and the origin of the document
       * in it now, so the facade can answer the vendor postMessage
       * judge with the recipient's real origin and stand as the
       * same object a message from the tab names as its source.
       * The handle itself never reaches the page. */
      Object.defineProperty(handle, '__yoroxyWindow', {
        get: function () { return Y.tabRegistry.frameWindow(tab); }
      });
      Object.defineProperty(handle, '__yoroxyTabId', {
        get: function () { return tab.id; }
      });
      Object.defineProperty(handle, '__yoroxyReceiverOrigin', {
        get: function () { return guard.receiverOrigin(tab); }
      });
      ['top', 'parent', 'self', 'window'].forEach(function (key) {
        Object.defineProperty(handle, key, { get: function () { return handle; } });
      });
      return handle;
    }

    return make;
  }

  Y.windowHandle = {
    isValidUrl: isValidUrl, createFactory: createWindowHandleFactory
  };
})(window);
