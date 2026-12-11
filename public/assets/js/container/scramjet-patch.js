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
 * indirect eval (unrewritten). Only plain data crosses in `boot`, plus the
 * shell bridge object itself, whose methods validate everything they get.
 *
 *   Y.createScramjetPatchPlugin(getShell) -> ManagedPlugin
 *     getShell() returns the bridge object (bridge-proxy.js).
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  /*
   * Runs inside the proxied document. `boot` is
   *   { shell, framePrefix, isTopLevel }
   * shell may be null (no shell: everything navigates the current frame and
   * a real browser window is never opened). This function must not reference
   * anything from the shell realm: it is serialised and evaluated in the page.
   */
  function yoroxyPagePatch(boot) {
    var o = window;
    if (!o.document || boot.installed) return;
    boot.installed = true;

    var shell = boot.shell || null;
    var framePrefix = boot.framePrefix || '';
    var tabTop = boot.tabTop || o;
    var nativeSetAttr = boot.nativeSetAttribute || null;
    var nativeGetAttr = boot.nativeGetAttribute || null;
    // Scramjet rewrites .location / .parent accesses in this source too
    // (computed ones included), so the real accesses arrive via boot.
    var getLocation = boot.getLocation;
    var setLocation = boot.setLocation;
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
      function safeValue(k) { return k === 'frameElement' ? null : o; }
      function safeDescriptor(k) {
        return { configurable: true, enumerable: true, get: function () { return safeValue(k); }, set: undefined };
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
          if (target === o && guarded(key)) return safeValue(key);
          return reflectGet.apply(this, arguments);
        };
        R.getOwnPropertyDescriptor = function (target, key) {
          if (target === o && guarded(key)) return safeDescriptor(key);
          return reflectGopd.apply(this, arguments);
        };
      } catch (err) { /* ignore */ }
      try {
        var O = o.Object;
        var objectGopd = O.getOwnPropertyDescriptor;
        var objectGopds = O.getOwnPropertyDescriptors;
        O.getOwnPropertyDescriptor = function (target, key) {
          if (target === o && guarded(key)) return safeDescriptor(key);
          return objectGopd.apply(this, arguments);
        };
        O.getOwnPropertyDescriptors = function (target) {
          var all = objectGopds.apply(this, arguments);
          if (target === o && all) {
            var copy = {};
            for (var name in all) {
              if (hasOwn.call(all, name)) copy[name] = all[name];
            }
            for (var key in GUARDED) {
              if (hasOwn.call(copy, key)) copy[key] = safeDescriptor(key);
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
    function tabTopWindow() {
      return tabTop;
    }
    function isTabTop() {
      return boot.isTopLevel || tabTopWindow() === o;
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
    function parseTarget(raw) {
      var t = String(raw == null ? '' : raw).trim();
      var l = t.toLowerCase();
      if (!t || l === '_self') return { kind: 'self' };
      if (l === '_blank') return { kind: 'blank' };
      if (l === '_top') return { kind: 'top' };
      if (l === '_parent') return { kind: 'parent' };
      return { kind: 'named', name: t };
    }

    function elementTarget(el, attr) {
      var t = getAttr.call(el, attr);
      if ((t === null || t === '') && attr === 'target') {
        var b = o.document.querySelector('base[target]');
        if (b) t = getAttr.call(b, 'target');
      }
      return t;
    }

    function resolveMode(t) {
      if (t.kind === 'self' || !shell) return 'self';
      switch (t.kind) {
        case 'blank': return 'fg';
        case 'named': return 'named';
        case 'top': return isTabTop() ? 'self' : 'top';
        case 'parent': return isTabTop() ? 'self' : 'parent';
      }
      return 'self';
    }

    function findFrameByName(name) {
      var queue = [tabTopWindow()];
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
    function openInShell(url, active, name, source, noopener) {
      if (!shell) {
        navigateWindow(o, url);
        return null;
      }
      var userActivated = source === 'script' ? claimActivation() : true;
      try {
        return shell.openTab({
          url: url,
          active: active,
          name: name || null,
          opener: o,
          noopener: !!noopener,
          userActivated: userActivated,
          source: source
        });
      } catch (err) {
        navigateWindow(o, url);
        return null;
      }
    }

    function openNamed(url, name, source) {
      var frame = findFrameByName(name);
      if (frame) {
        navigateWindow(frame, url);
        return null;
      }
      return openInShell(url, true, name, source);
    }

    function runPlan(plan) {
      if (!shell) {
        navigateWindow(o, plan.url);
        return;
      }
      switch (plan.mode) {
        case 'fg':
        case 'bg':
          openInShell(plan.url, plan.mode === 'fg', null, plan.source);
          return;
        case 'named':
          openNamed(plan.url, plan.name, plan.source);
          return;
        case 'top':
          navigateWindow(tabTopWindow(), plan.url);
          return;
        case 'parent':
          navigateWindow(getParent(o), plan.url);
          return;
        default:
          navigateWindow(o, plan.url);
      }
    }

    /* ---- links (<a>, <area>) ------------------------------------------- */
    var pending = new WeakMap();

    function findLink(path) {
      for (var i = 0; i < path.length; i++) {
        var n = path[i];
        if (!n || n.nodeType !== 1) continue;
        var tag = n.localName;
        if ((tag === 'a' || tag === 'area') &&
            n.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
            hasAttr.call(n, 'href')) return n;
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
      var link = findLink(typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target]);
      if (!link || hasAttr.call(link, 'download')) return null;
      if (NON_HTTP_HREF.test(getAttr.call(link, 'href') || '')) return null;
      var url = toAbsolute(link.href);
      if (!url) return null;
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
          mode: shell ? mode : 'self',
          url: url,
          source: ev.isTrusted ? 'link' : 'script'
        };
      }
      var t = parseTarget(elementTarget(link, 'target'));
      if (t.kind === 'self') return null;
      return {
        immediate: false,
        holder: link,
        attr: 'target',
        mode: resolveMode(t),
        name: t.name,
        url: url,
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
      var t = parseTarget(elementTarget(holder, attr));
      if (t.kind === 'self') return null;
      var method = (submitter && hasAttr.call(submitter, 'formmethod')
        ? getAttr.call(submitter, 'formmethod')
        : getAttr.call(form, 'method')) || 'get';
      return {
        form: form,
        submitter: submitter || null,
        holder: holder,
        attr: attr,
        mode: resolveMode(t),
        name: t.name,
        method: String(method).toLowerCase(),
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
        frameName = tabTopWindow().name;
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
            source: plan.source,
            userActivated: claimActivation()
          });
        } catch (err) { /* ignore */ }
        if (prep && prep.frameName) {
          frameName = prep.frameName;
          targetPrefix = prep.framePrefix || null;
        }
      }
      if (!frameName) {
        if (o.console) o.console.warn('[Yoroxy] Could not open a new tab for a POST form; submitting in the current frame.');
        return 'native';
      }
      if (targetPrefix) {
        var action = toAbsolute(plan.form.action);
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
    // The shell's handle is a shell-realm object; page scripts access
    // w.location / w.top through Scramjet's rewritten property names, which
    // resolve on this realm's Object.prototype. Hand back a facade created
    // in this realm that delegates to the shell handle.
    var wrappedHandles = new WeakMap();
    function wrapHandle(handle) {
      if (!handle || typeof handle !== 'object') return handle;
      var existing = wrappedHandles.get(handle);
      if (existing) return existing;
      var facade = {};
      ['focus', 'blur', 'close', 'postMessage'].forEach(function (key) {
        facade[key] = function () { return handle[key].apply(handle, arguments); };
      });
      Object.defineProperty(facade, 'location', {
        get: function () { return getLocation(handle); },
        set: function (value) { setLocation(handle, value); },
        enumerable: false
      });
      ['closed', 'name', 'opener'].forEach(function (key) {
        Object.defineProperty(facade, key, {
          get: function () { return handle[key]; }
        });
      });
      ['top', 'parent', 'self', 'window'].forEach(function (key) {
        Object.defineProperty(facade, key, {
          get: function () { return facade; }
        });
      });
      wrappedHandles.set(handle, facade);
      return facade;
    }
    o.open = function (url, name, features) {
      var featureText = features == null ? '' : String(features).toLowerCase();
      var noopener = /(^|[\s,])no(opener|referrer)([\s,=]|$)/.test(featureText);
      var isBlank = url === undefined || url === null || String(url) === '' ||
        String(url).toLowerCase() === 'about:blank';
      var abs = isBlank ? 'about:blank' : toAbsolute(url);
      if (!abs) return null; // javascript:, data:, blob: ... are not supported

      if (!shell) {
        if (abs !== 'about:blank') navigateWindow(o, abs);
        return null;
      }

      var nameText = name == null ? '' : String(name);
      var t = nameText === '' ? { kind: 'blank' } : parseTarget(nameText);

      if (abs !== 'about:blank' && t.kind !== 'blank' && t.kind !== 'named') {
        var w = t.kind === 'top' ? tabTopWindow() : (t.kind === 'parent' ? getParent(o) : o);
        navigateWindow(w, abs);
        return w;
      }
      if (t.kind === 'named') {
        var frame = findFrameByName(t.name);
        if (frame) {
          if (abs !== 'about:blank') navigateWindow(frame, abs);
          return frame;
        }
      }
      var res = openInShell(abs, true, t.kind === 'named' ? t.name : null, 'script', noopener);
      if (noopener) return null;
      return res && res.window ? wrapHandle(res.window) : null;
    };

    var nativeClose = o.close;
    o.close = function () {
      if (this === undefined || this === null || this === o) {
        if (shell) {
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
      var back = function () {
        if (shellTraverse(o.history, -1)) return undefined;
        return nativeBack.apply(o.history, arguments);
      };
      var forward = function () {
        if (shellTraverse(o.history, 1)) return undefined;
        return nativeForward.apply(o.history, arguments);
      };
      var go = function (n) {
        var delta = arguments.length ? Number(n) : 0;
        if (delta && isFinite(delta) && shellTraverse(o.history, Math.trunc(delta))) return undefined;
        return nativeGo.apply(o.history, arguments);
      };
      var nativePushState = o.History.prototype.pushState;
      var nativeReplaceState = o.History.prototype.replaceState;
      o.History.prototype.pushState = function () {
        var result = nativePushState.apply(this, arguments);
        if (isTabTop() && shell && typeof shell.noteHistory === 'function') {
          try { shell.noteHistory(o, 'push'); } catch (err) { /* ignore */ }
        }
        return result;
      };
      o.History.prototype.replaceState = function () {
        var result = nativeReplaceState.apply(this, arguments);
        if (isTabTop() && shell && typeof shell.noteHistory === 'function') {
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
    // document is parsed, so watch for the meta element to appear.
    (function metaRefresh() {
      if (!isTabTop()) return;
      var done = false;
      function scan() {
        if (done) return true;
        var metas;
        try { metas = o.document.querySelectorAll('meta'); } catch (err) { return false; }
        for (var i = 0; i < metas.length; i++) {
          var equiv = nativeGetAttr
            ? (nativeGetAttr(metas[i], 'http-equiv') || nativeGetAttr(metas[i], 'scramjet-attr-http-equiv'))
            : metas[i].getAttribute('http-equiv');
          if (!equiv || equiv.toLowerCase() !== 'refresh') continue;
          var content = (nativeGetAttr
            ? (nativeGetAttr(metas[i], 'content') || nativeGetAttr(metas[i], 'scramjet-attr-content'))
            : metas[i].getAttribute('content')) || '';
          var match = /^\s*(\d+(?:\.\d+)?)\s*(?:;\s*url\s*=\s*(.+?))?\s*$/i.exec(content);
          if (!match) continue;
          var delay = Math.min(parseFloat(match[1]) || 0, 3600);
          var rawUrl = match[2] ? match[2].replace(/^['"]|['"]$/g, '') : null;
          var target = null;
          if (rawUrl) {
            // Scramjet rewrites the refresh URL in the markup to the proxied
            // path; unwrap it back to the real URL.
            var proxied = rawUrl.indexOf(framePrefix) >= 0
              ? rawUrl.slice(rawUrl.indexOf(framePrefix) + framePrefix.length)
              : null;
            if (proxied) {
              try { target = toAbsolute(decodeURIComponent(proxied.split('?')[0])); } catch (err) { /* ignore */ }
            }
            if (!target) target = toAbsolute(rawUrl);
          } else {
            target = toAbsolute(o.document.baseURI);
          }
          try { metas[i].remove(); } catch (err) { /* ignore */ }
          done = true;
          if (!target) return true;
          o.setTimeout(function () {
            if (shell && typeof shell.replaceNext === 'function') {
              try { shell.replaceNext(o); } catch (err) { /* ignore */ }
            }
            navigateWindow(o, target);
          }, delay * 1000);
          return true;
        }
        return false;
      }
      if (scan()) return;
      var observer = null;
      try {
        observer = new o.MutationObserver(function () {
          if (scan() && observer) observer.disconnect();
        });
        observer.observe(o.document.documentElement, { childList: true, subtree: true });
      } catch (err) { /* ignore */ }
      o.addEventListener('load', function () {
        scan();
        if (observer) observer.disconnect();
      }, { once: true });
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
            setLocation: function (obj, value) { obj.location = value; },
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
              : null,
            installed: false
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
