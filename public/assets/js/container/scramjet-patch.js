/*
 * The Yoroxy patch for proxied pages, as a Scramjet plugin.
 *
 * Scramjet itself rewrites URLs, masks top/parent/frameElement inside the
 * proxy and follows meta refresh. What it does not do is route "open a new
 * tab / window" requests into this shell's tab bar. That is this file:
 *
 *   - link and form targets (_blank, named, _top, _parent) and modifier /
 *     middle clicks open shell tabs instead of real browser windows;
 *   - window.open / window.close / history.back|forward|go of a tab's top
 *     document go through the shell bridge (__yoroxyShell);
 *   - Reflect / Object descriptor routes to top / parent / frameElement
 *     answer with the page itself (or null), never the shell.
 *
 * The plugin runs in the shell realm, but the patch itself must run in the
 * proxied page's realm: a function defined in the shell and handed to the
 * page would give the page the shell realm's Function constructor. So
 * yoroxyPagePatch below is written as a self-contained function, serialised
 * with toString(), and evaluated in the page through the client's native
 * indirect eval (unrewritten). `boot` carries plain data, the shell bridge
 * object (whose methods validate everything they get) and a few host-realm
 * accessor functions for the accesses Scramjet rewrites in this source.
 * The patch captures them in closures and never returns a host-realm object
 * or function to the page: window.open results are facades built in the
 * page realm, location objects included.
 *
 *   Y.createScramjetPatchPlugin(getShell) -> ManagedPlugin
 *     getShell() returns the bridge object (bridge-proxy.js).
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  /*
   * Runs inside the proxied document. `boot` is
   *   { shell, framePrefix, tabTop, isTopLevel, nativeSetAttribute,
   *     nativeGetAttribute, getLocation, getParent,
   *     nativeAssign, setHash }
   * shell may be null (no shell: everything navigates the current frame and
   * a real browser window is never opened). This function must not reference
   * anything from the shell realm: it is serialised and evaluated in the page.
   * Installing once per document is the plugin's job (a WeakSet there).
   */
  function yoroxyPagePatch(boot) {
    'use strict';
    var o = window;
    if (!o.document) return;

    var shell = boot.shell || null;
    var framePrefix = boot.framePrefix || '';
    var tabTop = boot.tabTop || o;
    var nativeSetAttr = boot.nativeSetAttribute
      ? function (el, name, value) { return callHost(boot.nativeSetAttribute, null, [el, name, value]); }
      : null;
    var nativeGetAttr = boot.nativeGetAttribute
      ? function (el, name) { return callHost(boot.nativeGetAttribute, null, [el, name]); }
      : null;
    // Scramjet rewrites .location / .parent accesses in this source too
    // (computed ones included), so the real accesses arrive via boot.
    var getLocation = function (obj) { return callHost(boot.getLocation, null, [obj]); };
    var getParent = function (obj) { return callHost(boot.getParent, null, [obj]); };
    var nativeAssign = boot.nativeAssign
      ? function (w, url) { return callHost(boot.nativeAssign, null, [w, url]); }
      : null;
    var bootSetHash = boot.setHash
      ? function (w, hash) { return callHost(boot.setHash, null, [w, hash]); }
      : null;
    var nativeSetTimeout = o.setTimeout;
    var getAttr = o.Element.prototype.getAttribute;
    var setAttr = o.Element.prototype.setAttribute;
    var removeAttr = o.Element.prototype.removeAttribute;
    var hasAttr = o.Element.prototype.hasAttribute;

    /* Calls into the shell / host realm: an exception there must reach
     * the page as a page-realm Error, never as a foreign-realm object
     * whose constructor leads back to the shell. */
    function pageError(err) {
      var message = 'The operation failed.';
      try {
        if (err && typeof err.message === 'string' && err.message) message = err.message;
      } catch (ignore) { /* keep the generic message */ }
      var out = new o.Error(message);
      try {
        if (err && typeof err.name === 'string' && err.name) out.name = err.name;
      } catch (ignore) { /* ignore */ }
      return out;
    }
    function callHost(fn, thisArg, args) {
      try {
        return fn.apply(thisArg, args);
      } catch (err) {
        throw pageError(err);
      }
    }
    function callShell(method, args) {
      return callHost(shell[method], shell, args);
    }


    /* ---- hardening: descriptor routes to the shell -------------------- */
    (function harden() {
      var hasOwn = Object.prototype.hasOwnProperty;
      var GUARDED = Object.create(null);
      GUARDED.top = true;
      GUARDED.parent = true;
      GUARDED.frameElement = true;
      function guarded(k) { return typeof k === 'string' && GUARDED[k] === true; }
      /* Any window the page can name answers for itself: top / parent are
       * the window itself, frameElement is null. That covers this document
       * and any other window object a descriptor route is aimed at. */
      function isWindow(target) {
        try {
          return !!target && (typeof target === 'object' || typeof target === 'function') &&
            target.window === target;
        } catch (err) {
          return false;
        }
      }
      function safeValue(target, k) { return k === 'frameElement' ? null : target; }
      function safeDescriptor(target, k) {
        return { configurable: true, enumerable: true, get: function () { return safeValue(target, k); }, set: undefined };
      }
      // top/parent/frameElement are masked by Scramjet's JS rewriting in
      // page scripts; the descriptor routes below cover the rest.
      try {
        var R = o.Reflect;
        var reflectGet = R.get;
        var reflectGopd = R.getOwnPropertyDescriptor;
        R.get = function (target, key) {
          if (guarded(key) && isWindow(target)) return safeValue(target, key);
          return reflectGet.apply(this, arguments);
        };
        R.getOwnPropertyDescriptor = function (target, key) {
          if (guarded(key) && isWindow(target)) return safeDescriptor(target, key);
          return reflectGopd.apply(this, arguments);
        };
      } catch (err) { /* ignore */ }
      try {
        var O = o.Object;
        var objectGopd = O.getOwnPropertyDescriptor;
        var objectGopds = O.getOwnPropertyDescriptors;
        O.getOwnPropertyDescriptor = function (target, key) {
          if (guarded(key) && isWindow(target)) return safeDescriptor(target, key);
          return objectGopd.apply(this, arguments);
        };
        O.getOwnPropertyDescriptors = function (target) {
          var all = objectGopds.apply(this, arguments);
          if (all && isWindow(target)) {
            var copy = {};
            for (var name in all) {
              if (hasOwn.call(all, name)) copy[name] = all[name];
            }
            if (typeof Object.getOwnPropertySymbols === 'function') {
              Object.getOwnPropertySymbols(all).forEach(function (sym) {
                copy[sym] = all[sym];
              });
            }
            for (var key in GUARDED) {
              if (hasOwn.call(copy, key)) copy[key] = safeDescriptor(target, key);
            }
            return copy;
          }
          return all;
        };
      } catch (err) { /* ignore */ }
    })();

    /* ---- frame topology ------------------------------------------------ */
    // The tab's top document is the frame the shell created; Scramjet tells
    // us whether this document is it. For nested frames, parent/top are the
    // proxied ancestors (Scramjet masks the shell out of the chain).
    function isTabTop() {
      return boot.isTopLevel || tabTop === o;
    }

    /* An opaque-origin document (a sandboxed frame without
     * allow-same-origin, a data: document, ...) gets no new tabs and no
     * top navigation, matching the sandbox restrictions a browser would
     * apply to it. */
    function isOpaque() {
      try { return o.origin === 'null'; } catch (err) { return true; }
    }

    /* ---- user-activation bookkeeping (pop-up blocking) ----------------- */
    var gesture = { count: 0, used: 0 }; // activation from before this document does not count
    ['pointerdown', 'keydown'].forEach(function (type) {
      o.addEventListener(type, function (ev) {
        if (ev.isTrusted) gesture.count++;
      }, true);
    });
    // true = script may open a tab now (activation consumed), false = blocked,
    // null = userActivation unavailable (the shell rate-limits instead)
    function claimActivation() {
      var ua = o.navigator && o.navigator.userActivation;
      if (!ua) return null;
      if (!ua.isActive || gesture.used === gesture.count) return false;
      gesture.used = gesture.count;
      return true;
    }

    /* ---- URL helpers --------------------------------------------------- */
    // Absolute real http(s) URL or null. document.baseURI and the href /
    // action getters are hooked by Scramjet to report real URLs.
    function toAbsolute(raw) {
      try {
        var u = new URL(String(raw), o.document.baseURI);
        return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
      } catch (err) {
        return null;
      }
    }

    // Navigate a frame of this tab to a real URL. The proxied path is built
    // directly so the navigation stays inside this tab's frame prefix
    // whichever frame it targets.
    function navigateWindow(w, url) {
      var u = new URL(url);
      var hash = u.hash;
      u.hash = '';
      var target = framePrefix + encodeURIComponent(u.href) + hash;
      // The hooked location.assign would rewrite the proxied path again;
      // assign it on the real location instead.
      try {
        if (nativeAssign) nativeAssign(w, target);
        else w.location.assign(target);
      } catch (err) {
        if (nativeAssign) nativeAssign(o, target);
        else o.location.assign(target);
      }
    }

    /* ---- target handling ----------------------------------------------- */
    /* Link / form target attributes are trimmed, as browsers trim them.
     * A window.open name is exact: only the keywords match (ASCII
     * case-insensitively), surrounding spaces make it a named context. */
    function parseTarget(raw, trim) {
      var t = String(raw == null ? '' : raw);
      if (trim !== false) t = t.trim();
      var l = t.toLowerCase();
      if (!t || l === '_self') return { kind: 'self' };
      if (l === '_blank') return { kind: 'blank' };
      if (l === '_top') return { kind: 'top' };
      if (l === '_parent') return { kind: 'parent' };
      return { kind: 'named', name: t };
    }

    /* rel=noopener / noreferrer on a link, area or form. noreferrer
     * implies noopener. */
    function relFlags(el) {
      var rel = (getAttr.call(el, 'rel') || '').toLowerCase().split(/\s+/);
      var noreferrer = rel.indexOf('noreferrer') !== -1;
      return { noopener: noreferrer || rel.indexOf('noopener') !== -1, noreferrer: noreferrer };
    }

    function elementTarget(el, attr) {
      var t = getAttr.call(el, attr);
      /* An empty target/formtarget is _self; only an absent one falls
       * back to <base target>. */
      if (t === null && attr === 'target') {
        var b = o.document.querySelector('base[target]');
        if (b) t = getAttr.call(b, 'target');
      }
      return t;
    }

    /* 'blocked': the request is swallowed (opaque origin). */
    function resolveMode(t, noopener) {
      if (t.kind === 'self' || !shell) return 'self';
      switch (t.kind) {
        case 'blank': return isOpaque() ? 'blocked' : 'fg';
        case 'named':
          if (isOpaque()) return 'blocked';
          return noopener ? 'fg' : 'named'; // noopener always opens a fresh context
        case 'top':
          if (isTabTop()) return 'self';
          return isOpaque() ? 'blocked' : 'top';
        case 'parent':
          if (isTabTop()) return 'self';
          return isOpaque() ? 'blocked' : 'parent';
      }
      return 'self';
    }

    function findFrameByName(name) {
      var queue = [tabTop];
      for (var head = 0; head < queue.length; head++) {
        var w = queue[head];
        try {
          if (w.name === name) return w;
          for (var i = 0; i < w.frames.length; i++) queue.push(w.frames[i]);
        } catch (err) { /* inaccessible frame */ }
      }
      return null;
    }

    // Temporarily replaces the target attribute with _self so the browser's
    // own default action can never open a real window or navigate the shell.
    function neutralize(el, attr, value) {
      var neutral = value || '_self';
      var had = hasAttr.call(el, attr);
      var old = had ? getAttr.call(el, attr) : null;
      var done = false;
      setAttr.call(el, attr, neutral);
      function restore(force) {
        if (done) return;
        done = true;
        /* Only undo our own change: if the page set the attribute in the
         * meantime, its value stands. `force` is for values we set
         * ourselves after neutralizing (a POST frame name). */
        try {
          if (!force && getAttr.call(el, attr) !== neutral) return;
        } catch (err) { return; }
        if (had) setAttr.call(el, attr, old);
        else removeAttr.call(el, attr);
      }
      nativeSetTimeout.call(o, restore, 0);
      return restore;
    }

    /* ---- talking to the shell ------------------------------------------ */
    function openInShell(url, active, name, source, flags) {
      flags = flags || {};
      if (isOpaque() || !shell) return null;
      var userActivated = source === 'script' ? claimActivation() : true;
      try {
        /* The shell navigates the new tab itself, so no Referer from this
         * page is sent; that is what noreferrer asks for. */
        return callShell('openTab', [{
          url: url,
          active: active,
          name: flags.noopener ? null : (name || null),
          opener: o,
          noopener: !!flags.noopener,
          noreferrer: !!flags.noreferrer,
          userActivated: userActivated,
          source: source
        }]);
      } catch (err) {
        navigateWindow(o, url);
        return null;
      }
    }

    function openNamed(url, name, source, flags) {
      var frame = findFrameByName(name);
      if (frame) {
        navigateWindow(frame, url);
        return null;
      }
      return openInShell(url, true, name, source, flags);
    }

    function runPlan(plan) {
      if (!shell) {
        navigateWindow(o, plan.url);
        return;
      }
      switch (plan.mode) {
        case 'blocked':
          return;
        case 'fg':
        case 'bg':
          openInShell(plan.url, plan.mode === 'fg', null, plan.source, plan);
          return;
        case 'named':
          openNamed(plan.url, plan.name, plan.source, plan);
          return;
        case 'top':
          if (!isOpaque()) navigateWindow(tabTop, plan.url);
          return;
        case 'parent':
          navigateWindow(getParent(o), plan.url);
          return;
        default:
          navigateWindow(o, plan.url);
      }
    }

    /* ---- links (<a>, <area>, SVG <a>) ---------------------------------- */
    var pending = new WeakMap();
    var XLINK = 'http://www.w3.org/1999/xlink';

    function linkHref(el) {
      if (hasAttr.call(el, 'href')) return getAttr.call(el, 'href');
      if (el.namespaceURI === 'http://www.w3.org/2000/svg' ||
          el.namespaceURI === 'http://www.w3.org/1998/Math/MathML') {
        return el.getAttributeNS ? el.getAttributeNS(XLINK, 'href') : null;
      }
      return null;
    }

    /* A link inside a closed shadow tree is not on the composed path
     * seen from outside it, so it cannot be planned here and its click
     * proceeds natively. Open shadow trees are on the path. */
    function findLink(path) {
      for (var i = 0; i < path.length; i++) {
        var n = path[i];
        if (!n || n.nodeType !== 1) continue;
        var tag = n.localName;
        var html = n.namespaceURI === 'http://www.w3.org/1999/xhtml';
        var svg = n.namespaceURI === 'http://www.w3.org/2000/svg';
        var mathml = n.namespaceURI === 'http://www.w3.org/1998/Math/MathML';
        if (((tag === 'a' || tag === 'area') && html || tag === 'a' && (svg || mathml)) &&
            linkHref(n) !== null) return n;
      }
      return null;
    }

    var NON_HTTP_HREF = /^\s*(javascript:|mailto:|tel:|sms:|data:|blob:|about:)/i;

    // The real URL of this document, decoded from the proxied location.
    function currentRealUrl() {
      try {
        var href = getLocation(o).href;
        var u = new URL(href);
        if (framePrefix && u.pathname.indexOf(framePrefix) === 0) {
          return new URL(decodeURIComponent(u.pathname.slice(framePrefix.length)) + u.hash);
        }
        return new URL(o.document.baseURI);
      } catch (err) {
        return null;
      }
    }

    function modifierMode(ev, isAux) {
      if (isAux) return ev.button === 1 ? 'bg' : null;
      if (ev.button !== 0 || ev.altKey) return null;
      if (ev.shiftKey) return 'fg';
      if (ev.ctrlKey || ev.metaKey) return 'bg';
      return null;
    }

    var BLOCKED_HREF = /^\s*(data:|blob:|about:)/i;

    /* ping targets are notified when the navigation is handled here,
     * since the browser's own ping only fires with its default action. */
    function sendPings(link) {
      var ping = getAttr.call(link, 'ping');
      if (!ping) return;
      ping.split(/\s+/).forEach(function (raw) {
        var url = raw && toAbsolute(raw);
        if (!url) return;
        try {
          if (o.navigator && typeof o.navigator.sendBeacon === 'function') {
            o.navigator.sendBeacon(url);
          }
        } catch (err) { /* ignore */ }
      });
    }

    function planLink(ev, isAux, path) {
      /* Only the middle button is a link activation; right click and the
       * back / forward buttons must not produce a plan. */
      if (isAux && ev.button !== 1) return null;
      var link = findLink(path || ev.composedPath());
      if (!link) return null;
      var rawHref = linkHref(link) || '';
      /* data: / blob: / about: documents are not proxied pages; letting
       * the native click run would put an unpatched document in the tab. */
      if (BLOCKED_HREF.test(rawHref)) {
        return { holder: link, attr: 'target', mode: 'blocked', url: null, source: 'link' };
      }
      if (NON_HTTP_HREF.test(rawHref)) return null;
      /* Resolve the attribute against the real base: the href property
       * is not hooked inside shadow trees. An absolute http(s) attribute
       * is already the real URL. */
      var url = toAbsolute(/^https?:\/\//i.test(rawHref.trim()) ? rawHref.trim() : rawHref);
      if (!url) return null;
      /* download only takes effect same-origin (or blob:/data:, handled
       * above); cross-origin it is ignored and the click navigates. */
      if (hasAttr.call(link, 'download') && !modifierMode(ev, isAux)) {
        var cur0 = currentRealUrl();
        try {
          if (cur0 && new URL(url).origin === cur0.origin) return null;
        } catch (err) { /* ignore */ }
      }
      var flags = relFlags(link);
      // A fragment-only change is a same-document navigation. It is handled
      // here because the native click would reload the proxied document.
      try {
        var cur = currentRealUrl();
        var next = new URL(url);
        if (cur && next.hash && cur.origin === next.origin &&
            cur.pathname === next.pathname && cur.search === next.search &&
            !modifierMode(ev, isAux)) {
          var t0 = parseTarget(elementTarget(link, 'target'));
          if (t0.kind === 'self') {
            return { holder: link, attr: 'target', mode: 'fragment', hash: next.hash, url: url, source: ev.isTrusted ? 'link' : 'script' };
          }
        }
      } catch (err) { /* ignore */ }

      var mode = modifierMode(ev, isAux);
      if (mode) {
        return {
          holder: link,
          attr: 'target',
          mode: !shell ? 'self' : (isOpaque() ? 'blocked' : mode),
          url: url,
          noopener: flags.noopener,
          noreferrer: flags.noreferrer,
          source: ev.isTrusted ? 'link' : 'script'
        };
      }
      var t = parseTarget(elementTarget(link, 'target'));
      if (t.kind === 'self') return null;
      return {
        holder: link,
        attr: 'target',
        mode: resolveMode(t, flags.noopener),
        name: t.name,
        url: url,
        noopener: flags.noopener,
        noreferrer: flags.noreferrer,
        source: ev.isTrusted ? 'link' : 'script'
      };
    }

    /* The capture plan only neutralizes the target so the browser cannot
     * open a real window; the decision is re-planned at bubble time from
     * the element as the page's handlers left it. If a handler stops
     * propagation the bubble listener never runs, so a timer settles the
     * plan the same way (the default action would otherwise navigate
     * this frame under the neutralized target). */
    function settleLink(ev) {
      var plan = pending.get(ev);
      if (!plan) return;
      pending.delete(ev);
      /* The page cancelled the click: no tab, no navigation, exactly as
       * a cancelled submit is respected. The capture phase already
       * prevented the native default, so cancelling is all that remains. */
      if (plan.removeCancelCheck) plan.removeCancelCheck();
      if (plan.pagePrevented) {
        plan.restore();
        return;
      }
      /* Restore first so the re-plan reads the target as the page left
       * it, not the neutralized _self. */
      plan.restore();
      var fresh = null;
      try {
        /* The path captured with the plan: by the time the timer settles
         * an event whose propagation was stopped, composedPath() is empty. */
        fresh = planLink(ev, ev.type === 'auxclick', plan.path);
      } catch (err) { /* ignore */ }
      if (!fresh) return; // the page changed the link into a plain one
      if (fresh.mode === 'self') {
        if (fresh.url) navigateWindow(o, fresh.url);
        return;
      }
      ev.preventDefault();
      if (fresh.mode === 'blocked') return;
      sendPings(fresh.holder);
      if (fresh.mode === 'fragment') {
        try { if (bootSetHash) bootSetHash(o, fresh.hash); } catch (err) { /* ignore */ }
        try {
          var id = decodeURIComponent(fresh.hash.slice(1));
          var el = o.document.getElementById(id) ||
            o.document.querySelector('[name="' + id.replace(/"/g, '') + '"]');
          if (el) el.scrollIntoView();
        } catch (err) { /* ignore */ }
        return;
      }
      runPlan(fresh);
    }

    function onLinkCapture(ev) {
      if (ev.defaultPrevented) return;
      var plan;
      var path = ev.composedPath();
      try {
        plan = planLink(ev, ev.type === 'auxclick', path);
      } catch (err) {
        return;
      }
      if (!plan) return;
      plan.path = path;
      /* The native default action must not run under the neutralized
       * target if propagation is stopped before the bubble phase; the
       * settle step performs the navigation itself. That makes
       * ev.defaultPrevented useless for telling whether the page itself
       * cancelled the click, so the page's own preventDefault calls are
       * tracked through a wrapper for the rest of the dispatch. */
      var nativePreventDefault = ev.preventDefault;
      try {
        ev.preventDefault = function () {
          plan.pagePrevented = true;
          return nativePreventDefault.call(ev);
        };
      } catch (err) { /* a frozen event: cancellation cannot be tracked */ }
      /* An inline handler cancelling with `return false` never calls
       * preventDefault, so the wrapper above cannot see it, and a
       * capture-phase preventDefault of our own would mask it. So our
       * preventDefault is deferred to a listener on the link itself:
       * registered now, it runs after the page's own handlers on the
       * link, where defaultPrevented already reflects a `return false`
       * cancellation. Until then the neutralized target and href keep
       * the native default action harmless if propagation is stopped
       * before the check can run. */
      var cancelCheck = null;
      try {
        cancelCheck = function (ev2) {
          if (ev2 !== ev) return;
          if (ev.defaultPrevented) plan.pagePrevented = true;
          nativePreventDefault.call(ev);
        };
        plan.holder.addEventListener(ev.type, cancelCheck);
        plan.removeCancelCheck = function () {
          try { plan.holder.removeEventListener(ev.type, cancelCheck); } catch (err) { /* ignore */ }
        };
      } catch (err) {
        cancelCheck = null;
      }
      if (!cancelCheck) nativePreventDefault.call(ev);
      var restoreTarget = neutralize(plan.holder, plan.attr);
      var restoreHref = neutralize(plan.holder, 'href', 'javascript:void(0)');
      plan.restore = function (force) { restoreHref(force); restoreTarget(force); };
      pending.set(ev, plan);
      nativeSetTimeout.call(o, function () { settleLink(ev); }, 0);
    }

    // Runs after the page's own handlers; settleLink respects a click
    // the page cancelled (see the tracking wrapper in onLinkCapture).
    function onLinkBubble(ev) {
      settleLink(ev);
    }

    /* ---- forms ---------------------------------------------------------- */
    function planForm(form, submitter, trusted) {
      var holder = form;
      var attr = 'target';
      if (submitter && hasAttr.call(submitter, 'formtarget')) {
        holder = submitter;
        attr = 'formtarget';
      }
      var method = (submitter && hasAttr.call(submitter, 'formmethod')
        ? getAttr.call(submitter, 'formmethod')
        : getAttr.call(form, 'method')) || 'get';
      method = String(method).toLowerCase();
      /* method=dialog closes the dialog; it never navigates. */
      if (method === 'dialog') return null;
      var t = parseTarget(elementTarget(holder, attr));
      var flags = relFlags(form);
      /* A data: / blob: / about: action would put an unpatched document
       * in the tab; block it whatever the target. */
      var rawAction = submitter && hasAttr.call(submitter, 'formaction')
        ? getAttr.call(submitter, 'formaction')
        : getAttr.call(form, 'action');
      if (rawAction && BLOCKED_HREF.test(rawAction)) {
        return {
          form: form, submitter: submitter || null, holder: holder, attr: attr,
          mode: 'blocked', name: null, method: method,
          noopener: flags.noopener, noreferrer: flags.noreferrer,
          source: trusted ? 'link' : 'script'
        };
      }
      if (t.kind === 'self') return null;
      return {
        form: form,
        submitter: submitter || null,
        holder: holder,
        attr: attr,
        mode: resolveMode(t, flags.noopener),
        name: t.name,
        method: method,
        noopener: flags.noopener,
        noreferrer: flags.noreferrer,
        source: trusted ? 'link' : 'script'
      };
    }

    var imageCoords = new WeakMap();
    o.addEventListener('click', function (ev) {
      var path = ev.composedPath();
      for (var i = 0; i < path.length; i++) {
        var n = path[i];
        if (n && n.localName === 'input' &&
            String(getAttr.call(n, 'type') || '').toLowerCase() === 'image') {
          var rect = n.getBoundingClientRect();
          imageCoords.set(n, {
            x: Math.max(0, Math.round(ev.clientX - rect.left)),
            y: Math.max(0, Math.round(ev.clientY - rect.top))
          });
        }
      }
    }, true);

    function buildGetUrl(form, submitter) {
      var raw = submitter && hasAttr.call(submitter, 'formaction')
        ? submitter.formAction
        : form.action;
      var u = new URL(String(raw), o.document.baseURI);
      var fd;
      try {
        fd = submitter ? new o.FormData(form, submitter) : new o.FormData(form);
      } catch (err) {
        fd = new o.FormData(form);
      }
      var params = new o.URLSearchParams();
      fd.forEach(function (value, key) {
        params.append(key, typeof value === 'string' ? value : value.name);
      });
      /* An image submitter contributes name.x / name.y (or x / y). */
      if (submitter && submitter.localName === 'input' &&
          String(getAttr.call(submitter, 'type') || '').toLowerCase() === 'image') {
        var coords = imageCoords.get(submitter) || { x: 0, y: 0 };
        var base = getAttr.call(submitter, 'name');
        var xKey = base ? base + '.x' : 'x';
        var yKey = base ? base + '.y' : 'y';
        if (!params.has(xKey)) params.append(xKey, String(coords.x));
        if (!params.has(yKey)) params.append(yKey, String(coords.y));
      }
      u.search = params.toString();
      return toAbsolute(u.href);
    }

    // 'native': the browser's own submission continues (the target attribute
    // may have been re-pointed). 'handled': Yoroxy already navigated.
    function handleFormPlan(plan, ev) {
      if (plan.mode === 'blocked') {
        if (ev) ev.preventDefault();
        plan.restore();
        return 'handled';
      }
      if (plan.mode === 'self' || !shell) return 'native';

      if (plan.method !== 'post') {
        var url = null;
        try { url = buildGetUrl(plan.form, plan.submitter); } catch (err) { /* ignore */ }
        if (!url) {
          if (ev) ev.preventDefault();
          plan.restore();
          return 'handled';
        }
        if (ev) ev.preventDefault();
        plan.restore();
        plan.url = url;
        runPlan(plan);
        return 'handled';
      }

      // POST: submit natively into the chosen frame so the body survives.
      // For a new shell tab the form's action is re-pointed at that tab's
      // frame prefix, so the request is owned by the receiving tab.
      var frameName = null;
      var targetPrefix = null;
      var tempNameWindow = null;
      var tempNameOld = null;
      if (plan.mode === 'top' || plan.mode === 'parent') {
        var destWindow = plan.mode === 'top' ? tabTop : getParent(o);
        frameName = destWindow.name;
        if (!frameName) {
          /* Give the destination frame a temporary name to submit into,
           * restored once the submission has been taken. */
          tempNameWindow = destWindow;
          tempNameOld = destWindow.name || '';
          frameName = 'yoroxy-form-' + Math.random().toString(36).slice(2, 10);
          try { destWindow.name = frameName; } catch (err) { frameName = null; }
        }
      } else if (plan.mode === 'named') {
        var found = findFrameByName(plan.name);
        if (found && found.name) frameName = found.name;
      }
      if (!frameName && (plan.mode === 'fg' || plan.mode === 'named')) {
        var prep = null;
        try {
          prep = callShell('prepareFormTarget', [{
            opener: o,
            name: plan.mode === 'named' ? plan.name : null,
            noopener: plan.noopener,
            noreferrer: plan.noreferrer,
            source: plan.source,
            userActivated: plan.source === 'script' ? claimActivation() : true
          }]);
        } catch (err) { /* ignore */ }
        if (prep && prep.abort) {
          /* The shell created a tab for this submission but could not
           * give it a frame prefix, and closed it again: stop here
           * rather than submit into the wrong browsing context. */
          if (ev) ev.preventDefault();
          plan.restore();
          return 'handled';
        }
        if (prep && prep.frameName) {
          /* Without the receiving tab's frame prefix the POST would be
           * owned by this tab's frame instead: stop the submission rather
           * than send it into the wrong browsing context. */
          if (!prep.framePrefix) {
            if (ev) ev.preventDefault();
            plan.restore();
            return 'handled';
          }
          frameName = prep.frameName;
          targetPrefix = prep.framePrefix;
        }
      }
      if (!frameName) {
        if (tempNameWindow) {
          try { tempNameWindow.name = tempNameOld; } catch (err) { /* ignore */ }
        }
        if (o.console) o.console.warn('[Yoroxy] Could not open a new tab for a POST form; submitting in the current frame.');
        return 'native';
      }
      if (targetPrefix) {
        var rawAction = plan.submitter && hasAttr.call(plan.submitter, 'formaction')
          ? plan.submitter.formAction
          : plan.form.action;
        var action = toAbsolute(rawAction);
        if (action) {
          var au = new URL(action);
          var ahash = au.hash;
          au.hash = '';
          var proxiedAction = targetPrefix + encodeURIComponent(au.href) + ahash;
          // The hooked setAttribute would rewrite the proxied path again as
          // a path on the target origin; set it natively.
          var hadAction = hasAttr.call(plan.form, 'action');
          var oldAction = hadAction ? getAttr.call(plan.form, 'action') : null;
          if (nativeSetAttr) nativeSetAttr(plan.form, 'action', proxiedAction);
          else setAttr.call(plan.form, 'action', proxiedAction);
          nativeSetTimeout.call(o, function () {
            try {
              if (getAttr.call(plan.form, 'action') !== proxiedAction) return;
              if (hadAction) {
                if (nativeSetAttr) nativeSetAttr(plan.form, 'action', oldAction);
                else setAttr.call(plan.form, 'action', oldAction);
              } else {
                removeAttr.call(plan.form, 'action');
              }
            } catch (err) { /* ignore */ }
          }, 0);
        }
      }
      if (plan.noreferrer && !relFlags(plan.form).noreferrer) {
        var oldRel = getAttr.call(plan.form, 'rel');
        setAttr.call(plan.form, 'rel', oldRel ? oldRel + ' noreferrer' : 'noreferrer');
        nativeSetTimeout.call(o, function () {
          if (oldRel === null) removeAttr.call(plan.form, 'rel');
          else setAttr.call(plan.form, 'rel', oldRel);
        }, 0);
      }
      setAttr.call(plan.holder, plan.attr, frameName);
      nativeSetTimeout.call(o, function () {
        plan.restore(true);
        if (tempNameWindow) {
          try {
            if (tempNameWindow.name === frameName) tempNameWindow.name = tempNameOld;
          } catch (err) { /* ignore */ }
        }
      }, 0);
      return 'native';
    }

    /* The form and submitter as the event path sees them, so a form in
     * a shadow tree is found even though ev.target is retargeted to the
     * host. A closed shadow tree hides its form from the path; such a
     * submission cannot be planned and proceeds natively. */
    function submitParts(ev) {
      var path = ev.composedPath();
      var form = null;
      var submitter = ev.submitter || null;
      for (var i = 0; i < path.length; i++) {
        var n = path[i];
        if (!n || n.nodeType !== 1) continue;
        if (!submitter && (n.localName === 'button' || n.localName === 'input')) {
          var type = String(getAttr.call(n, 'type') || '').toLowerCase();
          if (type === 'submit' || type === 'image' || (n.localName === 'button' && !type)) {
            submitter = n;
          }
        }
        if (n.localName === 'form') { form = n; break; }
      }
      if (!form && ev.target && ev.target.localName === 'form') form = ev.target;
      return { form: form, submitter: submitter };
    }

    function onSubmitCapture(ev) {
      if (ev.defaultPrevented) return;
      var parts = submitParts(ev);
      if (!parts.form) return;
      var plan;
      try {
        plan = planForm(parts.form, parts.submitter, ev.isTrusted);
      } catch (err) {
        return;
      }
      if (!plan) return;
      plan.restore = neutralize(plan.holder, plan.attr);
      pending.set(ev, plan);
      /* If a handler stops propagation, the bubble listener never runs
       * and the native submission proceeds in this frame under the
       * neutralized target; the timer then only restores the attribute. */
      nativeSetTimeout.call(o, function () {
        var left = pending.get(ev);
        if (left) {
          pending.delete(ev);
          left.restore();
        }
      }, 0);
    }

    function onSubmitBubble(ev) {
      var plan = pending.get(ev);
      if (!plan) return;
      pending.delete(ev);
      if (ev.defaultPrevented) {
        plan.restore();
        return;
      }
      /* Re-plan from the form as the page's handlers left it, with the
       * neutralized target restored first so it reads the real one. */
      plan.restore();
      var parts = submitParts(ev);
      var fresh = null;
      try {
        fresh = parts.form ? planForm(parts.form, parts.submitter, ev.isTrusted) : null;
      } catch (err) { /* ignore */ }
      if (!fresh) {
        /* A plain submission proceeds natively; one whose target would
         * still open a real window does not. */
        try {
          var holder = parts.submitter && hasAttr.call(parts.submitter, 'formtarget')
            ? parts.submitter : parts.form;
          var attr = holder === parts.submitter ? 'formtarget' : 'target';
          if (holder && parseTarget(elementTarget(holder, attr)).kind !== 'self') {
            ev.preventDefault();
          }
        } catch (err) { /* ignore */ }
        return;
      }
      fresh.restore = neutralize(fresh.holder, fresh.attr);
      handleFormPlan(fresh, ev);
    }

    var nativeFormSubmit = o.HTMLFormElement.prototype.submit;
    o.HTMLFormElement.prototype.submit = function () {
      var plan = null;
      try {
        plan = planForm(this, null, false);
      } catch (err) { /* ignore */ }
      if (!plan) return nativeFormSubmit.apply(this, arguments);
      plan.restore = neutralize(plan.holder, plan.attr);
      if (handleFormPlan(plan, null) === 'handled') return undefined;
      return nativeFormSubmit.apply(this, arguments);
    };

    /* ---- window.open / window.close ------------------------------------ */
    /*
     * window.open never returns a real Window. The shell's handle is a
     * shell-realm object and a frame of this tab is a real window whose
     * location would leave the proxy; either would also hand the page a
     * foreign realm's Function constructor (w.location.assign.constructor).
     * So every result is a facade built in this realm, location object
     * included, delegating through closures the page cannot inspect. No
     * shell-realm object or function is ever returned.
     */
    function realUrlOf(w) {
      try {
        var href = getLocation(w).href;
        if (href === 'about:blank') return href;
        var u = new URL(href);
        if (framePrefix && u.pathname.indexOf(framePrefix) === 0) {
          return new URL(decodeURIComponent(u.pathname.slice(framePrefix.length)) + u.hash).href;
        }
      } catch (err) { /* ignore */ }
      return w === o ? o.document.baseURI : 'about:blank';
    }

    /* Whether this document may read another context's URL: same site
     * origin as this document, or about:blank. Cross-origin reads throw,
     * as they do for a real cross-origin Window. */
    function canReadUrl(url) {
      if (!url || url === 'about:blank') return true;
      if (isOpaque()) return false;
      try {
        var cur = currentRealUrl();
        return !!cur && new URL(url).origin === cur.origin;
      } catch (err) {
        return false;
      }
    }
    function securityError() {
      try {
        return new o.DOMException('Blocked a frame with origin from accessing a cross-origin frame.', 'SecurityError');
      } catch (err) {
        var e = new o.Error('Blocked a frame with origin from accessing a cross-origin frame.');
        e.name = 'SecurityError';
        return e;
      }
    }

    /* A page-realm Location facade. `read` gives the current real URL,
     * `assign` / `replace` navigate, `reload` reloads, `setHash` sets the
     * fragment of the same document. Reading the URL is gated by
     * `canRead` (cross-origin reads throw); navigating is not. */
    function makeLocation(read, assign, replace, reload, setHash, canRead) {
      var loc = {};
      function readChecked() {
        if (canRead && !canRead()) throw securityError();
        return read();
      }
      function parsed() {
        try { return new URL(readChecked()); } catch (err) {
          if (err && err.name === 'SecurityError') throw err;
          return null;
        }
      }
      Object.defineProperty(loc, 'href', {
        get: readChecked,
        set: function (value) { assign(value); },
        enumerable: true
      });
      ['origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search']
        .forEach(function (key) {
          Object.defineProperty(loc, key, {
            get: function () { var u = parsed(); return u ? u[key] : ''; },
            enumerable: true
          });
        });
      Object.defineProperty(loc, 'hash', {
        get: function () { var u = parsed(); return u ? u.hash : ''; },
        set: function (value) { setHash(String(value)); },
        enumerable: true
      });
      loc.assign = function (value) { assign(value); };
      loc.replace = function (value) { replace(value); };
      loc.reload = function () { reload(); };
      loc.toString = function () { return readChecked(); };
      loc.valueOf = function () { return readChecked(); };
      return loc;
    }

    function defineFacade(facade, loc, assign, closed, name) {
      Object.defineProperty(facade, 'location', {
        get: function () { return loc; },
        set: function (value) { assign(value); },
        enumerable: false
      });
      // Rewritten page scripts read location through Scramjet's property
      // mapping; answer that name with the same facade location so no
      // foreign-realm location object is substituted.
      Object.defineProperty(facade, '$scramjet__location', {
        get: function () { return loc; },
        set: function (value) { assign(value); },
        enumerable: false
      });
      Object.defineProperty(facade, 'closed', { get: closed });
      Object.defineProperty(facade, 'name', name);
      Object.defineProperty(facade, 'opener', { get: function () { return null; } });
      Object.defineProperty(facade, 'self', { get: function () { return facade; } });
      Object.defineProperty(facade, 'window', { get: function () { return facade; } });
    }

    /* Facade for a real frame of this tab (_self / _top / _parent / named). */
    var wrappedWindows = new WeakMap();
    function wrapWindow(w) {
      var existing = wrappedWindows.get(w);
      if (existing) return existing;
      var facade = {};
      function assign(value) {
        if (String(value).toLowerCase() === 'about:blank') {
          try { nativeAssign(w, 'about:blank'); } catch (err) { /* ignore */ }
          return;
        }
        var abs = toAbsolute(value);
        if (!abs) return;
        try {
          var cur = new URL(realUrlOf(w));
          var next = new URL(abs);
          if (next.hash && cur.origin === next.origin &&
              cur.pathname === next.pathname && cur.search === next.search) {
            if (bootSetHash) bootSetHash(w, next.hash);
            return;
          }
        } catch (err) { /* ignore */ }
        navigateWindow(w, abs);
      }
      function replace(value) {
        if (String(value).toLowerCase() === 'about:blank') {
          assign(value);
          return;
        }
        var abs = toAbsolute(value);
        if (!abs) return;
        if (w === tabTop && shell) {
          try { callShell('replaceNext', [w]); } catch (err) { /* ignore */ }
        }
        navigateWindow(w, abs);
      }
      var loc = makeLocation(
        function () { return realUrlOf(w); },
        assign,
        replace,
        function () {
          try { var l = getLocation(w); l.reload(); } catch (err) { /* ignore */ }
        },
        function (hash) {
          try { if (bootSetHash) bootSetHash(w, hash); } catch (err) { /* ignore */ }
        },
        function () { return canReadUrl(realUrlOf(w)); }
      );
      defineFacade(facade, loc, assign,
        function () { try { return !!w.closed; } catch (err) { return true; } },
        {
          get: function () { try { return w.name || ''; } catch (err) { return ''; } },
          set: function (value) { try { w.name = String(value); } catch (err) { /* ignore */ } }
        });
      Object.defineProperty(facade, 'top', {
        get: function () { return wrapWindow(tabTop); }
      });
      Object.defineProperty(facade, 'parent', {
        get: function () {
          if (w === tabTop) return facade;
          try { return wrapWindow(getParent(w)); } catch (err) { return facade; }
        }
      });
      Object.defineProperty(facade, 'length', {
        get: function () { try { return w.frames.length; } catch (err) { return 0; } }
      });
      Object.defineProperty(facade, 'frames', { get: function () { return facade; } });
      facade.focus = function () { try { w.focus(); } catch (err) { /* ignore */ } };
      facade.blur = function () { try { w.blur(); } catch (err) { /* ignore */ } };
      facade.close = function () {
        if (w === tabTop && shell) {
          try { callShell('closeTabOf', [w]); } catch (err) { /* ignore */ }
        }
      };
      facade.postMessage = function (message, targetOrigin, transfer) {
        /* The frame's document lives on this app's origin, so a
         * targetOrigin naming the site origin is translated to it; one
         * naming any other site is dropped, as a browser would drop it. */
        var target = targetOrigin;
        if (target && typeof target === 'object') {
          if (transfer === undefined) transfer = target.transfer;
          target = target.targetOrigin;
        }
        if (target !== undefined && typeof target !== 'string') {
          throw pageError(new o.TypeError('targetOrigin must be a string'));
        }
        if (target && target !== '*') {
          var real = realUrlOf(w);
          var want = null;
          try {
            want = target === '/'
              ? (currentRealUrl() && currentRealUrl().origin)
              : new URL(target).origin;
          } catch (err) { /* ignore */ }
          var actual = null;
          try { actual = real === 'about:blank' ? null : new URL(real).origin; } catch (err) { /* ignore */ }
          if (!want || want !== actual) return;
          try { target = getLocation(o).origin; } catch (err) { return; }
        }
        try { w.postMessage(message, target, transfer); } catch (err) { throw pageError(err); }
      };
      wrappedWindows.set(w, facade);
      return facade;
    }

    /* Facade for the shell's handle on another tab. The handle and its
     * location stay inside these closures; only strings and booleans cross
     * back to the page. */
    var wrappedHandles = new WeakMap();
    function wrapHandle(handle) {
      var existing = wrappedHandles.get(handle);
      if (existing) return existing;
      var facade = {};
      function shellLocation() { return getLocation(handle); }
      function shellHref() {
        var loc = shellLocation();
        return callHost(function () { return loc.href; }, null, []);
      }
      function assign(value) {
        if (String(value).toLowerCase() === 'about:blank') {
          var blank = shellLocation();
          callHost(blank.assign, blank, ['about:blank']);
          return;
        }
        var abs = toAbsolute(value);
        if (abs) {
          var loc = shellLocation();
          callHost(loc.assign, loc, [abs]);
        }
      }
      function replace(value) {
        if (String(value).toLowerCase() === 'about:blank') {
          var blank = shellLocation();
          callHost(blank.replace, blank, ['about:blank']);
          return;
        }
        var abs = toAbsolute(value);
        if (abs) {
          var loc = shellLocation();
          callHost(loc.replace, loc, [abs]);
        }
      }
      var loc = makeLocation(
        shellHref,
        assign,
        replace,
        function () {
          var loc = shellLocation();
          callHost(loc.reload, loc, []);
        },
        function (hash) {
          var cur = shellHref();
          if (cur && cur !== 'about:blank') {
            var u = new URL(cur);
            u.hash = hash.charAt(0) === '#' ? hash : '#' + hash;
            assign(u.href);
          }
        },
        function () { return canReadUrl(shellHref()); }
      );
      defineFacade(facade, loc, assign,
        function () { return !!callHost(function () { return handle.closed; }, null, []); },
        { get: function () { return callHost(function () { return handle.name; }, null, []) || ''; },
          set: function (value) { callHost(function () { handle.name = String(value); }, null, []); } });
      ['top', 'parent', 'frames'].forEach(function (key) {
        Object.defineProperty(facade, key, { get: function () { return facade; } });
      });
      Object.defineProperty(facade, 'length', { get: function () { return 0; } });
      facade.focus = function () { callHost(handle.focus, handle, []); };
      facade.blur = function () { callHost(handle.blur, handle, []); };
      facade.close = function () { callHost(handle.close, handle, []); };
      facade.postMessage = function (message, targetOrigin, transfer) {
        callHost(handle.postMessage, handle, [message, targetOrigin, transfer]);
      };
      wrappedHandles.set(handle, facade);
      return facade;
    }

    /* window.open features: comma-separated key[=value]. A boolean feature
     * is on unless its value is "0" (noopener=0 is off). */
    function parseFeatures(features) {
      var out = { noopener: false, noreferrer: false };
      if (features == null) return out;
      String(features).split(',').forEach(function (part) {
        var eq = part.indexOf('=');
        var key = (eq === -1 ? part : part.slice(0, eq)).trim().toLowerCase();
        var value = eq === -1 ? null : part.slice(eq + 1).trim().toLowerCase();
        if ((key === 'noopener' || key === 'noreferrer') && value !== '0') {
          out[key] = true;
        }
      });
      if (out.noreferrer) out.noopener = true;
      return out;
    }

    o.open = function (url, name, features) {
      var flags = parseFeatures(features);
      var isBlank = url === undefined || url === null || String(url) === '' ||
        String(url).toLowerCase() === 'about:blank';
      var abs = isBlank ? 'about:blank' : toAbsolute(url);
      if (!abs) return null; // javascript:, data:, blob: ... are not supported

      var nameText = name == null ? '' : String(name);
      var t = nameText === '' ? { kind: 'blank' } : parseTarget(nameText, false);

      if (t.kind === 'self' || t.kind === 'top' || t.kind === 'parent') {
        /* At the tab's top document _parent is the document itself; the
         * shell above it is never navigated or handed out. */
        var w = t.kind === 'top' ? tabTop
          : t.kind === 'parent' ? (isTabTop() ? o : getParent(o))
          : o;
        if (t.kind !== 'self' && !isTabTop() && isOpaque()) return null;
        if (isBlank) {
          /* An empty URL is about:blank, and naming an existing context
           * navigates it there, _self included. */
          try { nativeAssign(w, 'about:blank'); } catch (err) { /* ignore */ }
        } else {
          navigateWindow(w, abs);
        }
        return wrapWindow(w);
      }
      if (isOpaque()) return null;
      if (!shell) {
        if (!isBlank) navigateWindow(o, abs);
        return null;
      }
      if (t.kind === 'named' && !flags.noopener) {
        var frame = findFrameByName(t.name);
        if (frame) {
          if (isBlank) {
            try { nativeAssign(frame, 'about:blank'); } catch (err) { /* ignore */ }
          } else {
            navigateWindow(frame, abs);
          }
          return wrapWindow(frame);
        }
      }
      var res = openInShell(abs, true, t.kind === 'named' ? t.name : null, 'script', flags);
      if (flags.noopener) return null;
      return res && res.window ? wrapHandle(res.window) : null;
    };

    var nativeClose = o.close;
    o.close = function () {
      if (this === undefined || this === null || this === o) {
        /* Only the tab's top document may close the tab; a nested frame
         * closing itself does nothing. */
        if (shell && isTabTop()) {
          try { callShell('closeTabOf', [o]); } catch (err) { /* ignore */ }
        }
        return undefined;
      }
      return nativeClose.apply(this, arguments);
    };

    /* ---- history.back / forward / go ----------------------------------- */
    // The tab's Back / Forward are the shell's own history, so the top
    // document's history traversal is routed there. go(0) is a reload and
    // stays native; nested frames keep native behaviour.
    function shellTraverse(that, delta) {
      if (that !== o.history || !isTabTop()) return false;
      if (!shell) return false;
      // A traversal the shell itself started runs natively. Once the
      // shell is involved the call never falls back to the native
      // history, whose entries are not the tab's shown history.
      try {
        if (callShell('consumeNativeTraverse', [o])) {
          return false;
        }
      } catch (err) {
        return true;
      }
      try {
        callShell('traverse', [o, delta]);
      } catch (err) { /* the shell history stays authoritative */ }
      return true;
    }
    if (o.History && o.History.prototype) {
      var nativeBack = o.History.prototype.back;
      var nativeForward = o.History.prototype.forward;
      var nativeGo = o.History.prototype.go;
      /* A call whose `this` is not this document's history (an extracted
       * method, another frame's history) goes to the native method, which
       * applies its own brand check. */
      var back = function () {
        if (this !== o.history) return nativeBack.apply(this, arguments);
        if (shellTraverse(o.history, -1)) return undefined;
        return nativeBack.apply(o.history, arguments);
      };
      var forward = function () {
        if (this !== o.history) return nativeForward.apply(this, arguments);
        if (shellTraverse(o.history, 1)) return undefined;
        return nativeForward.apply(o.history, arguments);
      };
      var go = function (n) {
        if (this !== o.history) return nativeGo.apply(this, arguments);
        var delta = arguments.length ? Number(n) : 0;
        if (delta && isFinite(delta) && shellTraverse(o.history, Math.trunc(delta))) return undefined;
        return nativeGo.apply(o.history, arguments);
      };
      var nativePushState = o.History.prototype.pushState;
      var nativeReplaceState = o.History.prototype.replaceState;
      o.History.prototype.pushState = function () {
        var result = nativePushState.apply(this, arguments);
        if (this === o.history && isTabTop() && shell) {
          try { callShell('noteHistory', [o, 'push']); } catch (err) { /* ignore */ }
        }
        return result;
      };
      o.History.prototype.replaceState = function () {
        var result = nativeReplaceState.apply(this, arguments);
        if (this === o.history && isTabTop() && shell) {
          try { callShell('noteHistory', [o, 'replace']); } catch (err) { /* ignore */ }
        }
        return result;
      };
      /* The replacements carry the native name and length, so page
       * scripts inspecting them see the usual shape. */
      [[back, nativeBack], [forward, nativeForward], [go, nativeGo],
       [o.History.prototype.pushState, nativePushState],
       [o.History.prototype.replaceState, nativeReplaceState]
      ].forEach(function (pair) {
        try {
          Object.defineProperty(pair[0], 'name', { value: pair[1].name, configurable: true });
          Object.defineProperty(pair[0], 'length', { value: pair[1].length, configurable: true });
        } catch (err) { /* ignore */ }
      });
      o.History.prototype.back = back;
      o.History.prototype.forward = forward;
      o.History.prototype.go = go;
    }

    /* ---- meta refresh ---------------------------------------------------- */
    // Followed here instead of natively so the refresh replaces the current
    // history entry rather than adding one. The patch installs before the
    // document is parsed, and a page may also insert the meta from script
    // after load, change its attributes, or place it in the body, so the
    // whole document is watched and only added or changed meta nodes are
    // examined. The first valid refresh wins, as in a browser.
    (function metaRefresh() {
      if (!isTabTop()) return;
      var done = false;
      var observer = null;

      function attr(el, name) {
        if (nativeGetAttr) {
          return nativeGetAttr(el, name) || nativeGetAttr(el, 'scramjet-attr-' + name);
        }
        return el.getAttribute(name);
      }

      /* True when this meta is the refresh that was taken over. */
      function take(meta) {
        var equiv = attr(meta, 'http-equiv');
        if (!equiv || equiv.toLowerCase() !== 'refresh') return false;
        var content = attr(meta, 'content') || '';
        /* "5", "5; url=/next", "0; http://example.com/" are all refreshes;
         * no URL means reload the current one. */
        var match = /^\s*(\d+(?:\.\d+)?)\s*(?:;\s*(?:url\s*=\s*)?(.+?))?\s*$/i.exec(content);
        if (!match) return false;
        /* The stated delay stands; only the timer's own range caps it. */
        var delay = Math.min(parseFloat(match[1]) || 0, 2147483);
        var rawUrl = match[2] ? match[2].replace(/^['"]|['"]$/g, '') : null;
        var target = null;
        if (rawUrl) {
          // Scramjet rewrites the refresh URL in the markup to the proxied
          // path; unwrap it back to the real URL.
          var proxied = framePrefix && rawUrl.indexOf(framePrefix) >= 0
            ? rawUrl.slice(rawUrl.indexOf(framePrefix) + framePrefix.length)
            : null;
          if (proxied) {
            try { target = toAbsolute(decodeURIComponent(proxied.split('?')[0])); } catch (err) { /* ignore */ }
          }
          if (!target) target = toAbsolute(rawUrl);
        } else {
          var cur = currentRealUrl();
          target = cur ? cur.href : toAbsolute(o.document.baseURI);
        }
        try { meta.remove(); } catch (err) { /* ignore */ }
        done = true;
        if (observer) observer.disconnect();
        if (!target) return true;
        o.setTimeout(function () {
          if (shell) {
            try { callShell('replaceNext', [o]); } catch (err) { /* ignore */ }
          }
          navigateWindow(o, target);
        }, delay * 1000);
        return true;
      }

      function scanNode(node) {
        if (done || !node || node.nodeType !== 1) return;
        if (node.localName === 'meta') {
          take(node);
          return;
        }
        if (!node.getElementsByTagName) return;
        var metas = node.getElementsByTagName('meta');
        for (var i = 0; i < metas.length && !done; i++) take(metas[i]);
      }

      function scanDocument() {
        var metas;
        try { metas = o.document.querySelectorAll('meta'); } catch (err) { return; }
        for (var i = 0; i < metas.length && !done; i++) take(metas[i]);
      }

      scanDocument();
      if (done) return;
      try {
        observer = new o.MutationObserver(function (records) {
          for (var i = 0; i < records.length && !done; i++) {
            var record = records[i];
            if (record.type === 'attributes') {
              scanNode(record.target);
            } else {
              for (var j = 0; j < record.addedNodes.length && !done; j++) {
                scanNode(record.addedNodes[j]);
              }
            }
          }
        });
        observer.observe(o.document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['http-equiv', 'content',
            'scramjet-attr-http-equiv', 'scramjet-attr-content']
        });
      } catch (err) { /* ignore */ }
    })();

    /* ---- listeners ------------------------------------------------------ */
    o.addEventListener('click', onLinkCapture, true);
    o.addEventListener('auxclick', onLinkCapture, true);
    o.addEventListener('click', onLinkBubble, false);
    o.addEventListener('auxclick', onLinkBubble, false);
    o.addEventListener('submit', onSubmitCapture, true);
    o.addEventListener('submit', onSubmitBubble, false);
  }

  var PATCH_SOURCE = '(' + yoroxyPagePatch.toString() + ')(window.__yoroxyPatchBoot);';

  function createScramjetPatchPlugin(getShell) {
    var ManagedPlugin = global.$scramjetController.ManagedPlugin;
    var plugin = new ManagedPlugin('yoroxy-patch', []);
    var installed = new WeakSet();
    plugin.install = function (frame) {
      plugin.tap(frame.hooks.init.post, function (context) {
        var win = context.window;
        try {
          // The window proxy survives navigations; install once per
          // document, and only remember documents that installed cleanly
          // so a failed attempt can be retried.
          var doc = win.document;
          if (!doc || installed.has(doc)) return;
          var client = context.client;
          win.__yoroxyPatchBoot = {
            shell: getShell(),
            framePrefix: frame.prefix,
            tabTop: frame.element ? frame.element.contentWindow : win,
            getLocation: function (obj) { return obj.location; },
            getParent: function (obj) { return obj.parent; },
            nativeAssign: function (win, url) { win.location.assign(url); },
            setHash: function (win, hash) { win.location.hash = hash; },
            isTopLevel: !!context.isTopLevel,
            nativeSetAttribute: client && client.natives
              ? function (el, name, value) {
                  return client.natives.call('Element.prototype.setAttribute', el, name, value);
                }
              : null,
            nativeGetAttribute: client && client.natives
              ? function (el, name) {
                  return client.natives.call('Element.prototype.getAttribute', el, name);
                }
              : null
          };
          /* The client's native indirect eval runs the patch unrewritten
           * in the page realm; without it the install fails and is
           * retried on the next document instead of falling back to a
           * rewritten eval. */
          context.client.indirectEval(PATCH_SOURCE);
          installed.add(doc);
        } catch (err) {
          if (global.console) global.console.warn('[Yoroxy] patch install failed', err);
        } finally {
          try { delete win.__yoroxyPatchBoot; } catch (err) { /* ignore */ }
        }
      });
    };
    return plugin;
  }

  Y.createScramjetPatchPlugin = createScramjetPatchPlugin;
})(window);
