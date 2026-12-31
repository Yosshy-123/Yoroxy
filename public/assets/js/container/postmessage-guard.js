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
 *     declared the recipient, as in a native browser. "/" names the
 *     sending document's own site origin, read from the document actually
 *     in the sending tab (never its pending destination, which tab.url
 *     already names while the old page still stands); a sender that
 *     cannot be identified that way fails closed; or
 *   - the caller gave no usable targetOrigin ("*" or omitted) and the
 *     receiving page's site origin is trusted for this tab; or
 *   - the receiver is an about:blank document (the opener's own scratch
 *     window; it holds no foreign content) and no site was named, or
 *     "/" was named by an identified sender.
 * Anything else - internal pages, an unreadable or unrecognised location,
 * a mismatching targetOrigin, an untrusted origin under "*", any error -
 * is dropped.
 *
 * Trusted origins per tab (used only for "*" / omitted): the URL the
 * opener asked for (window.open / w.location = ...) and the site
 * origin that load lands on (covers server redirects, e.g. to www or
 * to a login host). Learning is bound to the identity of the
 * shell-started load the opener named: trustOrigin is called once
 * that load has started and records its navigation token, and the
 * origin is learned only when the tab manager reports that very
 * load landing successfully (its 'load' event), within the load's
 * timeout. A load that is stopped, superseded (by the user, the
 * page, a reload or a traversal), or lands on an error page teaches
 * nothing, and neither does whatever the tab is taken to afterwards:
 * their landings carry a different token, or are not the shell load
 * at all. The price is coupling - callers must start the load
 * before naming it here, and a legitimate redirect that arrives as
 * a later, separate load (a client-side redirect after landing, a
 * reload of the pending destination) is not learned. That fails
 * closed: the opener can still name the recipient explicitly.
 * "*" declares no recipient, so without this check a message could
 * reach whatever site the tab was later navigated to.
 *
 * The child-to-opener direction (window.opener.postMessage) trusts
 * the origin actually in the opener tab when the child was created
 * (trustCurrentOrigin, called by the bridge then): the popup was
 * opened by that document to report back to it, so its "*" reaches
 * it, and only it - once the opener tab moves to another site the
 * message is dropped, as any untrusted "*" is. No learn window is
 * opened for it: where the opener goes next is not the child's to
 * learn.
 *
 * Trust is held per (receiving tab, sending tab) pair: a handle
 * one opener holds into a tab must not lend its trusted origins
 * to another tab's handle into the same tab, nor the child's
 * report-back trust to a different child of the same opener.
 *
 *   Y.createPostMessageGuard({ tabs }) -> { trustOrigin(tab, url, fromTab),
 *     trustCurrentOrigin(tab, fromTab),
 *     deliver(tab, openerTab, targetArg, send),
 *     receiverOrigin(tab) }
 *   receiverOrigin answers the site origin of the document in the
 *   tab now, 'blank' for an about:blank document, or null when no
 *   receiving document can be positively identified: the same
 *   identification deliver() judges, for a caller that must name
 *   the recipient before delivery is attempted.
 *   trustOrigin must be called after the shell load for `url` has
 *   started in the tab, so the load it may learn from is the one
 *   standing then. (deliver's openerTab is the sending tab.)
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  var MAX_TRUSTED_ORIGINS = 8;
  /* How long after the opener names a destination its redirect may
   * still be learned: the shell's loading timeout (config.js
   * LOADING_TIMEOUT_MS), after which that load is given up on. */
  var LEARN_WINDOW_MS = Y.config.LOADING_TIMEOUT_MS;

  function createPostMessageGuard(deps) {
    var tabs = deps.tabs;
    var trusted = Object.create(null); // receiverId + '\n' + senderId -> { receiverId, senderId, allowed, order, expectToken, expectUntil }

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

    function pairKey(tab, fromTab) {
      return tab.id + '\n' + (fromTab ? fromTab.id : '');
    }

    function trustState(tab, fromTab) {
      var key = pairKey(tab, fromTab);
      return trusted[key] ||
        (trusted[key] = { receiverId: tab.id,
          senderId: fromTab ? fromTab.id : '',
          allowed: Object.create(null), order: [],
          expectToken: 0, expectUntil: 0 });
    }

    function addTrusted(st, origin) {
      if (st.allowed[origin]) return;
      st.allowed[origin] = true;
      st.order.push(origin);
      while (st.order.length > MAX_TRUSTED_ORIGINS) {
        delete st.allowed[st.order.shift()];
      }
    }

    /* Trust the site origin in the tab right now, and nothing
     * else: no destination was named, so no redirect is learned. */
    function trustCurrentOrigin(tab, fromTab) {
      var r = receiver(tab);
      if (r && r.kind === 'web') addTrusted(trustState(tab, fromTab), r.origin);
    }

    function trustOrigin(tab, url, fromTab) {
      var o = originOf(url);
      if (!o) return;
      var st = trustState(tab, fromTab);
      addTrusted(st, o);
      /* The opener named a destination and its shell load has
       * started: that load's landing - and only that landing,
       * named by its navigation token - may teach the origin it
       * committed to (a redirect), within the load's window. Each
       * new destination the opener names replaces the expectation
       * with its own load's. A token of 0 names no load (tokens
       * are positive), so nothing is expected then. */
      st.expectToken = tab.navToken || 0;
      st.expectUntil = performance.now() + LEARN_WINDOW_MS;
    }

    /* A load landed in a tab (tab-manager.js onLoad): every pair
     * receiving into it that was expecting this very load spends
     * its expectation here, whatever the landing was. The origin
     * is learned only when the landing is the shell-started load
     * itself, it did not land on an error page, and it arrived
     * within the load's window - a stopped, superseded or timed
     * out load, and any later navigation, carry another token or
     * are not the shell load, so they teach nothing. */
    tabs.on('load', function (landing) {
      try {
        var tab = landing.tab;
        Object.keys(trusted).forEach(function (key) {
          var st = trusted[key];
          if (!st || st.receiverId !== tab.id) return;
          if (tab.closed) { delete trusted[key]; return; }
          if (!st.expectToken || st.expectToken !== landing.token) return;
          st.expectToken = 0;
          if (!landing.shellStarted || landing.failed) return;
          if (performance.now() > st.expectUntil) return;
          var r = receiver(tab);
          if (r && r.kind === 'web') addTrusted(st, r.origin);
        });
      } catch (err) { /* tracking failure only means fewer trusted origins */ }
    });

    /* A closed tab emits no 'update'; sweep its trusted origins when the
     * tab set changes so they cannot outlive the tab (tab ids are never
     * reused, but the entries would accumulate). */
    tabs.on('tabs', function () {
      try {
        var live = Object.create(null);
        tabs.getTabs().forEach(function (t) { live[t.id] = true; });
        Object.keys(trusted).forEach(function (key) {
          var st = trusted[key];
          if (!live[st.receiverId] ||
              (st.senderId && !live[st.senderId])) delete trusted[key];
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

        if (target === '/') {
          /* "/" is the sender's own origin: decode it from the
           * document actually in the sending tab, as the receiver
           * is decoded - tab.url names the pending destination
           * while the sending page still stands, so it would
           * attribute the message to a site that has not loaded.
           * A closed sender, or one standing on an internal,
           * blank or undecodable document, names no origin and
           * fails closed. A blank receiver holds no foreign
           * content, so an identified sender reaches it. */
          if (!openerTab || openerTab.closed) return false;
          var sender = receiver(openerTab);
          if (!sender || sender.kind !== 'web') return false;
          return r.kind === 'blank' || sender.origin === r.origin;
        }

        if (r.kind === 'blank') {
          return target === undefined || target === '*';
        }

        if (target !== undefined && target !== '*') {
          /* the opener named the recipient: deliver iff that is who is there */
          var want = originOf(target);
          return !!want && want === r.origin;
        }
        var st = trusted[pairKey(tab, openerTab)];
        return !!st && st.allowed[r.origin] === true;
      } catch (err) {
        return false;
      }
    }

    function receiverOrigin(tab) {
      if (!tab || tab.closed) return null;
      var r = receiver(tab);
      if (!r) return null;
      return r.kind === 'blank' ? 'blank' : r.origin;
    }

    return { trustOrigin: trustOrigin, trustCurrentOrigin: trustCurrentOrigin, deliver: deliver, receiverOrigin: receiverOrigin };
  }

  Y.createPostMessageGuard = createPostMessageGuard;
})(window);
