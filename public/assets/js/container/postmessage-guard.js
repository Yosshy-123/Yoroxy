/*
 * Decides whether a postMessage() from a proxied page's window.open() handle
 * may be delivered to the tab behind it.
 *
 * Every proxied site is served from this app's own origin, so the browser
 * cannot tell sites apart and `targetOrigin` toward the iframe gives no
 * protection. The shell therefore works out the *site* origin itself, from
 * the document that is actually inside the tab's iframe right now (the
 * one that would receive the message), never from cached tab fields.
 *
 * Policy: FAIL CLOSED. A message is delivered only when the receiving
 * document is positively identified and the opener's intent is clear:
 *   - the caller named a targetOrigin (anything but "*" / omitted) and it
 *     equals the receiving page's site origin exactly - the opener itself
 *     declared the recipient, as in a native browser; or
 *   - the caller gave no usable targetOrigin ("*" or omitted) and the
 *     receiving page's site origin is trusted for this tab; or
 *   - the receiver is an about:blank document (the opener's own scratch
 *     window; it holds no foreign content) and no site was named.
 * Anything else - internal pages, an unreadable or unrecognised location,
 * a mismatching targetOrigin, an untrusted origin under "*", any error -
 * is dropped.
 *
 * Trusted origins per tab (used only for "*" / omitted): the URL the
 * opener asked for (window.open / w.location = ...) and the first site
 * origin the tab committed to (covers server redirects, e.g. to www or to
 * a login host). "*" declares no recipient, so without this check a
 * message could reach whatever site the tab was later navigated to.
 *
 *   Y.createPostMessageGuard({ tabs }) -> { trustOrigin(tab, url), markUnlearnable(tab),
 *                                           deliver(tab, openerTab, targetArg, send) }
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  var MAX_TRUSTED_ORIGINS = 8;

  function createPostMessageGuard(deps) {
    var tabs = deps.tabs;
    var trusted = Object.create(null); // tab.id -> { allowed, order, learned, learnable }

    function originOf(url) {
      try {
        var u = new URL(url);
        return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
      } catch (err) {
        return null;
      }
    }

    /*
     * What is inside the tab's iframe right now:
     *   { kind: 'blank' } | { kind: 'web', origin } | null  (unknown / not allowed to receive)
     */
    function receiver(tab) {
      try {
        var href = tab.iframe.contentWindow.location.href;
        if (href === 'about:blank') return { kind: 'blank' };
        var u = new URL(href);
        if (u.origin !== Y.url.appOrigin()) return null;
        /* The site origin is decoded from the proxied path itself: a
         * proxied form that does not decode is not a receiver, and its
         * href on this app's origin is never the site. */
        var decoded = Y.url.decodeProxyPath(u.pathname, '', '');
        if (!decoded) return null; // not a proxied page
        var origin = originOf(decoded);
        return origin ? { kind: 'web', origin: origin } : null;
      } catch (err) {
        return null;
      }
    }

    function trustState(tab) {
      return trusted[tab.id] ||
        (trusted[tab.id] = { allowed: Object.create(null), order: [], learned: false, learnable: true });
    }

    /* A tab reached by name reuse may already hold another site: its
     * committed origin must not become trusted for a later handle. Only
     * origins the opener itself named are trusted for such a tab. */
    function markUnlearnable(tab) {
      trustState(tab).learnable = false;
    }

    function addTrusted(st, origin) {
      if (st.allowed[origin]) return;
      st.allowed[origin] = true;
      st.order.push(origin);
      while (st.order.length > MAX_TRUSTED_ORIGINS) {
        delete st.allowed[st.order.shift()];
      }
    }

    function trustOrigin(tab, url) {
      var o = originOf(url);
      if (o) addTrusted(trustState(tab), o);
    }

    tabs.on('update', function (tab) {
      try {
        var st = trusted[tab.id];
        if (!st) return;
        if (tab.closed) { delete trusted[tab.id]; return; }
        if (st.learned || !st.learnable) return;
        var r = receiver(tab);
        if (r && r.kind === 'web') { addTrusted(st, r.origin); st.learned = true; }
      } catch (err) { /* tracking failure only means fewer trusted origins */ }
    });

    /* A closed tab emits no 'update'; sweep its trusted origins when the
     * tab set changes so they cannot outlive the tab (tab ids are never
     * reused, but the entries would accumulate). */
    tabs.on('tabs', function () {
      try {
        var live = Object.create(null);
        tabs.getTabs().forEach(function (t) { live[t.id] = true; });
        Object.keys(trusted).forEach(function (id) {
          if (!live[id]) delete trusted[id];
        });
      } catch (err) { /* sweeping failure only leaves stale entries */ }
    });

    /* targetOrigin as given to postMessage(message, targetOrigin |
     * { targetOrigin }). Returns the string, undefined for omitted, or
     * null for a value of the wrong type (rejected, never coerced). */
    function requestedTarget(arg) {
      if (arg === undefined) return undefined;
      if (arg && typeof arg === 'object') arg = arg.targetOrigin;
      if (arg === undefined) return undefined;
      return typeof arg === 'string' ? arg : null;
    }

    /* The receiving document, re-read at delivery time so a navigation
     * between the check and the send cannot redirect the message. */
    function deliver(tab, openerTab, targetArg, send) {
      if (!mayDeliver(tab, openerTab, targetArg)) return false;
      send();
      return true;
    }

    function mayDeliver(tab, openerTab, targetArg) {
      try {
        if (tab.closed) return false;
        var target = requestedTarget(targetArg);
        if (target === null) return false;
        var r = receiver(tab);
        if (!r) return false;

        if (r.kind === 'blank') {
          return target === undefined || target === '*' || target === '/';
        }

        if (target !== undefined && target !== '*') {
          /* the opener named the recipient: deliver iff that is who is there */
          var want = target === '/' ? originOf(openerTab && openerTab.url) : originOf(target);
          return !!want && want === r.origin;
        }
        var st = trusted[tab.id];
        return !!st && st.allowed[r.origin] === true;
      } catch (err) {
        return false;
      }
    }

    return { trustOrigin: trustOrigin, markUnlearnable: markUnlearnable, deliver: deliver };
  }

  Y.createPostMessageGuard = createPostMessageGuard;
})(window);
