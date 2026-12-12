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
 *   Y.createWindowHandleFactory({ tabs, guard }) -> make(tab, openerTab, requestedUrl) -> handle
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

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

    function make(tab, openerTab, requestedUrl, opts) {
      if (opts && opts.reused && typeof guard.markUnlearnable === 'function') {
        guard.markUnlearnable(tab);
      }
      if (requestedUrl) guard.trustOrigin(tab, requestedUrl);
      var baseUrl = openerTab && /^https?:/i.test(openerTab.url) ? openerTab.url : null;

      function resolve(value) {
        try {
          var abs = new URL(String(value), baseUrl || (/^https?:/i.test(tab.url) ? tab.url : undefined)).href;
          return isValidUrl(abs) ? abs : null;
        } catch (err) {
          return null;
        }
      }

      function go(value) {
        var abs = resolve(value);
        if (!abs || tab.closed) return;
        guard.trustOrigin(tab, abs); // the opener itself chose this destination
        tabs.navigate(tab, abs);
      }

      /* location.replace(): the load replaces the tab's current history
       * entry. Routing through tabs.navigate() would record a push (the
       * shell started it), so navigate the frame directly under its own
       * prefix and mark the next load as a replacement, the same way a
       * meta refresh does. */
      function replace(value) {
        var abs = resolve(value);
        if (!abs || tab.closed) return;
        guard.trustOrigin(tab, abs);
        var prefix = typeof tabs.framePrefix === 'function' ? tabs.framePrefix(tab) : null;
        var win = Y.tabRegistry.frameWindow(tab);
        if (!prefix || !win || abs === 'about:blank') {
          tabs.navigate(tab, abs);
          return;
        }
        var u = new URL(abs);
        var hash = u.hash;
        u.hash = '';
        if (typeof tabs.replaceNext === 'function') tabs.replaceNext(tab);
        try {
          win.location.assign(prefix + encodeURIComponent(u.href) + hash);
        } catch (err) {
          tabs.navigate(tab, abs);
        }
      }

      function currentUrl() {
        return tab.kind === 'web' || tab.kind === 'blank' ? tab.url : '';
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
               matches and makes the browser drop every message. Nor use
               location.origin: in the launcher's about:blank window it is
               "null". */
            win.postMessage(message, Y.url.appOrigin(), transfer);
          };
          try {
            if (typeof guard.deliver === 'function') {
              guard.deliver(tab, openerTab, targetOrigin, send);
            } else if (guard.mayDeliver(tab, openerTab, targetOrigin)) {
              send();
            }
          } catch (err) {
            /* A message that cannot be cloned is the page's own mistake and is
               dropped, as postMessage itself would throw to the sender. Anything
               else is a bug worth seeing. */
            if (!err || err.name !== 'DataCloneError') console.warn('[Yoroxy] postMessage to a window handle failed', err);
          }
        }
      };
      var locationAccessor = { get: function () { return loc; }, set: go, enumerable: false };
      Object.defineProperty(handle, 'location', locationAccessor);
      Object.defineProperty(handle, 'closed', { get: function () { return tab.closed; } });
      Object.defineProperty(handle, 'name', {
        get: function () { return tab.name || ''; },
        set: function (value) {
          var name = String(value).slice(0, 200);
          if (typeof tabs.rename === 'function') tabs.rename(tab, name);
          else tab.name = name || null;
        }
      });
      Object.defineProperty(handle, 'length', { get: function () { return 0; } });
      Object.defineProperty(handle, 'frames', { get: function () { return handle; } });
      Object.defineProperty(handle, 'opener', { get: function () { return null; } });
      ['top', 'parent', 'self', 'window'].forEach(function (key) {
        Object.defineProperty(handle, key, { get: function () { return handle; } });
      });
      return handle;
    }

    return make;
  }

  Y.windowHandle = { isValidUrl: isValidUrl };
  Y.createWindowHandleFactory = createWindowHandleFactory;
})(window);
