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
 *   - powerful-feature requests (camera, microphone, location, clipboard
 *     read, payment, notifications, devices, credentials, ...) ask the
 *     shell through the bridge and only reach the native API when the
 *     shell allows that request, apart from the low-risk requests the
 *     permission section allows for the document session;
 *   - a trusted click on a blob: / data: link with a download attribute
 *     downloads natively, external schemes need a trusted click (an
 *     unknown scheme also needs the shell's confirmation), and events
 *     the shell names for the user (a clipboard write, fullscreen, a
 *     download, a blocked opaque-origin navigation, a suppressed
 *     dialog, a fragment standing in plain text in the proxied URL)
 *     are reported to it through the bridge's notify method;
 *   - alert / confirm / prompt name the real site in the message and
 *     are suppressed while the document is hidden;
 *   - shell shortcuts pressed inside the page (the Alt-based chords,
 *     the Ctrl zoom and find chords and F3 of ui/shortcuts.js, F5,
 *     and the mouse back / forward buttons) are forwarded to the
 *     shell;
 *   - window.opener, when the bridge supplies an opener handle, is a
 *     facade exposing postMessage and closed and nothing else;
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
   *   { shell, framePrefix, tabTop, isTopLevel, permissionFeatures,
   *     nativeSetAttribute, nativeGetAttribute, getLocation,
   *     getParent, nativeAssign, setHash, codecEncode, codecDecode }
   * codecEncode / codecDecode are the proxied-URL codec
   * (common/url-codec.js), handed over like the other host functions.
   * permissionFeatures is the shell's permission feature list
   * (common/config.js PERMISSION_FEATURES) as plain data.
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
    var codecEncode = function (url) { return callHost(boot.codecEncode, null, [url]); };
    var codecDecode = function (encoded) { return callHost(boot.codecDecode, null, [encoded]); };
    /* Setting the real location's hash directly bypasses Scramjet's
     * rewriting, so the value written must already be in proxied form:
     * '#' plus the fragment through the codec, as Scramjet writes it.
     * Callers pass the real fragment, with or without its '#'. */
    var bootSetHash = boot.setHash
      ? function (w, hash) {
          var u = new URL('http://hash.invalid/');
          u.hash = hash;
          var encoded = u.hash ? '#' + codecEncode(u.hash.slice(1)) : '';
          return callHost(boot.setHash, null, [w, encoded]);
        }
      : null;
    var nativeSetTimeout = o.setTimeout;
    /* Captured before page scripts run: a page replacing an element's
     * own addEventListener must not be able to drop the listeners the
     * link handling registers on that element. */
    var nativeAddEventListener = o.EventTarget.prototype.addEventListener;
    var nativeRemoveEventListener = o.EventTarget.prototype.removeEventListener;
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

    /* An event the shell names for the user, with the real site:
     *   notify({ opener, kind, ... }) -> boolean
     * kind is clipboard-write / fullscreen / fullscreen-exit /
     * download / opaque-navigation-blocked / dialog-suppressed /
     * plaintext-fragment. A download also carries its filename
     * suggestion as detail and, for a same-origin http(s) link, the
     * address it downloads from as url (so the download list can
     * fetch it again); a suppressed dialog its type as detail;
     * nothing else about the page crosses. A blob: / data:
     * download's resource and address never cross. The shell derives the tab and the
     * real origin from the opener document, deduplicates repeats and
     * decides how each kind is shown. Without the method the event
     * is simply not reported. */
    function notifyShell(kind, extra) {
      if (!shell || typeof shell.notify !== 'function') return;
      var req = { opener: o, kind: kind };
      if (extra) {
        for (var key in extra) {
          if (Object.prototype.hasOwnProperty.call(extra, key)) {
            req[key] = extra[key];
          }
        }
      }
      try { callShell('notify', [req]); } catch (err) { /* ignore */ }
    }

    /* A one-off action the shell confirms with the user:
     *   confirmAction({ opener, kind, scheme }, respond) -> boolean
     * kind is external-scheme, for a trusted click on a link whose
     * scheme is not http(s) and not one of the known external
     * schemes. respond(allowed) is called exactly once,
     * asynchronously; no method, or any failure, is a refusal. */
    function confirmShellAction(kind, extra) {
      return new o.Promise(function (resolve) {
        if (!shell || typeof shell.confirmAction !== 'function') {
          resolve(false);
          return;
        }
        var req = { opener: o, kind: kind };
        if (extra) {
          for (var key in extra) {
            if (Object.prototype.hasOwnProperty.call(extra, key)) {
              req[key] = extra[key];
            }
          }
        }
        try {
          callShell('confirmAction', [
            req,
            function (allowed) { resolve(allowed === true); }
          ]);
        } catch (err) {
          resolve(false);
        }
      });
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

    /* The scheme a raw href / action / window.open argument names, as
     * the URL parser reads it: tabs and newlines anywhere in the value
     * and leading C0 controls and spaces are stripped by the parser,
     * so the scheme is taken from the parsed form, never matched
     * against the raw text. A relative reference resolves against the
     * dummy base and reports its scheme. */
    function schemeOf(raw) {
      try {
        return new URL(String(raw), 'http://scheme.invalid/').protocol;
      } catch (err) {
        return null;
      }
    }

    /* data: / blob: / about: documents are not proxied pages; letting
     * one load would put an unpatched document in the tab. */
    function isBlockedScheme(raw) {
      var scheme = schemeOf(raw);
      return scheme === 'data:' || scheme === 'blob:' || scheme === 'about:';
    }

    /* External schemes a trusted click keeps its native behaviour
     * for: they hand a well-known kind of address to another app,
     * and the browser or that app shows what will happen. Any other
     * non-http(s) scheme is unknown here and needs the shell's
     * confirmation on top of the trusted click; a click the page
     * itself dispatched never reaches an external scheme. */
    var KNOWN_EXTERNAL_SCHEMES = Object.create(null);
    ['mailto:', 'tel:', 'sms:'].forEach(function (scheme) {
      KNOWN_EXTERNAL_SCHEMES[scheme] = true;
    });

    /* Exactly about:blank, as the URL parser reads the value. */
    function isAboutBlank(raw) {
      try {
        return new URL(String(raw), 'http://scheme.invalid/').href === 'about:blank';
      } catch (err) {
        return false;
      }
    }

    /* The origin of a real URL, or null when it does not parse. */
    function originOf(url) {
      try { return new URL(url).origin; } catch (err) { return null; }
    }

    /* Two parsed real URLs naming the same document, fragment aside. */
    function sameDocument(a, b) {
      return !!a && !!b && a.origin === b.origin &&
        a.pathname === b.pathname && a.search === b.search;
    }

    /* The proxied path for a real URL under this tab's frame prefix: the
     * codec (common/url-codec.js) over the whole URL without its
     * fragment, and the fragment through the same codec after the '#',
     * exactly as Scramjet's own rewriting writes it. Building it
     * directly keeps a navigation inside this tab's frame prefix
     * whichever frame it targets. */
    function proxiedTarget(url, prefix) {
      var u = new URL(url);
      var hash = u.hash;
      u.hash = '';
      return (prefix || framePrefix) + codecEncode(u.href) +
        (hash ? '#' + codecEncode(hash.slice(1)) : '');
    }

    /* A fragment in proxied form read back as the real fragment, in
     * its serialised form. Fragment position only: a literal leading
     * '~' is fragment text (a page script assigning location.hash
     * writes it unencoded), never the encoded-URL marker, and only
     * the escaped form %7E is read back as '~'. */
    function decodeFragment(frag) {
      return frag.slice(0, 3) === '%7E' ? '~' + frag.slice(3) : frag;
    }

    /* The real URL inside a proxied location href, or null when the
     * href is not under this tab's frame prefix. */
    function decodeProxied(href) {
      var u = new URL(href);
      if (!framePrefix || u.pathname.indexOf(framePrefix) !== 0) return null;
      return new URL(codecDecode(u.pathname.slice(framePrefix.length)) +
        (u.hash ? '#' + decodeFragment(u.hash.slice(1)) : ''));
    }

    // Navigate a frame of this tab to a real URL.
    function navigateWindow(w, url) {
      var target = proxiedTarget(url);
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
        /* Only undo our own change: if the page set the attribute in the
         * meantime, its value stands. `force` is for values we set
         * ourselves after neutralizing (a POST frame name), and the
         * timer below firing while such a value stands must not spend
         * the restore before the forced call runs. */
        try {
          if (!force && getAttr.call(el, attr) !== neutral) return;
        } catch (err) { return; }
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
     * seen from outside it. Open shadow trees are on the path. A
     * closed tree the page creates through attachShadow is recorded
     * against its host below, so the element a click lands on inside
     * it can still be found and planned; a closed tree the parser
     * creates from declarative shadow DOM is never handed to script
     * and cannot be recorded, so a link in one keeps its native
     * behaviour. */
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

    /* Closed shadow roots by host, recorded as the page creates
     * them. The root itself is never returned to the page: it is
     * only read here to find the element a click or a submission
     * came from, which the composed path hides. */
    var closedShadowRoots = new WeakMap();
    (function recordClosedShadowRoots() {
      var proto = o.Element && o.Element.prototype;
      if (!proto || typeof proto.attachShadow !== 'function') return;
      var nativeAttachShadow = proto.attachShadow;
      var wrapper = function (init) {
        /* The init dictionary is snapshotted in the form the native
         * conversion reads, so the mode recorded is the mode the
         * native call creates. */
        var snapshot = plainDictionary(init,
          ['mode', 'delegatesFocus', 'slotAssignment', 'clonable',
           'serializable']);
        var root = nativeAttachShadow.call(this, snapshot);
        try {
          if (snapshot && typeof snapshot === 'object' &&
              String(snapshot.mode) === 'closed') {
            closedShadowRoots.set(this, root);
          }
        } catch (err) { /* the root stands, unrecorded */ }
        return root;
      };
      try {
        Object.defineProperty(wrapper, 'name',
          { value: nativeAttachShadow.name, configurable: true });
        Object.defineProperty(wrapper, 'length',
          { value: nativeAttachShadow.length, configurable: true });
      } catch (err) { /* the shape is cosmetic */ }
      try {
        proto.attachShadow = wrapper;
        if (proto.attachShadow !== wrapper) throw new o.Error('not installed');
      } catch (err) {
        try {
          Object.defineProperty(proto, 'attachShadow', {
            value: wrapper, writable: true, configurable: true
          });
        } catch (ignore) { /* closed trees stay unrecorded */ }
      }
    })();

    /* The chain of elements inside a recorded closed tree that an
     * event came from, deepest first, or null. A click with
     * coordinates is located by point; one without (keyboard
     * activation, a submission) by the tree's focused element. A
     * nested closed tree is entered the same way. */
    function closedChainFrom(root, ev, depth) {
      if (!root || depth > 16) return null;
      var candidate;
      try {
        if (ev && (ev.clientX || ev.clientY) &&
            typeof root.elementFromPoint === 'function') {
          candidate = root.elementFromPoint(ev.clientX, ev.clientY);
        } else {
          candidate = root.activeElement || null;
        }
      } catch (err) {
        return null;
      }
      if (!candidate) return null;
      var nested = null;
      try { nested = closedShadowRoots.get(candidate); } catch (err) { /* ignore */ }
      if (nested) {
        var inner = closedChainFrom(nested, ev, depth + 1);
        if (inner) return inner.concat([candidate]);
      }
      var chain = [];
      var node = candidate;
      while (node && node !== root) {
        chain.push(node);
        node = node.parentNode;
      }
      return chain.length ? chain : null;
    }
    function closedShadowChain(ev, path) {
      for (var i = 0; i < path.length; i++) {
        var n = path[i];
        if (!n || n.nodeType !== 1) continue;
        var root = null;
        try { root = closedShadowRoots.get(n); } catch (err) { /* ignore */ }
        if (!root) continue;
        var chain = closedChainFrom(root, ev, 0);
        if (chain) return chain;
      }
      return null;
    }

    // The real URL of this document, decoded from the proxied location.
    function currentRealUrl() {
      try {
        return decodeProxied(getLocation(o).href) || new URL(o.document.baseURI);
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

    /* Plans whose dispatch is still in flight, by holder element. While
     * a plan is in flight the holder's href and target are neutralized,
     * so a synchronous re-click of the same link from a handler, and a
     * settle re-plan while a later click's neutralization is still up,
     * read the values captured before neutralizing (the override)
     * instead of the neutral ones. A href or target the page changed
     * in the meantime no longer matches the neutral value and is read
     * as the page left it. */
    var NEUTRAL_HREF = 'javascript:void(0)';
    var activeLinkPlans = new WeakMap();
    function trackLinkPlan(plan) {
      var list = activeLinkPlans.get(plan.holder);
      if (!list) {
        list = [];
        activeLinkPlans.set(plan.holder, list);
      }
      list.push(plan);
    }
    function untrackLinkPlan(plan) {
      var list = activeLinkPlans.get(plan.holder);
      if (!list) return;
      var i = list.indexOf(plan);
      if (i !== -1) list.splice(i, 1);
      if (!list.length) activeLinkPlans.delete(plan.holder);
    }
    function neutralOverride(holder) {
      var list = activeLinkPlans.get(holder);
      if (!list || !list.length) return null;
      if (getAttr.call(holder, 'href') !== NEUTRAL_HREF) return null;
      var captured = list[list.length - 1].captured;
      return {
        holder: holder,
        href: captured.href,
        target: getAttr.call(holder, 'target') === '_self'
          ? captured.target
          : elementTarget(holder, 'target')
      };
    }

    function planLink(ev, isAux, path, override) {
      /* Only the middle button is a link activation; right click and the
       * back / forward buttons must not produce a plan. */
      if (isAux && ev.button !== 1) return null;
      var eventPath = path || ev.composedPath();
      var link = findLink(eventPath);
      if (!link) {
        var closedChain = closedShadowChain(ev, eventPath);
        if (closedChain) link = findLink(closedChain);
      }
      if (!link) return null;
      var overridden = override && override.holder === link;
      var rawHref = overridden ? override.href : (linkHref(link) || '');
      var linkTarget = overridden ? override.target : elementTarget(link, 'target');
      var scheme = schemeOf(rawHref);
      /* data: / blob: / about: documents are not proxied pages; letting
       * the native click run would put an unpatched document in the
       * tab. The one native case is a download: a trusted plain click
       * on a data: / blob: link with a download attribute saves the
       * resource instead of navigating to it. A click the page
       * dispatched, a modifier or middle click, and a link without
       * the attribute all stay blocked. */
      if (scheme === 'data:' || scheme === 'blob:' || scheme === 'about:') {
        if ((scheme === 'data:' || scheme === 'blob:') && ev.isTrusted &&
            !isAux && ev.button === 0 && !ev.ctrlKey && !ev.metaKey &&
            !ev.shiftKey && !ev.altKey &&
            hasAttr.call(link, 'download')) return null;
        return { holder: link, attr: 'target', mode: 'blocked', reason: 'scheme', url: null, source: 'link' };
      }
      if (scheme === 'javascript:') return null;
      if (scheme && scheme !== 'http:' && scheme !== 'https:') {
        /* An external scheme: only a trusted click reaches it, a
         * known scheme natively, an unknown one after the shell
         * confirms it. The href handed on is the parsed form, as
         * the URL parser reads the attribute. */
        if (!ev.isTrusted) {
          return { holder: link, attr: 'target', mode: 'blocked', reason: 'external', url: null, source: 'script' };
        }
        if (KNOWN_EXTERNAL_SCHEMES[scheme]) return null;
        var externalHref = null;
        try {
          externalHref = new URL(String(rawHref), 'http://scheme.invalid/').href;
        } catch (err) { /* unparseable: blocked below */ }
        if (!externalHref || externalHref.length > 8192) {
          return { holder: link, attr: 'target', mode: 'blocked', reason: 'external', url: null, source: 'link' };
        }
        return {
          holder: link, attr: 'target', mode: 'external',
          scheme: scheme, href: externalHref, url: null, source: 'link'
        };
      }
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
          if (cur0 && originOf(url) === cur0.origin) return null;
        } catch (err) { /* ignore */ }
      }
      var flags = relFlags(link);
      // A fragment-only change is a same-document navigation. It is handled
      // here because the native click would reload the proxied document.
      try {
        var cur = currentRealUrl();
        var next = new URL(url);
        if (cur && next.hash && sameDocument(cur, next) &&
            !modifierMode(ev, isAux)) {
          var t0 = parseTarget(linkTarget);
          if (t0.kind === 'self') {
            return { holder: link, attr: 'target', mode: 'fragment', hash: next.hash, url: url, source: ev.isTrusted ? 'link' : 'script' };
          }
        }
      } catch (err) { /* ignore */ }

      var mode = modifierMode(ev, isAux);
      if (mode) {
        var modifierPlanMode = !shell ? 'self' : (isOpaque() ? 'blocked' : mode);
        return {
          holder: link,
          attr: 'target',
          mode: modifierPlanMode,
          reason: modifierPlanMode === 'blocked' ? 'opaque' : null,
          url: url,
          noopener: flags.noopener,
          noreferrer: flags.noreferrer,
          source: ev.isTrusted ? 'link' : 'script'
        };
      }
      var t = parseTarget(linkTarget);
      if (t.kind === 'self') return null;
      var targetMode = resolveMode(t, flags.noopener);
      return {
        holder: link,
        attr: 'target',
        mode: targetMode,
        reason: targetMode === 'blocked' ? 'opaque' : null,
        name: t.name,
        url: url,
        noopener: flags.noopener,
        noreferrer: flags.noreferrer,
        source: ev.isTrusted ? 'link' : 'script'
      };
    }

    /* Hands a confirmed external-scheme URL to the browser through a
     * temporary link. The href is set natively, so no rewriting
     * touches the scheme the shell confirmed. */
    function triggerExternal(href) {
      try {
        var a = o.document.createElement('a');
        if (nativeSetAttr) nativeSetAttr(a, 'href', href);
        else setAttr.call(a, 'href', href);
        (o.document.body || o.document.documentElement).appendChild(a);
        a.click();
        a.remove();
      } catch (err) { /* the handler does not run */ }
    }

    /* The capture plan only neutralizes the href and target so the
     * browser cannot open a real window or leave the proxy; the
     * decision is re-planned when the settle timer runs, after the
     * whole dispatch, from the element as the page's handlers left it.
     * Settling on a timer rather than in the window bubble listener is
     * what lets a page handler on the window itself still cancel the
     * click with preventDefault: this patch's listeners were registered
     * before the page's, so a bubble-phase settle would already have
     * navigated before such a handler ran. The native default action
     * is stopped by the cancel check on the link, or kept harmless by
     * the neutralized attributes when propagation stops before it. */
    function settleLink(ev) {
      var plan = pending.get(ev);
      if (!plan) return;
      pending.delete(ev);
      untrackLinkPlan(plan);
      /* The page cancelled the click: no tab, no navigation, exactly as
       * a cancelled submit is respected. pagePrevented is a tracked
       * preventDefault call; a defaultPrevented this patch did not set
       * itself is a cancellation the wrapper could not see (an inline
       * handler's `return false` before the cancel check ran). */
      if (plan.removeCancelCheck) plan.removeCancelCheck();
      if (plan.pagePrevented || (ev.defaultPrevented && !plan.selfPrevented)) {
        plan.restore();
        return;
      }
      /* Restore first so the re-plan reads the href and target as the
       * page left them, not the neutralized values. A later click of
       * the same link may still be holding its own neutralization up;
       * the override then supplies the captured values. */
      plan.restore();
      var fresh = null;
      try {
        /* The path captured with the plan: by the time the timer settles
         * an event whose propagation was stopped, composedPath() is empty. */
        fresh = planLink(ev, ev.type === 'auxclick', plan.path, neutralOverride(plan.holder));
      } catch (err) { /* ignore */ }
      if (!fresh) return; // the page changed the link into a plain one
      if (fresh.mode === 'self') {
        if (fresh.url) navigateWindow(o, fresh.url);
        return;
      }
      ev.preventDefault();
      if (fresh.mode === 'blocked') {
        /* A link an opaque-origin document may not open fails
         * visibly instead of silently: the shell names the site. */
        if (fresh.reason === 'opaque') {
          notifyShell('opaque-navigation-blocked');
        }
        return;
      }
      if (fresh.mode === 'external') {
        confirmShellAction('external-scheme', { scheme: fresh.scheme })
          .then(function (allowed) {
            if (allowed) triggerExternal(fresh.href);
          });
        return;
      }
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

    /* A click that downloads natively: a download attribute on a
     * data: / blob: link (trusted plain click only, as planLink
     * decides) or on a same-origin http(s) link. The shell is told
     * once the dispatch ends without the page cancelling the click,
     * with the filename suggestion; the resource
     * itself, and a data: / blob: URL naming it, never cross. A
     * download a server forces with Content-Disposition on a plain
     * navigation is not visible here. */
    function noteDownloadClick(ev, path) {
      if (ev.type !== 'click' || ev.button !== 0 || modifierMode(ev, false)) {
        return;
      }
      var link = findLink(path);
      if (!link) {
        var chain = closedShadowChain(ev, path);
        if (chain) link = findLink(chain);
      }
      if (!link || !hasAttr.call(link, 'download')) return;
      var rawHref = linkHref(link) || '';
      var scheme = schemeOf(rawHref);
      var downloads = false;
      var downloadUrl = null;
      if (scheme === 'data:' || scheme === 'blob:') {
        downloads = ev.isTrusted;
      } else if (scheme === 'http:' || scheme === 'https:' || !scheme) {
        var url = toAbsolute(rawHref);
        var cur = currentRealUrl();
        downloads = !!url && !!cur && originOf(url) === cur.origin;
        if (downloads) downloadUrl = url;
      }
      if (!downloads) return;
      var filename = String(getAttr.call(link, 'download') || '').slice(0, 256);
      nativeSetTimeout.call(o, function () {
        if (!ev.defaultPrevented) {
          notifyShell('download',
            { detail: filename, url: downloadUrl });
        }
      }, 0);
    }

    function onLinkCapture(ev) {
      if (ev.defaultPrevented) return;
      var plan;
      var path = ev.composedPath();
      try { noteDownloadClick(ev, path); } catch (err) { /* ignore */ }
      try {
        var link = findLink(path);
        if (!link) {
          var chain = closedShadowChain(ev, path);
          if (chain) link = findLink(chain);
        }
        var override = link ? neutralOverride(link) : null;
        plan = planLink(ev, ev.type === 'auxclick', path, override);
        if (plan) {
          plan.captured = {
            href: override ? override.href : (linkHref(plan.holder) || ''),
            target: override ? override.target : elementTarget(plan.holder, 'target')
          };
        }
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
          plan.selfPrevented = true;
          nativePreventDefault.call(ev);
        };
        /* The native registration, captured at install: an own
         * addEventListener the page put on the holder must not be able
         * to swallow the check. */
        nativeAddEventListener.call(plan.holder, ev.type, cancelCheck);
        plan.removeCancelCheck = function () {
          try { nativeRemoveEventListener.call(plan.holder, ev.type, cancelCheck); } catch (err) { /* ignore */ }
        };
      } catch (err) {
        cancelCheck = null;
      }
      if (!cancelCheck) {
        plan.selfPrevented = true;
        nativePreventDefault.call(ev);
      }
      var restoreTarget = neutralize(plan.holder, plan.attr);
      var restoreHref = neutralize(plan.holder, 'href', NEUTRAL_HREF);
      plan.restore = function (force) { restoreHref(force); restoreTarget(force); };
      pending.set(ev, plan);
      trackLinkPlan(plan);
      nativeSetTimeout.call(o, function () { settleLink(ev); }, 0);
    }

    /* The window bubble listener does not settle: the settle timer
     * does, after the dispatch, so the page's own window handlers can
     * still cancel the click. It only ends the neutralization early,
     * so those handlers read the link's real href and target instead
     * of the neutral values. Reaching the window means the event
     * passed the link, so the cancel check has already stopped the
     * native default action and restoring cannot revive it. Handlers
     * between the link and the window still see the neutral values:
     * the neutralization is what keeps the default action harmless
     * when propagation stops before the cancel check. */
    function onLinkBubble(ev) {
      var plan = pending.get(ev);
      if (plan) plan.restore();
    }

    /* ---- forms ---------------------------------------------------------- */
    /* True when the submission URL attribute stands in an unproxied
     * form, so a native submission would resolve it against the
     * shell origin. Such a submission is planned even for a self
     * target, to re-point the attribute at this tab's frame prefix
     * before it runs. */
    function submissionAttrLiteral(form, submitter) {
      if (!nativeGetAttr) return false;
      var holder = submitter && hasAttr.call(submitter, 'formaction')
        ? submitter : form;
      var attr = holder === submitter ? 'formaction' : 'action';
      if (!hasAttr.call(holder, attr)) return false;
      var underlying = nativeGetAttr(holder, attr);
      if (!underlying) return false;
      return !framePrefix || underlying.indexOf(framePrefix) === -1;
    }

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
      if (rawAction && isBlockedScheme(rawAction)) {
        return {
          form: form, submitter: submitter || null, holder: holder, attr: attr,
          mode: 'blocked', name: null, method: method,
          noopener: flags.noopener, noreferrer: flags.noreferrer,
          source: trusted ? 'link' : 'script'
        };
      }
      /* An external-scheme action reaches another app only from a
       * submission the user made; a script submission to one is
       * blocked. A trusted submission keeps its native behaviour,
       * where the browser or the receiving app shows what happens. */
      var actionScheme = rawAction ? schemeOf(rawAction) : null;
      if (actionScheme && actionScheme !== 'http:' &&
          actionScheme !== 'https:' && actionScheme !== 'javascript:' &&
          !trusted) {
        return {
          form: form, submitter: submitter || null, holder: holder, attr: attr,
          mode: 'blocked', name: null, method: method,
          noopener: flags.noopener, noreferrer: flags.noreferrer,
          source: 'script'
        };
      }
      if (t.kind === 'self' &&
          !(submissionAttrLiteral(form, submitter) && submissionUrl(form, submitter))) {
        return null;
      }
      var formMode = t.kind === 'self' ? 'self' : resolveMode(t, flags.noopener);
      return {
        form: form,
        submitter: submitter || null,
        holder: holder,
        attr: attr,
        mode: formMode,
        reason: formMode === 'blocked' ? 'opaque' : null,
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

    /* The real http(s) submission URL, or null. form.action is hooked
     * to report the real URL; a submitter's formAction is not — it
     * reports the proxied URL, which must not be proxied again. The
     * formaction attribute itself reads back unrewritten, so resolve
     * that against the real base instead. An empty formaction submits
     * to the document's own URL. */
    function submissionUrl(form, submitter) {
      if (submitter && hasAttr.call(submitter, 'formaction')) {
        var raw = getAttr.call(submitter, 'formaction');
        if (!raw) {
          var cur = currentRealUrl();
          return cur ? cur.href : toAbsolute(o.document.baseURI);
        }
        return toAbsolute(raw);
      }
      return toAbsolute(form.action);
    }

    function buildGetUrl(form, submitter) {
      var real = submissionUrl(form, submitter);
      if (!real) return null;
      var u = new URL(real);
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
        if (plan.reason === 'opaque') {
          notifyShell('opaque-navigation-blocked');
        }
        plan.restore();
        return 'handled';
      }
      /* Re-points the submission URL attribute at a frame prefix for
       * a native submission: the submitter's formaction when present,
       * since that is the URL the browser uses, otherwise the form's
       * action. The attribute is restored after the submission has
       * been taken, and only while it still holds the value set
       * here. The comparison reads the underlying attribute, since
       * getAttribute unrewrites the proxied path and never equals
       * it; restoring goes through the hooked setter, which puts
       * the original value back in its proxied form. */
      function repointSubmission(prefix, action) {
        if (!prefix || !action) return;
        var holder = plan.submitter && hasAttr.call(plan.submitter, 'formaction')
          ? plan.submitter : plan.form;
        var attr = holder === plan.submitter ? 'formaction' : 'action';
        var proxiedAction = proxiedTarget(action, prefix);
        // The hooked setAttribute would rewrite the proxied path again
        // as a path on the target origin; set it natively.
        var hadAction = hasAttr.call(holder, attr);
        var oldAction = hadAction ? getAttr.call(holder, attr) : null;
        if (nativeSetAttr) nativeSetAttr(holder, attr, proxiedAction);
        else setAttr.call(holder, attr, proxiedAction);
        nativeSetTimeout.call(o, function () {
          try {
            var current = nativeGetAttr
              ? nativeGetAttr(holder, attr)
              : getAttr.call(holder, attr);
            if (current !== proxiedAction) return;
            if (hadAction) setAttr.call(holder, attr, oldAction);
            else removeAttr.call(holder, attr);
          } catch (err) { /* ignore */ }
        }, 0);
      }
      if (plan.mode === 'self' || !shell) {
        /* A native submission in this frame. The attribute may stand
         * in an unproxied form, so re-point it at this
         * tab's prefix first; a non-http(s) action keeps its native
         * behaviour. The target stays neutralized until the timers
         * run, after the submission has been taken. */
        repointSubmission(framePrefix, submissionUrl(plan.form, plan.submitter));
        nativeSetTimeout.call(o, function () { plan.restore(true); }, 0);
        return 'native';
      }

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
      /* A temporary name on the tab's top document is not the page
       * renaming itself: the shell is told, in the same synchronous
       * step as the set and the restore, so its name poller adopts
       * both values without a registry rename. The temporary name is
       * far below the 200-character window-name cap, and the restored
       * name is the exact value that was there, capped or not. */
      function noteTempName(win) {
        if (win !== tabTop || !shell) return;
        try { callShell('noteTempWindowName', [win]); } catch (err) { /* ignore */ }
      }
      function restoreTempName() {
        if (!tempNameWindow) return;
        try {
          if (tempNameWindow.name === frameName) {
            tempNameWindow.name = tempNameOld;
            noteTempName(tempNameWindow);
          }
        } catch (err) { /* ignore */ }
      }
      if (plan.mode === 'top' || plan.mode === 'parent') {
        var destWindow = plan.mode === 'top' ? tabTop : getParent(o);
        frameName = destWindow.name;
        if (!frameName) {
          /* Give the destination frame a temporary name to submit into,
           * restored once the submission has been taken. */
          tempNameWindow = destWindow;
          tempNameOld = destWindow.name || '';
          frameName = 'yoroxy-form-' + Math.random().toString(36).slice(2, 10);
          try {
            destWindow.name = frameName;
            noteTempName(destWindow);
          } catch (err) { frameName = null; }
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
        /* Every failure to prepare the target stops the submission:
         * an explicit abort from the shell (which shows the notice),
         * no answer at all, or a target without the receiving tab's
         * frame prefix, whose POST would be owned by this tab's frame
         * instead. None of them falls back to submitting in the
         * current frame, which would navigate the opener away into a
         * browsing context the form did not name. */
        if (!prep || prep.abort || !prep.frameName || !prep.framePrefix) {
          if (ev) ev.preventDefault();
          plan.restore();
          return 'handled';
        }
        frameName = prep.frameName;
        targetPrefix = prep.framePrefix;
      }
      if (!frameName) {
        restoreTempName();
        if (ev) ev.preventDefault();
        plan.restore();
        return 'handled';
      }
      /* Re-point at the receiving tab's prefix for a new tab, so the
       * request is owned by that tab, and at this tab's prefix for a
       * frame of this tab, whose attribute may stand in an
       * unproxied form. A non-http(s) submission URL has no proxied
       * form: into a new tab the submission stops rather than leaving
       * the proxy; into a frame of this tab it keeps its native
       * behaviour. */
      var action = submissionUrl(plan.form, plan.submitter);
      if (!action && targetPrefix) {
        restoreTempName();
        if (ev) ev.preventDefault();
        plan.restore();
        return 'handled';
      }
      repointSubmission(targetPrefix || framePrefix, action);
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
        restoreTempName();
      }, 0);
      return 'native';
    }

    /* The form and submitter as the event path sees them, so a form in
     * a shadow tree is found even though ev.target is retargeted to the
     * host. A form in a recorded closed shadow tree is found through
     * the tree's focused element, as a link there is; a form in a
     * declarative closed tree cannot be found and its submission
     * proceeds natively. */
    function submitParts(ev) {
      var path = ev.composedPath();
      var form = null;
      var submitter = ev.submitter || null;
      var chain = closedShadowChain(ev, path);
      var parts = chain ? chain.concat(path) : path;
      for (var i = 0; i < parts.length; i++) {
        var n = parts[i];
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

    /* Submits the form natively without firing the submit event again
     * (the page's handlers have already run for this submission). A
     * named submitter contributes its entry through a temporary hidden
     * input, since form.submit() itself adds no submitter entry; an
     * image submitter contributes its coordinates the same way. */
    function selfSubmitNative(form, submitter) {
      var added = [];
      var overrides = [];
      try {
        /* form.submit() reads the form's own attributes, so the
         * submitter's formaction / formmethod / formtarget /
         * formenctype are applied to the form for this submission
         * and restored after it. The action is copied as the
         * underlying attribute, verbatim and natively: that is the
         * proxied path the browser would have submitted to, under
         * this tab's prefix or the receiving tab's when the plan
         * already re-pointed it. The form's own underlying action
         * is likewise captured and restored verbatim; the
         * unrewritten values getAttribute reports would submit to
         * the shell origin if set natively. */
        if (submitter) {
          [['formaction', 'action'], ['formmethod', 'method'],
           ['formtarget', 'target'], ['formenctype', 'enctype']
          ].forEach(function (pair) {
            if (!hasAttr.call(submitter, pair[0])) return;
            var had = hasAttr.call(form, pair[1]);
            var native = pair[1] === 'action' && !!nativeGetAttr && !!nativeSetAttr;
            var oldValue = had
              ? (native ? nativeGetAttr(form, pair[1]) : getAttr.call(form, pair[1]))
              : null;
            if (native && had && oldValue === null) {
              native = false;
              oldValue = getAttr.call(form, pair[1]);
            }
            overrides.push({
              attr: pair[1], had: had, value: oldValue, native: native
            });
            var value = native ? nativeGetAttr(submitter, pair[0]) : null;
            if (value !== null && value !== undefined) {
              nativeSetAttr(form, pair[1], value);
            } else {
              setAttr.call(form, pair[1], getAttr.call(submitter, pair[0]));
            }
          });
        }
        if (submitter) {
          var name = getAttr.call(submitter, 'name');
          var type = String(getAttr.call(submitter, 'type') || '').toLowerCase();
          var entries = [];
          if (submitter.localName === 'input' && type === 'image') {
            var coords = imageCoords.get(submitter) || { x: 0, y: 0 };
            entries.push([name ? name + '.x' : 'x', String(coords.x)]);
            entries.push([name ? name + '.y' : 'y', String(coords.y)]);
          } else if (name) {
            entries.push([name, getAttr.call(submitter, 'value') || '']);
          }
          entries.forEach(function (entry) {
            var input = o.document.createElement('input');
            input.type = 'hidden';
            input.name = entry[0];
            input.value = entry[1];
            form.appendChild(input);
            added.push(input);
          });
        }
        nativeFormSubmit.call(form);
      } catch (err) { /* a disconnected form submits nowhere */ }
      overrides.forEach(function (override) {
        try {
          if (override.had) {
            if (override.native) {
              nativeSetAttr(form, override.attr, override.value);
            } else {
              setAttr.call(form, override.attr, override.value);
            }
          } else {
            removeAttr.call(form, override.attr);
          }
        } catch (err) { /* ignore */ }
      });
      added.forEach(function (input) {
        try { input.remove(); } catch (err) { /* ignore */ }
      });
    }

    /* Settles a submission whose dispatch never reached the bubble
     * listener (a handler stopped propagation): the native default
     * action ran against the neutralized action and went nowhere, so
     * the submission is performed here, re-planned from the form as
     * the page's handlers left it. A submission the page cancelled is
     * not performed. */
    function settleSubmitTimer(ev, plan) {
      if (pending.get(ev) !== plan) return;
      pending.delete(ev);
      if (plan.removeCancelCheck) plan.removeCancelCheck();
      plan.restore();
      if (plan.pagePrevented || ev.defaultPrevented) return;
      var fresh = null;
      try {
        fresh = planForm(plan.form, plan.submitter, ev.isTrusted);
      } catch (err) { /* ignore */ }
      if (!fresh) {
        selfSubmitNative(plan.form, plan.submitter);
        return;
      }
      fresh.restore = neutralize(fresh.holder, fresh.attr);
      if (handleFormPlan(fresh, null) === 'native') {
        selfSubmitNative(fresh.form, fresh.submitter);
      }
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
      /* The page's own cancellation is tracked, as for links: the
       * wrapper sees preventDefault calls, and a check on the form
       * itself sees an inline handler's `return false`, which never
       * calls it. The check does not prevent the default itself; the
       * neutralized action below is what keeps the native submission
       * harmless until the bubble listener or the settle timer runs. */
      var nativePreventDefault = ev.preventDefault;
      try {
        ev.preventDefault = function () {
          plan.pagePrevented = true;
          return nativePreventDefault.call(ev);
        };
      } catch (err) { /* a frozen event: cancellation cannot be tracked */ }
      try {
        var cancelCheck = function (ev2) {
          if (ev2 === ev && ev.defaultPrevented) plan.pagePrevented = true;
        };
        nativeAddEventListener.call(parts.form, 'submit', cancelCheck);
        plan.removeCancelCheck = function () {
          try { nativeRemoveEventListener.call(parts.form, 'submit', cancelCheck); } catch (err) { /* ignore */ }
        };
      } catch (err) { /* ignore */ }
      /* Target and submission URL are both neutralized for the rest of
       * the dispatch: if propagation stops before the bubble listener,
       * the native default action submits to javascript:void(0) in
       * this frame instead of navigating it, and the settle timer
       * performs the real submission. Handlers reading the action or
       * formaction during the dispatch see the neutral value. */
      var restoreTarget = neutralize(plan.holder, plan.attr);
      var restoreAction = neutralize(plan.form, 'action', NEUTRAL_HREF);
      var restoreFormAction = plan.submitter && hasAttr.call(plan.submitter, 'formaction')
        ? neutralize(plan.submitter, 'formaction', NEUTRAL_HREF)
        : null;
      plan.restore = function (force) {
        if (restoreFormAction) restoreFormAction(force);
        restoreAction(force);
        restoreTarget(force);
      };
      pending.set(ev, plan);
      nativeSetTimeout.call(o, function () { settleSubmitTimer(ev, plan); }, 0);
    }

    function onSubmitBubble(ev) {
      var plan = pending.get(ev);
      if (!plan) return;
      pending.delete(ev);
      if (plan.removeCancelCheck) plan.removeCancelCheck();
      if (ev.defaultPrevented) {
        plan.restore();
        return;
      }
      /* Re-plan from the form as the page's handlers left it, with the
       * neutralized attributes restored first so it reads the real
       * ones. */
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
        var decoded = decodeProxied(href);
        if (decoded) return decoded.href;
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
        return !!cur && originOf(url) === cur.origin;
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
        if (isAboutBlank(value)) {
          try { nativeAssign(w, 'about:blank'); } catch (err) { /* ignore */ }
          return;
        }
        var abs = toAbsolute(value);
        if (!abs) return;
        try {
          var cur = new URL(realUrlOf(w));
          var next = new URL(abs);
          if (next.hash && sameDocument(cur, next)) {
            if (bootSetHash) bootSetHash(w, next.hash);
            return;
          }
        } catch (err) { /* ignore */ }
        navigateWindow(w, abs);
      }
      function replace(value) {
        if (isAboutBlank(value)) {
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
          /* The same 200-character cap the shell registry applies to
           * a tab's window name, so a name set through a facade is
           * never retained at a length the registry would truncate. */
          set: function (value) { try { w.name = String(value).slice(0, 200); } catch (err) { /* ignore */ } }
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
              : originOf(target);
          } catch (err) { /* ignore */ }
          var actual = real === 'about:blank' ? null : originOf(real);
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
        if (isAboutBlank(value)) {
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
        if (isAboutBlank(value)) {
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
          set: function (value) { callHost(function () { handle.name = String(value).slice(0, 200); }, null, []); } });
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
      var urlText = url === undefined || url === null ? '' : String(url);
      var isBlank = urlText === '' || isAboutBlank(urlText);
      var abs = isBlank ? 'about:blank' : toAbsolute(urlText);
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
    // after load or change its attributes. Watching is scoped to where a
    // refresh meta is placed: the head subtree (child list and the two
    // attributes), direct children of the body, and attribute changes
    // anywhere in the body. A full-document scan at DOMContentLoaded
    // covers a meta the parser placed deeper in the body; a meta script
    // inserts deeper than a direct body child after that is outside the
    // watched scope. The first valid refresh wins, as in a browser.
    (function metaRefresh() {
      if (!isTabTop()) return;
      var done = false;
      var observers = [];
      var ATTRS = ['http-equiv', 'content',
        'scramjet-attr-http-equiv', 'scramjet-attr-content'];

      function attr(el, name) {
        if (nativeGetAttr) {
          return nativeGetAttr(el, name) || nativeGetAttr(el, 'scramjet-attr-' + name);
        }
        return el.getAttribute(name);
      }

      function disconnect() {
        observers.forEach(function (observer) { observer.disconnect(); });
      }

      /* True when this meta is the refresh that was taken over. A meta
       * that is not connected to the document schedules nothing: one
       * inserted and removed before the observer ran was withdrawn. */
      function take(meta) {
        if (!meta.isConnected) return false;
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
            /* The proxied form is the encoded URL, then any parameters
             * Scramjet appended as a query, then the fragment through
             * the codec after '#'. The fragment is decoded and rejoined
             * as the target's fragment; a '?' inside it is fragment
             * text, not the start of the query, so the split is at the
             * first '#' first and at the '?' before it. */
            var hashAt = proxied.indexOf('#');
            var beforeHash = hashAt === -1 ? proxied : proxied.slice(0, hashAt);
            var frag = hashAt === -1 ? null : proxied.slice(hashAt + 1);
            try {
              target = toAbsolute(codecDecode(beforeHash.split('?')[0]) +
                (frag === null ? '' : '#' + decodeFragment(frag)));
            } catch (err) { /* ignore */ }
          }
          if (!target) target = toAbsolute(rawUrl);
        } else {
          var cur = currentRealUrl();
          target = cur ? cur.href : toAbsolute(o.document.baseURI);
        }
        /* The element is removed so no native or Scramjet refresh
         * also fires: a refresh meta left in the document keeps its
         * native timer even with its content emptied or the element
         * later removed. The isConnected check above is what makes a
         * meta withdrawn before the observer ran schedule nothing. */
        try { meta.remove(); } catch (err) { /* ignore */ }
        done = true;
        disconnect();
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

      function onRecords(records) {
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
        /* The head or body may have appeared since observing began. */
        if (!done) observe();
      }

      function observe() {
        if (done || !observers.length) return;
        disconnect();
        var doc = o.document;
        try {
          if (doc.head) {
            observers[0].observe(doc.head, {
              childList: true, subtree: true,
              attributes: true, attributeFilter: ATTRS
            });
          }
          if (doc.body) {
            observers[0].observe(doc.body, { childList: true });
            observers[1].observe(doc.body, {
              attributes: true, subtree: true, attributeFilter: ATTRS
            });
          }
          if ((!doc.head || !doc.body) && doc.documentElement) {
            observers[0].observe(doc.documentElement, { childList: true });
          }
        } catch (err) { /* ignore */ }
      }

      scanDocument();
      if (done) return;
      try {
        observers = [new o.MutationObserver(onRecords),
          new o.MutationObserver(onRecords)];
        observe();
      } catch (err) { /* ignore */ }
      if (o.document.readyState === 'loading') {
        o.document.addEventListener('DOMContentLoaded', function () {
          if (done) return;
          scanDocument();
          if (!done) observe();
        });
      }
    })();

    /* ---- powerful-feature permission requests --------------------------- */
    /*
     * Every request below asks the shell through the bridge: the
     * shell owns the prompt, the joining of identical requests and
     * any stored always-allow decision, and this patch caches no
     * prompt answer outside the session classes below, so revoking
     * a stored grant takes effect on the next call. Two classes of
     * request are allowed for the document
     * session instead, as confirmPermission spells out: a low-risk
     * request that reads no data and whose native API shows no
     * browser prompt of its own (screen wake lock, persistent
     * storage itself, encrypted media without a required persistent
     * identifier, speaker selection through the browser's picker)
     * is allowed without a prompt, and a request whose answer
     * cannot change inside one document (the device list, MIDI
     * without sysex, gamepads) is asked once and the allowance held
     * for the document. The native API is called only after the
     * request is allowed; the browser's own prompt for the proxy
     * origin may still follow. A denial is shaped as the API's own
     * denial (NotAllowedError, a geolocation error with code 1, a
     * 'denied' permission state, a device picker's NotFoundError, ...).
     * With no shell, or in an opaque-origin document, every request is
     * denied here and the native API is never called. A request from a
     * srcdoc, about:blank or blob: child document is likewise always
     * denied: the bridge derives the requesting site origin from the
     * document's proxied location, and such a document has none, so no
     * site can be named in a prompt for it.
     *
     * Arguments are snapshotted before the shell is asked and the
     * snapshot is what the native API receives, in the form the
     * native WebIDL conversion would read: dictionary objects are
     * plain-copied whatever their prototype (a class instance is a
     * dictionary to the native call, so it is one here too), arrays
     * are deep-copied with each getter evaluated once, buffers are
     * copied, string and enum positions are replaced by the one
     * String() conversion of their value, sequence positions by an
     * array of converted strings, and only host objects whose
     * identity the native call needs (an AbortSignal, a Blob, a
     * credential instance, a callback, ...) pass by reference.
     * Mutating the original arguments, or a getter or toString
     * answering differently on a later read, therefore cannot widen
     * the request beyond what was confirmed; after an allow the
     * request is also re-derived from the snapshot and its features
     * and detail must match the confirmed ones exactly.
     *
     * Some requests carry a detail object beside the feature list
     * (MIDI sysex, XR session features, the origin a storage-access
     * request names, ...), so the shell can show and store the
     * decision at that granularity. The feature list alone decides
     * what is asked when no detail is understood.
     *
     * Not prompted on: pointer lock, picture-in-picture, print and
     * the file / contact pickers. Their browser UI is the
     * confirmation and they need the page's transient activation,
     * which an asynchronous shell prompt would spend. Share is the
     * same: the browser's share sheet is the confirmation, so the
     * wrapper below only fixes the shared URL to the real site's
     * and lets the native call run inside the activation. A
     * clipboard write and entering fullscreen likewise run
     * natively and are reported to the shell, which names the real
     * site for the user. permissions.query reflects the shell's
     * stored decision (below) and asks for nothing itself. Battery
     * and sensor readings are left to the browser and the tab
     * frame's allow delegation, as are the features with no request
     * API here (accelerometer, gyroscope, magnetometer), which
     * that delegation denies.
     *
     * Worker scopes are outside this confirmation: a dedicated or
     * shared worker has no Notification constructor and none of the
     * device or credential request APIs, and a service worker's
     * showNotification runs in the service worker's own scope, which
     * this patch does not reach. Push subscription, and
     * ServiceWorkerRegistration.showNotification and
     * getNotifications from the page, are gated below; a
     * notification a service worker shows on its own, for example
     * from a push event, is governed by the browser permission for
     * the proxy origin, which names no site. Worker construction
     * itself is left unchanged, since rewriting the worker script
     * URL to inject a prelude would change the worker's base URL
     * and break relative importScripts.
     */

    /* Host objects whose identity a native call needs: an options
     * member naming one of these (a signal, a credential to store, a
     * promise of payment details, a stream in notification data, ...)
     * must reach the native call as itself, so the snapshot passes it
     * by reference. Everything else that is not an array, a buffer, a
     * Date, a RegExp, a Map or a Set is plain-copied below, whatever
     * its prototype: the native dictionary conversion reads members
     * off a class instance exactly as off a plain object, and a copy
     * is the only form whose members cannot answer differently when
     * the native call reads them. A dictionary position whose
     * members decide the request is plain-copied even when the value
     * is one of these (plainDictionary below), so subclassing or
     * re-prototyping a host class cannot put a live getter where the
     * request is derived from. */
    var HOST_TYPES = [
      'AbortSignal', 'Blob', 'Promise', 'Credential',
      'PasswordCredential', 'FederatedCredential', 'PublicKeyCredential',
      'OTPCredential', 'DigitalCredential', 'MediaStream',
      'MediaStreamTrack', 'Node', 'MessagePort', 'ImageBitmap',
      'OffscreenCanvas', 'VideoFrame', 'AudioData', 'CryptoKey',
      'ReadableStream', 'WritableStream', 'TransformStream',
      'FileSystemHandle', 'URL', 'Error', 'Event', 'Window', 'Location'
    ];
    /* Captured as the patch installs, before page scripts run: a
     * constructor the page later replaces (or gives a
     * Symbol.hasInstance that answers true for everything) must not
     * decide what passes by reference. */
    var HOST_CTORS = HOST_TYPES.map(function (name) { return o[name]; })
      .filter(function (ctor) { return typeof ctor === 'function'; });
    function isHostObject(value) {
      for (var i = 0; i < HOST_CTORS.length; i++) {
        try {
          if (value instanceof HOST_CTORS[i]) return true;
        } catch (err) { /* a revoked proxy: not a host object */ }
      }
      return false;
    }

    /* Deep snapshot of an argument list, as described above. Throws a
     * TypeError for a structure too deep or too large to snapshot,
     * which the wrappers shape as the API's own rejection.
     * `forcePlain` plain-copies this one value even when it is a host
     * object; nested values keep the usual rule. */
    function snapshotValue(value, memo, depth, budget, forcePlain) {
      if (value === null || typeof value !== 'object') return value;
      if (memo.has(value)) return memo.get(value);
      if (depth > 64 || --budget.count < 0) {
        throw new o.TypeError('The argument is too large to confirm.');
      }
      var copy;
      if (o.ArrayBuffer && value instanceof o.ArrayBuffer) {
        copy = value.slice(0);
        memo.set(value, copy);
        return copy;
      }
      if (typeof o.ArrayBuffer !== 'undefined' && o.ArrayBuffer.isView &&
          o.ArrayBuffer.isView(value)) {
        if (o.DataView && value instanceof o.DataView) {
          copy = new o.DataView(value.buffer.slice(
            value.byteOffset, value.byteOffset + value.byteLength));
        } else {
          copy = value.slice();
        }
        memo.set(value, copy);
        return copy;
      }
      if (o.Date && value instanceof o.Date) {
        copy = new o.Date(value.getTime());
        memo.set(value, copy);
        return copy;
      }
      if (o.RegExp && value instanceof o.RegExp) {
        copy = new o.RegExp(value.source, value.flags);
        memo.set(value, copy);
        return copy;
      }
      if (o.Map && value instanceof o.Map) {
        copy = new o.Map();
        memo.set(value, copy);
        value.forEach(function (v, k) {
          copy.set(snapshotValue(k, memo, depth + 1, budget),
            snapshotValue(v, memo, depth + 1, budget));
        });
        return copy;
      }
      if (o.Set && value instanceof o.Set) {
        copy = new o.Set();
        memo.set(value, copy);
        value.forEach(function (v) {
          copy.add(snapshotValue(v, memo, depth + 1, budget));
        });
        return copy;
      }
      if (!forcePlain && !Array.isArray(value) && isHostObject(value)) {
        return value;
      }
      /* An iterable or thenable the native conversion consumes as
       * one (a sequence given as a generator, payment details given
       * as a promise-like) keeps its identity for the same reason; a
       * dictionary position that decides a request is forced plain
       * by plainDictionary, iterator or not. */
      if (!forcePlain && !Array.isArray(value) &&
          ((typeof o.Symbol === 'function' && o.Symbol.iterator &&
            typeof value[o.Symbol.iterator] === 'function') ||
           typeof value.then === 'function')) {
        return value;
      }
      copy = Array.isArray(value) ? [] : {};
      memo.set(value, copy);
      if (Array.isArray(value)) copy.length = value.length;
      /* Own keys plus inherited enumerable keys: a dictionary member
       * may live on the prototype, and reading it here evaluates its
       * getter exactly once. */
      var keys = Object.keys(value);
      for (var inherited in value) {
        if (keys.indexOf(inherited) === -1) keys.push(inherited);
      }
      if (typeof Object.getOwnPropertySymbols === 'function') {
        Object.getOwnPropertySymbols(value).forEach(function (sym) {
          var desc = Object.getOwnPropertyDescriptor(value, sym);
          if (desc && desc.enumerable) keys.push(sym);
        });
      }
      keys.forEach(function (key) {
        if (Array.isArray(value) && key === 'length') return;
        Object.defineProperty(copy, key, {
          value: snapshotValue(value[key], memo, depth + 1, budget),
          writable: true, enumerable: true, configurable: true
        });
      });
      return copy;
    }
    function snapshotArgs(args) {
      var memo = new WeakMap();
      var budget = { count: 50000 };
      return args.map(function (arg) {
        return snapshotValue(arg, memo, 0, budget);
      });
    }
    function snapshotArg(arg) {
      return snapshotArgs([arg])[0];
    }

    /*
     * A dictionary argument whose members decide the request, in the
     * plain form the native conversion reads: plain-copied even when
     * the value is a host object or an iterable, with each named
     * member read into the copy whether or not it is enumerable (a
     * class getter is not, and the native conversion reads it all
     * the same). The copy is what the request is derived from and
     * what the native call receives, so no member can answer one way
     * for the derivation and another for the native call. A member
     * whose read throws is absent from the copy, for both.
     */
    function plainDictionary(value, members) {
      if (!value || typeof value !== 'object') return value;
      var copy = snapshotValue(value, new WeakMap(), 0,
        { count: 50000 }, true);
      (members || []).forEach(function (member) {
        try {
          if (member in value) copy[member] = snapshotArg(value[member]);
          else delete copy[member];
        } catch (err) {
          try { delete copy[member]; } catch (ignore) { /* keep the copy */ }
        }
      });
      return copy;
    }

    /* A string or enum position, fixed as the one String() conversion
     * the native conversion would perform: an object whose toString
     * answers differently on a later call is converted here, once,
     * and the converted value is both derived from and passed on.
     * undefined stays undefined, so an omitted argument keeps the
     * native default (or the native missing-argument error). */
    function stringPosition(value) {
      return value === undefined ? undefined : String(value);
    }

    /* A sequence-of-strings position, fixed as an array of converted
     * strings: a Set, a generator or any other iterable is consumed
     * here, once, and each element is converted once, so the list
     * the request names is the list the native call receives. A
     * value that is no sequence at all (null, a number) is left for
     * the native conversion to refuse. */
    function sequencePosition(value) {
      if (value === undefined || value === null ||
          (typeof value !== 'object' && typeof value !== 'function' &&
           typeof value !== 'string')) {
        return value;
      }
      var size = typeof value.length === 'number' ? value.length
        : (typeof value.size === 'number' ? value.size : null);
      if (size !== null && size > 10000) {
        throw new o.TypeError('The argument is too large to confirm.');
      }
      return Array.from(value, function (item) { return String(item); });
    }

    /* The detail object sent with a request: only strings, booleans
     * and short string lists, so the bridge can validate and display
     * it without trusting the page. The keys, their exact shapes and
     * their caps are the shell's one definition (common/config.js
     * Y.permissionDetail and its MAX_PERMISSION_DETAIL_LIST /
     * MAX_PERMISSION_DETAIL_ITEM / MAX_PERMISSION_ORIGIN caps,
     * validated in container/bridge-proxy.js); this function runs in
     * the page realm and cannot read it, so the caps are restated
     * here at the same values. A detail past a cap, or of a shape
     * the definition does not allow, is invalid (undefined), never
     * truncated into a narrower request than the one being made:
     * the caller denies it instead of asking about part of it. */
    var DETAIL_MAX_STRING = 512; // config MAX_PERMISSION_ORIGIN
    var DETAIL_MAX_LIST = 32; // config MAX_PERMISSION_DETAIL_LIST
    var DETAIL_MAX_ITEM = 100; // config MAX_PERMISSION_DETAIL_ITEM
    function detailItemOk(text) {
      if (!text || text.length > DETAIL_MAX_ITEM) return false;
      for (var i = 0; i < text.length; i++) {
        var code = text.charCodeAt(i);
        if (code < 0x20 || (code >= 0x7f && code <= 0x9f) ||
            (code >= 0x200b && code <= 0x200f) ||
            (code >= 0x202a && code <= 0x202e) ||
            code === 0x2060 || (code >= 0x2066 && code <= 0x2069) ||
            code === 0xfeff) return false;
        if (code >= 0xd800 && code <= 0xdbff) {
          var next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
          if (next < 0xdc00 || next > 0xdfff) return false;
          i++;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
          return false;
        }
      }
      return true;
    }
    function cleanDetail(detail) {
      if (detail === null || detail === undefined) return null;
      if (typeof detail !== 'object' || Array.isArray(detail)) return undefined;
      var keys = Object.keys(detail);
      if (!keys.length) return null;
      if (keys.length > 8) return undefined;
      var out = {};
      for (var i = 0; i < keys.length; i++) {
        var value = detail[keys[i]];
        if (typeof value === 'boolean') {
          out[keys[i]] = value;
        } else if (typeof value === 'string') {
          if (value.length > DETAIL_MAX_STRING) return undefined;
          out[keys[i]] = value;
        } else if (Array.isArray(value)) {
          if (value.length > DETAIL_MAX_LIST) return undefined;
          for (var j = 0; j < value.length; j++) {
            if (typeof value[j] !== 'string' || !detailItemOk(value[j])) {
              return undefined;
            }
          }
          out[keys[i]] = value.slice();
        } else {
          return undefined;
        }
      }
      return out;
    }

    /* Two requests name the same thing: the same feature set and a
     * detail that cleans to the same object. */
    function sameRequest(a, b) {
      if (!a || !b) return false;
      if ((a.policy || null) !== (b.policy || null)) return false;
      var features = function (list) { return list.slice().sort().join(','); };
      if (features(a.features) !== features(b.features)) return false;
      var detailA = cleanDetail(a.detail);
      var detailB = cleanDetail(b.detail);
      if (detailA === undefined || detailB === undefined) return false;
      var canonical = function (detail) {
        if (!detail) return '';
        return Object.keys(detail).sort().map(function (key) {
          return key + '=' + JSON.stringify(detail[key]);
        }).join('\n');
      };
      return canonical(detailA) === canonical(detailB);
    }

    /*
     * How a request is confirmed, by feature and detail:
     *
     *   'auto'    allowed for the document session without a prompt.
     *             The request reads no data off the device and its
     *             native API shows no browser prompt, so a shell
     *             prompt would be the only confirmation and would
     *             guard nothing the user can lose: a screen wake
     *             lock (battery, released with the document),
     *             persistent storage itself (an eviction exemption,
     *             no data read; a file system handle's access
     *             carries a detail and is not this), encrypted
     *             media (a key system, unless a configuration
     *             requires a persistent identifier, which the
     *             request derivation marks 'prompt'), and speaker
     *             selection (the browser's picker, or routing to an
     *             output the page already enumerated).
     *   'session' asked once; an allowance is held for the document.
     *             The answer exposes the same facts on every call
     *             inside one document, so asking again guards
     *             nothing: the media device list (kinds and, once a
     *             media grant exists for the proxy origin, labels),
     *             MIDI without sysex (device input), and gamepads
     *             (input state and identity).
     *   'prompt'  asked on every call. Everything that reads a
     *             sensor, a location, the clipboard, a credential
     *             or a device, spends money, identifies the user to
     *             another party, or persists beyond the document.
     *
     * A caller that derives more than the feature and detail name
     * (encrypted media above) passes its policy explicitly; it can
     * only narrow an 'auto' to a prompt, never widen a prompt.
     */
    function permissionPolicy(features, detail, policy) {
      if (features.length !== 1) return 'prompt';
      var feature = features[0];
      var derived = 'prompt';
      if (feature === 'screen-wake-lock' ||
          feature === 'speaker-selection' ||
          feature === 'encrypted-media' ||
          (feature === 'persistent-storage' && !detail)) {
        derived = 'auto';
      } else if (feature === 'device-enumeration' ||
          feature === 'gamepad' ||
          (feature === 'midi' && detail && detail.sysex === false)) {
        derived = 'session';
      }
      if (policy === 'prompt') return 'prompt';
      return derived;
    }
    /* Allowances held for this document, by feature set and detail.
     * A denial is never held: the shell's block cooldown, not this
     * patch, decides how soon a refused request may ask again. */
    var sessionGrants = Object.create(null);
    function sessionGrantKey(features, cleaned) {
      return features.slice().sort().join(',') + '\n' +
        (cleaned ? JSON.stringify(cleaned) : '');
    }

    /*
     * Asks the shell about a feature request and resolves with the
     * per-feature result { allowed: [...], denied: [...] } naming
     * every feature asked for: a request for several features can
     * be partly allowed, and a caller that can proceed with part
     * of it (getUserMedia with one of camera / microphone) does.
     * The bridge answers in the same shape; a plain boolean from
     * it is read as all or nothing.
     */
    function confirmPermission(features, detail, policy) {
      var result = function (allowed) {
        var granted = features.filter(function (feature) {
          return allowed.indexOf(feature) !== -1;
        });
        return {
          allowed: granted,
          denied: features.filter(function (feature) {
            return granted.indexOf(feature) === -1;
          })
        };
      };
      return new o.Promise(function (resolve) {
        if (!shell || isOpaque()) {
          resolve(result([]));
          return;
        }
        try {
          var cleaned = cleanDetail(detail);
          /* An invalid detail is denied here, not asked about in a
           * truncated form (see cleanDetail). */
          if (cleaned === undefined) {
            resolve(result([]));
            return;
          }
          var how = permissionPolicy(features, cleaned, policy);
          if (how === 'auto') {
            resolve(result(features));
            return;
          }
          var key = sessionGrantKey(features, cleaned);
          if (how === 'session' && sessionGrants[key]) {
            resolve(result(features));
            return;
          }
          var req = { opener: o, features: features.slice() };
          if (cleaned) req.detail = cleaned;
          callShell('requestPermission', [
            req,
            function (answer) {
              var allowed = answer === true ? features
                : (answer && Array.isArray(answer.allowed)
                  ? answer.allowed : []);
              var outcome = result(allowed);
              if (!outcome.denied.length && how === 'session') {
                sessionGrants[key] = true;
              }
              resolve(outcome);
            }
          ]);
        } catch (err) {
          resolve(result([]));
        }
      });
    }

    /* confirmPermission for a caller that needs every feature:
     * true only when none was denied. */
    function confirmAll(features, detail, policy) {
      return confirmPermission(features, detail, policy)
        .then(function (outcome) { return !outcome.denied.length; });
    }

    function deniedError(name, message) {
      try {
        return new o.DOMException(message, name);
      } catch (err) {
        var e = new o.Error(message);
        e.name = name;
        return e;
      }
    }
    function notAllowed(feature) {
      return deniedError('NotAllowedError',
        'The request to use ' + feature + ' was denied.');
    }

    /* A feature request as featuresFor returns it: a feature list, an
     * object { features, detail, policy, partial }, or null for no
     * confirmation. policy, when present, is confirmPermission's.
     * partial(args, allowedFeatures), when present, narrows the
     * snapshotted arguments to the allowed part of a partly
     * allowed request (or returns null when no part can proceed);
     * without it a partly allowed request is denied whole. */
    function normalizeRequest(result) {
      if (!result) return null;
      if (Array.isArray(result)) return { features: result, detail: null };
      return result;
    }
    /* Runs the native call only when the shell allows the request.
     * onDeny either throws the API's denial error or returns its
     * denial value ('denied', false, an empty device list, null).
     * verify, when given, re-derives the request from the snapshot
     * after an allow and must still match the confirmed request. */
    function gated(thisArg, nativeFn, args, features, onDeny, detail, verify) {
      var snapshot;
      try {
        snapshot = snapshotArgs(args);
      } catch (err) {
        return o.Promise.reject(err);
      }
      return confirmAll(features, detail).then(function (allowed) {
        if (!allowed) return onDeny(snapshot);
        if (verify && !verify(snapshot)) return onDeny(snapshot);
        return nativeFn.apply(thisArg, snapshot);
      });
    }

    function isInstance(value, ctor) {
      try { return !!ctor && value instanceof ctor; } catch (err) { return false; }
    }

    /* Installs one gated API; a failure installing it (a throwing
     * getter on the prototype chain, a missing interface) must not
     * take the APIs after it down with it. */
    function install(fn) {
      try { fn(); } catch (err) { /* this API stays ungated */ }
    }

    /* Replaces obj[key] with wrapper, keeping the native name and
     * length so page scripts inspecting the method see the usual
     * shape. Assignment is tried first, then defineProperty, for a
     * property that is configurable but not writable. When the
     * wrapper cannot be installed, denyStub is installed the same
     * way, so the native API does not stay reachable ungated through
     * obj[key]; only a property that is neither writable nor
     * configurable defeats both. Returns the native function, or
     * null when there is none or nothing could be installed. */
    function installWrapper(obj, key, wrapper, denyStub) {
      if (!obj) return null;
      var nativeFn;
      try {
        nativeFn = obj[key];
      } catch (err) {
        return null;
      }
      if (typeof nativeFn !== 'function') return null;
      [wrapper, denyStub].forEach(function (fn) {
        if (typeof fn !== 'function') return;
        try {
          Object.defineProperty(fn, 'name', { value: nativeFn.name, configurable: true });
          Object.defineProperty(fn, 'length', { value: nativeFn.length, configurable: true });
        } catch (err) { /* the shape is cosmetic */ }
      });
      function attempt(fn) {
        if (typeof fn !== 'function') return false;
        try {
          obj[key] = fn;
          if (obj[key] === fn) return true;
        } catch (err) { /* fall through to defineProperty */ }
        try {
          Object.defineProperty(obj, key, {
            value: fn, writable: true, configurable: true
          });
          return obj[key] === fn;
        } catch (err) {
          return false;
        }
      }
      if (attempt(wrapper)) return nativeFn;
      if (attempt(denyStub)) return nativeFn;
      return null;
    }

    /*
     * Wraps a promise-returning method. featuresFor(args) gives the
     * feature request to ask about, null for a call that needs no
     * confirmation (an inline XR session), or throws the TypeError
     * the native call would reject with. It receives the snapshot,
     * and the snapshot is what the native call receives. onDeny(args)
     * shapes the denial; the default is NotAllowedError.
     * normalizeArgs, when given, fixes the arguments' dictionary,
     * string and sequence positions in the form the native
     * conversion reads (plainDictionary / stringPosition /
     * sequencePosition) before they are snapshotted and the request
     * is derived from the snapshot.
     */
    function wrapPromiseMethod(obj, key, ctor, featuresFor, onDeny, normalizeArgs) {
      install(function () {
        if (!obj || typeof obj[key] !== 'function') return;
        var nativeFn = obj[key];
        function denyFor(request, args) {
          var deny = onDeny || function () {
            throw notAllowed(request.features.join(' and '));
          };
          return deny(args);
        }
        function run(that, args, stubOnly) {
          if (ctor && !isInstance(that, ctor)) {
            return o.Promise.reject(new o.TypeError('Illegal invocation'));
          }
          var snapshot;
          var request;
          try {
            if (normalizeArgs) normalizeArgs(args);
            snapshot = snapshotArgs(args);
            request = normalizeRequest(featuresFor(snapshot));
          } catch (err) {
            return o.Promise.reject(err);
          }
          if (!request) {
            if (stubOnly) {
              return o.Promise.reject(notAllowed('this feature'));
            }
            try {
              return o.Promise.resolve(nativeFn.apply(that, snapshot));
            } catch (err) {
              return o.Promise.reject(err);
            }
          }
          if (stubOnly) {
            return o.Promise.resolve().then(function () {
              return denyFor(request, snapshot);
            });
          }
          return confirmPermission(request.features, request.detail,
            request.policy)
            .then(function (outcome) {
              if (!outcome.allowed.length) {
                return denyFor(request, snapshot);
              }
              var confirmed = request;
              if (outcome.denied.length) {
                /* Partly allowed: only a request that can narrow
                 * its arguments to the allowed part proceeds, and
                 * only with that part. */
                if (typeof request.partial !== 'function') {
                  return denyFor(request, snapshot);
                }
                var narrowed = request.partial(snapshot, outcome.allowed);
                if (!narrowed) return denyFor(request, snapshot);
                snapshot = narrowed;
                confirmed = {
                  features: outcome.allowed,
                  detail: request.detail,
                  policy: request.policy
                };
              }
              /* Re-derive from the snapshot: the request that
               * reaches the native API must be the confirmed one,
               * features and detail alike. */
              var again;
              try {
                again = normalizeRequest(featuresFor(snapshot));
              } catch (err) {
                return denyFor(request, snapshot);
              }
              if (!sameRequest(again, confirmed)) {
                return denyFor(request, snapshot);
              }
              return nativeFn.apply(that, snapshot);
            });
        }
        installWrapper(obj, key,
          function () { return run(this, Array.prototype.slice.call(arguments), false); },
          function () { return run(this, Array.prototype.slice.call(arguments), true); });
      });
    }

    function fixedFeatures(features) {
      return function () { return features; };
    }
    /* A normalizeArgs fixing the first argument as a plain
     * dictionary with the named members (see plainDictionary). */
    function dictionaryArg(members) {
      return function (args) {
        args[0] = plainDictionary(args[0], members);
      };
    }
    function devicePickerDenied() {
      throw deniedError('NotFoundError', 'No device was selected.');
    }
    function emptyDeviceList() { return []; }

    /* getUserMedia asks for camera and/or microphone as its
     * constraints name them, in one prompt. */
    function mediaFeatures(args) {
      var constraints = args[0];
      if (!constraints || typeof constraints !== 'object') {
        throw new o.TypeError('getUserMedia requires a constraints object.');
      }
      var features = [];
      if (constraints.video) features.push('camera');
      if (constraints.audio) features.push('microphone');
      if (!features.length) {
        throw new o.TypeError('getUserMedia requires at least one of audio and video.');
      }
      return features;
    }

    /* The constraints narrowed to the allowed part of a partly
     * allowed getUserMedia request: the refused kind is removed,
     * so the native call captures only what was allowed. Null
     * when neither kind was allowed. */
    function partialMediaArgs(args, allowed) {
      var constraints = args[0];
      if (!constraints || typeof constraints !== 'object') return null;
      var narrowed = {};
      if (constraints.video && allowed.indexOf('camera') !== -1) {
        narrowed.video = constraints.video;
      }
      if (constraints.audio && allowed.indexOf('microphone') !== -1) {
        narrowed.audio = constraints.audio;
      }
      if (!narrowed.video && !narrowed.audio) return null;
      return [narrowed];
    }

    install(function () {
      wrapPromiseMethod(o.MediaDevices && o.MediaDevices.prototype,
        'getUserMedia', o.MediaDevices, function (args) {
          return { features: mediaFeatures(args), partial: partialMediaArgs };
        }, null, dictionaryArg(['video', 'audio']));
    });
    install(function () {
      wrapPromiseMethod(o.MediaDevices && o.MediaDevices.prototype,
        'getDisplayMedia', o.MediaDevices, fixedFeatures(['display-capture']));
    });
    install(function () {
      wrapPromiseMethod(o.MediaDevices && o.MediaDevices.prototype,
        'getViewportMedia', o.MediaDevices, fixedFeatures(['display-capture']));
    });
    install(function () {
      wrapPromiseMethod(o.MediaDevices && o.MediaDevices.prototype,
        'selectAudioOutput', o.MediaDevices, fixedFeatures(['speaker-selection']));
    });
    /* Choosing an output device directly is the same speaker-selection
     * request as the picker above, on both elements that offer it. */
    install(function () {
      wrapPromiseMethod(o.HTMLMediaElement && o.HTMLMediaElement.prototype,
        'setSinkId', o.HTMLMediaElement, fixedFeatures(['speaker-selection']));
    });
    install(function () {
      wrapPromiseMethod(o.AudioContext && o.AudioContext.prototype,
        'setSinkId', o.AudioContext, fixedFeatures(['speaker-selection']));
    });
    /* The device list is its own feature, not camera or microphone:
     * an always-allow for the list must not cover capturing from a
     * device. Labels appear once a media permission exists for the
     * proxy origin, which another site's grant can have created, so
     * the list is confirmed before it is handed over; a denial is
     * an empty list. The allowance is held for the document
     * (confirmPermission's session class), so a page rebuilding its
     * device picker is asked once. */
    install(function () {
      wrapPromiseMethod(o.MediaDevices && o.MediaDevices.prototype,
        'enumerateDevices', o.MediaDevices,
        fixedFeatures(['device-enumeration']), emptyDeviceList);
    });
    /* Gamepads: getGamepads is synchronous, so it cannot wait for
     * the shell. While no gamepad is connected it answers natively
     * and asks for nothing; once one is present, the first call
     * starts the confirmation and answers with empty slots until
     * the shell allows it, and the allowance is then held for the
     * document. The connected / disconnected events are held back
     * the same way, so a page is not told a gamepad exists before
     * it may read it; a page that polls sees the gamepad once
     * allowed. Reading the native list to decide whether to ask
     * exposes nothing to the page: only empty slots cross until
     * the allowance. */
    install(function () {
      var proto = o.Navigator && o.Navigator.prototype;
      if (!proto || typeof proto.getGamepads !== 'function') return;
      var nativeGetGamepads = proto.getGamepads;
      var gamepadAllowed = false;
      var gamepadAsking = false;
      var gamepadDeniedUntil = 0;
      function emptySlots(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) out.push(null);
        return out;
      }
      installWrapper(proto, 'getGamepads', function () {
        if (!isInstance(this, o.Navigator)) {
          throw new o.TypeError('Illegal invocation');
        }
        var list = nativeGetGamepads.call(this);
        if (gamepadAllowed) return list;
        var present = false;
        for (var i = 0; i < list.length; i++) {
          if (list[i]) { present = true; break; }
        }
        if (!present) return list;
        /* A page polls this in its animation loop: a denial is
         * held here for a while instead of re-asking on every
         * poll, on top of the shell's own block cooldown. */
        if (!gamepadAsking && Date.now() >= gamepadDeniedUntil) {
          gamepadAsking = true;
          confirmAll(['gamepad']).then(function (allowed) {
            gamepadAsking = false;
            if (allowed) gamepadAllowed = true;
            else gamepadDeniedUntil = Date.now() + 30000;
          });
        }
        return emptySlots(list);
      }, function () { return []; });
      ['gamepadconnected', 'gamepaddisconnected'].forEach(function (type) {
        o.addEventListener(type, function (ev) {
          if (gamepadAllowed) return;
          ev.stopPropagation();
          if (typeof ev.stopImmediatePropagation === 'function') {
            ev.stopImmediatePropagation();
          }
        }, true);
      });
    });
    /* Legacy callback form, where a browser still has it. The
     * constraints are snapshotted before the shell is asked, and the
     * snapshot is what the native call receives. */
    ['getUserMedia', 'webkitGetUserMedia', 'mozGetUserMedia'].forEach(function (key) {
      install(function () {
        var navProto = o.Navigator && o.Navigator.prototype;
        if (!navProto || typeof navProto[key] !== 'function') return;
        var nativeLegacy = navProto[key];
        function legacyRun(that, constraints, success, error, stubOnly) {
          var snapshot;
          var features;
          try {
            snapshot = plainDictionary(constraints, ['video', 'audio']);
            features = mediaFeatures([snapshot]);
          } catch (err) {
            if (typeof error === 'function') {
              nativeSetTimeout.call(o, function () { error(err); }, 0);
            }
            return;
          }
          if (stubOnly) {
            if (typeof error === 'function') {
              nativeSetTimeout.call(o, function () {
                error(notAllowed(features.join(' and ')));
              }, 0);
            }
            return;
          }
          confirmPermission(features).then(function (outcome) {
            if (!outcome.allowed.length) {
              if (typeof error === 'function') error(notAllowed(features.join(' and ')));
              return;
            }
            var narrowed = outcome.denied.length
              ? partialMediaArgs([snapshot], outcome.allowed)
              : [snapshot];
            if (!narrowed) {
              if (typeof error === 'function') error(notAllowed(features.join(' and ')));
              return;
            }
            var again;
            try {
              again = mediaFeatures(narrowed);
            } catch (err) {
              if (typeof error === 'function') error(notAllowed(features.join(' and ')));
              return;
            }
            if (!sameRequest({ features: again },
              { features: outcome.allowed })) {
              if (typeof error === 'function') error(notAllowed(features.join(' and ')));
              return;
            }
            nativeLegacy.call(that, narrowed[0], success, error);
          });
        }
        installWrapper(navProto, key,
          function (constraints, success, error) {
            legacyRun(this, constraints, success, error, false);
          },
          function (constraints, success, error) {
            legacyRun(this, constraints, success, error, true);
          });
      });
    });

    /* Geolocation: callback-shaped, with a watch id that must be
     * returned before the shell answers. The id handed out is this
     * patch's own; clearWatch maps it to the native watch once the
     * shell has allowed it, and cancels a watch still waiting. */
    install(function () {
      var geoProto = o.Geolocation && o.Geolocation.prototype;
      if (geoProto) {
        var nativeGetPosition = geoProto.getCurrentPosition;
        var nativeWatch = geoProto.watchPosition;
        var nativeClearWatch = geoProto.clearWatch;
        var geoError = function (code, message) {
          var e = {
            code: code,
            message: message,
            PERMISSION_DENIED: 1,
            POSITION_UNAVAILABLE: 2,
            TIMEOUT: 3
          };
          try {
            if (o.GeolocationPositionError) {
              Object.setPrototypeOf(e, o.GeolocationPositionError.prototype);
            }
          } catch (err) { /* a plain object still carries the shape */ }
          return e;
        };
        if (typeof nativeGetPosition === 'function') {
          installWrapper(geoProto, 'getCurrentPosition', function (success, error, options) {
            if (!isInstance(this, o.Geolocation)) throw new o.TypeError('Illegal invocation');
            if (typeof success !== 'function') {
              throw new o.TypeError('getCurrentPosition requires a success callback.');
            }
            var self = this;
            var snapshot = snapshotArg(options);
            var settled = false;
            var timer = null;
            /* The caller's timeout covers the wait for the shell too:
             * a prompt nobody answers is a timeout, not a hang. */
            if (snapshot && typeof snapshot.timeout === 'number' &&
                isFinite(snapshot.timeout) && snapshot.timeout >= 0) {
              timer = nativeSetTimeout.call(o, function () {
                if (settled) return;
                settled = true;
                if (typeof error === 'function') error(geoError(3, 'Timeout expired.'));
              }, snapshot.timeout);
            }
            confirmAll(['geolocation']).then(function (allowed) {
              if (settled) return;
              settled = true;
              if (timer !== null) o.clearTimeout(timer);
              if (!allowed) {
                if (typeof error === 'function') {
                  error(geoError(1, 'The request to use geolocation was denied.'));
                }
                return;
              }
              try {
                nativeGetPosition.call(self, success, error, snapshot);
              } catch (err) {
                if (typeof error === 'function') error(geoError(2, 'Position unavailable.'));
              }
            });
          }, function (success, error) {
            if (!isInstance(this, o.Geolocation)) throw new o.TypeError('Illegal invocation');
            if (typeof success !== 'function') {
              throw new o.TypeError('getCurrentPosition requires a success callback.');
            }
            if (typeof error === 'function') {
              nativeSetTimeout.call(o, function () {
                error(geoError(1, 'The request to use geolocation was denied.'));
              }, 0);
            }
          });
        }
        if (typeof nativeWatch === 'function' && typeof nativeClearWatch === 'function') {
          var watchSeq = 0;
          var watches = Object.create(null); // patch id -> { realId, cancelled }
          installWrapper(geoProto, 'watchPosition', function (success, error, options) {
            if (!isInstance(this, o.Geolocation)) throw new o.TypeError('Illegal invocation');
            if (typeof success !== 'function') {
              throw new o.TypeError('watchPosition requires a success callback.');
            }
            var self = this;
            var snapshot = snapshotArg(options);
            var id = ++watchSeq;
            var entry = { realId: null, cancelled: false };
            watches[id] = entry;
            confirmAll(['geolocation']).then(function (allowed) {
              if (entry.cancelled) return;
              if (!allowed) {
                delete watches[id];
                if (typeof error === 'function') {
                  error(geoError(1, 'The request to use geolocation was denied.'));
                }
                return;
              }
              try {
                entry.realId = nativeWatch.call(self, success, error, snapshot);
              } catch (err) {
                delete watches[id];
                if (typeof error === 'function') error(geoError(2, 'Position unavailable.'));
              }
            });
            return id;
          }, function (success, error) {
            if (!isInstance(this, o.Geolocation)) throw new o.TypeError('Illegal invocation');
            if (typeof success !== 'function') {
              throw new o.TypeError('watchPosition requires a success callback.');
            }
            var id = ++watchSeq;
            watches[id] = { realId: null, cancelled: true };
            if (typeof error === 'function') {
              nativeSetTimeout.call(o, function () {
                error(geoError(1, 'The request to use geolocation was denied.'));
              }, 0);
            }
            return id;
          });
          installWrapper(geoProto, 'clearWatch', function (id) {
            var entry = watches[id];
            if (entry) {
              entry.cancelled = true;
              delete watches[id];
              if (entry.realId !== null) nativeClearWatch.call(this, entry.realId);
              return;
            }
            nativeClearWatch.call(this, id);
          });
        }
      }
    });

    /* Clipboard read is prompted on. Write runs natively under the
     * browser's focus and gesture rules and is reported to the
     * shell, which names the real site: a write the user did not
     * expect is visible, without an asynchronous prompt spending
     * the gesture the write needs. The legacy execCommand form is
     * reported the same way. */
    install(function () {
      var proto = o.Clipboard && o.Clipboard.prototype;
      if (!proto) return;
      ['write', 'writeText'].forEach(function (key) {
        if (typeof proto[key] !== 'function') return;
        var nativeWrite = proto[key];
        installWrapper(proto, key, function () {
          if (!isInstance(this, o.Clipboard)) {
            return o.Promise.reject(new o.TypeError('Illegal invocation'));
          }
          var result;
          try {
            result = nativeWrite.apply(this, arguments);
          } catch (err) {
            return o.Promise.reject(err);
          }
          return o.Promise.resolve(result).then(function (value) {
            notifyShell('clipboard-write');
            return value;
          });
        }, function () {
          return o.Promise.reject(notAllowed('clipboard-write'));
        });
      });
    });
    install(function () {
      var proto = o.Document && o.Document.prototype;
      if (!proto || typeof proto.execCommand !== 'function') return;
      var nativeExecCommand = proto.execCommand;
      installWrapper(proto, 'execCommand', function (command) {
        var result = nativeExecCommand.apply(this, arguments);
        var name = String(command).toLowerCase();
        if (result && (name === 'copy' || name === 'cut')) {
          notifyShell('clipboard-write');
        }
        return result;
      });
    });
    install(function () {
      wrapPromiseMethod(o.Clipboard && o.Clipboard.prototype, 'read',
        o.Clipboard, fixedFeatures(['clipboard-read']));
    });
    install(function () {
      wrapPromiseMethod(o.Clipboard && o.Clipboard.prototype, 'readText',
        o.Clipboard, fixedFeatures(['clipboard-read']));
    });

    /* Share: the browser's share sheet is the confirmation, and it
     * needs the page's transient activation, so no shell prompt
     * stands in front of it. What the wrapper fixes is the shared
     * URL: resolved against the real site, so a relative URL or
     * the page's own address shares the site's URL and never the
     * proxied one. The data is snapshotted in the form the native
     * conversion reads, files included by reference, and the
     * native call runs synchronously inside the activation. The
     * tab frame's allow delegation is what makes the API available
     * at all (web-share); without it the native call refuses. */
    install(function () {
      var proto = o.Navigator && o.Navigator.prototype;
      if (!proto) return;
      function shareData(data) {
        var snapshot = plainDictionary(data,
          ['title', 'text', 'url', 'files']);
        if (snapshot && typeof snapshot === 'object') {
          ['title', 'text'].forEach(function (member) {
            if (member in snapshot) {
              snapshot[member] = stringPosition(snapshot[member]);
            }
          });
          if ('url' in snapshot && snapshot.url !== undefined) {
            var raw = String(snapshot.url);
            var resolved = isOpaque() ? null : toAbsolute(raw);
            /* toAbsolute resolves against the real base the document
             * reports; a URL it cannot read as http(s) is handed on
             * as written for the native conversion to judge. */
            snapshot.url = resolved || raw;
          }
        }
        return snapshot;
      }
      if (typeof proto.share === 'function') {
        var nativeShare = proto.share;
        installWrapper(proto, 'share', function (data) {
          if (!isInstance(this, o.Navigator)) {
            return o.Promise.reject(new o.TypeError('Illegal invocation'));
          }
          var snapshot;
          try {
            snapshot = shareData(data);
          } catch (err) {
            return o.Promise.reject(err);
          }
          try {
            return o.Promise.resolve(nativeShare.call(this, snapshot));
          } catch (err) {
            return o.Promise.reject(err);
          }
        }, function () {
          return o.Promise.reject(notAllowed('share'));
        });
      }
      if (typeof proto.canShare === 'function') {
        var nativeCanShare = proto.canShare;
        installWrapper(proto, 'canShare', function (data) {
          if (!isInstance(this, o.Navigator)) {
            throw new o.TypeError('Illegal invocation');
          }
          return nativeCanShare.call(this, shareData(data));
        }, function () { return false; });
      }
    });

    /* Entering fullscreen is reported to the shell, which names
     * the real site: the browser's own fullscreen notice names the
     * proxy origin. The document whose fullscreen element is the
     * page's own element reports it; an ancestor document, whose
     * fullscreen element is the frame holding that page, does not
     * report it a second time. */
    install(function () {
      var wasFullscreen = false;
      var onFullscreenChange = function () {
        var el = o.document.fullscreenElement ||
          o.document.webkitFullscreenElement || null;
        if (el && el.localName !== 'iframe') {
          wasFullscreen = true;
          notifyShell('fullscreen');
        } else if (!el && wasFullscreen) {
          wasFullscreen = false;
          notifyShell('fullscreen-exit');
        }
      };
      o.document.addEventListener('fullscreenchange', onFullscreenChange);
      o.document.addEventListener('webkitfullscreenchange',
        onFullscreenChange);
    });

    /* PaymentRequest.show is the request; canMakePayment and
     * hasEnrolledInstrument only report, and are left alone. */
    install(function () {
      wrapPromiseMethod(o.PaymentRequest && o.PaymentRequest.prototype, 'show',
        o.PaymentRequest, fixedFeatures(['payment']));
    });

    /* Credential Management and WebAuthn: a publicKey option is a
     * WebAuthn ceremony, an identity option a federated sign-in
     * (FedCM), an otp option a one-time code from a message
     * (WebOTP), and anything else (password, federated, digital)
     * credential access for this origin. Each is its own feature,
     * so an always-allow for one never covers another. A denied
     * password or federated get resolves null, as a declined
     * credential picker does; the rest reject NotAllowedError, as
     * their native ceremonies do when refused. The options are
     * snapshotted, so a member added while the prompt is up cannot
     * turn one confirmation into another ceremony. */
    var credentialFeatures = function (kind) {
      return function (args) {
        var options = args[0];
        if (options && typeof options === 'object') {
          if (options.publicKey) {
            return [kind === 'get'
              ? 'publickey-credentials-get'
              : 'publickey-credentials-create'];
          }
          if (kind === 'get' && options.identity) {
            return ['identity-credentials-get'];
          }
          if (kind === 'get' && options.otp) {
            return ['otp-credentials'];
          }
        }
        return ['credential-management'];
      };
    };
    var credentialArgs = function (args) {
      args[0] = plainDictionary(args[0],
        ['publicKey', 'password', 'federated', 'otp', 'identity',
         'digital', 'mediation', 'signal']);
      if (args[0] && typeof args[0] === 'object' && 'mediation' in args[0]) {
        args[0].mediation = stringPosition(args[0].mediation);
      }
    };
    install(function () {
      wrapPromiseMethod(
        o.CredentialsContainer && o.CredentialsContainer.prototype, 'get',
        o.CredentialsContainer, credentialFeatures('get'),
        function (args) {
          var options = args[0];
          if (options && typeof options === 'object') {
            if (options.publicKey) {
              throw notAllowed('publickey-credentials-get');
            }
            if (options.identity) {
              throw notAllowed('identity-credentials-get');
            }
            if (options.otp) throw notAllowed('otp-credentials');
          }
          return null;
        }, credentialArgs);
    });
    install(function () {
      wrapPromiseMethod(
        o.CredentialsContainer && o.CredentialsContainer.prototype, 'create',
        o.CredentialsContainer, credentialFeatures('create'), null,
        credentialArgs);
    });
    install(function () {
      wrapPromiseMethod(
        o.CredentialsContainer && o.CredentialsContainer.prototype, 'store',
        o.CredentialsContainer, credentialFeatures('store'));
    });
    /* The WebAuthn signal methods report credential state to the
     * authenticator; they are confirmed as credential creation, the
     * ceremony whose stored credentials they describe. */
    ['signalAllAcceptedCredentials', 'signalCurrentUserDetails',
     'signalUnknownCredential'].forEach(function (key) {
      install(function () {
        wrapPromiseMethod(o.PublicKeyCredential, key, null,
          fixedFeatures(['publickey-credentials-create']));
      });
    });
    /* navigator.login.setStatus only declares the site's login state
     * for federated credential prompts; the credential access itself
     * is confirmed at credentials.get, so declaring a state asks for
     * nothing here. */

    /* MIDI access, with sysex named in the detail: sysex is the
     * wider grant, and the shell can show and store it separately
     * from plain MIDI access. */
    install(function () {
      wrapPromiseMethod(o.Navigator && o.Navigator.prototype,
        'requestMIDIAccess', o.Navigator, function (args) {
          var options = args[0];
          return {
            features: ['midi'],
            detail: { sysex: !!(options && typeof options === 'object' && options.sysex) }
          };
        }, null, dictionaryArg(['sysex']));
    });
    /* Encrypted media is allowed for the session, unless a
     * configuration requires a persistent identifier or a
     * distinctive identifier: that form can name this device to
     * the site across visits, so it is prompted on like any other
     * identifying request. The configurations are snapshotted and
     * the request re-derived from the snapshot, so the form that
     * was allowed is the form the native call receives. */
    install(function () {
      wrapPromiseMethod(o.Navigator && o.Navigator.prototype,
        'requestMediaKeySystemAccess', o.Navigator, function (args) {
          var configs = Array.isArray(args[1]) ? args[1] : [];
          var identifying = configs.some(function (config) {
            return !!config && typeof config === 'object' &&
              (config.persistentState === 'required' ||
               config.distinctiveIdentifier === 'required');
          });
          return {
            features: ['encrypted-media'],
            policy: identifying ? 'prompt' : null
          };
        }, null, function (args) {
          args[0] = stringPosition(args[0]);
          /* A sequence given as any iterable is fixed as an array,
           * so the configurations derived from are the ones the
           * native call receives. */
          if (args[1] && typeof args[1] === 'object' &&
              !Array.isArray(args[1]) &&
              typeof o.Symbol === 'function' && o.Symbol.iterator &&
              typeof args[1][o.Symbol.iterator] === 'function') {
            args[1] = Array.from(args[1]);
            if (args[1].length > 10000) {
              throw new o.TypeError('The argument is too large to confirm.');
            }
          }
          if (Array.isArray(args[1])) {
            args[1] = args[1].map(function (config) {
              var copy = plainDictionary(config,
                ['persistentState', 'distinctiveIdentifier',
                 'sessionTypes', 'initDataTypes',
                 'audioCapabilities', 'videoCapabilities']);
              if (copy && typeof copy === 'object') {
                ['persistentState', 'distinctiveIdentifier'].forEach(
                  function (member) {
                    if (member in copy) {
                      copy[member] = stringPosition(copy[member]);
                    }
                  });
              }
              return copy;
            });
          }
        });
    });

    /* Device pickers: a shell denial is the picker being cancelled
     * (NotFoundError). The getDevices / getPorts lists are gated
     * too: they hand back usable devices a previous grant made
     * available to this origin, so an ungated list would bypass the
     * prompt for the device itself. A denial there is an empty
     * list, as if nothing had been granted. */
    install(function () {
      wrapPromiseMethod(o.USB && o.USB.prototype, 'requestDevice', o.USB,
        fixedFeatures(['usb']), devicePickerDenied);
    });
    install(function () {
      wrapPromiseMethod(o.USB && o.USB.prototype, 'getDevices', o.USB,
        fixedFeatures(['usb']), emptyDeviceList);
    });
    install(function () {
      wrapPromiseMethod(o.Serial && o.Serial.prototype, 'requestPort', o.Serial,
        fixedFeatures(['serial']), devicePickerDenied);
    });
    install(function () {
      wrapPromiseMethod(o.Serial && o.Serial.prototype, 'getPorts', o.Serial,
        fixedFeatures(['serial']), emptyDeviceList);
    });
    install(function () {
      wrapPromiseMethod(o.HID && o.HID.prototype, 'requestDevice', o.HID,
        fixedFeatures(['hid']), devicePickerDenied);
    });
    install(function () {
      wrapPromiseMethod(o.HID && o.HID.prototype, 'getDevices', o.HID,
        fixedFeatures(['hid']), emptyDeviceList);
    });
    install(function () {
      wrapPromiseMethod(o.Bluetooth && o.Bluetooth.prototype, 'requestDevice',
        o.Bluetooth, fixedFeatures(['bluetooth']), devicePickerDenied);
    });
    install(function () {
      wrapPromiseMethod(o.Bluetooth && o.Bluetooth.prototype, 'getDevices',
        o.Bluetooth, fixedFeatures(['bluetooth']), emptyDeviceList);
    });
    install(function () {
      wrapPromiseMethod(o.Bluetooth && o.Bluetooth.prototype, 'requestLEScan',
        o.Bluetooth, fixedFeatures(['bluetooth']));
    });

    /* Idle detection: asking for the permission and starting the
     * detector are both requests; either alone would bypass the
     * other once the browser permission exists for this origin. */
    install(function () {
      if (o.IdleDetector) {
        wrapPromiseMethod(o.IdleDetector, 'requestPermission', null,
          fixedFeatures(['idle-detection']), function () { return 'denied'; });
      }
    });
    install(function () {
      if (o.IdleDetector) {
        wrapPromiseMethod(o.IdleDetector.prototype, 'start', o.IdleDetector,
          fixedFeatures(['idle-detection']));
      }
    });
    /* Device motion / orientation permission (the iOS request API):
     * a denial resolves 'denied', as the native call does. */
    install(function () {
      if (o.DeviceMotionEvent) {
        wrapPromiseMethod(o.DeviceMotionEvent, 'requestPermission', null,
          fixedFeatures(['device-motion']), function () { return 'denied'; });
      }
    });
    install(function () {
      if (o.DeviceOrientationEvent) {
        wrapPromiseMethod(o.DeviceOrientationEvent, 'requestPermission', null,
          fixedFeatures(['device-orientation']), function () { return 'denied'; });
      }
    });

    install(function () {
      wrapPromiseMethod(o.WakeLock && o.WakeLock.prototype, 'request', o.WakeLock,
        fixedFeatures(['screen-wake-lock']));
    });
    /* Persistent storage: a denial is false, not a rejection. */
    install(function () {
      wrapPromiseMethod(o.StorageManager && o.StorageManager.prototype, 'persist',
        o.StorageManager, fixedFeatures(['persistent-storage']),
        function () { return false; });
    });
    /* Notifications through a service worker registration are
     * confirmed for the requesting site, as the constructor is:
     * showing one, reading the ones already shown (their titles
     * may be another site's, under the one proxy origin), and the
     * push subscription that lets a service worker show more.
     * A denial reads as no notifications and no subscription. */
    install(function () {
      wrapPromiseMethod(o.PushManager && o.PushManager.prototype, 'subscribe',
        o.PushManager, fixedFeatures(['notifications']));
    });
    install(function () {
      wrapPromiseMethod(o.PushManager && o.PushManager.prototype,
        'getSubscription', o.PushManager,
        fixedFeatures(['notifications']), function () { return null; });
    });
    install(function () {
      wrapPromiseMethod(o.PushManager && o.PushManager.prototype,
        'permissionState', o.PushManager,
        fixedFeatures(['notifications']), function () { return 'denied'; });
    });
    install(function () {
      wrapPromiseMethod(
        o.ServiceWorkerRegistration && o.ServiceWorkerRegistration.prototype,
        'showNotification', o.ServiceWorkerRegistration,
        fixedFeatures(['notifications']));
    });
    install(function () {
      wrapPromiseMethod(
        o.ServiceWorkerRegistration && o.ServiceWorkerRegistration.prototype,
        'getNotifications', o.ServiceWorkerRegistration,
        fixedFeatures(['notifications']), emptyDeviceList);
    });
    /* Immersive XR sessions only: an inline session asks for no
     * sensor and needs no confirmation. The required and optional
     * session features are named in the detail, since an optional
     * feature such as camera access is a wider grant than the
     * session alone. */
    install(function () {
      wrapPromiseMethod(o.XRSystem && o.XRSystem.prototype, 'requestSession',
        o.XRSystem, function (args) {
          if (args[0] !== 'immersive-vr' && args[0] !== 'immersive-ar') return null;
          var options = args[1] && typeof args[1] === 'object' ? args[1] : {};
          return {
            features: ['xr-spatial-tracking'],
            detail: {
              xrMode: args[0],
              xrRequiredFeatures: Array.isArray(options.requiredFeatures)
                ? options.requiredFeatures : [],
              xrOptionalFeatures: Array.isArray(options.optionalFeatures)
                ? options.optionalFeatures : []
            }
          };
        }, null, function (args) {
          args[0] = stringPosition(args[0]);
          args[1] = plainDictionary(args[1],
            ['requiredFeatures', 'optionalFeatures']);
          if (args[1] && typeof args[1] === 'object') {
            if ('requiredFeatures' in args[1]) {
              args[1].requiredFeatures =
                sequencePosition(args[1].requiredFeatures);
            }
            if ('optionalFeatures' in args[1]) {
              args[1].optionalFeatures =
                sequencePosition(args[1].optionalFeatures);
            }
          }
        });
    });

    /* Window-level request APIs, wrapped on the window itself. */
    install(function () {
      if (typeof o.queryLocalFonts !== 'function') return;
      var nativeQueryLocalFonts = o.queryLocalFonts;
      installWrapper(o, 'queryLocalFonts', function () {
        return gated(this, nativeQueryLocalFonts,
          Array.prototype.slice.call(arguments), ['local-fonts'],
          function () { throw notAllowed('local-fonts'); });
      }, function () {
        return o.Promise.reject(notAllowed('local-fonts'));
      });
    });
    install(function () {
      if (typeof o.getScreenDetails !== 'function') return;
      var nativeGetScreenDetails = o.getScreenDetails;
      installWrapper(o, 'getScreenDetails', function () {
        return gated(this, nativeGetScreenDetails,
          Array.prototype.slice.call(arguments), ['window-management'],
          function () { throw notAllowed('window-management'); });
      }, function () {
        return o.Promise.reject(notAllowed('window-management'));
      });
    });
    install(function () {
      wrapPromiseMethod(o.Document && o.Document.prototype,
        'requestStorageAccess', o.Document, function (args) {
          var options = args[0];
          return {
            features: ['storage-access'],
            detail: { all: !!(options && typeof options === 'object' && options.all) }
          };
        }, null, dictionaryArg(['all']));
    });
    /* The origin whose storage access is requested is named in the
     * detail, so the prompt can show which site's storage the page
     * is asking to reach. */
    install(function () {
      wrapPromiseMethod(o.Document && o.Document.prototype,
        'requestStorageAccessFor', o.Document, function (args) {
          var target = typeof args[0] === 'string' ? originOf(args[0]) : null;
          return {
            features: ['storage-access'],
            detail: { storageAccessFor: target || '' }
          };
        }, null, function (args) {
          args[0] = stringPosition(args[0]);
        });
    });

    /* Keyboard lock captures system keys for the page; it is
     * confirmed as window management, with the lock named in the
     * detail. Unlocking asks for nothing. */
    install(function () {
      wrapPromiseMethod(o.Keyboard && o.Keyboard.prototype, 'lock', o.Keyboard,
        function () {
          return {
            features: ['window-management'],
            detail: { keyboardLock: true }
          };
        });
    });

    /* A file system handle's permission request is confirmed as
     * persistent storage, with the access mode in the detail; a
     * denial resolves 'denied'. queryPermission answers 'prompt'
     * for the same reason permissions.query does below: the shell,
     * not the browser grant for the proxy origin, decides. */
    install(function () {
      wrapPromiseMethod(o.FileSystemHandle && o.FileSystemHandle.prototype,
        'requestPermission', o.FileSystemHandle, function (args) {
          var descriptor = args[0];
          var mode = descriptor && typeof descriptor === 'object'
            ? descriptor.mode : undefined;
          return {
            features: ['persistent-storage'],
            detail: {
              fileSystemAccess: mode === 'readwrite' ? 'readwrite' : 'read'
            }
          };
        }, function () { return 'denied'; }, function (args) {
          args[0] = plainDictionary(args[0], ['mode']);
          if (args[0] && typeof args[0] === 'object' && 'mode' in args[0]) {
            args[0].mode = stringPosition(args[0].mode);
          }
        });
    });
    install(function () {
      var proto = o.FileSystemHandle && o.FileSystemHandle.prototype;
      if (!proto || typeof proto.queryPermission !== 'function') return;
      installWrapper(proto, 'queryPermission', function (descriptor) {
        if (!isInstance(this, o.FileSystemHandle)) {
          return o.Promise.reject(new o.TypeError('Illegal invocation'));
        }
        var snapshot;
        try {
          snapshot = plainDictionary(descriptor, ['mode']);
        } catch (err) {
          return o.Promise.reject(err);
        }
        var mode = snapshot && typeof snapshot === 'object' && 'mode' in snapshot
          ? stringPosition(snapshot.mode) : undefined;
        if (mode !== undefined && mode !== 'read' && mode !== 'readwrite') {
          return o.Promise.reject(new o.TypeError(
            "The provided value '" + String(mode) +
            "' is not a valid enum value of type FileSystemPermissionMode."));
        }
        return o.Promise.resolve('prompt');
      }, function () { return o.Promise.resolve('prompt'); });
    });

    /* Speech recognition is microphone access with a start/stop shape:
     * start asks, a denial is the not-allowed error event, and a
     * stop / abort while the prompt is up cancels the pending start. */
    install(function () {
      var speechCtors = [];
      [o.SpeechRecognition, o.webkitSpeechRecognition].forEach(function (ctor) {
        if (typeof ctor === 'function' && speechCtors.indexOf(ctor) === -1) {
          speechCtors.push(ctor);
        }
      });
      speechCtors.forEach(function (ctor) {
        install(function () {
          var proto = ctor.prototype;
          if (!proto || typeof proto.start !== 'function') return;
          var nativeStart = proto.start;
          var nativeStop = proto.stop;
          var nativeAbort = proto.abort;
          var pendingStarts = new WeakMap(); // instance -> { cancelled }
          var fireSpeech = function (instance, type, errorName) {
            var ev;
            if (type === 'error') {
              try {
                ev = new o.SpeechRecognitionErrorEvent('error',
                  { error: errorName, message: 'The request to use microphone was denied.' });
              } catch (err) {
                ev = new o.Event('error');
                Object.defineProperty(ev, 'error', { value: errorName });
                Object.defineProperty(ev, 'message',
                  { value: 'The request to use microphone was denied.' });
              }
            } else {
              ev = new o.Event(type);
            }
            try { instance.dispatchEvent(ev); } catch (err) { /* ignore */ }
          };
          installWrapper(proto, 'start', function () {
            if (!isInstance(this, ctor)) throw new o.TypeError('Illegal invocation');
            if (pendingStarts.has(this)) {
              throw deniedError('InvalidStateError', 'Speech recognition has already started.');
            }
            var self = this;
            var state = { cancelled: false };
            pendingStarts.set(this, state);
            confirmAll(['microphone']).then(function (allowed) {
              if (pendingStarts.get(self) === state) pendingStarts.delete(self);
              if (state.cancelled) return;
              if (!allowed) {
                fireSpeech(self, 'error', 'not-allowed');
                fireSpeech(self, 'end');
                return;
              }
              try {
                nativeStart.call(self);
              } catch (err) {
                fireSpeech(self, 'error', 'service-not-allowed');
                fireSpeech(self, 'end');
              }
            });
          }, function () {
            if (!isInstance(this, ctor)) throw new o.TypeError('Illegal invocation');
            var self = this;
            nativeSetTimeout.call(o, function () {
              fireSpeech(self, 'error', 'not-allowed');
              fireSpeech(self, 'end');
            }, 0);
          });
          if (typeof nativeStop === 'function') {
            installWrapper(proto, 'stop', function () {
              var state = pendingStarts.get(this);
              if (state) {
                state.cancelled = true;
                pendingStarts.delete(this);
                var self = this;
                nativeSetTimeout.call(o, function () { fireSpeech(self, 'end'); }, 0);
                return;
              }
              return nativeStop.apply(this, arguments);
            });
          }
          if (typeof nativeAbort === 'function') {
            installWrapper(proto, 'abort', function () {
              var state = pendingStarts.get(this);
              if (state) {
                state.cancelled = true;
                pendingStarts.delete(this);
                var self = this;
                nativeSetTimeout.call(o, function () {
                  fireSpeech(self, 'error', 'aborted');
                  fireSpeech(self, 'end');
                }, 0);
                return;
              }
              return nativeAbort.apply(this, arguments);
            });
          }
        });
      });
    });

    /*
     * permissions.query reflects the shell's decision for this site,
     * never the browser's state for the proxy origin: a grant made
     * for one site must not read as this site's grant. A feature
     * allowed for the session without a prompt, and one whose
     * allowance this document already holds, answers 'granted';
     * otherwise the shell is asked through the bridge:
     *   permissionState({ opener, features, detail }, respond)
     * respond(state) is called exactly once, asynchronously, with
     * 'granted' when a stored always-allow entry covers the
     * request exactly, 'denied' while a block cooldown for it
     * runs, and 'prompt' otherwise. A stored entry never answers
     * 'granted' for an http origin: that origin is not
     * authenticated, so a grant stored for it could be exercised
     * by whoever answers for the host, and it is not reflected
     * here. Without the method the answer
     * is 'prompt', which leads a site that checks first to the
     * request API, where the shell asks. The returned status
     * carries that state, and a browser change event re-asks the
     * shell before the change is forwarded, so the state a handler
     * reads is the shell's current one. Features outside the
     * confirmed set answer natively.
     */
    install(function () {
      var proto = o.Permissions && o.Permissions.prototype;
      if (!proto || typeof proto.query !== 'function') return;
      var nativeQuery = proto.query;
      /* The feature names are the shell's one definition
       * (common/config.js PERMISSION_FEATURES), handed over in boot:
       * this function runs in the page realm and cannot read the
       * shell's config. The query names that differ from the
       * feature they ask about are mapped to it. */
      var FEATURE_OF_QUERY = Object.create(null);
      (boot.permissionFeatures || []).forEach(function (name) {
        FEATURE_OF_QUERY[name] = name;
      });
      FEATURE_OF_QUERY['payment-handler'] = 'payment';
      FEATURE_OF_QUERY.push = 'notifications';
      function shellPermissionState(feature, detail) {
        return new o.Promise(function (resolve) {
          if (!shell || isOpaque() ||
              typeof shell.permissionState !== 'function') {
            resolve('prompt');
            return;
          }
          var req = { opener: o, features: [feature] };
          if (detail) req.detail = detail;
          try {
            callShell('permissionState', [
              req,
              function (state) {
                if (state === 'granted') {
                  var cur = null;
                  try { cur = currentRealUrl(); } catch (err) { /* ignore */ }
                  resolve(cur && cur.protocol === 'https:'
                    ? 'granted' : 'prompt');
                  return;
                }
                resolve(state === 'denied' ? 'denied' : 'prompt');
              }
            ]);
          } catch (err) {
            resolve('prompt');
          }
        });
      }
      function permissionStateOf(feature, detail) {
        var cleaned = cleanDetail(detail);
        if (cleaned === undefined) return o.Promise.resolve('prompt');
        var how = permissionPolicy([feature], cleaned, null);
        if (how === 'auto') return o.Promise.resolve('granted');
        if (how === 'session' &&
            sessionGrants[sessionGrantKey([feature], cleaned)]) {
          return o.Promise.resolve('granted');
        }
        return shellPermissionState(feature, cleaned);
      }
      /* One facade per query name and detail, as the native query
       * answers with one status per descriptor. */
      var facades = Object.create(null);
      function wrapStatus(nativeStatus, name, feature, detail, state) {
        var facadeKey = name + '\n' + sessionGrantKey([feature],
          cleanDetail(detail));
        var existing = facades[facadeKey];
        if (existing) {
          existing.__yoroxySetState(state);
          return existing;
        }
        var target = new o.EventTarget();
        var onchange = null;
        var current = state;
        var facade = {};
        if (o.PermissionStatus && o.PermissionStatus.prototype) {
          try { Object.setPrototypeOf(facade, o.PermissionStatus.prototype); }
          catch (err) { /* a plain object still carries the shape */ }
        }
        Object.defineProperties(facade, {
          name: { value: name, enumerable: true },
          state: {
            get: function () { return current; },
            enumerable: true
          },
          onchange: {
            get: function () { return onchange; },
            set: function (value) {
              onchange = typeof value === 'function' ? value : null;
            },
            enumerable: true
          },
          addEventListener: {
            value: function () {
              return target.addEventListener.apply(target, arguments);
            }
          },
          removeEventListener: {
            value: function () {
              return target.removeEventListener.apply(target, arguments);
            }
          },
          dispatchEvent: {
            value: function () {
              return target.dispatchEvent.apply(target, arguments);
            }
          }
        });
        /* The bookkeeping the wrapper above reads back; not part of
         * the status shape a page is handed. */
        Object.defineProperties(facade, {
          __yoroxySetState: {
            value: function (next) { current = next; }
          }
        });
        try {
          nativeStatus.addEventListener('change', function () {
            permissionStateOf(feature, detail).then(function (next) {
              current = next;
              var ev = new o.Event('change');
              try { target.dispatchEvent(ev); } catch (err) { /* ignore */ }
              if (onchange) {
                try { onchange.call(facade, ev); } catch (err) { /* ignore */ }
              }
            });
          });
        } catch (err) { /* no change events to forward */ }
        facades[facadeKey] = facade;
        return facade;
      }
      function queryDescriptor(descriptor) {
        var snapshot = plainDictionary(descriptor,
          ['name', 'sysex', 'userVisibleOnly']);
        if (snapshot && typeof snapshot === 'object' &&
            'name' in snapshot) {
          snapshot.name = stringPosition(snapshot.name);
        }
        return snapshot;
      }
      function queryDetail(snapshot, feature) {
        /* The one query descriptor member that names a narrower
         * form of its feature, as the request itself carries it. */
        if (feature === 'midi' && snapshot &&
            typeof snapshot === 'object') {
          return { sysex: !!snapshot.sysex };
        }
        return null;
      }
      installWrapper(proto, 'query', function (descriptor) {
        if (!isInstance(this, o.Permissions)) {
          return o.Promise.reject(new o.TypeError('Illegal invocation'));
        }
        var snapshot;
        try {
          snapshot = queryDescriptor(descriptor);
        } catch (err) {
          return o.Promise.reject(err);
        }
        var name = snapshot && typeof snapshot === 'object'
          ? snapshot.name : undefined;
        var feature = typeof name === 'string'
          ? FEATURE_OF_QUERY[name] : undefined;
        var self = this;
        var result;
        try {
          result = nativeQuery.call(self, snapshot);
        } catch (err) {
          if (!feature) return o.Promise.reject(err);
          result = null;
        }
        if (!feature) return o.Promise.resolve(result);
        var detail = queryDetail(snapshot, feature);
        /* A gated name the browser does not know as a query name
         * still answers with the shell's state, on a status of this
         * patch's own; a name outside the confirmed set keeps the
         * native answer, rejection included. */
        return o.Promise.resolve(result).catch(function () {
          return new o.EventTarget();
        }).then(function (status) {
          return permissionStateOf(feature, detail).then(function (state) {
            return wrapStatus(status || new o.EventTarget(), name,
              feature, detail, state);
          });
        });
      }, function (descriptor) {
        /* The wrapper could not be installed and this stub stands in
         * its place: gated features still answer with the shell's
         * state, anything else is denied the query rather than
         * answered natively. */
        if (!isInstance(this, o.Permissions)) {
          return o.Promise.reject(new o.TypeError('Illegal invocation'));
        }
        var snapshot;
        try {
          snapshot = queryDescriptor(descriptor);
        } catch (err) {
          return o.Promise.reject(err);
        }
        var name = snapshot && typeof snapshot === 'object'
          ? snapshot.name : undefined;
        var feature = typeof name === 'string'
          ? FEATURE_OF_QUERY[name] : undefined;
        if (feature) {
          var detail = queryDetail(snapshot, feature);
          return permissionStateOf(feature, detail).then(function (state) {
            return wrapStatus(new o.EventTarget(), name, feature,
              detail, state);
          });
        }
        return o.Promise.reject(new o.TypeError(
          'The provided value is not a valid permission name.'));
      });
    });

    /*
     * Apple Pay: constructing a session shows nothing, so the native
     * session is constructed at once (its validation stays
     * synchronous) and begin() is the confirmed request, as
     * PaymentRequest.show is. The facade delegates the session's
     * events and completion methods to the native session held in
     * the closure. A denial fires the cancel event. The shell prompt
     * is asynchronous, so the transient activation Apple Pay expects
     * at begin() may have expired by the time it is allowed; the
     * native session then cancels, as it does for a stale gesture.
     */
    install(function () {
      var NativeApplePay = o.ApplePaySession;
      if (typeof NativeApplePay !== 'function') return;
      var HANDLERS = ['onvalidatemerchant', 'onpaymentmethodselected',
        'onshippingmethodselected', 'onshippingcontactselected',
        'onpaymentauthorized', 'oncancel'];
      function ApplePaySession(version, paymentRequest) {
        if (!(this instanceof ApplePaySession)) {
          throw new o.TypeError(
            "Failed to construct 'ApplePaySession': Please use the 'new' operator.");
        }
        var snapshot = snapshotArg(paymentRequest);
        var real = new NativeApplePay(version, snapshot);
        var facade = this;
        var handlers = Object.create(null);
        var begun = false;
        var aborted = false;
        HANDLERS.forEach(function (key) {
          Object.defineProperty(facade, key, {
            get: function () { return handlers[key] || null; },
            set: function (value) { handlers[key] = value; },
            enumerable: true,
            configurable: true
          });
          try {
            real[key] = function (ev) {
              var handler = handlers[key];
              if (typeof handler === 'function') handler.call(facade, ev);
            };
          } catch (err) { /* the native session keeps its own handler */ }
        });
        facade.begin = function () {
          if (begun) {
            throw deniedError('InvalidStateError',
              'The Apple Pay session has already begun.');
          }
          begun = true;
          confirmAll(['payment'], { applePay: true })
            .then(function (allowed) {
              if (aborted) return;
              if (!allowed) {
                var handler = handlers.oncancel;
                if (typeof handler === 'function') {
                  try { handler.call(facade, new o.Event('cancel')); }
                  catch (err) { /* ignore */ }
                }
                return;
              }
              try { real.begin(); } catch (err) { /* the session cancels */ }
            });
        };
        facade.abort = function () {
          aborted = true;
          try { return real.abort(); } catch (err) { return undefined; }
        };
        ['completeMerchantValidation', 'completePaymentMethodSelection',
         'completeShippingMethodSelection', 'completeShippingContactSelection',
         'completePayment', 'completeCouponCodeChange'
        ].forEach(function (key) {
          facade[key] = function () {
            var args = snapshotArgs(Array.prototype.slice.call(arguments));
            return real[key].apply(real, args);
          };
        });
      }
      ApplePaySession.prototype = Object.create(NativeApplePay.prototype);
      Object.defineProperty(ApplePaySession.prototype, 'constructor',
        { value: ApplePaySession, writable: true, configurable: true });
      /* Statics and status constants carry over as they are. */
      Object.getOwnPropertyNames(NativeApplePay).forEach(function (key) {
        if (key === 'prototype' || key === 'length' || key === 'name') return;
        try {
          Object.defineProperty(ApplePaySession, key,
            Object.getOwnPropertyDescriptor(NativeApplePay, key));
        } catch (err) { /* ignore */ }
      });
      var installed = false;
      try {
        o.ApplePaySession = ApplePaySession;
        installed = o.ApplePaySession === ApplePaySession;
      } catch (err) { /* fall through to defineProperty */ }
      if (!installed) {
        try {
          Object.defineProperty(o, 'ApplePaySession', {
            value: ApplePaySession, writable: true, configurable: true
          });
        } catch (err) { /* neither writable nor configurable */ }
      }
    });

    /*
     * Notifications: requestPermission asks the shell first and only
     * then the browser, resolving 'denied' when either refuses. The
     * constructor is synchronous, so it returns a facade in this
     * realm that constructs the real notification once the shell (and
     * then the browser) allows it, and fires the error event when
     * refused; without that, a browser permission granted to this
     * origin for one site would let every site display notifications
     * without asking. Notification.permission reports 'default'
     * unless the browser has denied it outright, so a site that
     * checks it asks through requestPermission instead of assuming a
     * grant made for another site.
     */
    install(function () {
      var NativeNotification = o.Notification;
      if (typeof NativeNotification === 'function' &&
          typeof NativeNotification.requestPermission === 'function') {
        var nativeRequestPermission = NativeNotification.requestPermission;
        var browserNotificationPermission = function () {
          return new o.Promise(function (resolve) {
            var done = false;
            var finish = function (result) {
              if (done) return;
              done = true;
              resolve(typeof result === 'string' ? result : 'denied');
            };
            try {
              var returned = nativeRequestPermission.call(NativeNotification, finish);
              if (returned && typeof returned.then === 'function') {
                returned.then(finish, function () { finish('denied'); });
              }
            } catch (err) {
              finish('denied');
            }
          });
        };
        function Notification(title, options) {
          if (!(this instanceof Notification)) {
            throw new o.TypeError(
              "Failed to construct 'Notification': Please use the 'new' operator.");
          }
          /* Title and options are snapshotted before the shell is
           * asked; the snapshot is what the native constructor
           * receives, so mutating the original while the prompt is
           * up cannot change the notification that was confirmed. */
          var titleText = String(title);
          var opts = options && typeof options === 'object'
            ? snapshotArg(options) : {};
          var facade = this;
          var target = new o.EventTarget();
          var handlers = Object.create(null);
          var real = null;
          var closed = false;
          facade.title = titleText;
          facade.dir = opts.dir || 'auto';
          facade.lang = opts.lang || '';
          facade.body = opts.body || '';
          facade.tag = opts.tag || '';
          facade.icon = opts.icon || '';
          facade.badge = opts.badge || '';
          facade.image = opts.image || '';
          facade.data = opts.data === undefined ? null : opts.data;
          facade.renotify = !!opts.renotify;
          facade.requireInteraction = !!opts.requireInteraction;
          facade.silent = opts.silent === undefined ? null : !!opts.silent;
          facade.vibrate = Array.isArray(opts.vibrate) ? opts.vibrate.slice() : [];
          facade.timestamp = Date.now();
          facade.actions = [];
          var fire = function (type) {
            var ev = new o.Event(type);
            try { target.dispatchEvent(ev); } catch (err) { /* ignore */ }
            var handler = handlers['on' + type];
            if (typeof handler === 'function') {
              try { handler.call(facade, ev); } catch (err) { /* ignore */ }
            }
          };
          ['onclick', 'onshow', 'onerror', 'onclose'].forEach(function (key) {
            Object.defineProperty(facade, key, {
              get: function () { return handlers[key] || null; },
              set: function (value) { handlers[key] = value; },
              enumerable: true,
              configurable: true
            });
          });
          Object.defineProperties(facade, {
            close: {
              value: function () {
                closed = true;
                if (real) {
                  try { real.close(); } catch (err) { /* ignore */ }
                }
              }
            },
            addEventListener: {
              value: function () { return target.addEventListener.apply(target, arguments); }
            },
            removeEventListener: {
              value: function () { return target.removeEventListener.apply(target, arguments); }
            },
            dispatchEvent: {
              value: function () { return target.dispatchEvent.apply(target, arguments); }
            }
          });
          confirmAll(['notifications']).then(function (allowed) {
            if (closed) return;
            if (!allowed) {
              fire('error');
              return;
            }
            return browserNotificationPermission().then(function (result) {
              if (closed) return;
              if (result !== 'granted') {
                fire('error');
                return;
              }
              try {
                real = new NativeNotification(titleText, opts);
              } catch (err) {
                fire('error');
                return;
              }
              ['show', 'error', 'close', 'click'].forEach(function (type) {
                try {
                  real.addEventListener(type, function () { fire(type); });
                } catch (err) { /* ignore */ }
              });
            });
          });
        }
        Notification.prototype = Object.create(NativeNotification.prototype);
        Object.defineProperty(Notification.prototype, 'constructor',
          { value: Notification, writable: true, configurable: true });
        Object.defineProperty(Notification, 'permission', {
          get: function () {
            try {
              return NativeNotification.permission === 'denied' ? 'denied' : 'default';
            } catch (err) {
              return 'denied';
            }
          },
          enumerable: true,
          configurable: true
        });
        Notification.maxActions = NativeNotification.maxActions || 0;
        Notification.requestPermission = function (callback) {
          return confirmAll(['notifications']).then(function (allowed) {
            if (!allowed) {
              if (typeof callback === 'function') {
                nativeSetTimeout.call(o, function () { callback('denied'); }, 0);
              }
              return 'denied';
            }
            return browserNotificationPermission().then(function (result) {
              if (typeof callback === 'function') callback(result);
              return result;
            });
          });
        };
        var installedNotification = false;
        try {
          o.Notification = Notification;
          installedNotification = o.Notification === Notification;
        } catch (err) { /* fall through to defineProperty */ }
        if (!installedNotification) {
          try {
            Object.defineProperty(o, 'Notification', {
              value: Notification, writable: true, configurable: true
            });
          } catch (err) { /* neither writable nor configurable */ }
        }
      }
    });

    /* ---- dialogs --------------------------------------------------------- */
    /*
     * alert / confirm / prompt: the browser's dialog names the
     * proxy origin, so the message itself is headed with the real
     * site's host, in the form a browser heading takes. While the
     * document is hidden - a background tab, a frame in one - the
     * dialog is suppressed instead of blocking the shell from
     * behind it: alert returns, confirm answers false and prompt
     * answers null, and the shell is told, so it can name the site
     * whose dialog was suppressed. Suppression is rate-limited: a
     * page looping on a suppressed dialog would otherwise spin
     * without ever yielding, so past a burst of them the call
     * throws, which ends the loop. A dialog in a visible document
     * is the native one, heading aside.
     */
    install(function () {
      var suppressedAt = [];
      function dialogSuppressed(type) {
        if (!o.document.hidden &&
            o.document.visibilityState !== 'hidden') return false;
        var now = Date.now();
        suppressedAt = suppressedAt.filter(function (at) {
          return now - at < 10000;
        });
        suppressedAt.push(now);
        notifyShell('dialog-suppressed', { detail: type });
        if (suppressedAt.length > 20) {
          throw new o.Error(
            'Dialogs from a hidden document are suppressed.');
        }
        return true;
      }
      function headed(message) {
        var text = message === undefined ? '' : String(message);
        var cur = null;
        try { cur = currentRealUrl(); } catch (err) { /* ignore */ }
        if (!cur || isOpaque()) return text;
        return cur.host + ' says:\n\n' + text;
      }
      if (typeof o.alert === 'function') {
        var nativeAlert = o.alert;
        installWrapper(o, 'alert', function (message) {
          if (dialogSuppressed('alert')) return undefined;
          return nativeAlert.call(o,
            arguments.length ? headed(message) : headed(undefined));
        }, function () { return undefined; });
      }
      if (typeof o.confirm === 'function') {
        var nativeConfirm = o.confirm;
        installWrapper(o, 'confirm', function (message) {
          if (dialogSuppressed('confirm')) return false;
          return nativeConfirm.call(o,
            arguments.length ? headed(message) : headed(undefined));
        }, function () { return false; });
      }
      if (typeof o.prompt === 'function') {
        var nativePrompt = o.prompt;
        installWrapper(o, 'prompt', function (message, value) {
          if (dialogSuppressed('prompt')) return null;
          return nativePrompt.call(o,
            arguments.length ? headed(message) : headed(undefined),
            value);
        }, function () { return null; });
      }
    });

    /* ---- fragment in the proxied URL ------------------------------------- */
    /*
     * The fragment of a proxied URL stands in plain text in it: the
     * codec keeps a fragment in its serialised form, so whatever a
     * site puts after the '#' - an anchor, a route, a token - is
     * readable in the address bar, in history and in a copied URL.
     * The shell is told when the tab's top document carries one,
     * and when it changes, so it can warn about that; the fragment
     * itself never crosses the bridge.
     */
    install(function () {
      if (!isTabTop()) return;
      var noteFragment = function () {
        try {
          var hash = new URL(getLocation(o).href).hash;
          if (hash && hash !== '#') notifyShell('plaintext-fragment');
        } catch (err) { /* ignore */ }
      };
      o.addEventListener('hashchange', noteFragment);
      noteFragment();
    });

    /* ---- shell shortcuts ------------------------------------------------- */
    /*
     * The shell's shortcuts, pressed with focus inside the page: the
     * Alt-based chords of ui/shortcuts.js (new / close / reopen tab,
     * address bar, tab by position and next / previous, history,
     * reload, home, bookmarks), the Ctrl zoom chords (Plus or =,
     * Minus, 0; a held key repeats, as in a browser), the find
     * chords (Ctrl+F, Ctrl+G / Ctrl+Shift+G and F3 / Shift+F3;
     * stepping repeats, opening does not), F5 for reload, and the
     * mouse back / forward buttons. Only trusted
     * events are forwarded, so a page cannot drive the shell by
     * dispatching its own. A key the page claims with an accesskey
     * is left to the page: Alt+key is the accesskey chord, and the
     * page's own shortcut wins over the shell's.
     *
     * Forwarding goes through the bridge's shortcut method:
     *   shortcut({ opener, action, index }) -> boolean handled
     * with action one of the names ui/shortcuts.js uses and index the
     * digit for activateAt, null otherwise. Without it, the actions
     * the rest of the bridge already covers are performed through it
     * (a new tab, closing this tab where the bridge allows it,
     * history traversal), and the rest are left to the page.
     */
    install(function () {
      if (!shell) return;
      function hasAccesskey(key) {
        try {
          var els = o.document.querySelectorAll('[accesskey]');
          for (var i = 0; i < els.length; i++) {
            var tokens = String(getAttr.call(els[i], 'accesskey') || '')
              .toLowerCase().split(/\s+/);
            if (tokens.indexOf(key) !== -1) return true;
          }
        } catch (err) { /* no readable accesskeys */ }
        return false;
      }
      function forward(action, index) {
        if (typeof shell.shortcut === 'function') {
          try {
            return callShell('shortcut', [{
              opener: o, action: action, index: index == null ? null : index
            }]) === true;
          } catch (err) {
            return false;
          }
        }
        try {
          switch (action) {
            case 'newTab': {
              var opened = callShell('openTab', [{
                url: 'about:blank', active: true, name: null, opener: o,
                noopener: false, noreferrer: false, userActivated: true,
                source: 'link'
              }]);
              return !!opened && !opened.blocked;
            }
            case 'closeActive':
              return callShell('closeTabOf', [tabTop]) === true;
            case 'back':
              return callShell('traverse', [tabTop, -1]) === true;
            case 'forward':
              return callShell('traverse', [tabTop, 1]) === true;
            default:
              return false;
          }
        } catch (err) {
          return false;
        }
      }
      o.addEventListener('keydown', function (ev) {
        if (!ev.isTrusted || ev.isComposing || ev.keyCode === 229) return;
        var action = null;
        var index = null;
        var key = null;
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
          action = ev.shiftKey ? 'findPrev' : 'findNext';
        } else if (ev.ctrlKey && !ev.altKey && !ev.metaKey &&
            typeof ev.key === 'string' &&
            (ev.key.toLowerCase() === 'f' && !ev.shiftKey ||
             ev.key.toLowerCase() === 'g')) {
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
          if (ev.code === 'KeyT') {
            action = ev.shiftKey ? 'reopenClosed' : 'newTab'; key = 't';
          } else if (ev.code === 'KeyW') { action = 'closeActive'; key = 'w'; }
          else if (ev.code === 'KeyL') { action = 'focusAddress'; key = 'l'; }
          else if (ev.code === 'KeyD') { action = 'focusAddress'; key = 'd'; }
          else if (ev.code === 'KeyR') { action = 'reload'; key = 'r'; }
          else if (ev.code === 'KeyB') { action = ev.shiftKey ? 'bookmarkPage' : 'openBookmarks'; key = 'b'; }
          else if (ev.code === 'KeyH') { action = 'openHistory'; key = 'h'; }
          else if (ev.code === 'KeyJ') { action = 'openDownloads'; key = 'j'; }
          else if (ev.code === 'ArrowLeft') action = 'back';
          else if (ev.code === 'ArrowRight') action = 'forward';
          else if (ev.code === 'Home') action = 'home';
          else if (ev.code === 'PageDown') action = 'nextTab';
          else if (ev.code === 'PageUp') action = 'prevTab';
          else if (/^Digit[1-9]$/.test(ev.code || '')) {
            action = 'activateAt';
            index = Number(ev.code.slice(5));
            key = String(index);
          }
        }
        if (!action || (key && hasAccesskey(key))) return;
        if (forward(action, index)) {
          ev.preventDefault();
          ev.stopPropagation();
        }
      }, true);
      /* The mouse back / forward buttons: their default action would
       * traverse this frame's own history, so it is always stopped,
       * and the traversal is the shell's. Acting on auxclick matches
       * the interface's own handling of the same buttons. */
      o.addEventListener('mousedown', function (ev) {
        if (ev.isTrusted && (ev.button === 3 || ev.button === 4)) {
          ev.preventDefault();
        }
      }, true);
      o.addEventListener('mouseup', function (ev) {
        if (ev.isTrusted && (ev.button === 3 || ev.button === 4)) {
          ev.preventDefault();
        }
      }, true);
      o.addEventListener('auxclick', function (ev) {
        if (!ev.isTrusted || (ev.button !== 3 && ev.button !== 4)) return;
        ev.preventDefault();
        if (forward(ev.button === 3 ? 'back' : 'forward', null)) {
          ev.stopPropagation();
        }
      }, true);
    });

    /* ---- window.opener --------------------------------------------------- */
    /*
     * When the bridge supplies an opener handle for this tab
     * (openerHandle(win) -> { postMessage, closed } | null), window.opener is a facade
     * over it exposing postMessage and closed and nothing else: the
     * opener tab's location, document and name stay unreachable, and
     * delivery - including the targetOrigin check against the
     * opener document actually present - is the bridge's, as it is
     * for a window.open handle. That is the part of the opener
     * relationship an OAuth-style popup needs to report back.
     * Without a handle, window.opener stays null.
     */
    install(function () {
      if (!shell || !isTabTop() || typeof shell.openerHandle !== 'function') return;
      var handle = null;
      try {
        handle = callShell('openerHandle', [o]);
      } catch (err) {
        return;
      }
      if (!handle || typeof handle.postMessage !== 'function') return;
      var facade = {};
      Object.defineProperties(facade, {
        postMessage: {
          value: function (message, targetOrigin, transfer) {
            if (targetOrigin !== undefined &&
                typeof targetOrigin !== 'string' &&
                !(targetOrigin && typeof targetOrigin === 'object')) {
              throw pageError(new o.TypeError('targetOrigin must be a string'));
            }
            callHost(handle.postMessage, handle,
              [message, targetOrigin, transfer]);
          }
        },
        closed: {
          get: function () {
            try {
              return !!callHost(function () { return handle.closed; }, null, []);
            } catch (err) {
              return true;
            }
          },
          enumerable: true
        },
        opener: { get: function () { return null; } },
        self: { get: function () { return facade; } },
        window: { get: function () { return facade; } }
      });
      try { Object.preventExtensions(facade); } catch (err) { /* ignore */ }
      /* The native opener is replaceable: a page assigning
       * window.opener (an OAuth page clearing it, say) reads its own
       * value back. The Scramjet property name answers the same. */
      var replaced = false;
      var replacement = null;
      ['opener', '$scramjet__opener'].forEach(function (key) {
        try {
          Object.defineProperty(o, key, {
            get: function () { return replaced ? replacement : facade; },
            set: function (value) {
              replaced = true;
              replacement = value;
            },
            enumerable: true,
            configurable: true
          });
        } catch (err) { /* this name stays as it was */ }
      });
    });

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
            /* A copy: the patch holds it in a closure in the page
             * realm, and the shell's list must not be reachable or
             * mutable through it. */
            permissionFeatures: Y.config.PERMISSION_FEATURES.slice(),
            codecEncode: Y.urlCodec.encode,
            codecDecode: Y.urlCodec.decode,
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
