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
    var o = window;
    if (!o.document) return;

    var shell = boot.shell || null;
    var framePrefix = boot.framePrefix || '';
    var tabTop = boot.tabTop || o;
    var nativeSetAttr = boot.nativeSetAttribute || null;
    var nativeGetAttr = boot.nativeGetAttribute || null;
    // Scramjet rewrites .location / .parent accesses in this source too
    // (computed ones included), so the real accesses arrive via boot.
    var getLocation = boot.getLocation;
    var getParent = boot.getParent;
    var nativeAssign = boot.nativeAssign;
    var nativeSetTimeout = o.setTimeout;
    var getAttr = o.Element.prototype.getAttribute;
    var setAttr = o.Element.prototype.setAttribute;
    var removeAttr = o.Element.prototype.removeAttribute;
    var hasAttr = o.Element.prototype.hasAttribute;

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
      // top/parent are unforgeable and cannot be redefined; Scramjet's JS
      // rewriting masks them in page scripts. frameElement is masked by
      // Scramjet too, but define it anyway where the browser allows.
      try {
        Object.defineProperty(o, 'frameElement', {
          configurable: true, enumerable: true,
          get: function () { return null; }
        });
      } catch (err) { /* ignore */ }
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
    var gesture = { count: 0, used: -1 };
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
      if ((t === null || t === '') && attr === 'target') {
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
        case 'parent': return isTabTop() ? 'self' : 'parent';
      }
      return 'self';
    }

    function findFrameByName(name) {
      var queue = [tabTop];
      while (queue.length) {
        var w = queue.shift();
        try {
          if (w.name === name) return w;
          for (var i = 0; i < w.frames.length; i++) queue.push(w.frames[i]);
        } catch (err) { /* inaccessible frame */ }
      }
      return null;
    }

    // Temporarily replaces the target attribute with _self so the browser's
    // own default action can never open a real window or navigate the shell.
    function neutralize(el, attr) {
      var had = hasAttr.call(el, attr);
      var old = had ? getAttr.call(el, attr) : null;
      var done = false;
      setAttr.call(el, attr, '_self');
      function restore() {
        if (done) return;
        done = true;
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
        return shell.openTab({
          url: url,
          active: active,
          name: flags.noopener ? null : (name || null),
          opener: o,
          noopener: !!flags.noopener,
          noreferrer: !!flags.noreferrer,
          userActivated: userActivated,
          source: source
        });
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
      if (el.namespaceURI === 'http://www.w3.org/2000/svg') {
        return el.getAttributeNS ? el.getAttributeNS(XLINK, 'href') : null;
      }
      return null;
    }

    function findLink(path) {
      for (var i = 0; i < path.length; i++) {
        var n = path[i];
        if (!n || n.nodeType !== 1) continue;
        var tag = n.localName;
        var html = n.namespaceURI === 'http://www.w3.org/1999/xhtml';
        var svg = n.namespaceURI === 'http://www.w3.org/2000/svg';
        if (((tag === 'a' || tag === 'area') && html || tag === 'a' && svg) &&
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

    function planLink(ev, isAux) {
      /* Only the middle button is a link activation; right click and the
       * back / forward buttons must not produce a plan. */
      if (isAux && ev.button !== 1) return null;
      var link = findLink(typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target]);
      if (!link || hasAttr.call(link, 'download')) return null;
      var rawHref = linkHref(link) || '';
      if (NON_HTTP_HREF.test(rawHref)) return null;
      /* An HTML anchor's href property is resolved (and reported as the
       * real URL); an SVG anchor's is an SVGAnimatedString, so use the
       * attribute there. */
      var url = toAbsolute(typeof link.href === 'string' ? link.href : rawHref);
      if (!url) return null;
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
            return { immediate: false, holder: link, attr: 'target', mode: 'fragment', hash: next.hash, url: url, source: ev.isTrusted ? 'link' : 'script' };
          }
        }
      } catch (err) { /* ignore */ }

      var mode = modifierMode(ev, isAux);
      if (mode) {
        return {
          immediate: true,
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
        immediate: false,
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

    function onLinkCapture(ev) {
      if (ev.defaultPrevented) return;
      var plan;
      try {
        plan = planLink(ev, ev.type === 'auxclick');
      } catch (err) {
        return;
      }
      if (!plan) return;
      if (plan.immediate) {
        ev.preventDefault();
        runPlan(plan);
        return;
      }
      plan.restore = neutralize(plan.holder, plan.attr);
      pending.set(ev, plan);
    }

    // Runs after the page's own handlers, so a page that cancels the click
    // itself is respected.
    function onLinkBubble(ev) {
      var plan = pending.get(ev);
      if (!plan) return;
      pending.delete(ev);
      if (ev.defaultPrevented) {
        plan.restore();
        return;
      }
      if (plan.mode === 'self') return; // default action navigates this frame
      ev.preventDefault();
      if (plan.mode === 'blocked') { plan.restore(); return; }
      plan.restore();
      if (plan.mode === 'fragment') {
        try { if (boot.setHash) boot.setHash(o, plan.hash); } catch (err) { /* ignore */ }
        try {
          var id = decodeURIComponent(plan.hash.slice(1));
          var el = o.document.getElementById(id) ||
            o.document.querySelector('[name="' + id.replace(/"/g, '') + '"]');
          if (el) el.scrollIntoView();
        } catch (err) { /* ignore */ }
        return;
      }
      runPlan(plan);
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
      if (t.kind === 'self') return null;
      var flags = relFlags(form);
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
        if (!url) return 'native';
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
      if (plan.mode === 'top') {
        frameName = tabTop.name;
      } else if (plan.mode === 'parent') {
        frameName = getParent(o).name;
      } else if (plan.mode === 'named') {
        var found = findFrameByName(plan.name);
        if (found && found.name) frameName = found.name;
      }
      if (!frameName && (plan.mode === 'fg' || plan.mode === 'named')) {
        var prep = null;
        try {
          prep = shell.prepareFormTarget({
            opener: o,
            name: plan.mode === 'named' ? plan.name : null,
            noopener: plan.noopener,
            noreferrer: plan.noreferrer,
            source: plan.source,
            userActivated: claimActivation()
          });
        } catch (err) { /* ignore */ }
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
          if (nativeSetAttr) nativeSetAttr(plan.form, 'action', proxiedAction);
          else setAttr.call(plan.form, 'action', proxiedAction);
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
      return 'native';
    }

    function onSubmitCapture(ev) {
      if (ev.defaultPrevented) return;
      var form = ev.target;
      if (!form || form.localName !== 'form') return;
      var plan;
      try {
        plan = planForm(form, ev.submitter, ev.isTrusted);
      } catch (err) {
        return;
      }
      if (!plan) return;
      plan.restore = neutralize(plan.holder, plan.attr);
      pending.set(ev, plan);
    }

    function onSubmitBubble(ev) {
      var plan = pending.get(ev);
      if (!plan) return;
      pending.delete(ev);
      if (ev.defaultPrevented) {
        plan.restore();
        return;
      }
      handleFormPlan(plan, ev);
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

    /* A page-realm Location facade. `read` gives the current real URL,
     * `assign` / `replace` navigate, `reload` reloads, `setHash` sets the
     * fragment of the same document. */
    function makeLocation(read, assign, replace, reload, setHash) {
      var loc = {};
      function parsed() {
        try { return new URL(read()); } catch (err) { return null; }
      }
      Object.defineProperty(loc, 'href', {
        get: function () { return read(); },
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
      loc.toString = function () { return read(); };
      loc.valueOf = function () { return read(); };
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
        var abs = toAbsolute(value);
        if (abs) navigateWindow(w, abs);
      }
      function replace(value) {
        var abs = toAbsolute(value);
        if (!abs) return;
        if (w === tabTop && shell && typeof shell.replaceNext === 'function') {
          try { shell.replaceNext(w); } catch (err) { /* ignore */ }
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
          try { if (boot.setHash) boot.setHash(w, hash); } catch (err) { /* ignore */ }
        }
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
      facade.focus = function () { try { w.focus(); } catch (err) { /* ignore */ } };
      facade.blur = function () { try { w.blur(); } catch (err) { /* ignore */ } };
      facade.close = function () {
        if (w === tabTop && shell) {
          try { shell.closeTabOf(w); } catch (err) { /* ignore */ }
        }
      };
      facade.postMessage = function (message, targetOrigin, transfer) {
        try { w.postMessage(message, targetOrigin, transfer); } catch (err) { /* ignore */ }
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
      function assign(value) {
        var abs = toAbsolute(value);
        if (abs) shellLocation().assign(abs);
      }
      function replace(value) {
        var abs = toAbsolute(value);
        if (abs) shellLocation().replace(abs);
      }
      var loc = makeLocation(
        function () { return shellLocation().href; },
        assign,
        replace,
        function () { shellLocation().reload(); },
        function (hash) {
          var cur = shellLocation().href;
          if (cur && cur !== 'about:blank') {
            var u = new URL(cur);
            u.hash = hash.charAt(0) === '#' ? hash : '#' + hash;
            shellLocation().assign(u.href);
          }
        }
      );
      defineFacade(facade, loc, assign,
        function () { return !!handle.closed; },
        { get: function () { return handle.name || ''; } });
      ['top', 'parent'].forEach(function (key) {
        Object.defineProperty(facade, key, { get: function () { return facade; } });
      });
      facade.focus = function () { handle.focus(); };
      facade.blur = function () { handle.blur(); };
      facade.close = function () { handle.close(); };
      facade.postMessage = function (message, targetOrigin, transfer) {
        handle.postMessage(message, targetOrigin, transfer);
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
        if (t.kind === 'top' && !isTabTop() && isOpaque()) return null;
        if (!isBlank) navigateWindow(w, abs);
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
          if (!isBlank) navigateWindow(frame, abs);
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
          try { shell.closeTabOf(o); } catch (err) { /* ignore */ }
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
      if (!shell || typeof shell.traverse !== 'function') return false;
      // A traversal the shell itself started runs natively.
      try {
        if (typeof shell.consumeNativeTraverse === 'function' && shell.consumeNativeTraverse(o)) {
          return false;
        }
      } catch (err) { /* ignore */ }
      try {
        shell.traverse(o, delta);
        return true;
      } catch (err) {
        return false;
      }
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
        if (this === o.history && isTabTop() && shell && typeof shell.noteHistory === 'function') {
          try { shell.noteHistory(o, 'push'); } catch (err) { /* ignore */ }
        }
        return result;
      };
      o.History.prototype.replaceState = function () {
        var result = nativeReplaceState.apply(this, arguments);
        if (this === o.history && isTabTop() && shell && typeof shell.noteHistory === 'function') {
          try { shell.noteHistory(o, 'replace'); } catch (err) { /* ignore */ }
        }
        return result;
      };
      o.History.prototype.back = back;
      o.History.prototype.forward = forward;
      o.History.prototype.go = go;
    }

    /* ---- meta refresh ---------------------------------------------------- */
    // Followed here instead of natively so the refresh replaces the current
    // history entry rather than adding one. The patch installs before the
    // document is parsed, and a page may also insert the meta from script
    // after load, so watch for it: the whole document until <head> exists,
    // then only <head> (where refresh metas live), and only the added or
    // changed nodes are examined.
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
        var delay = Math.min(parseFloat(match[1]) || 0, 3600);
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
          if (shell && typeof shell.replaceNext === 'function') {
            try { shell.replaceNext(o); } catch (err) { /* ignore */ }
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
        var metas = node.querySelectorAll ? node.querySelectorAll('meta') : [];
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
        var watchingHead = false;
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
          /* Once <head> exists, narrow the watch to it: body mutations on
           * a busy page no longer reach this observer. */
          if (!done && !watchingHead && o.document.head) {
            watchingHead = true;
            observer.disconnect();
            observer.observe(o.document.head, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ['http-equiv', 'content',
                'scramjet-attr-http-equiv', 'scramjet-attr-content']
            });
            scanNode(o.document.head);
          }
        });
        observer.observe(o.document.documentElement, { childList: true, subtree: true });
      } catch (err) { /* ignore */ }
    })();

    /* ---- listeners ------------------------------------------------------ */
    o.addEventListener('click', onLinkCapture, true);
    o.addEventListener('auxclick', onLinkCapture, true);
    o.addEventListener('click', onLinkBubble, false);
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
        // The window proxy survives navigations; install once per document.
        var doc = win.document;
        if (installed.has(doc)) return;
        installed.add(doc);
        try {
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
          var evaluate = context.client && context.client.indirectEval;
          if (typeof evaluate === 'function') evaluate(PATCH_SOURCE);
          else win.eval(PATCH_SOURCE);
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
