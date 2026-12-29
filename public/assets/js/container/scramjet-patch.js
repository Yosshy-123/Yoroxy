/*
 * The Yoroxy patch for proxied pages, as a Scramjet plugin.
 *
 * Scramjet itself rewrites URLs, masks top/parent/frameElement inside the
 * proxy and follows meta refresh. What it does not do is route "open a new
 * tab / window" requests into this shell's tab bar. That is this file:
 *
 *   - link and form targets (_blank, named, _top, _parent) and modifier /
 *     middle clicks open shell tabs instead of real browser windows,
 *     a detached link's click() included, and a sandboxed frame's
 *     restrictions (top navigation, pop-ups, forms, downloads,
 *     modals) are enforced here from the tokens the plugin hands
 *     over, since the vendor table takes the sandbox attribute off;
 *   - a meta refresh in any frame is followed as a replace
 *     navigation of that frame;
 *   - window.open / window.close / history.back|forward|go of a tab's top
 *     document go through the shell bridge (__yoroxyShell);
 *   - a worker the page starts has its WebSockets relayed through
 *     this document over a transferred MessagePort, since the
 *     worker itself has no transport;
 *   - powerful-feature requests (camera, microphone, location, clipboard
 *     read, payment, notifications, devices, credentials, ...) ask the
 *     shell through the bridge and only reach the native API when the
 *     shell allows that request, apart from the low-risk requests the
 *     permission section allows for the document session;
 *   - a click on a download-attribute link (blob: / data:, or same-origin
 *     http(s)) is fetched through the proxy and handed to the shell to
 *     save, because a browser download request bypasses the service
 *     worker that would route the proxied URL; external schemes need a
 *     trusted click (an
 *     unknown scheme also needs the shell's confirmation), and events
 *     the shell names for the user (a clipboard write, fullscreen, a
 *     download, a blocked opaque-origin navigation, a suppressed
 *     dialog, a fragment standing in plain text in the proxied URL)
 *     are reported to it through the bridge's notify method;
 *   - alert / confirm / prompt name the real site in the message and
 *     are suppressed while the document is hidden, and a
 *     background tab's document reads hidden with
 *     visibilitychange on each switch, as a browser tab's does;
 *   - shell shortcuts pressed inside the page (the Alt-based chords,
 *     the Ctrl page zoom, Alt interface zoom and find chords and
 *     F3 of ui/shortcuts.js, F5,
 *     an Escape the page did not claim, and the mouse back /
 *     forward buttons) are forwarded to the shell;
 *   - a document's window.name is the name the page gave its frame
 *     (the tab's claimed name at the top), never a frame's internal
 *     name;
 *   - window.opener, when the bridge supplies an opener handle, is a
 *     facade exposing postMessage and closed and nothing else, and
 *     a window.open result is a handle facade whose opener is the
 *     opening document; a message from either tab names that same
 *     facade as its source, and an exact targetOrigin naming the
 *     document in the tab delivers in both directions;
 *   - a window a page can name (parent / top / a sibling or child
 *     frame / an opener / a message source) is the real window only
 *     when it is same-origin with the naming document and neither
 *     side is sandbox-opaque, a tab this document holds a handle
 *     facade for answering that facade instead; otherwise it is
 *     the wrapWindow facade
 *     below, whose document / storage / history getters throw and
 *     whose location setter is sandbox-gated. The vendor descriptor
 *     layer judges the same way, so descriptor routes answer the
 *     judged window too, never the shell.
 *
 * The plugin runs in the shell realm, but the patch itself must run in the
 * proxied page's realm: a function defined in the shell and handed to the
 * page would give the page the shell realm's Function constructor. So
 * yoroxyPagePatch below is written as a self-contained function, serialised
 * with toString(), rewritten like a page script (its location / parent
 * accesses stand judged) and evaluated in the page realm. `boot` carries
 * plain data, the shell bridge object (whose methods validate everything
 * they get) and a few host-realm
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
   *   { shell, framePrefix, appOrigin, tabTop, isTopLevel,
   *     ancestorOrigins, permissionFeatures,
   *     sandboxRestrictions, delegationDeniedFeatures,
   *     aboutDocument, documentBaseUrl,
   *     initialWindowName, mintedFrameName,
   *     nativeSetAttribute, nativeGetAttribute,
   *     nativeRemoveAttribute, nativeGetAttributeNames, getLocation,
   *     getParent, judgeWindow, registerWindowFacade, tabIdOfWindow,
   *     isSandboxOpaque, getFrames,
   *     nativePostMessage, handlePostMessage,
   *     nativeAssign,
   *     nativeReplace, setHash, codecEncode,
   *     codecDecode, nativeCssSetProperty, nativeCssGetPropertyValue,
   *     workerTransportToken, workerWrapState }
   * sandboxRestrictions is one token list per sandboxed ancestor frame
   * (the frame element's own sandbox attribute and each sandboxed
   * frame above it, up to the tab's top document), plus the lists
   * the tab itself inherited from a sandboxed opener: the vendor
   * table takes the sandbox attribute off the element, so the
   * restrictions it named are enforced here instead of natively.
   * aboutDocument says this document's address is an about: one
   * (about:blank, about:srcdoc): it stands on its embedder, so its
   * navigation is judged by its sandbox restrictions alone, and
   * documentBaseUrl is the nearest proxied ancestor's real address,
   * the base its relative references resolve against.
   * delegationDeniedFeatures names the features an ancestor frame's
   * allow list denies outright ('none') and the delegation features
   * a cross-origin embedding did not delegate to this document,
   * collected the same way, so a request for one is refused without
   * a shell prompt even in a browser with no permissions-policy
   * object to read. autoplayAllowed says audible autoplay stands
   * before interaction in this document (the user interacted with
   * this real origin earlier in the shell, or every cross-origin
   * embedding delegated autoplay).
   * initialWindowName is the nested frame's page-visible
   * window.name as its document starts (the name the page gave
   * the frame, or one an earlier document of the frame set;
   * '' when the frame's name is the controller's minted
   * internal name, which mintedFrameName then carries for the
   * native write-back, or null when there is none).
   * ancestorOrigins is the real origin of each ancestor document
   * up to the tab's top document ('null' for a sandboxed-opaque
   * ancestor), the list location.ancestorOrigins answers; the
   * shell above the tab is not in it, as a top-level document's
   * list is empty in a browser tab.
   * appOrigin is this app's own origin, where the browser holds
   * the blobs a document creates: an about: document's judged
   * location origin is 'null', so a blob address the patch hands
   * to an element or the browser there names appOrigin instead.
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
    /* Claim the document before installing anything: if the patch
     * throws part-way, the plugin must not run it again on this
     * document and double-register its wrappers and listeners over
     * the part that installed. A failure before this point (the
     * eval never entered) leaves the document unclaimed and the
     * retry the plugin intends still possible. */
    if (boot.markInstalled) boot.markInstalled();

    /* The document this install stands for. Touching a frame
     * before its document commits installs the patch in the
     * initial about:blank document too, and that install's
     * window listeners survive the navigation into the committed
     * document, whose own install then stands beside them. The
     * stale install's boot describes the blank document and its
     * embedder, not the page now standing, so its link and form
     * listeners stand down once the window's document is no
     * longer theirs; without that, both installs plan one
     * submission and a POST into a new tab is prepared twice,
     * the second re-point encoding the first's proxied action
     * again. */
    var patchDocument = o.document;

    var shell = boot.shell || null;
    var framePrefix = boot.framePrefix || '';
    var appOrigin = boot.appOrigin || null;
    var tabTop = boot.tabTop || o;
    /* The cookie context the plugin judged for this document: the
     * origin a navigation this document starts is initiated by,
     * the tab top document's origin, and whether this document
     * stands in a third-party context (embedded cross-site, or
     * nested under a cross-site frame), where a browser carries
     * SameSite=None with Secure only. */
    var cookieInitiatorOrigin = boot.initiatorOrigin || null;
    var cookieTopOrigin = boot.topOrigin || null;
    var cookieThirdParty = !!boot.cookieThirdParty;
    var nativeSetAttr = boot.nativeSetAttribute
      ? function (el, name, value) { return callHost(boot.nativeSetAttribute, null, [el, name, value]); }
      : null;
    var nativeGetAttr = boot.nativeGetAttribute
      ? function (el, name) { return callHost(boot.nativeGetAttribute, null, [el, name]); }
      : null;
    var nativeRemoveAttr = boot.nativeRemoveAttribute
      ? function (el, name) { return callHost(boot.nativeRemoveAttribute, null, [el, name]); }
      : null;
    var nativeAttrNames = boot.nativeGetAttributeNames
      ? function (el) { return callHost(boot.nativeGetAttributeNames, null, [el]); }
      : null;
    /* The native descriptor read: the page realm's
     * Object.getOwnPropertyDescriptor answers a guarded window
     * key through the vendor descriptor layer, which reads the
     * property itself - the parent/frames getters below would
     * recurse through it without bound. */
    var nativeDescriptor = boot.nativeGetOwnPropertyDescriptor
      ? function (obj, key) {
          return callHost(boot.nativeGetOwnPropertyDescriptor,
            null, [obj, key]);
        }
      : null;
    // Scramjet rewrites .location / .parent accesses in this source too
    // (computed ones included), so the real accesses arrive via boot.
    var getLocation = function (obj) { return callHost(boot.getLocation, null, [obj]); };
    var getParent = function (obj) { return callHost(boot.getParent, null, [obj]); };
    /* The vendor window judge (scramjet.js module 3680): the real
     * window when this document may reach it, the wrapWindow facade
     * registered below when it may not. */
    var judgeWindow = boot.judgeWindow
      ? function (w) { return callHost(boot.judgeWindow, null, [w]); }
      : function (w) { return w; };
    /* The shell tab a tab-frame window stands in now, or null
     * when it stands in none (a pooled frame between tabs): a
     * handle facade registered for a window is that tab's only
     * while the window still stands in it, or in no tab yet. */
    var tabIdOfWindow = boot.tabIdOfWindow
      ? function (w) { return callHost(boot.tabIdOfWindow, null, [w]); }
      : function () { return null; };
    /* The real child-frame list of a window: this window's own
     * frames property answers the facade (below), so internal
     * walks read the native list through boot. */
    var getFrames = boot.getFrames
      ? function (w) { return callHost(boot.getFrames, null, [w]); }
      : function (w) { return w.frames; };
    /* A native postMessage call: a member call in this source is
     * rewritten through the vendor wrappostmessage, which would
     * envelope an already-enveloped message a second time. */
    var nativePostMessage = boot.nativePostMessage
      ? function (w, message, target, transfer) {
          return callHost(boot.nativePostMessage, null,
            [w, message, target, transfer]);
        }
      : function (w, message, target, transfer) {
          return w.postMessage(message, target, transfer);
        };
    /* A shell handle's postMessage, called from the host side:
     * a member access in this source is rewritten through the
     * vendor wrappostmessage, which would envelope an
     * already-enveloped message a second time. */
    var handlePostMessage = boot.handlePostMessage
      ? function (handle, message, target, transfer) {
          return callHost(boot.handlePostMessage, null,
            [handle, message, target, transfer]);
        }
      : function (handle, message, target, transfer) {
          return handle.postMessage(message, target, transfer);
        };
    var nativeAssign = boot.nativeAssign
      ? function (w, url) { return callHost(boot.nativeAssign, null, [w, url]); }
      : null;
    var nativeReplace = boot.nativeReplace
      ? function (w, url) { return callHost(boot.nativeReplace, null, [w, url]); }
      : null;
    var registerTabVisibility = boot.registerTabVisibility
      ? function (listener) {
          return callHost(boot.registerTabVisibility, null, [listener]);
        }
      : null;
    var codecEncode = function (url) { return callHost(boot.codecEncode, null, [url]); };
    var codecDecode = function (encoded) { return callHost(boot.codecDecode, null, [encoded]); };
    /* The scramjet-attr-* stash form, mirroring the vendor patch in
     * scramjet.js: '~x:' plus the value's UTF-8 bytes XORed with the
     * same xorshift32 keystream the URL codec uses, seeded from the
     * length and a random nonce, as unpadded base64url. Every stash
     * value is stored this way - a relative value and a script's
     * source included - so no plain base64 decode of a stash reads
     * back the original. Obfuscation, not encryption, as the codec. */
    var STASH_ALPHABET =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    function stashKeystream(bytes, nonce) {
      var state = (0x9e3779b9 ^ Math.imul(bytes.length, 0x85ebca6b)) >>> 0;
      for (var i = 0; i < 5; i++) {
        state = Math.imul(state ^ nonce[i], 0x01000193) >>> 0;
      }
      if (!state) state = 0x9e3779b9;
      for (var j = 0; j < bytes.length; j++) {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        state >>>= 0;
        bytes[j] ^= (state >>> 16) & 0xff;
      }
    }
    var stashEncoder = new o.TextEncoder();
    var stashNoncePool = null;
    var stashNonceAt = 0;
    function stashEncode(value) {
      var bytes = stashEncoder.encode(String(value));
      var nonce = new o.Uint8Array(5);
      try {
        /* Five fresh random bytes per stash, consumed from a
         * refilled pool: a getRandomValues call per attribute
         * dominated bulk DOM writes. */
        if (!stashNoncePool || stashNonceAt + 5 > stashNoncePool.length) {
          stashNoncePool = new o.Uint8Array(5100);
          o.crypto.getRandomValues(stashNoncePool);
          stashNonceAt = 0;
        }
        nonce.set(stashNoncePool.subarray(stashNonceAt, stashNonceAt + 5));
        stashNonceAt += 5;
      } catch (err) {
        stashNoncePool = null;
        for (var i = 0; i < 5; i++) {
          nonce[i] = Math.floor(Math.random() * 256);
        }
      }
      stashKeystream(bytes, nonce);
      var all = new o.Uint8Array(5 + bytes.length);
      all.set(nonce);
      all.set(bytes, 5);
      var out = '~x:';
      for (var k = 0; k < all.length; k += 3) {
        var a = all[k];
        var b = k + 1 < all.length ? all[k + 1] : 0;
        var c = k + 2 < all.length ? all[k + 2] : 0;
        out += STASH_ALPHABET[a >> 2] +
          STASH_ALPHABET[((a & 3) << 4) | (b >> 4)];
        if (k + 1 < all.length) {
          out += STASH_ALPHABET[((b & 15) << 2) | (c >> 6)];
        }
        if (k + 2 < all.length) out += STASH_ALPHABET[c & 63];
      }
      return out;
    }
    function stashDecode(value) {
      if (typeof value !== 'string' || value.indexOf('~x:') !== 0) {
        return value;
      }
      try {
        var text = value.slice(3);
        if (text.length % 4 === 1) return value;
        var bytes = new o.Uint8Array((text.length * 6) >> 3);
        var used = 0;
        var acc = 0;
        var bits = 0;
        for (var i = 0; i < text.length; i++) {
          var v = STASH_ALPHABET.indexOf(text[i]);
          if (v < 0) return value;
          acc = (acc << 6) | v;
          bits += 6;
          if (bits >= 8) {
            bits -= 8;
            bytes[used++] = (acc >> bits) & 0xff;
          }
        }
        if (used < 5 || (bits && (acc & ((1 << bits) - 1)) !== 0)) {
          return value;
        }
        var payload = bytes.slice(5, used);
        stashKeystream(payload, bytes.slice(0, 5));
        return new o.TextDecoder('utf-8',
          { fatal: true, ignoreBOM: true }).decode(payload);
      } catch (err) {
        return value;
      }
    }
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
     * download-failed / opaque-navigation-blocked / dialog-suppressed /
     * plaintext-fragment. A failed download carries its filename
     * suggestion as detail; a suppressed dialog its type as detail;
     * nothing else about the page crosses. A successful download is
     * reported by the shell itself when it saves the fetched blob
     * (saveDownload on the bridge). The shell derives the tab and the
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



    /* ---- frame topology ------------------------------------------------ */
    // The tab's top document is the frame the shell created; Scramjet tells
    // us whether this document is it. For nested frames, parent/top are the
    // proxied ancestors (Scramjet masks the shell out of the chain).
    function isTabTop() {
      return boot.isTopLevel || tabTop === o;
    }

    /* An opaque-origin document (a data: document, a sandboxed
     * frame without allow-same-origin) is opaque for identity:
     * permissions, URL reads and dialog headings judge it so. The
     * vendor origin trap answers 'null' for every about: document
     * too - a srcdoc frame's address has no origin of its own -
     * sandboxed or not, so identity alone cannot judge its
     * navigation: an about: document stands on its embedder and
     * its restrictions arrive in boot.sandboxRestrictions, as a
     * sandboxed src frame's do, and the sandbox tokens alone
     * decide its pop-ups and top navigation, as a browser's do.
     * Only an opaque document that is not an about: document
     * (boot.aboutDocument, the plugin below) gets no new tabs
     * and no top navigation at all. */
    function isOpaque() {
      try { return o.origin === 'null'; } catch (err) { return true; }
    }
    function opaqueNavigation() {
      return isOpaque() && !boot.aboutDocument;
    }

    /* The sandbox restrictions on this document: one token list per
     * sandboxed ancestor frame. A capability stands only when every
     * list allows it, as the sandboxing flags accumulate down the
     * frame tree. allow-scripts is not judged here - the document
     * already runs scripts same-origin, which is what lets the
     * proxy work at all - so a frame sandboxed without
     * allow-scripts still runs its scripts. allow-same-origin is
     * judged by the plugin for storage and cookies
     * (__yoroxySandboxOpaque) and by the vendor window judge for
     * DOM access: a document under a list without it reaches its
     * embedder only through the facade. Every other named
     * restriction is enforced at the points below. */
    var sandboxRestrictions = Array.isArray(boot.sandboxRestrictions)
      ? boot.sandboxRestrictions : [];
    function sandboxAllows(token) {
      for (var i = 0; i < sandboxRestrictions.length; i++) {
        var list = sandboxRestrictions[i];
        if (!Array.isArray(list) || list.indexOf(token) === -1) return false;
      }
      return true;
    }
    /* Top navigation under the sandbox tokens: allow-top-navigation
     * outright, allow-top-navigation-by-user-activation only with a
     * trusted gesture behind the request or transient activation
     * standing (a script click inside a real click's handler). */
    function sandboxTopNavigationAllowed(trusted) {
      if (sandboxAllows('allow-top-navigation')) return true;
      if (!sandboxAllows('allow-top-navigation-by-user-activation')) {
        return false;
      }
      if (trusted) return true;
      try {
        return !!(o.navigator && o.navigator.userActivation &&
          o.navigator.userActivation.isActive);
      } catch (err) { return false; }
    }
    function sandboxPopupAllowed() {
      return sandboxAllows('allow-popups');
    }
    /* This document stands sandbox-opaque (a list without
     * allow-same-origin): its own requests carry no cookies, an
     * Origin of "null", no Referer and a cross-site fetch site,
     * which the vendor judge reads off the $so mark on the
     * address (vendor/scramjet/UPSTREAM.md). A navigation into
     * a new top-level context (a pop-up tab, the tab's top
     * document) is the $so=3 form instead: the same opaque
     * initiator headers, but the top-level cookie set a browser
     * sends there. */
    function sandboxOpaqueDocument() {
      return sandboxRestrictions.some(function (list) {
        return Array.isArray(list) &&
          list.indexOf('allow-same-origin') === -1;
      });
    }
    /* The restrictions a pop-up this document opens inherits:
     * every sandbox list on it that does not name
     * allow-popups-to-escape-sandbox, as a browser carries the
     * sandboxing flags into the auxiliary context. The shell
     * tab the pop-up becomes stands under them from its first
     * document (bridge-proxy.js, the plugin below). */
    function popupSandboxRestrictions() {
      var out = [];
      sandboxRestrictions.forEach(function (list) {
        if (Array.isArray(list) &&
            list.indexOf('allow-popups-to-escape-sandbox') === -1) {
          out.push(list.slice());
        }
      });
      return out;
    }
    /* The reason a blocked plan carries: an opaque origin is named to
     * the user through the shell, a sandbox restriction is the site's
     * own embedding choice and stays silent, as a browser's is. */
    function blockedReason() {
      return opaqueNavigation() ? 'opaque' : 'sandbox';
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
    // action getters are hooked by Scramjet to report real URLs. An
    // about: document's baseURI is its own address, which no relative
    // reference resolves against; it stands on its embedder's base
    // instead (boot.documentBaseUrl, the plugin below), as a browser
    // resolves a srcdoc document's references against its embedder.
    function toAbsolute(raw) {
      try {
        var base = o.document.baseURI;
        if (!/^https?:\/\//i.test(base) && boot.documentBaseUrl) {
          base = boot.documentBaseUrl;
        }
        var u = new URL(String(raw), base);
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

    /* The origin a blob: address names, or null when it names
     * none a URL parser reads. An opaque origin's blob names
     * "null", as the address handed out for one does. */
    function blobEmbeddedOrigin(text) {
      try {
        return new URL(text.slice(5)).origin;
      } catch (err) {
        return /^blob:null\//i.test(text) ? 'null' : null;
      }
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
    /* The site a real URL stands on, scheme included, judged by
     * the vendor cookie judge's own registrable-domain rule
     * (Public Suffix List included), handed over through boot so
     * the list stands in scramjet.js alone. Without it the origin
     * itself stands as the site, which judges a subdomain
     * navigation third-party rather than first-party. */
    function cookieSiteOf(u) {
      return boot.siteOfOrigin
        ? callHost(boot.siteOfOrigin, null, [u.origin])
        : u.origin;
    }

    /* `subframe` marks a navigation of a nested frame: the vendor
     * judge then carries cookies as a browser carries them into
     * a subframe, never the Lax set a top-level navigation gets.
     * Every target names this document's origin as its initiator
     * in codec form, and a third-party context as $tp=1, so the
     * judge needs neither the frame being navigated nor a plain
     * real URL in the query. */
    function proxiedTarget(url, prefix, subframe, referrerPolicy,
        opaqueMark, referrerSource) {
      var u = new URL(url);
      var hash = u.hash;
      u.hash = '';
      var params = [];
      if (cookieInitiatorOrigin) {
        params.push('$io=' + codecEncode(cookieInitiatorOrigin));
      }
      if (subframe) params.push('$iframe=1');
      var third = cookieThirdParty;
      if (!third && subframe && cookieTopOrigin) {
        try {
          third = cookieSiteOf(new URL(cookieTopOrigin)) !==
            cookieSiteOf(u);
        } catch (err) { /* no top origin to judge against */ }
      }
      if (third) params.push('$tp=1');
      /* An address this patch writes for a sandbox-opaque
       * document carries its mark, as an address the vendor
       * rewriting writes in that document does; without it a
       * form GET or a meta refresh the patch plans itself went
       * out with the site's cookies and a same-origin fetch
       * site. A caller naming another top-level context passes
       * the $so=3 form, or no mark where the destination is
       * not this document's to judge. */
      var mark = opaqueMark === undefined
        ? (sandboxOpaqueDocument() ? '1' : null) : opaqueMark;
      if (mark) params.push('$so=' + mark);
      /* The referrer policy stands as $rfp and the referrer
       * source as $rfs in codec form: a navigation into a frame
       * other than this one is judged by this document, never
       * by the document standing in the destination frame,
       * which the vendor judge would otherwise read as the
       * client. An empty source names no referrer. */
      if (referrerPolicy) params.push('$rfp=' + referrerPolicy);
      if (typeof referrerSource === 'string') {
        params.push('$rfs=' +
          (referrerSource ? codecEncode(referrerSource) : ''));
      }
      /* Absolute on this app's origin, never a bare path: a
       * page base naming the real origin would resolve a
       * relative proxied address against that origin and send
       * the request there directly. */
      var origin = '';
      try {
        var appOrigin = getLocation(o).origin;
        if (appOrigin && appOrigin !== 'null') origin = appOrigin;
      } catch (err) { /* the path form stands */ }
      return origin + (prefix || framePrefix) + codecEncode(u.href) +
        (params.length ? '?' + params.join('&') : '') +
        (hash ? '#' + codecEncode(hash.slice(1)) : '');
    }

    /* A fragment in proxied form read back as the real fragment, in
     * its serialised form. Fragment position only: a literal leading
     * '~' is fragment text (a page script assigning location.hash
     * writes it unencoded), never the encoded-URL marker, and only
     * the codec's leading escapes are read back: %7E as '~', and
     * %257E / %25257E ... one level (url-codec.js). */
    function decodeFragment(frag) {
      if (frag.slice(0, 3) === '%7E') return '~' + frag.slice(3);
      return /^%25(?:25)*7E/.test(frag) ? '%' + frag.slice(3) : frag;
    }

    /* The real URL inside a proxied location href, or null when the
     * href is not under this tab's frame prefix. */
    function decodeProxied(href) {
      var u = new URL(href);
      if (!framePrefix || u.pathname.indexOf(framePrefix) !== 0) return null;
      return new URL(codecDecode(u.pathname.slice(framePrefix.length)) +
        (u.hash ? '#' + decodeFragment(u.hash.slice(1)) : ''));
    }

    /* This document as a navigation's referrer source: its own
     * real address, or for an about: document (srcdoc,
     * about:blank) its embedder's, which is the origin it
     * stands on. A sandbox-opaque document names none. */
    function navigationReferrerUrl() {
      if (sandboxOpaqueDocument()) return '';
      var here = currentRealUrl();
      if (here && /^https?:$/.test(here.protocol)) return here.href;
      return boot.documentBaseUrl || '';
    }

    // Navigate a frame of this tab to a real URL.
    function navigateWindow(w, url, referrerPolicy) {
      var target = proxiedTarget(url, null, w !== tabTop, referrerPolicy,
        sandboxOpaqueDocument()
          ? (w === tabTop && w !== o ? '3' : '1') : null,
        navigationReferrerUrl());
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

    // Replace-navigate a frame of this tab to a real URL.
    function navigateWindowReplace(w, url) {
      var target = proxiedTarget(url, null, w !== tabTop, null,
        sandboxOpaqueDocument()
          ? (w === tabTop && w !== o ? '3' : '1') : null,
        navigationReferrerUrl());
      try {
        if (nativeReplace) nativeReplace(w, target);
        else if (nativeAssign) nativeAssign(w, target);
        else w.location.replace(target);
      } catch (err) {
        navigateWindow(w, url);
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

    /* 'blocked': the request is swallowed (opaque origin, or a
     * sandbox restriction without the token that allows it).
     * trusted is the gesture behind the request, for
     * allow-top-navigation-by-user-activation. */
    function resolveMode(t, noopener, trusted) {
      if (t.kind === 'self' || !shell) return 'self';
      switch (t.kind) {
        case 'blank':
          return opaqueNavigation() || !sandboxPopupAllowed() ? 'blocked' : 'fg';
        case 'named': {
          if (opaqueNavigation()) return 'blocked';
          /* noopener / noreferrer sever only a context the
           * navigation creates: a frame already standing under
           * the name is navigated as it stands, as a browser
           * navigates it, cookies and headers included. */
          var found = findNavigableFrameByName(t.name);
          if (found === tabTop && !isTabTop()) {
            return sandboxTopNavigationAllowed(trusted)
              ? 'named' : 'blocked';
          }
          if (found) return 'named';
          /* No frame of this tab carries the name: the shell tab
           * that claimed it is reused, or a new tab claims it
           * (runPlan / prepareFormTarget). A noopener target
           * claims nothing and opens unnamed, as window.open
           * with noopener does. */
          return sandboxPopupAllowed()
            ? (noopener ? 'fg' : 'named') : 'blocked';
        }
        case 'top':
          if (isTabTop()) return 'self';
          return opaqueNavigation() || !sandboxTopNavigationAllowed(trusted)
            ? 'blocked' : 'top';
        case 'parent':
          if (isTabTop()) return 'self';
          if (opaqueNavigation()) return 'blocked';
          if (getParent(o) === tabTop &&
              !sandboxTopNavigationAllowed(trusted)) return 'blocked';
          return 'parent';
      }
      return 'self';
    }

    /* The frame of this tab a named target may navigate: a
     * sandboxed document reaches only itself, its descendants
     * and (by the top-navigation tokens, judged by the
     * caller) the tab's top document by name; a named frame
     * outside that subtree is a new browsing context in a
     * browser, never the sibling frame standing there, so it
     * is not found here and the pop-up rules decide instead. */
    function findNavigableFrameByName(name) {
      var found = findFrameByName(name);
      if (!found || !sandboxRestrictions.length ||
          found === o || found === tabTop) return found;
      for (var w = found; w && w !== tabTop;) {
        var parent = getParent(w);
        if (!parent || parent === w) break;
        if (parent === o) return found;
        w = parent;
      }
      return null;
    }

    function findFrameByName(name) {
      var queue = [tabTop];
      for (var head = 0; head < queue.length; head++) {
        var w = queue[head];
        try {
          if (w.name === name) return w;
          var childFrames = getFrames(w);
          for (var i = 0; i < childFrames.length; i++) queue.push(childFrames[i]);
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
      if (opaqueNavigation() || !shell || !sandboxPopupAllowed()) return null;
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
          sandboxOpaque: sandboxOpaqueDocument(),
          userActivated: userActivated,
          source: source,
          sandboxRestrictions: popupSandboxRestrictions()
        }]);
      } catch (err) {
        navigateWindow(o, url);
        return null;
      }
    }

    function openNamed(url, name, source, flags) {
      var frame = findNavigableFrameByName(name);
      if (frame) {
        /* A form's rel=noreferrer does not suppress the
         * Referer into a frame already standing, as a
         * browser sends it there; a link's does. */
        navigateWindow(frame, url,
          flags && flags.noreferrer && !flags.form
            ? 'no-referrer' : null);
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
          /* A modifier click on a named target keeps the name:
           * the tab it opens (in the background for Ctrl) claims
           * it, and a later plain click reuses that tab. */
          openInShell(plan.url, plan.mode === 'fg', plan.name || null,
            plan.source, plan);
          return;
        case 'named':
          openNamed(plan.url, plan.name, plan.source, plan);
          return;
        case 'top':
          if (!opaqueNavigation() &&
              sandboxTopNavigationAllowed(plan.source === 'link')) {
            navigateWindow(tabTop, plan.url,
              plan.noreferrer && !plan.form ? 'no-referrer' : null);
          }
          return;
        case 'parent':
          if (getParent(o) !== tabTop ||
              sandboxTopNavigationAllowed(plan.source === 'link')) {
            navigateWindow(getParent(o), plan.url,
              plan.noreferrer && !plan.form ? 'no-referrer' : null);
          }
          return;
        default:
          navigateWindow(o, plan.url);
      }
    }

    /* ---- links (<a>, <area>, SVG <a>) ---------------------------------- */
    var pending = new WeakMap();
    /* The temporary link triggerExternal clicks after the shell
     * confirms an external scheme: its click is synthetic, so without
     * this mark the external-scheme plan below would block the very
     * navigation the user just confirmed. Only this patch adds an
     * element here, and it is removed right after the click. */
    var externalTriggerLinks = new WeakSet();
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


    /* An image address the browser itself fetches outside the page's
     * own requests - a notification icon / badge / image, media
     * session artwork. Such a fetch does not go through the service
     * worker: handed a real address, the browser requests it
     * directly, outside the proxy; handed a relative or proxied
     * address, it resolves it against the proxy origin and requests
     * the real path and query in plain form there, which the server
     * does not hold either. So the image is fetched here, through
     * the proxy as the page's own fetch is, and handed over as a
     * data: address, which fetches nothing and outlives the page
     * (a blob: address would die with it, and a notification can
     * outlive its page). The price is the whole image in memory,
     * base64 and all, as with an embed/object load. A data: address
     * the page gave stands; a blob: address is put on the proxy
     * origin, where the browser holds it (the vendor createObjectURL
     * names the real origin). An address in proxied form is read
     * back to the real one it names. Anything else - another scheme,
     * an address that does not resolve, a fetch that fails - is
     * dropped (null) rather than handed over to be fetched as
     * written. Resolved images are cached by real address for the
     * document's life, so artwork a page sets again is not fetched
     * again. */
    /* A blob address in the form the browser holds it, on the
     * app origin: the vendor createObjectURL names the real
     * origin, and in an about: document - whose judged origin
     * is 'null' - it names 'null', a form that loads nothing
     * and does not parse as a URL inside the blob: either. The
     * pathname is the blob's identity either way; only the
     * origin it stands on changes. Null when the address is
     * not of that form. */
    function nativeBlobAddress(address) {
      var match = /^blob:(?:https?:\/\/[^/]+|null)(\/.*)$/.exec(address);
      if (!match) return null;
      var origin = getLocation(o).origin;
      if (!origin || origin === 'null') origin = appOrigin;
      return origin ? 'blob:' + origin + match[1] : null;
    }
    var browserImageCache = Object.create(null);
    /* The real http(s) address a value names, or null. */
    function realImageUrl(value) {
      try {
        var app = new URL(value, getLocation(o).href);
        if (framePrefix && app.origin === getLocation(o).origin &&
            app.pathname.indexOf(framePrefix) === 0) {
          var decoded = decodeProxied(app.href);
          if (decoded) return decoded.href;
        }
      } catch (err) { /* judged against the real base below */ }
      return toAbsolute(value);
    }
    /* A value the browser may fetch as it stands, with no fetch of
     * ours: a data: address, or a blob: address on the proxy
     * origin. Undefined when the image must be fetched first, null
     * when it must be dropped. */
    function immediateBrowserImage(value) {
      var scheme = schemeOf(value);
      if (scheme === 'data:') return value;
      if (scheme === 'blob:') {
        /* Only this site's blob stands: every blob is held on
         * the proxy origin, so one naming another site would
         * hand that site's image to the browser to fetch. */
        var here = currentRealUrl();
        if (!here || blobEmbeddedOrigin(value) !== here.origin) {
          return null;
        }
        return nativeBlobAddress(value);
      }
      return undefined;
    }
    function browserImageUrl(value) {
      if (value == null || value === '') return o.Promise.resolve(null);
      var text = String(value);
      var immediate = immediateBrowserImage(text);
      if (immediate !== undefined) return o.Promise.resolve(immediate);
      var real = realImageUrl(text);
      if (!real) return o.Promise.resolve(null);
      if (browserImageCache[real]) return browserImageCache[real];
      var fetched;
      try {
        /* credentials include, as an <img> load of the same
       * address carries the site's cookies cross-origin too;
       * a sandbox-opaque document's fetch is judged by the
       * vendor cookie layer and carries none. */
      fetched = o.fetch(real, { credentials: 'include' });
      } catch (err) {
        return o.Promise.resolve(null);
      }
      var resolved = o.Promise.resolve(fetched).then(function (response) {
        if (!response || !response.ok) return null;
        var essence = String(
          response.headers.get('content-type') || '')
          .split(';')[0].trim().toLowerCase();
        return response.blob().then(function (blob) {
          var typed = !blob.type && essence
            ? new o.Blob([blob], { type: essence }) : blob;
          return new o.Promise(function (resolve) {
            var reader = new o.FileReader();
            reader.onload = function () {
              resolve(typeof reader.result === 'string'
                ? reader.result : null);
            };
            reader.onerror = function () { resolve(null); };
            try {
              reader.readAsDataURL(typed);
            } catch (err) {
              resolve(null);
            }
          });
        });
      }).then(null, function () { return null; });
      browserImageCache[real] = resolved.then(function (dataUrl) {
        /* A failure is not cached: the next artwork or notification
         * naming the image tries the fetch again. */
        if (!dataUrl) delete browserImageCache[real];
        return dataUrl;
      });
      return browserImageCache[real];
    }
    /* Notification options as the native call may see them: the tag
     * namespaced by the site's origin, so two sites sharing the
     * proxy origin do not replace each other's notifications (an
     * empty tag stays empty: namespacing it would make every
     * untagged notification replace the last), and the image
     * addresses resolved to data: form (browserImageUrl). The
     * page's own object is not touched. */
    function namespaceNotificationTag(options) {
      var opts = {};
      Object.keys(options || {}).forEach(function (key) {
        opts[key] = options[key];
      });
      var here = currentRealUrl();
      if (here && typeof opts.tag === 'string' && opts.tag) {
        opts.tag = here.origin + '\n' + opts.tag;
      }
      return opts;
    }
    function resolveNotificationOptions(options) {
      var opts = namespaceNotificationTag(options);
      return o.Promise.all(['icon', 'badge', 'image'].map(function (key) {
        if (!(key in opts)) return null;
        return browserImageUrl(opts[key]).then(function (url) {
          if (url == null) delete opts[key];
          else opts[key] = url;
        });
      })).then(function () { return opts; });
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
      var ping = (typeof pingValues !== 'undefined' && pingValues.get(link)) ||
        getAttr.call(link, 'ping');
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
      if (externalTriggerLinks.has(link)) return null;
      var overridden = override && override.holder === link;
      var rawHref = overridden ? override.href : (linkHref(link) || '');
      var linkTarget = overridden ? override.target : elementTarget(link, 'target');
      var scheme = schemeOf(rawHref);
      /* data: / blob: / about: documents are not proxied pages; letting
       * the native click run would put an unpatched document in the
       * tab. A plain click on a data: / blob: link with a download
       * attribute is a download: it is planned here and fetched
       * through the proxy at settle time (startDownload), because the
       * browser's own download request for the rewritten URL bypasses
       * the service worker and reaches the server, which has no such
       * file. A modifier or middle click, and a link without the
       * attribute, stay blocked. */
      if (scheme === 'data:' || scheme === 'blob:' || scheme === 'about:') {
        /* A modifier or middle click names a new tab, and no tab
         * can show a blob: / data: document here, so on a download
         * link it saves the file as a plain click does instead of
         * doing nothing. */
        if ((scheme === 'data:' || scheme === 'blob:') &&
            hasAttr.call(link, 'download') &&
            sandboxAllows('allow-downloads')) {
          return {
            holder: link, attr: 'target', mode: 'download',
            href: rawHref, url: null,
            filename: String(getAttr.call(link, 'download') || ''),
            source: ev.isTrusted ? 'link' : 'script'
          };
        }
        return { holder: link, attr: 'target', mode: 'blocked', reason: 'scheme', url: null, source: 'link' };
      }
      /* A javascript: link runs natively in this frame. With a
       * target naming another context (or a modifier click, which
       * names a new tab) the browser would open a real page for it
       * instead, so that form is planned and swallowed; the script
       * does not run, as it does not run in a new tab either. */
      if (scheme === 'javascript:') {
        if (modifierMode(ev, isAux) ||
            parseTarget(linkTarget).kind !== 'self') {
          return { holder: link, attr: 'target', mode: 'blocked', reason: 'javascript-target', url: null, source: ev.isTrusted ? 'link' : 'script' };
        }
        return null;
      }
      if (scheme && scheme !== 'http:' && scheme !== 'https:') {
        /* An external scheme: only a trusted click reaches it, a
         * known scheme natively, an unknown one after the shell
         * confirms it. The href handed on is the parsed form, as
         * the URL parser reads the attribute. */
        if (!ev.isTrusted) {
          return { holder: link, attr: 'target', mode: 'blocked', reason: 'external', url: null, source: 'script' };
        }
        /* A new-context target is a pop-up whatever the scheme: a
         * sandboxed frame without allow-popups does not get one, and
         * the external hand-off itself needs no new context. */
        if ((modifierMode(ev, isAux) ||
             parseTarget(linkTarget).kind !== 'self') &&
            !sandboxPopupAllowed()) {
          return { holder: link, attr: 'target', mode: 'blocked', reason: 'sandbox', url: null, source: 'link' };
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
      /* A download attribute, same-origin or cross-origin, is planned
       * and fetched through the proxy (startDownload), target
       * included: left native, the browser's download request for the
       * rewritten URL bypasses the service worker, reaches the server
       * as a plain request for a proxied path, and is cancelled on its
       * 404 - and because the rewritten address is same-origin with
       * the proxy, a cross-origin download attribute takes effect
       * there instead of being ignored as it would be on the real
       * site, so it cancels silently rather than navigating. Fetching
       * it here is what the attribute asked for; the price is that a
       * cross-origin download link no longer navigates as it would in
       * a browser. */
      if (hasAttr.call(link, 'download') && !modifierMode(ev, isAux)) {
        if (!sandboxAllows('allow-downloads')) {
          return { holder: link, attr: 'target', mode: 'blocked', reason: 'sandbox', url: null, source: ev.isTrusted ? 'link' : 'script' };
        }
        return {
          holder: link, attr: 'target', mode: 'download',
          href: url, url: url,
          filename: String(getAttr.call(link, 'download') || ''),
          source: ev.isTrusted ? 'link' : 'script'
        };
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
        var modifierPlanMode = !shell ? 'self'
          : (opaqueNavigation() || !sandboxPopupAllowed() ? 'blocked' : mode);
        var modifierTarget = parseTarget(linkTarget);
        return {
          holder: link,
          attr: 'target',
          mode: modifierPlanMode,
          reason: modifierPlanMode === 'blocked' ? blockedReason() : null,
          name: modifierTarget.kind === 'named' ? modifierTarget.name : null,
          url: url,
          noopener: flags.noopener,
          noreferrer: flags.noreferrer,
          source: ev.isTrusted ? 'link' : 'script'
        };
      }
      var t = parseTarget(linkTarget);
      if (t.kind === 'self') {
        /* A self navigation whose cookies or headers a native
         * click would misjudge is planned rather than left
         * native: the rewritten href alone does not say the
         * destination is a subframe, so a third-party frame's
         * self navigation, and a same-site frame's navigation
         * to another site, would be judged as a top-level
         * navigation (the Lax set cross-site, the full set
         * third-party) where a browser sends a subframe's
         * SameSite=None set; an about: document's would name
         * no referrer and its embedder's origin nowhere, and
         * a sandbox-opaque document's would carry no cookies
         * where a browser sends that same set with an Origin
         * of "null". navigateWindow marks the destination a
         * subframe and names this document as the referrer
         * source. A same-site subframe navigation to its own
         * site and a plain top document's stand native: both
         * are judged as a browser judges them already. */
        /* A noreferrer self link is planned for its Referer
         * alone: left native, the rewritten href names no
         * policy and the Referer a browser suppresses is sent. */
        var selfPlanned = flags.noreferrer || sandboxOpaqueDocument() ||
          (!isTabTop() && (cookieThirdParty || boot.aboutDocument ||
            !cookieTopOrigin ||
            cookieSiteOf(new URL(cookieTopOrigin)) !==
              cookieSiteOf(new URL(url))));
        if (selfPlanned) {
          return {
            holder: link, attr: 'target', mode: 'self', url: url,
            noreferrer: flags.noreferrer,
            source: ev.isTrusted ? 'link' : 'script'
          };
        }
        return null;
      }
      var targetMode = resolveMode(t, flags.noopener, ev.isTrusted);
      return {
        holder: link,
        attr: 'target',
        mode: targetMode,
        reason: targetMode === 'blocked' ? blockedReason() : null,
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
        externalTriggerLinks.add(a);
        (o.document.body || o.document.documentElement).appendChild(a);
        a.click();
        a.remove();
        externalTriggerLinks.delete(a);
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
      executeLinkPlan(fresh, ev);
    }

    /* A settled link plan, performed. ev is the click for a connected
     * link and a plain stand-in for a detached element's click()
     * below, whose dispatch never reaches the window listeners. */
    function executeLinkPlan(fresh, ev) {
      if (fresh.mode === 'download') {
        sendPings(fresh.holder);
        startDownload(fresh, ev.isTrusted);
        return;
      }
      if (fresh.mode === 'self') {
        sendPings(fresh.holder);
        if (fresh.url) {
          navigateWindow(o, fresh.url,
            fresh.noreferrer ? 'no-referrer' : null);
        }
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

    /* A download click, settled: fetch the resource through the proxy
     * (the page's own fetch, which Scramjet routes through the service
     * worker as it routes the page's other requests) and hand the blob
     * to the shell to save. The browser's own download of the rewritten
     * URL cannot be used: a download request (destination "") does not
     * fire the service worker's fetch event in Chromium, so it reaches
     * the server as a plain request for the proxied path and is
     * cancelled on the 404 - for blob: / data: hrefs as for http(s).
     * The price is that the whole file is held in memory as a blob
     * before saving starts, with no download progress or resume while
     * it is fetched. The shell is told only once the file is in hand
     * (saveDownload), so a failed fetch is reported as a failure and
     * never recorded or announced as a started download; a download
     * the page started by itself (a synthetic click, the usual export
     * button) is saved the same way but neither recorded nor
     * announced, so a page cannot fill the download list by itself. */
    /* The one download file-name disposition, kept in step with
     * the definition in common/settings/store.js (the recorded
     * name, which container/bridge-proxy.js also reads for the
     * name saved and announced), so the name chosen here is the
     * name saved and recorded: control, bidi-override,
     * zero-width and unpaired-surrogate characters go, path
     * separators and the characters Windows forbids in a file
     * name become '_', surrounding space and trailing dots go,
     * leading dots go (a space they leave first becomes '_'), a
     * Windows device name gains a '_' on its stem - spaces or
     * dots between the stem and the extension do not save it,
     * and a cut that leaves a device name gains one too - a
     * name of nothing but dots is no name, and the 255-byte
     * UTF-8 cap (the file-name limit the saving browser
     * applies, past which it saves under a fallback name)
     * keeps the extension and never splits a grapheme cluster.
     * '' means no usable name; the next source is tried, and the
     * shell's 'Download' stands last. */
    var filenameSegmenter = typeof o.Intl !== 'undefined' &&
        o.Intl.Segmenter
      ? new o.Intl.Segmenter(undefined, { granularity: 'grapheme' })
      : null;
    function utf8ByteLength(text) {
      var bytes = 0;
      for (var i = 0; i < text.length; i++) {
        var code = text.charCodeAt(i);
        if (code < 0x80) bytes += 1;
        else if (code < 0x800) bytes += 2;
        else if (code >= 0xd800 && code <= 0xdbff) {
          bytes += 4;
          i++;
        } else bytes += 3;
      }
      return bytes;
    }
    function cleanDownloadFilename(filename) {
      var text = typeof filename === 'string' ? filename : '';
      var kept = '';
      for (var i = 0; i < text.length; i++) {
        var code = text.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
          var next = i + 1 < text.length
            ? text.charCodeAt(i + 1) : 0;
          if (next >= 0xdc00 && next <= 0xdfff) {
            kept += text.slice(i, i + 2);
            i++;
          }
          continue;
        }
        if (code >= 0xdc00 && code <= 0xdfff) continue;
        if (code < 0x20 || (code >= 0x7f && code <= 0x9f) ||
            code === 0x200b || code === 0x200e || code === 0x200f ||
            (code >= 0x202a && code <= 0x202e) || code === 0x2060 ||
            (code >= 0x2066 && code <= 0x2069) || code === 0xfeff) {
          continue;
        }
        kept += text.charAt(i);
      }
      text = kept.replace(/[/\\<>:"|?*]/g, '_').trim()
        .replace(/[. ]+$/, '')
        .replace(/^\.+/, '')
        .replace(/^ /, '_')
        .replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])[. ]*(?=\.|$)/i,
          '$1_');
      if (!text) return '';
      if (utf8ByteLength(text) > 255) {
        var dot = text.lastIndexOf('.');
        var ext = dot > 0 ? text.slice(dot) : '';
        if (utf8ByteLength(ext) >= 255) ext = '';
        var budget = 255 - utf8ByteLength(ext);
        /* The grapheme-safe cut of common/text.js truncate,
         * copied here because this code runs in the page realm;
         * the two stay in step. The cut is first made in
         * characters and then shrunk to the byte budget. */
        var stem = text.slice(0, text.length - ext.length);
        var cut = Math.min(stem.length, budget);
        if (filenameSegmenter && cut < stem.length) {
          var part = filenameSegmenter.segment(stem.slice(0, cut + 2))
            .containing(cut - 1);
          var end = part.index + part.segment.length;
          cut = end <= cut ? end : part.index;
        } else if (cut < stem.length) {
          var last = stem.charCodeAt(cut - 1);
          if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
        }
        stem = stem.slice(0, cut);
        while (stem && utf8ByteLength(stem) > budget) {
          stem = stem.slice(0, -1);
          var tail = stem.charCodeAt(stem.length - 1);
          if (tail >= 0xd800 && tail <= 0xdbff) {
            stem = stem.slice(0, -1);
          }
        }
        stem = stem.replace(/[. ]+$/, '');
        if (!stem) return '';
        stem = stem.replace(
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])[. ]*$/i, '$1_');
        if (utf8ByteLength(stem) > budget) {
          stem = stem.slice(0, -2);
        }
        text = stem + ext;
      }
      return text;
    }
    /* A plain filename carrying raw non-ASCII bytes - a legacy
     * server writing Shift_JIS (or UTF-8) bytes straight into the
     * header - reaches here as the byte values read as Latin-1
     * characters, sometimes with that string itself UTF-8-encoded
     * and read as Latin-1 a second time on the fetch path. The
     * browser rejects such a name and saves the file under a
     * fallback, so the bytes are read back: one UTF-8 layer is
     * peeled when it leaves control characters behind, a UTF-8
     * reading that stands clean is the name, and bytes that are
     * not UTF-8 are read as Shift_JIS, the legacy encoding such
     * names arrive in. A name that reads none of those ways
     * stands as it arrived. The vendor response-header layer
     * repairs the same form for a navigation download, and the
     * plugin's fetch hook for the recorded name; the three stay
     * in step. */
    function repairRawFilename(value) {
      var i;
      var raw = true;
      for (i = 0; i < value.length; i++) {
        var code = value.charCodeAt(i);
        if (code < 0x20 || code > 0x7e) { raw = false; break; }
      }
      if (raw) return value;
      var bytes = [];
      for (i = 0; i < value.length; i++) {
        if (value.charCodeAt(i) > 0xff) return value;
        bytes.push(value.charCodeAt(i));
      }
      var readAs = function (label, fatal) {
        try {
          return new o.TextDecoder(label, { fatal: !!fatal })
            .decode(new o.Uint8Array(bytes));
        } catch (err) { return null; }
      };
      var utf8 = readAs('utf-8', true);
      if (utf8 !== null) {
        var peeled = [];
        var control = false;
        for (i = 0; i < utf8.length; i++) {
          var c = utf8.charCodeAt(i);
          if (c > 0xff) { peeled = null; break; }
          if (c >= 0x80 && c <= 0x9f) control = true;
          peeled.push(c);
        }
        if (!control || !peeled) return utf8;
        bytes = peeled;
        utf8 = readAs('utf-8', true);
        if (utf8 !== null) return utf8;
      }
      var sjis = readAs('shift_jis', true);
      return sjis !== null ? sjis : value;
    }
    /* A filename* value: its charset names the encoding of the
     * percent-encoded bytes (UTF-8 in the usual form, Shift_JIS
     * from legacy servers), so the bytes are decoded as that
     * charset rather than as UTF-8 whatever it says. */
    function starFilename(disposition) {
      var star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i
        .exec(disposition);
      if (!star) return '';
      var encoded = star[2].trim().replace(/^"|"$/g, '');
      var bytes = [];
      for (var i = 0; i < encoded.length; i++) {
        if (encoded[i] === '%' && /^[0-9a-f]{2}$/i
            .test(encoded.slice(i + 1, i + 3))) {
          bytes.push(parseInt(encoded.slice(i + 1, i + 3), 16));
          i += 2;
        } else if (encoded.charCodeAt(i) <= 0xff) {
          bytes.push(encoded.charCodeAt(i));
        } else {
          return '';
        }
      }
      try {
        return new o.TextDecoder(star[1].trim() || 'utf-8',
          { fatal: true }).decode(new o.Uint8Array(bytes));
      } catch (err) { return ''; }
    }
    /* The name, from the first source that yields a usable one:
     * the download attribute, the response's filename* (an
     * undecodable one falls through, it does not hide a usable
     * filename beside it), its filename, and the address's last
     * segment. An empty or blank name at any step is no name, so
     * download="" and filename="" alike fall through to the
     * address; an address ending in '/' or carrying only a query
     * yields none, and the shell names it Download. */
    function downloadFilename(plan, response) {
      var name = cleanDownloadFilename(plan.filename);
      if (name) return name;
      var disposition = '';
      try {
        disposition = response.headers.get('content-disposition') || '';
      } catch (err) { /* the address below */ }
      name = cleanDownloadFilename(starFilename(disposition));
      if (name) return name;
      var plain = /filename\s*=\s*("[^"]*"|[^;]+)/i.exec(disposition);
      if (plain) {
        name = cleanDownloadFilename(repairRawFilename(
          plain[1].trim().replace(/^"|"$/g, '')));
        if (name) return name;
      }
      if (plan.url) {
        try {
          var base = new URL(plan.url).pathname.split('/')
            .filter(Boolean).pop() || '';
          try { base = decodeURIComponent(base); } catch (err) { /* raw */ }
          name = cleanDownloadFilename(base);
          if (name) return name;
        } catch (err) { /* the shell names it Download */ }
      }
      return '';
    }
    /* A data: download's bytes are already in the address; decoding
     * them here keeps the save off the fetch path entirely. */
    function dataUrlBlob(href) {
      var comma = href.indexOf(',');
      if (comma === -1) throw new o.Error('download failed');
      var meta = href.slice(5, comma);
      var data = href.slice(comma + 1);
      var base64 = /;base64$/i.test(meta);
      var type = (base64 ? meta.slice(0, -7) : meta) || 'text/plain';
      var bytes;
      if (base64) {
        var binary = o.atob(data.replace(/\s+/g, ''));
        bytes = new o.Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
      } else {
        bytes = new o.TextEncoder().encode(decodeURIComponent(data));
      }
      return new o.Blob([bytes], { type: type });
    }
    function startDownload(plan, trusted) {
      if (!sandboxAllows('allow-downloads')) return;
      var settled = false;
      var fail = function () {
        if (settled) return;
        settled = true;
        stopWatching();
        if (trusted) {
          notifyShell('download-failed', {
            detail: cleanDownloadFilename(plan.filename)
          });
        }
      };
      /* The fetch lives in this document: navigating away or
       * closing the tab while a slow download is still arriving
       * destroys it, and the promise then never settles. The
       * failure is announced as the document goes, instead of
       * the download vanishing without a word. A pagehide into
       * the back/forward cache is not a loss - the document, and
       * its fetch, may come back - so that one stands. */
      var onPageHide = function (ev) {
        if (ev && ev.persisted) return;
        fail();
      };
      var stopWatching = function () {
        try {
          nativeRemoveEventListener.call(o, 'pagehide', onPageHide);
        } catch (err) { /* ignore */ }
      };
      try {
        nativeAddEventListener.call(o, 'pagehide', onPageHide);
      } catch (err) { /* the fetch's own failure still reports */ }
      if (!shell || typeof shell.saveDownload !== 'function' ||
          typeof o.fetch !== 'function') {
        fail();
        return;
      }
      var fetched;
      try {
        fetched = /^data:/i.test(plan.href)
          ? o.Promise.resolve({
              ok: true,
              headers: { get: function () { return null; } },
              blob: function () {
                return o.Promise.resolve(dataUrlBlob(plan.href));
              }
            })
          : o.fetch(plan.href, { credentials: 'include' });
      } catch (err) {
        fail();
        return;
      }
      o.Promise.resolve(fetched).then(function (response) {
        if (!response || !response.ok) throw new o.Error('download failed');
        var filename = downloadFilename(plan, response);
        /* A body that ends short of its declared length is a failed
         * download, not a truncated file saved as if whole. The
         * length is only comparable when no content encoding stands
         * between the wire bytes it counts and the decoded blob. */
        var declared = Number(response.headers.get('content-length'));
        var encoded = response.headers.get('content-encoding');
        return response.blob().then(function (blob) {
          if (declared > 0 && !encoded && blob.size < declared) {
            throw new o.Error('download failed');
          }
          var saved;
          try {
            saved = callShell('saveDownload', [{
              opener: o, blob: blob, filename: filename,
              url: plan.url || null, trusted: !!trusted
            }]) === true;
          } catch (err) { saved = false; }
          if (!saved) fail();
          else {
            settled = true;
            stopWatching();
          }
        });
      }).then(null, fail);
    }

    function onLinkCapture(ev) {
      if (o.document !== patchDocument) return;
      if (ev.defaultPrevented) return;
      var plan;
      var path = ev.composedPath();
      try {
        var link = findLink(path);
        if (!link) {
          var chain = closedShadowChain(ev, path);
          if (chain) link = findLink(chain);
        }
        /* Before the activation can read it: a ping attribute
         * standing in plain form on the link (see ping below) is
         * taken off here, in the capture phase. */
        if (link) takePing(link);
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
      if (!plan) {
        /* A plain click the browser handles: its ping attribute
         * stands only as the encoded stash (see ping below), so
         * send the ping through the proxy here unless the page
         * cancels the click. The check for a ping at all is
         * sendPings' own, at settle time, so a ping a handler
         * sets during the dispatch is sent too. */
        try {
          var plainLink = findLink(path);
          if (plainLink) {
            nativeSetTimeout.call(o, function () {
              if (!ev.defaultPrevented) sendPings(plainLink);
            }, 0);
          }
        } catch (err) { /* ignore */ }
        return;
      }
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
      /* A Ctrl / Shift click on the submitter names a new tab for
       * this submission, as it does for a link, whatever target the
       * form states; the click itself was captured below, since the
       * submit event carries no modifiers. */
      var modifier = takeFormModifier(submitter, trusted);
      /* A sandboxed frame without allow-forms submits nothing. */
      if (!sandboxAllows('allow-forms')) {
        return {
          form: form, submitter: submitter || null, holder: holder, attr: attr,
          mode: 'blocked', reason: 'sandbox', name: null, method: method,
          noopener: flags.noopener, noreferrer: flags.noreferrer,
          source: trusted ? 'link' : 'script'
        };
      }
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
       * blocked. A trusted submission to a known scheme keeps its
       * native behaviour, where the browser or the receiving app
       * shows what happens; an unknown scheme is confirmed with the
       * user through the shell first, as an unknown-scheme link is.
       * That confirmation covers a self submission: a new-context
       * target on an unknown scheme would leave a real page behind
       * the hand-off, so it is blocked instead. */
      var actionScheme = rawAction ? schemeOf(rawAction) : null;
      if (actionScheme && actionScheme !== 'http:' &&
          actionScheme !== 'https:' && actionScheme !== 'javascript:') {
        if (!trusted) {
          return {
            form: form, submitter: submitter || null, holder: holder, attr: attr,
            mode: 'blocked', name: null, method: method,
            noopener: flags.noopener, noreferrer: flags.noreferrer,
            source: 'script'
          };
        }
        if (!KNOWN_EXTERNAL_SCHEMES[actionScheme]) {
          var externalAction = null;
          try {
            externalAction = new URL(String(rawAction),
              'http://scheme.invalid/').href;
          } catch (err) { /* unparseable: blocked below */ }
          if (!externalAction || externalAction.length > 8192 ||
              t.kind !== 'self' || modifier) {
            return {
              form: form, submitter: submitter || null, holder: holder,
              attr: attr, mode: 'blocked', reason: 'external',
              name: null, method: method,
              noopener: flags.noopener, noreferrer: flags.noreferrer,
              source: 'link'
            };
          }
          return {
            form: form, submitter: submitter || null, holder: holder,
            attr: attr, mode: 'external', scheme: actionScheme,
            name: null, method: method,
            noopener: flags.noopener, noreferrer: flags.noreferrer,
            source: 'link'
          };
        }
      }
      if (!modifier && t.kind === 'self' && method !== 'post') {
        /* A GET submission left native appends the form's fields as a
         * plain query after the proxied action, where they are
         * readable in the request address. It is planned instead and
         * navigated to the built address, whose whole query sits
         * inside the encoded proxied path (handleFormPlan). */
        var getAction = submissionUrl(form, submitter);
        if (getAction && /^https?:\/\//i.test(getAction)) {
          return {
            form: form, submitter: submitter || null, holder: holder,
            attr: attr, mode: 'self-get', name: null, method: method,
            noopener: flags.noopener, noreferrer: flags.noreferrer,
            source: trusted ? 'link' : 'script'
          };
        }
      }
      /* A self POST in a nested frame is planned, as a self
       * GET is: left native, the rewritten action does not
       * say the destination is a subframe, so a third-party
       * frame's submission carried the full cookie set and a
       * same-site frame's cross-site submission the
       * Lax-Allow-Unsafe set, where a browser sends a
       * subframe's SameSite=None set; an about: document's
       * named no Origin or Referer, and a sandbox-opaque
       * document's carried no cookies. The submission itself
       * stays native, into this frame, with its action
       * re-pointed at the marked address (handleFormPlan).
       * A plain top document's self POST stands native. */
      if (!modifier && t.kind === 'self' && isTabTop() &&
          !sandboxOpaqueDocument() && !boot.aboutDocument &&
          !(submissionAttrLiteral(form, submitter) && submissionUrl(form, submitter))) {
        return null;
      }
      var formMode = modifier
        ? (opaqueNavigation() || !sandboxPopupAllowed() ? 'blocked' : modifier)
        : t.kind === 'self' ? 'self'
        : resolveMode(t, flags.noopener, trusted);
      return {
        form: form,
        submitter: submitter || null,
        holder: holder,
        attr: attr,
        mode: formMode,
        reason: formMode === 'blocked' ? blockedReason() : null,
        name: t.name,
        method: method,
        noopener: flags.noopener,
        noreferrer: flags.noreferrer,
        source: trusted ? 'link' : 'script',
        modifierClick: !!modifier
      };
    }

    /* The click point of an image submitter, for the submission
     * that click causes and no later one: consumed on use and
     * dropped at the end of the task, so a script submission
     * through the same button afterwards reports 0, 0 as a
     * clickless submission does, not a stale point. */
    /* The modifier mode of a trusted click on a submitter, for the
     * submission that click causes: read by every re-plan of that
     * submission (capture, bubble, settle timer) and cleared when
     * the submission is handled or cancelled, with a short expiry
     * behind it so a prevented submission cannot lend its modifier
     * to a later one through the same button. */
    var formModifiers = new WeakMap();
    function takeFormModifier(submitter, trusted) {
      if (!trusted || !submitter) return null;
      var entry = formModifiers.get(submitter);
      if (!entry) return null;
      if (Date.now() - entry.at > 1000) {
        formModifiers.delete(submitter);
        return null;
      }
      return entry.mode;
    }
    function clearFormModifier(submitter) {
      if (submitter) formModifiers.delete(submitter);
    }
    var imageCoords = new WeakMap();
    function takeImageCoords(submitter) {
      var coords = imageCoords.get(submitter) || { x: 0, y: 0 };
      imageCoords.delete(submitter);
      return coords;
    }
    o.addEventListener('click', function (ev) {
      var path = ev.composedPath();
      for (var i = 0; i < path.length; i++) {
        var n = path[i];
        if (n && (n.localName === 'button' || n.localName === 'input')) {
          var submitType = String(getAttr.call(n, 'type') || '').toLowerCase();
          if (submitType === 'submit' || submitType === 'image' ||
              (n.localName === 'button' && !submitType)) {
            if (ev.isTrusted && ev.button === 0 && !ev.altKey &&
                (ev.shiftKey || ev.ctrlKey || ev.metaKey)) {
              formModifiers.set(n, {
                mode: ev.shiftKey ? 'fg' : 'bg', at: Date.now()
              });
            } else {
              formModifiers.delete(n);
            }
          }
        }
        if (n && n.localName === 'input' &&
            String(getAttr.call(n, 'type') || '').toLowerCase() === 'image') {
          var rect = n.getBoundingClientRect();
          var coords = {
            x: Math.max(0, Math.round(ev.clientX - rect.left)),
            y: Math.max(0, Math.round(ev.clientY - rect.top))
          };
          imageCoords.set(n, coords);
          nativeSetTimeout.call(o, function () {
            if (imageCoords.get(n) === coords) imageCoords.delete(n);
          }, 0);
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

    /* The encoding a form submission is written in, when the form
     * names one the document is not already in: the first
     * accept-charset token that names a supported encoding other
     * than UTF-8 (a UTF-16 name stands for UTF-8 in a submission,
     * and UNKNOWN for the document's own). A POST submission is
     * native and the browser encodes it that way itself; a GET
     * submission is built here (buildGetUrl), where
     * URLSearchParams would write UTF-8 whatever the form asked
     * for, so the fields are encoded in the named encoding
     * instead. No accept-charset, or one naming UTF-8, keeps the
     * URLSearchParams path. A document transcoded to UTF-8 by the
     * proxy (a Shift_JIS page, say) submits in UTF-8 either way
     * unless the form names its encoding: the document's own
     * characterSet is UTF-8 here, and that loss stands (README,
     * Known limitations). ISO-2022-JP and the replacement
     * encoding submit in UTF-8 instead: the stateful escape
     * sequences ISO-2022-JP writes cannot be built by the
     * probe encoder below. */
    function formEncoding(form) {
      var attr = getAttr.call(form, 'accept-charset');
      if (!attr) return null;
      var tokens = String(attr).split(/\s+/);
      for (var i = 0; i < tokens.length; i++) {
        if (!tokens[i] || /^unknown$/i.test(tokens[i])) continue;
        var decoder;
        try { decoder = new o.TextDecoder(tokens[i]); }
        catch (err) { continue; }
        var label = decoder.encoding;
        if (label === 'utf-8' || label.indexOf('utf-16') === 0 ||
            label === 'replacement' || label === 'iso-2022-jp') {
          return null;
        }
        return label;
      }
      return null;
    }
    /* An encoder for a legacy encoding, built by reading the
     * platform decoder backwards: every one- and two-byte
     * sequence (and EUC-JP's three-byte 0x8F form) that decodes
     * to a single character names that character's bytes, the
     * shortest and lowest sequence winning, which is the
     * standard mapping where a character has an extension form
     * beside it. TextEncoder writes UTF-8 only, and a table for
     * each encoding is the alternative; probing costs one pass
     * over the sequence space, once per encoding per document,
     * only when a form actually submits in it. GB18030's
     * four-byte form is outside the probe, so a character only
     * that form can write stands as its numeric character
     * reference, and so do the yen sign and overline in
     * Shift_JIS and EUC-JP: the decoder reads 0x5C and 0x7E as
     * backslash and tilde, so probing never learns them. */
    var formEncoders = Object.create(null);
    function formEncoder(label) {
      if (formEncoders[label]) return formEncoders[label];
      var decoder = new o.TextDecoder(label, { fatal: true });
      var map = Object.create(null);
      var probe = function (bytes) {
        var text;
        try { text = decoder.decode(new o.Uint8Array(bytes)); }
        catch (err) { return; }
        if (text.length !== 1 &&
            !(text.length === 2 &&
              text.charCodeAt(0) >= 0xd800 &&
              text.charCodeAt(0) <= 0xdbff)) return;
        if (!map[text]) map[text] = bytes;
      };
      var lead;
      for (lead = 0; lead <= 0xff; lead++) probe([lead]);
      /* The two-byte sequences a row at a time: one lead byte
       * with every trail byte, each sequence followed by a
       * newline the decoder cannot take into it, decoded in one
       * pass and split back apart. A piece that is one character
       * names that sequence's bytes; a piece of any other length
       * is a sequence the encoding does not have. A row that does
       * not split back into its sequences is probed one by one. */
      var rowDecoder = new o.TextDecoder(label);
      var probeRows = function (prefix) {
        /* The row template is built once: every trail byte in
         * place, only the lead byte changing per row, in a typed
         * array the decoder reads as it stands. Building a plain
         * array per row and converting it cost most of the pass. */
        var trails = [];
        for (var trail = 0x40; trail <= 0xff; trail++) {
          if (trail !== 0x7f) trails.push(trail);
        }
        var step = prefix.length + 3;
        var bytes = new o.Uint8Array(trails.length * step);
        trails.forEach(function (trailByte, i) {
          var at = i * step;
          prefix.forEach(function (byte) { bytes[at++] = byte; });
          at++; // the lead byte, filled per row below
          bytes[at++] = trailByte;
          bytes[at] = 0x0a;
        });
        for (var rowLead = 0x80; rowLead <= 0xff; rowLead++) {
          for (var i = 0; i < trails.length; i++) {
            bytes[i * step + prefix.length] = rowLead;
          }
          var pieces = rowDecoder.decode(bytes).split('\n');
          if (pieces.length !== trails.length + 1) {
            trails.forEach(function (trailByte) {
              probe(prefix.concat([rowLead, trailByte]));
            });
            continue;
          }
          for (var j = 0; j < trails.length; j++) {
            var piece = pieces[j];
            if (piece === '\ufffd') continue;
            if (piece.length !== 1 &&
                !(piece.length === 2 &&
                  piece.charCodeAt(0) >= 0xd800 &&
                  piece.charCodeAt(0) <= 0xdbff)) continue;
            if (!map[piece]) {
              map[piece] = prefix.concat([rowLead, trails[j]]);
            }
          }
        }
      };
      if (['shift_jis', 'euc-jp', 'gbk', 'gb18030', 'big5', 'euc-kr']
          .indexOf(label) !== -1) {
        probeRows([]);
        if (label === 'euc-jp') probeRows([0x8f]);
      }
      formEncoders[label] = map;
      return map;
    }
    /* One name or value as the urlencoded serializer writes it in
     * the form's encoding: the encoding's bytes, percent-encoded
     * outside the serializer's safe set, a space as '+'. A
     * character the encoding cannot write stands as its numeric
     * character reference, as a native submission writes it. */
    function encodeFormComponent(text, map) {
      var out = '';
      var writeByte = function (byte) {
        var ch = String.fromCharCode(byte);
        if (/[A-Za-z0-9*\-._]/.test(ch)) out += ch;
        else if (byte === 0x20) out += '+';
        else {
          out += '%' + (byte < 16 ? '0' : '') +
            byte.toString(16).toUpperCase();
        }
      };
      for (var i = 0; i < text.length;) {
        var ch = text[i];
        var code = text.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
          ch = text.slice(i, i + 2);
        }
        i += ch.length;
        var bytes = map[ch];
        if (bytes) {
          for (var j = 0; j < bytes.length; j++) writeByte(bytes[j]);
        } else {
          var ref = '&#' + ch.codePointAt(0) + ';';
          for (var k = 0; k < ref.length; k++) {
            writeByte(ref.charCodeAt(k));
          }
        }
      }
      return out;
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
      var entries = [];
      fd.forEach(function (value, key) {
        entries.push([key, typeof value === 'string' ? value : value.name]);
      });
      /* An image submitter contributes name.x / name.y (or x / y). */
      if (submitter && submitter.localName === 'input' &&
          String(getAttr.call(submitter, 'type') || '').toLowerCase() === 'image') {
        var coords = takeImageCoords(submitter);
        var base = getAttr.call(submitter, 'name');
        var xKey = base ? base + '.x' : 'x';
        var yKey = base ? base + '.y' : 'y';
        var has = function (key) {
          return entries.some(function (entry) { return entry[0] === key; });
        };
        if (!has(xKey)) entries.push([xKey, String(coords.x)]);
        if (!has(yKey)) entries.push([yKey, String(coords.y)]);
      }
      var encoding = formEncoding(form);
      if (!encoding) {
        var params = new o.URLSearchParams();
        entries.forEach(function (entry) {
          params.append(entry[0], entry[1]);
        });
        u.search = params.toString();
      } else {
        var map = formEncoder(encoding);
        u.search = entries.map(function (entry) {
          /* The _charset_ field reports the submission encoding;
           * the entry list leaves it for the submission to fill. */
          var value = entry[0] === '_charset_' && entry[1] === ''
            ? encoding : entry[1];
          return encodeFormComponent(entry[0], map) + '=' +
            encodeFormComponent(value, map);
        }).join('&');
      }
      return toAbsolute(u.href);
    }

    // 'native': the browser's own submission continues (the target attribute
    // may have been re-pointed). 'handled': Yoroxy already navigated.
    function handleFormPlan(plan, ev) {
      clearFormModifier(plan.submitter);
      if (plan.mode === 'blocked') {
        if (ev) ev.preventDefault();
        if (plan.reason === 'opaque') {
          notifyShell('opaque-navigation-blocked');
        }
        plan.restore();
        return 'handled';
      }
      /* An unknown external scheme the user submitted to: the shell
       * confirms it, and only then does the native submission run,
       * form data and all, exactly as a known scheme's would. */
      if (plan.mode === 'external') {
        if (ev) ev.preventDefault();
        plan.restore();
        confirmShellAction('external-scheme', { scheme: plan.scheme })
          .then(function (allowed) {
            if (allowed) selfSubmitNative(plan.form, plan.submitter);
          });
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
      function repointSubmission(prefix, action, subframe,
          opaqueMark, referrerSource, referrerPolicy) {
        if (!prefix || !action) return;
        var holder = plan.submitter && hasAttr.call(plan.submitter, 'formaction')
          ? plan.submitter : plan.form;
        var attr = holder === plan.submitter ? 'formaction' : 'action';
        var proxiedAction = proxiedTarget(action, prefix, subframe,
          referrerPolicy || null, opaqueMark, referrerSource);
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
      if (plan.mode === 'self-get') {
        var getUrl = null;
        try { getUrl = buildGetUrl(plan.form, plan.submitter); } catch (err) { /* ignore */ }
        if (getUrl) {
          if (ev) ev.preventDefault();
          plan.restore();
          navigateWindow(o, getUrl);
          return 'handled';
        }
        /* The address could not be built: the native submission
         * below is the fallback, plain query and all. */
        repointSubmission(framePrefix, submissionUrl(plan.form, plan.submitter),
          !isTabTop(),
          sandboxOpaqueDocument() ? (isTabTop() ? '3' : '1') : null,
          navigationReferrerUrl());
        nativeSetTimeout.call(o, function () { plan.restore(true); }, 0);
        return 'native';
      }
      if (plan.mode === 'self' || !shell) {
        /* A native submission in this frame. The attribute may stand
         * in an unproxied form, so re-point it at this
         * tab's prefix first; a non-http(s) action keeps its native
         * behaviour. The target stays neutralized until the timers
         * run, after the submission has been taken. The
         * re-pointed action names this document as the
         * submission's referrer source and marks a nested
         * destination a subframe, so its cookies, Origin and
         * Referer are this document's, never the destination
         * frame's. */
        repointSubmission(framePrefix, submissionUrl(plan.form, plan.submitter),
          !isTabTop(),
          sandboxOpaqueDocument() ? (isTabTop() ? '3' : '1') : null,
          navigationReferrerUrl());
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
      var destSubframe = false;
      var tempNameWindow = null;
      var tempNameOld = null;
      /* A temporary name on the tab's top document is not the page
       * renaming itself: the shell is told just before the set
       * and just before the restore, in the same synchronous
       * step, so it adopts both values without a registry
       * rename (the note arms it for the one set that follows;
       * a second note with no set between disarms it, which is
       * how a set that threw is unwound). The temporary name is
       * far below the 200-character window-name cap. */
      function noteTempName(win) {
        if (win !== tabTop || !shell) return;
        try { callShell('noteTempWindowName', [win]); } catch (err) { /* ignore */ }
      }
      function restoreTempName() {
        if (!tempNameWindow) return;
        try {
          if (tempNameWindow.name === frameName) {
            noteTempName(tempNameWindow);
            try {
              tempNameWindow.name = tempNameOld;
            } catch (err) {
              noteTempName(tempNameWindow);
              throw err;
            }
          }
        } catch (err) { /* ignore */ }
      }
      if (plan.mode === 'top' || plan.mode === 'parent') {
        var destWindow = plan.mode === 'top' ? tabTop : getParent(o);
        destSubframe = destWindow !== tabTop;
        frameName = destWindow.name;
        if (!frameName) {
          /* Give the destination frame a temporary name to submit into,
           * restored once the submission has been taken. */
          tempNameWindow = destWindow;
          tempNameOld = destWindow.name || '';
          frameName = 'yoroxy-form-' + Math.random().toString(36).slice(2, 10);
          noteTempName(destWindow);
          try {
            destWindow.name = frameName;
          } catch (err) {
            noteTempName(destWindow);
            frameName = null;
          }
        }
      } else if (plan.mode === 'named') {
        var found = findNavigableFrameByName(plan.name);
        if (found && found.name) {
          frameName = found.name;
          destSubframe = found !== tabTop;
        }
      }
      if (!frameName &&
          (plan.mode === 'fg' || plan.mode === 'bg' || plan.mode === 'named')) {
        var prep = null;
        try {
          prep = callShell('prepareFormTarget', [{
            opener: o,
            /* A Ctrl-click submission's tab stands in the
             * background; every other new-tab submission comes
             * forward. */
            active: plan.mode !== 'bg',
            /* A modifier submission to a named target keeps the
             * name, as a modifier link click does. */
            name: plan.name || null,
            noopener: plan.noopener,
            noreferrer: plan.noreferrer,
            source: plan.source,
            userActivated: plan.source === 'script' ? claimActivation() : true,
            sandboxRestrictions: popupSandboxRestrictions()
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
      /* The submission's referrer source is this document,
       * named in codec form on the re-pointed action: into a
       * new tab the request otherwise goes out with no
       * Referer, no Origin and a fetch site of none where a
       * browser sends this page's, and into a frame of this
       * tab the vendor judge would read the destination
       * frame's standing document as the client and send its
       * Origin and Referer instead of this document's. A
       * sandbox-opaque document names no referrer and stands
       * as the $so=3 opaque initiator into a top-level
       * context, the $so=1 form into a nested frame. A form's
       * rel=noreferrer suppresses the Referer only into the
       * new tab it creates, where a browser also sends an
       * Origin of "null" on the submission, so no referrer
       * source is named there and the no-referrer policy
       * stands; into a frame already standing a browser
       * sends both, so neither stands there. */
      var destMark = !sandboxOpaqueDocument() ? null
        : (targetPrefix || !destSubframe ? '3' : '1');
      repointSubmission(targetPrefix || framePrefix, action,
        destSubframe, destMark,
        targetPrefix && plan.noreferrer ? '' : navigationReferrerUrl(),
        targetPrefix && plan.noreferrer ? 'no-referrer' : null);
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
      /* A modifier click on the submitter makes the browser open a
       * new browsing context for the submission whatever target the
       * form names, so the native default action would post into a
       * real window and leave the prepared shell tab blank. Stop it
       * and submit into the named frame directly; the submit event
       * has already run, so no handler or validation is skipped
       * that the click itself had not already passed. The settle
       * timer path reaches here with no event and performs the same
       * submission itself, so it stays 'native' there. */
      if (plan.modifierClick && ev) {
        ev.preventDefault();
        selfSubmitNative(plan.form, plan.submitter);
        return 'handled';
      }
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
            var coords = takeImageCoords(submitter);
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
      if (plan.pagePrevented || ev.defaultPrevented) {
        clearFormModifier(plan.submitter);
        return;
      }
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
      if (o.document !== patchDocument) return;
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
        clearFormModifier(plan.submitter);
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
     *
     * Facade functions have a null `prototype`, so no facade
     * function leads the page, through
     * fn.prototype.[[Prototype]].constructor, to the Object and
     * Function constructors of whichever realm created it. The
     * facades also define $scramjet__top/$scramjet__parent
     * themselves, as defineFacade already does for
     * $scramjet__location, so rewritten page scripts reading
     * w.top/w.parent answer from the facade, not from the getters
     * Scramjet defines on Object.prototype.
     */
    /* Sever one facade function's prototype link. `name` restores
     * the name the function would have had from its assignment
     * site, which passing it through here would lose. */
    function facadeFunction(fn, name) {
      fn.prototype = null;
      if (name) Object.defineProperty(fn, 'name', { value: name });
      return fn;
    }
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
      /* A sandbox-opaque document's origin is "null" to every other
       * document, its embedder included, whatever the real origins
       * say. */
      for (var i = 0; i < sandboxRestrictions.length; i++) {
        if (sandboxRestrictions[i].indexOf('allow-same-origin') === -1) {
          return false;
        }
      }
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

    /* Whether this document may read w itself, and the window
     * a parent/top access answers for w. Judged here, not
     * through the vendor judge: that judge walks .parent to
     * place a window, and the parent getter below is what it
     * would walk into, recursing without bound. Same real
     * origin and neither side sandbox-opaque answers the real
     * window, as the vendor judge does; a sandbox-restricted
     * document reaches an ancestor only through the facade. */
    function canReadWindow(w) {
      if (boot.isSandboxOpaque) {
        try {
          if (callHost(boot.isSandboxOpaque, null, [w])) return false;
        } catch (err) { /* the URL judgement below stands */ }
      }
      return canReadUrl(realUrlOf(w));
    }
    function judgeDirect(w) {
      if (w === o) return o;
      if (sandboxRestrictions.length === 0 && canReadWindow(w)) {
        return w;
      }
      return wrapWindow(w);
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
      facadeFunction(readChecked, 'get href');
      function parsed() {
        try { return new URL(readChecked()); } catch (err) {
          if (err && err.name === 'SecurityError') throw err;
          return null;
        }
      }
      Object.defineProperty(loc, 'href', {
        get: readChecked,
        set: facadeFunction(function (value) { assign(value); },
          'set href'),
        enumerable: true
      });
      function componentGetter(key) {
        return facadeFunction(function () {
          var u = parsed(); return u ? u[key] : '';
        }, 'get ' + key);
      }
      Object.defineProperty(loc, 'origin', {
        get: componentGetter('origin'),
        enumerable: true
      });
      /* A component assignment navigates to the address with
       * that component replaced, as a browser's Location setter
       * does; cross-origin it throws, as the read does. */
      ['protocol', 'host', 'hostname', 'port', 'pathname', 'search']
        .forEach(function (key) {
          Object.defineProperty(loc, key, {
            get: componentGetter(key),
            set: facadeFunction(function (value) {
              var u = parsed();
              if (!u) return;
              u[key] = String(value);
              assign(u.href);
            }, 'set ' + key),
            enumerable: true
          });
        });
      Object.defineProperty(loc, 'hash', {
        get: componentGetter('hash'),
        set: facadeFunction(function (value) {
          setHash(String(value));
        }, 'set hash'),
        enumerable: true
      });
      loc.assign = facadeFunction(function (value) { assign(value); }, 'assign');
      loc.replace = facadeFunction(function (value) { replace(value); }, 'replace');
      loc.reload = facadeFunction(function () { reload(); }, 'reload');
      loc.toString = facadeFunction(function () { return readChecked(); }, 'toString');
      loc.valueOf = facadeFunction(function () { return readChecked(); }, 'valueOf');
      return loc;
    }

    /* A facade stands for a window this document may or may not
     * read, and assignment, deletion and defineProperty answer
     * as a browser answers for that window: cross-origin every
     * write but the location setter (and the name setter the
     * named-accessor sync relies on) throws SecurityError, and
     * same-origin the replaceable properties (parent, frames,
     * self, opener, length) take the assigned value as an own
     * data property, delete drops it, and a getter-only
     * property refuses the assignment. The rewritten name of a
     * property and the property itself are one property here:
     * a write through either name stands under both, and a
     * delete through either drops both, so no route reads a
     * value another route deleted. A getter-only refusal
     * through a rewritten name throws a TypeError naming the
     * property itself, never the rewritten name; that refusal
     * therefore throws in sloppy code too, where a browser
     * stays silent, because a setter cannot tell a strict
     * caller from a sloppy one (measured: the caller is null
     * for a strict script and a module alike). */
    var FACADE_SJ = {
      parent: '$scramjet__parent',
      top: '$scramjet__top',
      frames: '$scramjet__frames',
      history: '$scramjet__history',
      location: '$scramjet__location',
      opener: '$scramjet__opener'
    };
    var FACADE_RAW = {};
    Object.keys(FACADE_SJ).forEach(function (key) {
      FACADE_RAW[FACADE_SJ[key]] = key;
    });
    var FACADE_REPLACEABLE = {
      parent: true, frames: true, self: true, opener: true,
      length: true
    };
    var FACADE_GETTER_ONLY = {
      top: true, window: true, closed: true, history: true,
      document: true, localStorage: true, sessionStorage: true,
      frameElement: true
    };
    function getterOnlyError(raw) {
      return new o.TypeError('Cannot set property ' + raw +
        ' of #<Window> which has only a getter');
    }
    function getterOnlySetter(raw) {
      return facadeFunction(function () {
        throw getterOnlyError(raw);
      }, 'set ' + raw);
    }
    /* Every facade getter stands enumerable, as a browser's
     * window properties do; configurable is the one axis that
     * differs (top, window and document stand
     * non-configurable). */
    function defineFacadeGetter(facade, key, get, configurable) {
      Object.defineProperty(facade, key, {
        get: get, enumerable: true, configurable: !!configurable
      });
    }
    function makeFacadeProxy(canRead, childWindow, listChildren) {
      var target = {};
      var constructing = true;
      function counterpart(prop) {
        return FACADE_SJ[prop] || FACADE_RAW[prop] || null;
      }
      /* Define under the named property, then mirror under its
       * counterpart name; a mirror that cannot stand leaves
       * the named property standing alone. */
      function mirror(prop, define) {
        var ok = define(prop);
        var other = counterpart(prop);
        if (ok && other) {
          try { define(other); }
          catch (err) { /* the named property stands */ }
        }
        return ok;
      }
      function defineBoth(prop, descriptor) {
        mirror(prop, function (key) {
          Object.defineProperty(target, key, descriptor);
          return true;
        });
      }
      function child(prop) {
        return childWindow && typeof prop === 'string'
          ? childWindow(prop) : null;
      }
      var facade = new o.Proxy(target, {
        get: function (t, prop) {
          if (prop in t) return t[prop];
          return child(prop) || undefined;
        },
        has: function (t, prop) {
          return prop in t || !!child(prop);
        },
        ownKeys: function (t) {
          var keys = Reflect.ownKeys(t);
          if (listChildren) {
            try {
              var list = listChildren();
              for (var i = 0; i < list.length; i++) {
                if (keys.indexOf(String(i)) === -1) {
                  keys.push(String(i));
                }
                var nm = list[i].name;
                if (nm && keys.indexOf(nm) === -1 && !(nm in t)) {
                  keys.push(nm);
                }
              }
            } catch (err) { /* the facade's own keys stand */ }
          }
          return keys;
        },
        getOwnPropertyDescriptor: function (t, prop) {
          var desc = Object.getOwnPropertyDescriptor(t, prop);
          if (desc) return desc;
          var found = child(prop);
          if (found) {
            return {
              configurable: true, enumerable: true, value: found
            };
          }
          return undefined;
        },
        set: function (t, prop, value) {
          if (constructing) {
            t[prop] = value;
            return true;
          }
          var raw = FACADE_RAW[prop] || prop;
          var desc = Object.getOwnPropertyDescriptor(t, prop);
          /* The location and name setters stand cross-origin,
           * as a browser's location setter does. */
          if ((raw === 'location' || raw === 'name') &&
              desc && typeof desc.set === 'function') {
            desc.set.call(facade, value);
            return true;
          }
          if (!canRead()) throw securityError();
          if (!FACADE_REPLACEABLE[raw]) {
            if (FACADE_GETTER_ONLY[raw]) {
              if (FACADE_RAW[prop]) throw getterOnlyError(raw);
              return false;
            }
            if (desc && 'value' in desc && !desc.writable) {
              return false;
            }
            if (desc && !('value' in desc) &&
                typeof desc.set !== 'function') {
              return false;
            }
          }
          defineBoth(prop, {
            configurable: true, enumerable: true,
            writable: true, value: value
          });
          return true;
        },
        deleteProperty: function (t, prop) {
          if (constructing) return delete t[prop];
          if (!canRead()) throw securityError();
          /* A non-configurable property (top, window, document,
           * location) answers false, as a browser's delete does;
           * this strict code would throw deleting it directly,
           * and a strict caller throws on the false instead. */
          var ok;
          try { ok = delete t[prop]; }
          catch (err) { return false; }
          if (ok) {
            var other = counterpart(prop);
            if (other) {
              try { delete t[other]; }
              catch (err) { /* the named property stands deleted */ }
            }
          }
          return ok;
        },
        defineProperty: function (t, prop, descriptor) {
          if (constructing) {
            return Reflect.defineProperty(t, prop, descriptor);
          }
          if (!canRead()) throw securityError();
          return mirror(prop, function (key) {
            return Reflect.defineProperty(t, key, descriptor);
          });
        }
      });
      return {
        facade: facade,
        done: function () { constructing = false; }
      };
    }

    function defineFacade(facade, loc, assign, closed, name, opener) {
      var locationGetter = facadeFunction(function () {
        return loc;
      }, 'get location');
      var locationSetter = facadeFunction(function (value) {
        assign(value);
      }, 'set location');
      // Rewritten page scripts read location through Scramjet's property
      // mapping; answer that name with the same facade location so no
      // foreign-realm location object is substituted.
      ['location', '$scramjet__location'].forEach(function (key) {
        Object.defineProperty(facade, key, {
          get: locationGetter, set: locationSetter,
          enumerable: true
        });
      });
      defineFacadeGetter(facade, 'closed',
        facadeFunction(closed, 'get closed'), true);
      Object.defineProperty(facade, 'name', {
        get: facadeFunction(name.get, 'get name'),
        set: facadeFunction(name.set, 'set name'),
        enumerable: true,
        configurable: true
      });
      /* A frame facade's opener is null; a window.open handle's
       * is the document that opened it, as a browser answers. */
      var openerGetter = facadeFunction(opener ||
        function () { return null; }, 'get opener');
      ['opener', '$scramjet__opener'].forEach(function (key) {
        defineFacadeGetter(facade, key, openerGetter, true);
      });
      defineFacadeGetter(facade, 'self',
        facadeFunction(function () { return facade; },
          'get self'), true);
      defineFacadeGetter(facade, 'window',
        facadeFunction(function () { return facade; },
          'get window'), false);
      /* A facade's frame element is not handed out: null, as a
       * cross-origin window answers, and the descriptor route
       * answers the same null. */
      defineFacadeGetter(facade, 'frameElement',
        facadeFunction(function () { return null; },
          'get frameElement'), true);
      /* The vendor judge answers a facade as it stands, never
       * facading a facade. */
      Object.defineProperty(facade, '__yoroxyFacade', { value: true });
      var framesGetter = facadeFunction(function () {
        return facade;
      }, 'get frames');
      ['frames', '$scramjet__frames'].forEach(function (key) {
        defineFacadeGetter(facade, key, framesGetter, true);
      });
      /* Cross-origin window surface: document and storage access
       * throw, as a browser's do. wrapWindow redefines these where
       * this document may read the real ones. */
      /* Document stands configurable here so wrapWindow can
       * redefine it with the reading getter; the redefinition
       * and the handle path below settle it non-configurable,
       * as a browser's document stands. */
      ['document', 'localStorage', 'sessionStorage', 'history',
       '$scramjet__history'].forEach(function (key) {
        defineFacadeGetter(facade, key,
          facadeFunction(function () {
            throw securityError();
          }, 'get ' + (FACADE_RAW[key] || key)), true);
      });
    }

    /* Handle facades by the real window of the tab behind them:
     * a message from that tab names the same facade window.open
     * answered (or window.opener stands as), so a recipient's
     * event.source === popup check holds as it does in a
     * browser. The vendor judge asks here before judging a
     * window itself, same-origin included, where it would
     * otherwise answer the real window. A pooled frame window
     * reused for another tab answers no stale facade: the
     * registration stands only while the window stands in the
     * tab it was registered for, or in no tab (the popup has
     * closed and its frame is pooled, and a handler reading
     * event.source after that close still names the handle). */
    var handleFacades = new WeakMap();
    function handleWindowOf(handle) {
      try {
        return {
          win: callHost(function () { return handle.__yoroxyWindow; },
            null, []),
          tabId: callHost(function () { return handle.__yoroxyTabId; },
            null, [])
        };
      } catch (err) {
        return null;
      }
    }
    function registerHandleFacade(info, facade) {
      if (!info || !info.win ||
          (typeof info.win !== 'object' &&
           typeof info.win !== 'function')) return;
      handleFacades.set(info.win, { facade: facade, tabId: info.tabId });
    }
    function handleFacadeFor(w) {
      if (!w || (typeof w !== 'object' && typeof w !== 'function')) {
        return null;
      }
      var entry = handleFacades.get(w);
      if (!entry) return null;
      try {
        var now = tabIdOfWindow(w);
        if (now && entry.tabId && String(now) !== String(entry.tabId)) {
          return null;
        }
      } catch (err) { /* the registered facade stands */ }
      return entry.facade;
    }
    /* The recipient's real origin for the vendor postMessage
     * judge, read from the document in the tab now through the
     * shell handle: a sandbox-opaque recipient is "null", an
     * about:blank one stands on blankOrigin (the opener's, for
     * a popup it opened; none is named for an opener tab), and
     * a tab with no positively identified document is "null",
     * so an exact targetOrigin fails closed and only '*'
     * reaches the shell guard's own judgement. */
    function handleRealOrigin(handle, blankOrigin) {
      try {
        var info = handleWindowOf(handle);
        if (info && info.win && boot.isSandboxOpaque &&
            callHost(boot.isSandboxOpaque, null, [info.win])) {
          return 'null';
        }
        var receiver = callHost(
          function () { return handle.__yoroxyReceiverOrigin; },
          null, []);
        if (receiver === 'blank') return blankOrigin || 'null';
        return typeof receiver === 'string' && receiver
          ? receiver : 'null';
      } catch (err) {
        return 'null';
      }
    }
    /* Deliver through a shell handle (a window.open result or
     * window.opener). A rewritten call arrives enveloped by the
     * vendor wrappostmessage, judged there against the
     * recipient's real origin, with the targetOrigin the page
     * named carried in the envelope: the envelope stands as the
     * message, so the recipient reads this document's origin
     * and source, and the shell guard judges the named target
     * against the document actually in the tab. A direct call
     * is enveloped through the same vendor route. An exact
     * target naming this document's own origin, to a popup
     * still on about:blank, is the guard's '/' form: the blank
     * document stands on this origin, and the guard delivers
     * a blank receiver only under '*' or '/'. */
    function postToHandle(handle, facade, message, targetOrigin,
        transfer) {
      function guardTarget(target) {
        try {
          if (typeof target === 'string' && target !== '*' &&
              target !== '/' &&
              callHost(function () {
                return handle.__yoroxyReceiverOrigin;
              }, null, []) === 'blank') {
            var cur = currentRealUrl();
            if (cur && originOf(target) === cur.origin) return '/';
          }
        } catch (err) { /* the named target stands */ }
        return target;
      }
      if (message && typeof message === 'object' &&
          message.$scramjet$messagetype === 'window' &&
          '$scramjet$origin' in message) {
        if (transfer === undefined && targetOrigin &&
            typeof targetOrigin === 'object') {
          transfer = targetOrigin.transfer;
        }
        handlePostMessage(handle, message,
          guardTarget(message.$scramjet$targetOrigin), transfer);
        return;
      }
      if (typeof o.$scramjet$wrappostmessage === 'function') {
        try {
          o.$scramjet$wrappostmessage(facade)
            .postMessage(message, targetOrigin, transfer);
        } catch (err) { throw pageError(err); }
        return;
      }
      var target = targetOrigin;
      if (target && typeof target === 'object') {
        if (transfer === undefined) transfer = target.transfer;
        target = target.targetOrigin;
      }
      if (target !== undefined && typeof target !== 'string') {
        throw pageError(new o.TypeError('targetOrigin must be a string'));
      }
      handlePostMessage(handle, message, guardTarget(target),
        transfer);
    }

    /* Facade for a real frame of this tab (_self / _top / _parent / named). */
    var wrappedWindows = new WeakMap();
    function wrapWindow(w) {
      var handleFacade = handleFacadeFor(w);
      if (handleFacade) return handleFacade;
      var existing = wrappedWindows.get(w);
      if (existing) return existing;
      /* Indexed and named child-frame access (parent.frames[0],
       * parent.someName) answers the judged child window, as the
       * contentWindow trap does for the element route. */
      function childWindow(key) {
        try {
          var list = getFrames(w);
          for (var i = 0; i < list.length; i++) {
            var child = list[i];
            if (String(i) === key || child.name === key) {
              return judgeWindow(child);
            }
          }
        } catch (err) { /* no child stands */ }
        return null;
      }
      var made = makeFacadeProxy(canRead, childWindow,
        function () { return getFrames(w); });
      var facade = made.facade;
      /* Whether this document may navigate w: itself and its
       * descendants always; the tab's top document only under
       * allow-top-navigation; an ancestor or sibling never under
       * any sandbox list, as a browser refuses those navigations
       * to a sandboxed document. Unrestricted, the location setter
       * stands cross-origin as a browser's does. */
      function canNavigate() {
        var node = w;
        for (var depth = 0; node && depth < 32; depth++) {
          if (node === o) return true;
          var parent;
          try { parent = getParent(node); } catch (err) { break; }
          if (!parent || parent === node) break;
          node = parent;
        }
        if (w === tabTop && sandboxTopNavigationAllowed(false)) return true;
        return sandboxRestrictions.length === 0;
      }
      function canRead() { return canReadWindow(w); }
      function assign(value) {
        if (!canNavigate()) return;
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
        if (!canRead()) throw securityError();
        if (!canNavigate()) return;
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
          if (!canRead()) throw securityError();
          if (!canNavigate()) return;
          try { var l = getLocation(w); l.reload(); } catch (err) { /* ignore */ }
        },
        function (hash) {
          if (!canRead() || !canNavigate()) throw securityError();
          try { if (bootSetHash) bootSetHash(w, hash); } catch (err) { /* ignore */ }
        },
        canRead
      );
      defineFacade(facade, loc, assign,
        function () { try { return !!w.closed; } catch (err) { return true; } },
        {
          get: function () { try { return w.name || ''; } catch (err) { return ''; } },
          /* The same 200-character cap the shell registry applies to
           * a tab's window name, so a name set through a facade is
           * never retained at a length the registry would truncate. */
          set: function (value) {
            try { w.name = String(value).slice(0, 200); } catch (err) { /* ignore */ }
            /* The rename moves the named property in this
             * document: sync its accessors as the set returns,
             * so the new name answers the facade, not the
             * native property. */
            syncFrameAccessors();
          }
        });
      var topGetter = facadeFunction(function () {
        return judgeDirect(tabTop);
      }, 'get top');
      ['top', '$scramjet__top'].forEach(function (key) {
        defineFacadeGetter(facade, key, topGetter, false);
      });
      var parentGetter = facadeFunction(function () {
        if (w === tabTop) return judgeDirect(tabTop);
        try { return judgeDirect(getParent(w)); }
        catch (err) { return facade; }
      }, 'get parent');
      ['parent', '$scramjet__parent'].forEach(function (key) {
        defineFacadeGetter(facade, key, parentGetter, true);
      });
      defineFacadeGetter(facade, 'length',
        facadeFunction(function () {
          try { return getFrames(w).length; } catch (err) { return 0; }
        }, 'get length'), true);
      /* Document and storage stand where this document may read
       * them (same real origin, neither side sandbox-opaque);
       * history reads stand there too, its mutations gated like
       * navigation, so a sandboxed document cannot pushState or
       * hash-write an ancestor it may otherwise read. */
      [['document', false], ['localStorage', true],
       ['sessionStorage', true]].forEach(function (pair) {
        defineFacadeGetter(facade, pair[0],
          facadeFunction(function () {
            if (!canRead()) throw securityError();
            return w[pair[0]];
          }, 'get ' + pair[0]), pair[1]);
      });
      var historyFacade = {};
      ['length', 'state', 'scrollRestoration'].forEach(function (key) {
        Object.defineProperty(historyFacade, key, {
          get: facadeFunction(function () {
            return w.history[key];
          }, 'get ' + key),
          set: facadeFunction(function (value) {
            if (key === 'scrollRestoration') w.history[key] = value;
          }, 'set ' + key),
          enumerable: true,
          configurable: true
        });
      });
      ['pushState', 'replaceState', 'back', 'forward', 'go']
        .forEach(function (key) {
          historyFacade[key] = facadeFunction(function () {
            if (!canNavigate()) throw securityError();
            return w.history[key].apply(w.history, arguments);
          }, key);
        });
      ['history', '$scramjet__history'].forEach(function (key) {
        defineFacadeGetter(facade, key,
          facadeFunction(function () {
            if (!canRead()) throw securityError();
            return historyFacade;
          }, 'get history'), true);
      });
      facade.focus = facadeFunction(function () { try { w.focus(); } catch (err) { /* ignore */ } }, 'focus');
      facade.blur = facadeFunction(function () { try { w.blur(); } catch (err) { /* ignore */ } }, 'blur');
      facade.close = facadeFunction(function () {
        if (o === tabTop && w === tabTop && shell) {
          try { callShell('closeTabOf', [w]); } catch (err) { /* ignore */ }
        }
      }, 'close');
      facade.postMessage = facadeFunction(function (message, targetOrigin, transfer) {
        /* A rewritten call arrives already enveloped by the vendor
         * wrappostmessage (targetOrigin judged, source token
         * registered there): pass it through natively, or the
         * recipient would unwrap one layer and read the envelope
         * as its data. A direct call is enveloped here through
         * the same vendor route, so the recipient's event.source
         * names this document, judged, and a reply through it
         * reaches this document. */
        if (message && typeof message === 'object' &&
            message.$scramjet$messagetype === 'window' &&
            '$scramjet$origin' in message) {
          try { nativePostMessage(w, message, '*', transfer); }
          catch (err) { throw pageError(err); }
          return;
        }
        if (typeof o.$scramjet$wrappostmessage === 'function') {
          try {
            o.$scramjet$wrappostmessage(w)
              .postMessage(message, targetOrigin, transfer);
          } catch (err) { throw pageError(err); }
          return;
        }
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
        try { nativePostMessage(w, message, target, transfer); } catch (err) { throw pageError(err); }
      }, 'postMessage');
      /* The vendor postMessage judge reads the recipient's real
       * origin off the facade: its location href throws for a
       * sandbox-opaque sender, which is exactly the sender whose
       * targetOrigin naming the embedder must still deliver. */
      Object.defineProperty(facade, '__yoroxyRealOrigin', {
        get: facadeFunction(function () {
          if (boot.isSandboxOpaque) {
            try {
              if (callHost(boot.isSandboxOpaque, null, [w])) return 'null';
            } catch (err) { /* the URL origin below stands */ }
          }
          var real = realUrlOf(w);
          return real === 'about:blank'
            ? (currentRealUrl() && currentRealUrl().origin) || 'null'
            : originOf(real) || 'null';
        }, 'get')
      });
      made.done();
      wrappedWindows.set(w, facade);
      return facade;
    }
    if (boot.registerWindowFacade) {
      try {
        callHost(boot.registerWindowFacade, null,
          [wrapWindow, handleFacadeFor]);
      }
      catch (err) { /* the vendor judge answers this window itself */ }
    }
    /* This window's replaceable properties (parent, frames)
     * stand under two names at once: the property itself, which
     * a bare identifier and a descriptor read, and the rewritten
     * name a member access reads. One claimed value stands
     * behind both accessors, so an assignment through either
     * name reads back through the other, a delete through
     * either name leaves both reading undefined (or the named
     * child a browser would resurface under that name), and a
     * later assignment claims the property again. Backup
     * accessors on the WindowProperties object - where a
     * browser's named properties stand - answer after a delete
     * of the own accessor, as the named accessors below do.
     * Bare frames is this window itself natively, so frames[0]
     * would name a child unjudged: the unclaimed value answers
     * the facade, whose indexed access judges each child. */
    var windowProperties = null;
    try { windowProperties = Object.getPrototypeOf(o); }
    catch (err) { /* no backup object stands */ }
    var frameAccessors = Object.create(null);
    function ownDescriptor(obj, key) {
      try {
        return nativeDescriptor
          ? nativeDescriptor(obj, key)
          : Object.getOwnPropertyDescriptor(obj, key);
      } catch (err) { return undefined; }
    }
    function namedChildValue(key) {
      var getter = frameAccessors[key];
      return getter ? getter() : undefined;
    }
    /* A backup accessor on the WindowProperties object: not
     * enumerable, as a browser's named property stands. A
     * named child-frame accessor stands non-configurable: a
     * configurable one deleted (or redefined) by page script
     * resurfaces the browser's own named property in the same
     * task, the real child window with its document readable,
     * until the next sync. */
    function defineWindowProperty(key, get, set, configurable) {
      if (!windowProperties) return false;
      try {
        Object.defineProperty(windowProperties, key, {
          configurable: configurable !== false, enumerable: false,
          get: get, set: set
        });
        return true;
      } catch (err) { return false; }
    }
    /* Parent and frames are replaceable: one claimed state
     * stands behind the rewritten name, and behind frames
     * itself so bare frames answers the facade. Parent itself
     * keeps its native accessor: the controller inject walk
     * reads it in a child document to find the tab frame, and
     * a facade there breaks that walk (measured: the child's
     * parent then answers the child itself). An initial about
     * document gets no accessor either, for the same walk in
     * the document that replaces it. Deleting the rewritten
     * name leaves a WindowProperties backup answering the
     * named child, if any, as a browser resurfaces it. */
    function installOwnReplaceable(key, sjKey, initial, raw) {
      if (o.document.URL.indexOf('about:') === 0) return;
      var state = { claimed: false, value: undefined };
      function getter() {
        var desc = ownDescriptor(o, key);
        if (desc && 'value' in desc) {
          if (!ownDescriptor(o, sjKey) && state.claimed &&
              state.value === desc.value) {
            return namedChildValue(key);
          }
          state.claimed = true;
          state.value = desc.value;
          return desc.value;
        }
        if (!desc || !ownDescriptor(o, sjKey)) {
          return namedChildValue(key);
        }
        return state.claimed ? state.value : initial();
      }
      function setter(value) {
        state.claimed = true;
        state.value = value;
        install();
      }
      var getFn = facadeFunction(getter, 'get ' + key);
      var setFn = facadeFunction(setter, 'set ' + key);
      function install() {
        (raw ? [[key, true], [sjKey, false]] : [[sjKey, false]])
          .forEach(function (pair) {
            var desc = ownDescriptor(o, pair[0]);
            if (desc && desc.get === getFn) return;
            try {
              Object.defineProperty(o, pair[0], {
                configurable: true, enumerable: pair[1],
                get: getFn, set: setFn
              });
            } catch (err) { /* the standing property answers */ }
          });
      }
      install();
      var backupGetter = facadeFunction(function () {
        return namedChildValue(key);
      }, 'get ' + key);
      [key, sjKey].forEach(function (name) {
        defineWindowProperty(name, backupGetter, setFn);
      });
    }
    installOwnReplaceable('parent', '$scramjet__parent', function () {
      if (isTabTop()) return o;
      try { return judgeDirect(getParent(o)); }
      catch (err) { return wrapWindow(o); }
    }, false);
    installOwnReplaceable('frames', '$scramjet__frames', function () {
      return wrapWindow(o);
    }, true);
    /* Top and location cannot be claimed or deleted in a
     * browser, so their rewritten names stand as own
     * non-configurable accessors here: a delete answers false,
     * as natively, instead of dropping a prototype property
     * and answering true. The top setter throws a TypeError
     * naming top itself; a setter cannot tell a strict caller
     * from a sloppy one (measured: the caller is null for a
     * strict script and a module alike), so the refusal throws
     * in sloppy code too, where a browser stays silent, rather
     * than naming the rewritten property in strict code. */
    try {
      Object.defineProperty(o, '$scramjet__top', {
        enumerable: false,
        get: facadeFunction(function () {
          return judgeDirect(tabTop);
        }, 'get top'),
        set: getterOnlySetter('top')
      });
    } catch (err) { /* the prototype accessor stands */ }
    try {
      var ownLocation = o.location;
      Object.defineProperty(o, '$scramjet__location', {
        enumerable: false,
        get: facadeFunction(function () { return ownLocation; },
          'get location'),
        set: facadeFunction(function (value) {
          ownLocation.href = value;
        }, 'set location')
      });
    } catch (err) { /* the prototype accessor stands */ }
    /* The vendor location carries no ancestorOrigins: it reads
     * undefined where a browser answers the ancestor origins
     * as a DOMStringList, an about: document's vendor location
     * included. Answer the list boot collected on
     * DOMStringList.prototype, so the constructor and
     * instanceof read as a browser's list does; length, item,
     * contains and the iterator stand as own properties
     * shadowing the prototype's, whose accessors refuse a
     * list with no native slots behind it. The indices carry
     * the native descriptor, and the list stays extensible,
     * as a browser's does. */
    try {
      var ownLocationForOrigins = o.location;
      var ancestorOrigins = Array.isArray(boot.ancestorOrigins)
        ? boot.ancestorOrigins.slice() : [];
      var listProto = o.DOMStringList && o.DOMStringList.prototype;
      var originList = listProto ? Object.create(listProto) : {};
      Object.defineProperties(originList, {
        length: {
          get: facadeFunction(function () {
            return ancestorOrigins.length;
          }, 'get length'),
          enumerable: true,
          configurable: true
        },
        item: {
          value: facadeFunction(function (index) {
            return index >= 0 && index < ancestorOrigins.length
              ? ancestorOrigins[index] : null;
          }, 'item'),
          writable: true,
          enumerable: true,
          configurable: true
        },
        contains: {
          value: facadeFunction(function (origin) {
            return ancestorOrigins.indexOf(String(origin)) !== -1;
          }, 'contains'),
          writable: true,
          enumerable: true,
          configurable: true
        }
      });
      ancestorOrigins.forEach(function (origin, index) {
        Object.defineProperty(originList, index, {
          value: origin,
          writable: false,
          enumerable: true,
          configurable: true
        });
      });
      Object.defineProperty(originList, o.Symbol.iterator, {
        value: facadeFunction(function () {
          return ancestorOrigins[o.Symbol.iterator]();
        }, 'values'),
        writable: true,
        configurable: true
      });
      if (!listProto) {
        Object.defineProperty(originList, o.Symbol.toStringTag,
          { value: 'DOMStringList' });
      }
      Object.defineProperty(ownLocationForOrigins, 'ancestorOrigins', {
        enumerable: true,
        value: originList
      });
    } catch (err) { /* the standing list, where there is one, stands */ }
    /* History is getter-only and deletable: the property and
     * its rewritten name stand or fall together. An initial
     * about document gets no accessor, as above. */
    (function installOwnHistory() {
      if (o.document.URL.indexOf('about:') === 0) return;
      var nativeHistory = null;
      try { nativeHistory = o.history; } catch (err) { /* none */ }
      function getter() {
        if (!ownDescriptor(o, 'history') ||
            !ownDescriptor(o, '$scramjet__history')) {
          return namedChildValue('history');
        }
        return nativeHistory;
      }
      var getFn = facadeFunction(getter, 'get history');
      var setFn = getterOnlySetter('history');
      var pairs = [['history', true], ['$scramjet__history', false]];
      pairs.forEach(function (pair) {
        try {
          Object.defineProperty(o, pair[0], {
            configurable: true, enumerable: pair[1],
            get: getFn, set: setFn
          });
        } catch (err) { /* the standing property answers */ }
      });
      if (windowProperties) {
        var backupGetter = facadeFunction(function () {
          return namedChildValue('history');
        }, 'get history');
        /* After the own accessor is deleted, an assignment
         * claims an own data property, as a browser answers
         * for a deleted getter-only property. */
        var backupSetter = facadeFunction(function (value) {
          pairs.forEach(function (pair) {
            try {
              Object.defineProperty(o, pair[0], {
                configurable: true, enumerable: pair[1],
                writable: true, value: value
              });
            } catch (err) { /* the named property stands */ }
          });
        }, 'set history');
        ['history', '$scramjet__history'].forEach(function (key) {
          defineWindowProperty(key, backupGetter, backupSetter);
        });
      }
    })();

    /* This window's own named child-frame properties
     * (window.someName) answer the judged child, as frames[0]
     * does through the facade. Indexed properties cannot be
     * redefined on a Window, so window[0] stands native (see
     * SECURITY.md). The accessor stands on the
     * WindowProperties object, where a browser's named
     * property stands: it is not an own property, not in
     * Object.keys and not enumerable, an assignment to the
     * name claims an own data property over it as a page
     * global does over a named frame, and deleting that own
     * property - however it was made, by assignment,
     * defineProperty or a getter - leaves the accessor
     * answering the judged child again, never the real
     * window. A name the page already holds as an own
     * property keeps that property; the accessor stands
     * behind it for the delete, as a browser resurfaces the
     * named child then. A name inherited from Window.prototype
     * or beyond (fetch, constructor), or already standing on
     * the WindowProperties object itself (TEMPORARY), is never
     * a named property in a browser and gets no accessor; the
     * named property itself also answers `in`, so that alone
     * cannot tell a collision from the child. The accessor
     * stands non-configurable (above), so it outlives the
     * child: once no child of that name stands, its getter
     * answers the browser's own named value for the name - an
     * element naming itself by id or name, judged where that
     * value is a window - or undefined, and the name stands
     * in `in` and in the WindowProperties descriptor for the
     * document's life (see SECURITY.md). */
    function syncFrameAccessors() {
      var wanted = Object.create(null);
      try {
        var list = getFrames(o);
        for (var i = 0; i < list.length; i++) {
          if (list[i].name) wanted[list[i].name] = true;
        }
      } catch (err) { /* no frames to name */ }
      /* A frame element's name attribute can stand as a named
       * property apart from the child's own name: in Firefox,
       * renaming the attribute of a connected frame makes
       * window.<new name> answer the real child - its loaded
       * document and storage readable - where Chromium's
       * named property follows the child's name alone and the
       * renamed attribute names nothing. A name attribute
       * whose browser named value is a window therefore
       * stands wanted beside the child names, so its accessor
       * judges that value like any other; where the named
       * value is the element itself (object and embed answer
       * the element) or no named property stands, no accessor
       * is installed and the name keeps the browser's own
       * presence or absence. */
      try {
        var namedProto = windowProperties &&
          Object.getPrototypeOf(windowProperties);
        ['iframe', 'frame', 'object', 'embed'].forEach(
          function (tag) {
            var els = o.document.getElementsByTagName(tag);
            for (var i = 0; i < els.length; i++) {
              var attrName = els[i].getAttribute('name');
              if (!attrName || wanted[attrName]) continue;
              var desc = namedProto &&
                ownDescriptor(namedProto, attrName);
              if (!desc || !('value' in desc)) continue;
              try {
                if (desc.value && desc.value.window === desc.value) {
                  wanted[attrName] = true;
                }
              } catch (err) { /* not a window value */ }
            }
          });
      } catch (err) { /* the child names above stand */ }
      Object.keys(frameAccessors).forEach(function (key) {
        if (!wanted[key]) {
          var desc = windowProperties &&
            ownDescriptor(windowProperties, key);
          if (desc && desc.get === frameAccessors[key]) {
            try { delete windowProperties[key]; }
            catch (err) { /* it stands */ }
          }
          /* The non-configurable accessor stands; its record
           * is kept only for the names a backup getter reads
           * through namedChildValue, so a child of that name
           * returning is answered there too. */
          var standing = windowProperties &&
            ownDescriptor(windowProperties, key);
          if (!standing || standing.get !== frameAccessors[key] ||
              (key !== 'parent' && key !== 'frames' &&
               key !== 'history')) {
            delete frameAccessors[key];
          }
        }
      });
      if (!windowProperties) return;
      Object.keys(wanted).forEach(function (key) {
        var desc = ownDescriptor(windowProperties, key);
        if (frameAccessors[key] && desc &&
            desc.get === frameAccessors[key]) return;
        if (!frameAccessors[key]) {
          if (desc && key !== 'parent' && key !== 'frames' &&
              key !== 'history') return;
          /* A name standing as an own property beyond
           * Window.prototype (addEventListener on
           * EventTarget.prototype, toString on
           * Object.prototype) is inherited, never named, in a
           * browser. The `in` operator cannot judge this: the
           * named property itself answers it on every object
           * in the chain, and Window.prototype itself carries
           * the named descriptor, so the walk starts past it. */
          var proto = Object.getPrototypeOf(
            Object.getPrototypeOf(windowProperties));
          var inherited = false;
          while (proto && !inherited) {
            inherited = !!ownDescriptor(proto, key);
            proto = Object.getPrototypeOf(proto);
          }
          if (inherited) return;
        }
        var getter = frameAccessors[key] ||
          facadeFunction(function () {
            try {
              var list = getFrames(o);
              for (var i = 0; i < list.length; i++) {
                if (list[i].name === key) {
                  return judgeWindow(list[i]);
                }
              }
            } catch (err) { /* the named value below stands */ }
            /* No child of this name stands: the browser's own
             * named descriptor on Window.prototype answers -
             * an element naming itself by id or name - judged
             * where that value is a window, so no route here
             * hands back a real child window either. */
            if (key === 'parent' || key === 'frames' ||
                key === 'history') return undefined;
            var proto = windowProperties &&
              Object.getPrototypeOf(windowProperties);
            var desc = proto && ownDescriptor(proto, key);
            if (desc && 'value' in desc) {
              var value = desc.value;
              try {
                if (value && value.window === value) {
                  return judgeWindow(value);
                }
              } catch (err) { /* the value stands as it is */ }
              return value;
            }
            return undefined;
          }, 'get');
        var setter = facadeFunction(function (value) {
          try {
            Object.defineProperty(o, key, {
              configurable: true, enumerable: true,
              writable: true, value: value
            });
          } catch (err) { /* the assignment stands refused */ }
        }, 'set');
        if (defineWindowProperty(key, getter, setter, false)) {
          frameAccessors[key] = getter;
        }
      });
    }
    syncFrameAccessors();
    try {
      new o.MutationObserver(function () { syncFrameAccessors(); })
        .observe(o.document, {
          childList: true, subtree: true,
          attributes: true, attributeFilter: ['name']
        });
    } catch (err) { /* the load-time sync below stands */ }
    o.addEventListener('DOMContentLoaded', syncFrameAccessors);
    /* The observer answers after the inserting script, so a
     * named child probed in the same script that inserted it -
     * still on its initial document, before load - would meet
     * the native named property and hold the real window,
     * where contentWindow already answers the facade. The
     * insertion and naming routes therefore sync the
     * accessors as they return, so the named property stands
     * judged from the insertion itself. The observer remains
     * the backstop for parser-inserted frames and removals.
     * A sync walks every child frame, so a route syncs only
     * where it can change the named set: an inserted node that
     * is or contains a frame element, markup that can carry
     * one, a replacement that can remove one while an accessor
     * stands, or the naming of a connected frame element.
     * document.write / writeln sync unconditionally: their
     * markup arrives in pieces a single call cannot judge.
     * A child renaming itself (window.name in the child, or a
     * facade name set here) changes the named set with no DOM
     * mutation in this document, so the child's patch reports
     * the rename to its parent document and this patch syncs
     * on that report. */
    o.addEventListener('yoroxy-frame-name', syncFrameAccessors);
    (function syncFrameAccessorsOnInsert() {
      var FRAME_TAGS = {
        iframe: true, frame: true, object: true, embed: true
      };
      /* A fake node argument must meet the native validation,
       * not a getter of its own: a throw while judging whether
       * a call can change the named set answers "it can", the
       * native call then throws its own TypeError, and no sync
       * runs behind a failed call. */
      function isFrameElement(node) {
        try {
          return !!node && node.nodeType === 1 &&
            !!FRAME_TAGS[String(node.localName).toLowerCase()];
        } catch (err) { return false; }
      }
      function containsFrame(node) {
        try {
          if (!node) return false;
          if (isFrameElement(node)) return true;
          if ((node.nodeType === 1 || node.nodeType === 9 ||
               node.nodeType === 11) && node.firstElementChild &&
              node.querySelector) {
            return !!node.querySelector(
              'iframe,frame,object,embed');
          }
          return false;
        } catch (err) { return true; }
      }
      function argsContainFrame(args) {
        for (var i = 0; i < args.length; i++) {
          if (containsFrame(args[i])) return true;
        }
        return false;
      }
      function markupMayContainFrame(value) {
        /* A non-string markup value is stringified by the
         * native setter, once; judging it here would stringify
         * it a second time and could judge a different text
         * than the one that lands, so it syncs unconditionally
         * instead. */
        return typeof value !== 'string' ||
          /<(?:iframe|frame|object|embed)[\s/>]/i.test(value);
      }
      function anyAccessor() {
        return Object.keys(frameAccessors).length > 0;
      }
      function removalMayMatter(node) {
        return anyAccessor() && containsFrame(node);
      }
      function after(obj, key, needsSync) {
        if (!obj) return;
        var nativeFn = obj[key];
        if (typeof nativeFn !== 'function') return;
        installWrapper(obj, key, function () {
          var sync = !needsSync || needsSync(this, arguments);
          var result = nativeFn.apply(this, arguments);
          if (sync) syncFrameAccessors();
          return result;
        }, nativeFn);
      }
      function afterSet(obj, key, needsSync) {
        if (!obj) return;
        var desc = Object.getOwnPropertyDescriptor(obj, key);
        if (!desc || typeof desc.set !== 'function' ||
            !desc.configurable) return;
        try {
          Object.defineProperty(obj, key, {
            configurable: true,
            enumerable: desc.enumerable,
            get: desc.get,
            set: facadeFunction(function (value) {
              var sync = !needsSync || needsSync(this, value);
              desc.set.call(this, value);
              if (sync) syncFrameAccessors();
            }, 'set ' + key)
          });
        } catch (err) { /* the native setter stands */ }
      }
      var inserted = function (self, args) {
        return argsContainFrame(args);
      };
      var replaced = function (self, args) {
        return argsContainFrame(args) || removalMayMatter(self);
      };
      var node = o.Node && o.Node.prototype;
      after(node, 'appendChild', function (self, args) {
        return containsFrame(args[0]);
      });
      after(node, 'insertBefore', function (self, args) {
        return containsFrame(args[0]);
      });
      after(node, 'replaceChild', function (self, args) {
        return containsFrame(args[0]) ||
          removalMayMatter(args[1]);
      });
      /* Removal routes sync in the same task, so a removed
       * child's name is absent at once, not at the observer:
       * removeChild, the ChildNode remove on each prototype
       * that carries it, and the text replacements that drop
       * a subtree whole. Each syncs only where an accessor
       * stands and the removed node is or contains a frame
       * element, so an ordinary removal pays no sync. */
      after(node, 'removeChild', function (self, args) {
        return removalMayMatter(args[0]);
      });
      var element = o.Element && o.Element.prototype;
      [element, o.CharacterData && o.CharacterData.prototype,
       o.DocumentType && o.DocumentType.prototype]
        .forEach(function (proto) {
          after(proto, 'remove', function (self) {
            return removalMayMatter(self);
          });
        });
      [[node, 'textContent'],
       [o.HTMLElement && o.HTMLElement.prototype, 'innerText'],
       [o.HTMLElement && o.HTMLElement.prototype, 'outerText']]
        .forEach(function (pair) {
          afterSet(pair[0], pair[1], function (self) {
            return removalMayMatter(self);
          });
        });
      ['deleteContents', 'extractContents'].forEach(function (key) {
        after(o.Range && o.Range.prototype, key, anyAccessor);
      });
      ['append', 'prepend', 'before', 'after']
        .forEach(function (key) { after(element, key, inserted); });
      ['replaceWith', 'replaceChildren']
        .forEach(function (key) { after(element, key, replaced); });
      after(element, 'insertAdjacentElement',
        function (self, args) { return containsFrame(args[1]); });
      after(element, 'insertAdjacentHTML',
        function (self, args) {
          return markupMayContainFrame(args[1]);
        });
      after(element, 'setHTMLUnsafe', function (self, args) {
        return markupMayContainFrame(args[0]) ||
          removalMayMatter(self);
      });
      var fragment = o.DocumentFragment &&
        o.DocumentFragment.prototype;
      ['append', 'prepend']
        .forEach(function (key) { after(fragment, key, inserted); });
      after(fragment, 'replaceChildren', replaced);
      var characterData = o.CharacterData &&
        o.CharacterData.prototype;
      ['before', 'after']
        .forEach(function (key) {
          after(characterData, key, inserted);
        });
      after(characterData, 'replaceWith', replaced);
      var shadow = o.ShadowRoot && o.ShadowRoot.prototype;
      after(shadow, 'setHTMLUnsafe', function (self, args) {
        return markupMayContainFrame(args[0]);
      });
      after(o.Range && o.Range.prototype, 'insertNode',
        function (self, args) { return containsFrame(args[0]); });
      var doc = o.Document && o.Document.prototype;
      ['write', 'writeln']
        .forEach(function (key) { after(doc, key, null); });
      after(doc, 'setHTMLUnsafe', function (self, args) {
        return markupMayContainFrame(args[0]) ||
          removalMayMatter(self);
      });
      var markupSet = function (self, value) {
        return markupMayContainFrame(value) ||
          removalMayMatter(self);
      };
      afterSet(element, 'innerHTML', markupSet);
      afterSet(element, 'outerHTML', markupSet);
      afterSet(shadow, 'innerHTML', function (self, value) {
        return markupMayContainFrame(value);
      });
      var connected = function (self) { return !!self.isConnected; };
      [o.HTMLIFrameElement, o.HTMLFrameElement,
       o.HTMLObjectElement, o.HTMLEmbedElement]
        .forEach(function (ctor) {
          afterSet(ctor && ctor.prototype, 'name', connected);
        });
      /* Naming by attribute: only the name attribute of a
       * connected frame element can make or unmake a named
       * property, so only that call syncs, on the setting and
       * the removing routes alike. A non-string name argument
       * is stringified by the native call, once; it syncs
       * without a second stringification here. */
      function afterAttribute(key, readName) {
        if (!element) return;
        var nativeFn = element[key];
        if (typeof nativeFn !== 'function') return;
        installWrapper(element, key, function () {
          var result = nativeFn.apply(this, arguments);
          var attrName = readName(arguments);
          if ((typeof attrName !== 'string' ||
                attrName.toLowerCase() === 'name') &&
              isFrameElement(this) && this.isConnected) {
            syncFrameAccessors();
          }
          return result;
        }, nativeFn);
      }
      [['setAttribute', 0], ['setAttributeNS', 1],
       ['removeAttribute', 0], ['removeAttributeNS', 1],
       ['toggleAttribute', 0]]
        .forEach(function (pair) {
          afterAttribute(pair[0], function (args) {
            return args[pair[1]];
          });
        });
      ['setAttributeNode', 'setAttributeNodeNS',
       'removeAttributeNode'].forEach(function (key) {
        afterAttribute(key, function (args) {
          try { return args[0] && args[0].name; }
          catch (err) { return null; }
        });
      });
      var namedNodeMap = o.NamedNodeMap &&
        o.NamedNodeMap.prototype;
      ['setNamedItem', 'setNamedItemNS', 'removeNamedItem',
       'removeNamedItemNS'].forEach(function (key) {
        after(namedNodeMap, key, anyAccessor);
      });
    })();

    /* Facade for the shell's handle on another tab. The handle and its
     * location stay inside these closures; only strings and booleans cross
     * back to the page. */
    var wrappedHandles = new WeakMap();
    function wrapHandle(handle) {
      var existing = wrappedHandles.get(handle);
      if (existing) return existing;
      /* Opening the same tab again answers the same facade, as
       * a browser answers the same WindowProxy: the earlier
       * handle stands for the same tab from this document. */
      var info = handleWindowOf(handle);
      if (info && info.win) {
        var standing = handleFacadeFor(info.win);
        if (standing) {
          wrappedHandles.set(handle, standing);
          return standing;
        }
      }
      var made = makeFacadeProxy(function () {
        try { return canReadUrl(shellHref()); }
        catch (err) { return false; }
      }, null);
      var facade = made.facade;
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
          set: function (value) { callHost(function () { handle.name = String(value).slice(0, 200); }, null, []); } },
        function () { return o; });
      var documentDesc =
        Object.getOwnPropertyDescriptor(facade, 'document');
      if (documentDesc) {
        documentDesc.configurable = false;
        Object.defineProperty(facade, 'document', documentDesc);
      }
      [['top', false], ['$scramjet__top', false],
       ['parent', true], ['$scramjet__parent', true]]
        .forEach(function (pair) {
          defineFacadeGetter(facade, pair[0],
            facadeFunction(function () { return facade; },
              'get ' + (FACADE_RAW[pair[0]] || pair[0])),
            pair[1]);
        });
      defineFacadeGetter(facade, 'length',
        facadeFunction(function () { return 0; }, 'get length'),
        true);
      facade.focus = facadeFunction(function () { callHost(handle.focus, handle, []); }, 'focus');
      facade.blur = facadeFunction(function () { callHost(handle.blur, handle, []); }, 'blur');
      facade.close = facadeFunction(function () { callHost(handle.close, handle, []); }, 'close');
      facade.postMessage = facadeFunction(function (message, targetOrigin, transfer) {
        postToHandle(handle, facade, message, targetOrigin, transfer);
      }, 'postMessage');
      /* The vendor postMessage judge reads the recipient's real
       * origin off the facade, as it does a frame facade's:
       * the document in the tab now, never the tab's pending
       * destination, so an exact targetOrigin naming the popup
       * delivers and one naming any other site does not. */
      Object.defineProperty(facade, '__yoroxyRealOrigin', {
        get: facadeFunction(function () {
          var cur = currentRealUrl();
          return handleRealOrigin(handle, cur && cur.origin);
        }, 'get')
      });
      made.done();
      registerHandleFacade(info, facade);
      wrappedHandles.set(handle, facade);
      return facade;
    }

    /* window.open features: key[=value] entries separated by commas
     * and whitespace alike ('noopener noreferrer' is two entries).
     * A boolean feature is on unless its value is one of the false
     * forms a browser reads as off: 0, false or no. */
    function parseFeatures(features) {
      var out = { noopener: false, noreferrer: false };
      if (features == null) return out;
      String(features).split(/[\s,]+/).forEach(function (part) {
        var eq = part.indexOf('=');
        var key = (eq === -1 ? part : part.slice(0, eq)).trim().toLowerCase();
        var value = eq === -1 ? null : part.slice(eq + 1).trim().toLowerCase();
        if ((key === 'noopener' || key === 'noreferrer') &&
            value !== '0' && value !== 'false' && value !== 'no') {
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
        if (t.kind !== 'self' && !isTabTop() && opaqueNavigation()) return null;
        if (!isTabTop() &&
            (t.kind === 'top' ||
             (t.kind === 'parent' && getParent(o) === tabTop)) &&
            !sandboxTopNavigationAllowed(false)) return null;
        if (isBlank) {
          /* An empty URL is about:blank, and naming an existing context
           * navigates it there, _self included. */
          try { nativeAssign(w, 'about:blank'); } catch (err) { /* ignore */ }
        } else {
          navigateWindow(w, abs,
            flags.noreferrer ? 'no-referrer' : null);
        }
        return wrapWindow(w);
      }
      if (opaqueNavigation()) return null;
      if (!shell) {
        if (!isBlank) navigateWindow(o, abs);
        return null;
      }
      if (t.kind === 'named') {
        /* As with a link or form, noopener / noreferrer sever
         * only a context the call creates: a frame already
         * standing under the name is navigated as it stands. */
        var frame = findNavigableFrameByName(t.name);
        if (frame === tabTop && !isTabTop() &&
            !sandboxTopNavigationAllowed(false)) return null;
        if (frame) {
          if (isBlank) {
            try { nativeAssign(frame, 'about:blank'); } catch (err) { /* ignore */ }
          } else {
            navigateWindow(frame, abs,
              flags.noreferrer ? 'no-referrer' : null);
          }
          return flags.noopener ? null : wrapWindow(frame);
        }
      }
      if (!sandboxPopupAllowed()) return null;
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
        if (callShell('consumeNativeTraverse', [o, delta])) {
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
      /* The report carries the address the call leaves and the
       * state it sets: a pushState while the document is still
       * loading is recorded against the entry the load itself
       * makes, which the shell has not recorded yet, and the
       * state is what a later traversal's popstate carries. */
      /* Whether a popstate dispatch is standing: a pushState /
       * replaceState from its handler is made from the entry the
       * traversal landed on, which the address it leaves cannot
       * always tell from the entry it left (the same address
       * twice). This listener is installed before page scripts
       * run, so it stands for the whole dispatch; the flag
       * clears on the next task, so a step queued by the
       * handler still counts as the handler's. */
      var inPopstate = false;
      function previousUrl() {
        var current = currentRealUrl();
        return current ? current.href : null;
      }
      /* The address this document last stood at, real and
       * proxied: a native step between entries whose real
       * addresses differ only in the fragment fires hashchange
       * in a browser, but the proxied forms differ in the
       * encoded address itself, so the browser fires none.
       * The missing event is queued here with the real
       * addresses. A step whose proxied forms differ only in
       * the fragment (a hash link's entries) gets the
       * browser's own hashchange, and a popstate the shell
       * dispatched itself is not trusted and gets none here:
       * the shell sends that hashchange itself. */
      var lastRealUrl = previousUrl();
      var lastProxiedUrl = null;
      try { lastProxiedUrl = getLocation(o).href; } catch (err) { /* ignore */ }
      function withoutHash(url) {
        if (!url) return url;
        var at = url.indexOf('#');
        return at === -1 ? url : url.slice(0, at);
      }
      try {
        o.addEventListener('popstate', function (event) {
          inPopstate = true;
          setTimeout(function () { inPopstate = false; }, 0);
          var nowReal = previousUrl();
          var nowProxied = null;
          try { nowProxied = getLocation(o).href; } catch (err) { /* ignore */ }
          if (event.isTrusted && lastRealUrl && nowReal &&
              lastRealUrl !== nowReal &&
              withoutHash(lastRealUrl) === withoutHash(nowReal) &&
              withoutHash(lastProxiedUrl) !== withoutHash(nowProxied)) {
            var oldURL = lastRealUrl;
            var newURL = nowReal;
            setTimeout(function () {
              try {
                o.dispatchEvent(new o.HashChangeEvent('hashchange',
                  { oldURL: oldURL, newURL: newURL }));
              } catch (err) { /* ignore */ }
            }, 0);
          }
          lastRealUrl = nowReal;
          lastProxiedUrl = nowProxied;
        });
        o.addEventListener('hashchange', function (event) {
          if (!event.isTrusted) return;
          lastRealUrl = previousUrl();
          try { lastProxiedUrl = getLocation(o).href; } catch (err) { /* ignore */ }
        });
      } catch (err) { /* ignore */ }
      function noteHistory(type, previous) {
        if (!isTabTop() || !shell) return;
        var state = null;
        try { state = o.history.state; } catch (err) { /* ignore */ }
        try {
          callShell('noteHistory', [o, type, previous, state, inPopstate]);
        } catch (err) { /* ignore */ }
      }
      o.History.prototype.pushState = function () {
        var previous = this === o.history ? previousUrl() : null;
        var result = nativePushState.apply(this, arguments);
        if (this === o.history) {
          lastRealUrl = previousUrl();
          try { lastProxiedUrl = getLocation(o).href; } catch (err) { /* ignore */ }
          noteHistory('push', previous);
        }
        return result;
      };
      o.History.prototype.replaceState = function () {
        var previous = this === o.history ? previousUrl() : null;
        var result = nativeReplaceState.apply(this, arguments);
        if (this === o.history) {
          lastRealUrl = previousUrl();
          try { lastProxiedUrl = getLocation(o).href; } catch (err) { /* ignore */ }
          noteHistory('replace', previous);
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
      /* A document loaded onto a history entry with a state (a
       * step across documents, a duplicate, a reopen) begins
       * with that state, before page scripts read it. The
       * native call is used directly, so no report is made of
       * the shell's own restoration. */
      if (isTabTop() && shell) {
        try {
          var current = previousUrl();
          var initial = current &&
            callShell('initialHistoryState', [o, current]);
          if (initial && 'state' in initial) {
            nativeReplaceState.call(o.history, initial.state, '');
          }
        } catch (err) { /* ignore */ }
      }
    }

    /* ---- worker WebSocket relay ---------------------------------------- */
    // A worker the page starts has no transport of its own: its
    // WebSockets are relayed over a MessagePort transferred to it
    // here, and opened with this document's WebSocket, so they
    // carry the destination site's cookies exactly as a WebSocket
    // the page itself opens. The worker side is the transport in
    // the worker inject script (controller.api.js); it intercepts
    // the port message before the site's handlers, so the site
    // sees only its own messages, and it accepts the port only
    // with the shell's transport token (boot.workerTransportToken,
    // minted per shell window and never handed to the page), so a
    // page posting its own port with the same shape cannot take
    // the relay over. Headers the worker's client named are not
    // forwarded: this document's WebSocket sets its own.
    // A worker script from another origin is refused as a
    // browser refuses it, dedicated and shared alike, a blob:
    // script naming another origin included; a data: script
    // stands, as it does in a browser. Relayed
    // sockets close with the worker: terminate, the shared
    // port's close, and the worker's own self.close (which the
    // inject script reports over the relay port) all close them.
    (function workerTransportRelay() {
      if (!o.MessageChannel || !o.WebSocket) return;
      /* One worker's relayed sockets at once. The server caps
       * streams at 256 per connection; a relay past that could
       * only hold sockets the server refuses, so the connect is
       * refused here in the same shape as a failed handshake. */
      var MAX_RELAY_SOCKETS = 256;
      function relay(port) {
        var sockets = Object.create(null);
        var count = 0;
        var closed = false;
        function fail(id) {
          try {
            port.postMessage({ type: 'error', id: id });
            port.postMessage({ type: 'close', id: id, code: 1006,
              reason: '', wasClean: false });
          } catch (err) { /* the port is gone */ }
        }
        function closeAll() {
          if (closed) return;
          closed = true;
          Object.keys(sockets).forEach(function (id) {
            /* 1001, as the server sees when a worker is
             * terminated or closes itself, not a normal 1000. */
            try { sockets[id].close(1001); } catch (err) { /* closed */ }
          });
          sockets = Object.create(null);
          count = 0;
          try { port.close(); } catch (err) { /* closed */ }
        }
        port.onmessage = function (ev) {
          var m = ev.data;
          if (!m || typeof m !== 'object' || closed) return;
          if (m.type === 'shutdown') {
            closeAll();
            return;
          }
          if (typeof m.id !== 'number' || !isFinite(m.id) ||
              Math.floor(m.id) !== m.id || m.id < 1) return;
          if (m.type === 'connect') {
            var protocols = m.protocols;
            var protocolsOk = protocols === undefined ||
              typeof protocols === 'string' ||
              (Array.isArray(protocols) && protocols.every(
                function (protocol) {
                  return typeof protocol === 'string';
                }));
            if (typeof m.url !== 'string' || !protocolsOk ||
                sockets[m.id] || count >= MAX_RELAY_SOCKETS) {
              fail(m.id);
              return;
            }
            var ws;
            try {
              ws = new o.WebSocket(m.url, protocols);
            } catch (err) {
              fail(m.id);
              return;
            }
            sockets[m.id] = ws;
            count++;
            ws.binaryType = 'arraybuffer';
            ws.onopen = function () {
              port.postMessage({ type: 'open', id: m.id,
                protocol: ws.protocol, extensions: ws.extensions });
            };
            ws.onmessage = function (e) {
              var data = e.data;
              port.postMessage({ type: 'message', id: m.id, data: data },
                data instanceof ArrayBuffer ? [data] : []);
            };
            ws.onerror = function () {
              port.postMessage({ type: 'error', id: m.id });
            };
            ws.onclose = function (e) {
              if (sockets[m.id] === ws) {
                delete sockets[m.id];
                count--;
              }
              port.postMessage({ type: 'close', id: m.id, code: e.code,
                reason: e.reason, wasClean: e.wasClean });
            };
          } else if (m.type === 'send') {
            var sending = sockets[m.id];
            if (sending) {
              try { sending.send(m.data); } catch (err) { /* closed */ }
            }
          } else if (m.type === 'close') {
            var closing = sockets[m.id];
            if (closing) {
              try { closing.close(m.code, m.reason); }
              catch (err) { /* closed */ }
            }
          }
        };
        if (port.start) port.start();
        return closeAll;
      }
      /* The script address the page named, judged against the
       * document's real origin: another origin's script is the
       * SecurityError a browser throws, before any worker runs.
       * A blob: script is judged by the origin it names, as a
       * browser judges it: every blob here is held on the proxy
       * origin, so one naming another site would otherwise run
       * that site's script with its cookies. The judged string
       * itself, in the app-origin form below where that applies,
       * is handed to the constructor, never the value it came
       * from: a value answering differently on a second
       * conversion would pass the judgement as one address and
       * start the worker from another. */
      /* The document a worker script is judged against. A frame
       * hooked in its initial about:blank document can commit to a
       * real site while boot still names that first document; the
       * committed proxied address then stands, not the embedder the
       * frame was hooked under. Only a document with no committed
       * real address is the about: document boot collected, and it
       * stands on its embedder: its own address has no origin to
       * judge against (a srcdoc document's baseURI is
       * about:srcdoc), so the embedder address is the origin and
       * the base, as a browser resolves and judges there. A
       * sandboxed about: document keeps the standing judgement:
       * its origin is opaque, not its embedder's. */
      function workerJudgement() {
        var committed = null;
        try { committed = decodeProxied(getLocation(o).href); }
        catch (err) { /* no committed proxied address */ }
        if (committed && committed.protocol !== 'http:' &&
            committed.protocol !== 'https:') committed = null;
        var embedderBase = !committed && boot.aboutDocument &&
          !sandboxOpaqueDocument() && boot.documentBaseUrl
          ? boot.documentBaseUrl : null;
        return {
          embedderBase: embedderBase,
          here: committed || (embedderBase
            ? new URL(embedderBase) : currentRealUrl())
        };
      }
      function checkWorkerScript(name, raw) {
        var text = String(raw);
        if (/^data:/i.test(text)) return text;
        var judgement = workerJudgement();
        var embedderBase = judgement.embedderBase;
        var here = judgement.here;
        if (/^blob:/i.test(text)) {
          var embedded = blobEmbeddedOrigin(text);
          /* A sandbox-opaque document's own blob names "null",
           * the opaque origin it stands on, beside the site-named
           * form the vendor createObjectURL hands it. */
          var sandboxedNull = sandboxOpaqueDocument() &&
            embedded === 'null';
          if (here && embedded !== here.origin && !sandboxedNull) {
            throw new o.DOMException(
              "Failed to construct '" + name + "': Script at '" +
              text + "' cannot be accessed from origin '" +
              here.origin + "'.", 'SecurityError');
          }
          return text;
        }
        var target;
        try {
          target = new URL(text, embedderBase || o.document.baseURI);
        } catch (err) {
          return text; /* the constructor judges a malformed address */
        }
        if (!here || !target) return text;
        if (target.protocol !== 'http:' && target.protocol !== 'https:') {
          return text;
        }
        if (target.origin !== here.origin) {
          throw new o.DOMException(
            "Failed to construct '" + name + "': Script at '" +
            target.href + "' cannot be accessed from origin '" +
            here.origin + "'.", 'SecurityError');
        }
        return text;
      }
      /* The Worker constructor of the nearest ancestor document
       * that is not itself an about: document, or null. A blob:
       * worker an about: document starts cannot be constructed
       * there: the blob is held on the proxy origin and the
       * address names the embedder origin, which this
       * document's own constructor judges against its native
       * origin and refuses, where a browser runs it on the
       * embedder's origin. The embedder document's constructor
       * is the one that runs a blob: worker naming its origin,
       * and its own wrap, where it stands, carries the relay. */
      function embedderWorkerConstructor(name) {
        var node;
        try { node = getParent(o); } catch (err) { return null; }
        for (var i = 0; node && node !== o && i < 32; i++) {
          var href;
          try { href = getLocation(node).href; } catch (err) { break; }
          if (!/^about:/i.test(href || '')) {
            var ctor = null;
            try { ctor = node[name]; } catch (err) { /* none */ }
            return typeof ctor === 'function' && ctor !== o[name]
              ? ctor : null;
          }
          var parent;
          try { parent = getParent(node); } catch (err) { break; }
          if (!parent || parent === node) break;
          node = parent;
        }
        return null;
      }
      /* One slot per constructor for this window, shared by
       * every install in it through boot (the plugin holds it
       * weakly by window; the page never sees it). A frame
       * touched in its initial blank document installs the
       * patch there, and that install's wrap survives the
       * navigation under the committed document's own wrap, so
       * one construction passes through both. The outer wrap
       * judges and hands the address on; the inner one, seeing
       * the very address the outer wrap marked in the slot,
       * passes it through unjudged and without a second relay
       * instead of judging the handed-on form as a page naming
       * - which refused a cross-site frame's own blob worker
       * once the outer wrap had renamed it, and would relay
       * the transport twice where it did not refuse. The mark
       * names the exact address and stands only while the
       * outer construction runs, so a construction page code
       * starts from a getter during it is judged as its own
       * unless it names that same already-judged address. */
      var wrapState = boot.workerWrapState || null;
      function wrap(name, shared) {
        var Original = o[name];
        if (typeof Original !== 'function') return;
        var slot = wrapState && wrapState[name] &&
          typeof wrapState[name] === 'object'
          ? wrapState[name] : null;
        var wrapped = new Proxy(Original, {
          construct: function (target, args, newTarget) {
            if (slot && slot.passThrough !== null &&
                args[0] === slot.passThrough) {
              slot.passThrough = null;
              return Reflect.construct(target, args, newTarget);
            }
            var judged = args.slice();
            judged[0] = checkWorkerScript(name, args[0]);
            var judgement = workerJudgement();
            var delegated = judgement.embedderBase &&
              /^blob:/i.test(judged[0])
              ? embedderWorkerConstructor(name) : null;
            /* A site-named blob stands as the page named it:
             * the vendor rewrite takes it into proxied form
             * encoding that same site-named address, and the
             * controller fetches the blob it names. Renaming
             * it onto the app origin first encoded an
             * app-origin blob instead, which the controller
             * refuses as a fetch from its own origin, so every
             * blob worker failed to load. The one renaming is
             * a sandbox-opaque document's "null" form, which
             * no rewrite takes and no browser loads: it is
             * named for the site the document stands on, the
             * pathname - the blob's identity, and with it a
             * shared worker's instance - standing unchanged,
             * and the sandbox mark on the rewritten address
             * carries its opaque namespace as it does for the
             * site-named form the vendor createObjectURL hands
             * such a document. The about: delegation above
             * stands as it was, unconverted. */
            if (!delegated && !judgement.embedderBase &&
                judgement.here && sandboxOpaqueDocument() &&
                /^blob:null\//i.test(judged[0])) {
              judged[0] = 'blob:' + judgement.here.origin +
                judged[0].slice('blob:null'.length);
            }
            var worker;
            if (slot && !delegated) slot.passThrough = judged[0];
            try {
              worker = Reflect.construct(
                delegated || target, judged, newTarget);
            } finally {
              if (slot) slot.passThrough = null;
            }
            if (delegated) return worker;
            try {
              var channel = new o.MessageChannel();
              var closeRelay = relay(channel.port1);
              var message = {
                __yoroxyWorkerTransport: boot.workerTransportToken || null
              };
              if (shared) {
                worker.port.postMessage(message, [channel.port2]);
                var nativePortClose = worker.port.close;
                worker.port.close = function () {
                  closeRelay();
                  return nativePortClose.apply(this, arguments);
                };
              } else {
                worker.postMessage(message, [channel.port2]);
                var nativeTerminate = worker.terminate;
                worker.terminate = function () {
                  closeRelay();
                  return nativeTerminate.apply(this, arguments);
                };
              }
            } catch (err) { /* the worker runs without the relay */ }
            return worker;
          }
        });
        try { o[name] = wrapped; } catch (err) { /* ignore */ }
        if (o[name] !== wrapped) {
          try {
            Object.defineProperty(o, name,
              { value: wrapped, writable: true, configurable: true });
          } catch (err) { /* the constructor stays as it was */ }
        }
      }
      wrap('Worker', false);
      wrap('SharedWorker', true);
    })();

    /* A blob: address an about: document creates names its
     * embedder's origin in a browser, the origin the document
     * stands on; the vendor createObjectURL names "null"
     * there, as it does for a sandboxed document, and an
     * address in that form loads nothing and starts no
     * worker. Name the embedder origin boot collected, the
     * pathname standing as the vendor handed it out. A
     * sandboxed about: document keeps the "null" form, as a
     * browser names its blobs. The blob itself is held on
     * the proxy origin, so a fetch of the embedder-named
     * address is handed the proxy-origin form, the form the
     * browser holds it in; the address the page named stands
     * in its own reads. */
    install(function () {
      if (!boot.aboutDocument || sandboxOpaqueDocument() ||
          !boot.documentBaseUrl || !o.URL) return;
      var baseOrigin = originOf(boot.documentBaseUrl);
      var nativeCreate = o.URL.createObjectURL;
      if (!baseOrigin || baseOrigin === 'null' ||
          typeof nativeCreate !== 'function') return;
      installWrapper(o.URL, 'createObjectURL', function (blob) {
        var created = nativeCreate.call(this, blob);
        return typeof created === 'string' &&
          /^blob:null\//i.test(created)
          ? 'blob:' + baseOrigin + created.slice('blob:null'.length)
          : created;
      });
      var nativeFetch = o.fetch;
      if (typeof nativeFetch !== 'function') return;
      installWrapper(o, 'fetch', function (input, init) {
        var address = typeof input === 'string' ? input
          : input && typeof input.url === 'string' ? input.url
          : input && typeof input.href === 'string' ? input.href
          : null;
        if (address && blobEmbeddedOrigin(address) === baseOrigin) {
          var held = nativeBlobAddress(address);
          if (held) {
            if (typeof input === 'string' ||
                (input && typeof input.href === 'string' &&
                 typeof input.url !== 'string')) {
              return nativeFetch.call(this, held, init);
            }
            try {
              return nativeFetch.call(this,
                new o.Request(held, input), init);
            } catch (err) { /* the standing fetch judges it */ }
          }
        }
        return nativeFetch.apply(this, arguments);
      });
    });

    /* ---- meta refresh ---------------------------------------------------- */
    // Followed here instead of natively so the refresh replaces the current
    // history entry rather than adding one, in every frame: a nested
    // frame's refresh replaces that frame, as a browser's would. The
    // patch installs before the document is parsed, and a page may also
    // insert the meta from script after load, at any depth, or change
    // its attributes, so the whole document element subtree is watched
    // (child list and the two attributes). The vendor attribute table
    // takes a refresh-shaped meta content off the element by a null
    // rule on every setting path, the original kept only as its
    // encoded stash, so no refresh address stands in the document for
    // the browser to schedule natively; taking the meta over here is
    // what makes the navigation a replace. The first
    // valid refresh wins, as in a browser.
    (function metaRefresh() {
      var done = false;
      var observer = null;
      var ATTRS = ['http-equiv', 'content',
        'scramjet-attr-http-equiv', 'scramjet-attr-content'];

      function attr(el, name) {
        if (nativeGetAttr) {
          var value = nativeGetAttr(el, name) ||
            nativeGetAttr(el, 'scramjet-attr-' + name);
          /* A scramjet-attr original is stored XOR-encoded (the
           * vendor patch in scramjet.js; stashDecode above). */
          value = stashDecode(value);
          return value;
        }
        return el.getAttribute(name);
      }

      function disconnect() {
        if (observer) observer.disconnect();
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
          // The stash original may itself stand in proxied form (the
          // markup Scramjet rewrote); unwrap it back to the real URL.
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
          if (isTabTop()) {
            if (shell) {
              try { callShell('replaceNext', [o]); } catch (err) { /* ignore */ }
            }
            navigateWindow(o, target);
          } else {
            navigateWindowReplace(o, target);
          }
        }, delay * 1000);
        return true;
      }

      function scanNode(node) {
        if (done || !node || node.nodeType !== 1) return;
        if (node.localName === 'meta') {
          take(node);
          return;
        }
        if (!node.firstElementChild || !node.getElementsByTagName) return;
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
      }

      scanDocument();
      if (done) return;
      try {
        observer = new o.MutationObserver(onRecords);
        /* The document itself, not its document element: the
         * element standing at install time is not guaranteed to be
         * the one the finished document keeps, and an observer on a
         * replaced element sees nothing ever again, while the
         * document node covers whichever element stands under it. */
        observer.observe(o.document, {
          childList: true, subtree: true,
          attributes: true, attributeFilter: ATTRS
        });
      } catch (err) { /* ignore */ }
      if (o.document.readyState === 'loading') {
        o.document.addEventListener('DOMContentLoaded', function () {
          if (!done) scanDocument();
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
     * readings are refused outright below: the tab frame's allow
     * delegation and the Permissions-Policy header both deny the
     * battery feature, but a browser that does not gate
     * navigator.getBattery on that policy would still hand the
     * charge state to every site, so the patch answers with the
     * policy-denied form itself. Sensor readings and the other
     * features with no request API here (accelerometer, gyroscope,
     * magnetometer, ...) are left to that delegation, which
     * denies them. A request from a frame whose embedding
     * delegation denies the feature (an iframe allow list naming
     * it 'none', or a Permissions-Policy that does not allow it
     * here) is refused at once, without a shell prompt the native
     * call could only refuse after an Allow.
     *
     * Worker scopes cannot ask the shell: a dedicated or shared
     * worker has no bridge to it. The worker prelude the vendored
     * controller injects ahead of a worker's own script (see
     * vendor/scramjet/UPSTREAM.md) therefore holds the same line
     * without a prompt: permissions.query answers 'prompt' for a
     * gated feature (never a grant another site earned), the
     * usb / hid / serial / bluetooth device lists are empty,
     * Notification is refused as a denied request is, and
     * getBattery, where a browser exposes it in a worker at all,
     * is refused as it is here; where it does not, it stays
     * absent. A service worker's
     * showNotification runs in the service worker's own scope,
     * which neither patch reaches. Push subscription, and
     * ServiceWorkerRegistration.showNotification and
     * getNotifications from the page, are gated below; a
     * notification a service worker shows on its own, for example
     * from a push event, is governed by the browser permission for
     * the proxy origin, which names no site. Worker construction
     * itself is left unchanged, since rewriting the worker script
     * URL to inject a prelude would change the worker's base URL
     * and break relative importScripts; the prelude rides the
     * inject scripts the controller already prepends.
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
      if (keys.length > 9) return undefined;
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
      /* Canonical: the same detail built in a different key
       * order is the same grant, as sameRequest already judges
       * it. List order stands - it is part of the detail as
       * named, and widening past it is not this key's to do. */
      var detail = cleaned ? Object.keys(cleaned).sort().map(function (key) {
        return key + '=' + JSON.stringify(cleaned[key]);
      }).join('\n') : '';
      return features.slice().sort().join(',') + '\n' + detail;
    }

    /*
     * Whether this document's own delegation already denies a
     * feature, so asking the shell could only end in a native
     * refusal after an Allow: an embedding frame's allow list
     * naming the feature 'none' (collected by the plugin into
     * boot.delegationDeniedFeatures, since a browser without a
     * permissions-policy object still honours that list), or the
     * document's permissions policy not allowing the feature
     * here. Six gated features have no Permissions-Policy name
     * and cannot be denied this way; they are never in either
     * list. A policy object that does not know the feature name
     * at all is not read as a denial: the name is only judged
     * where the browser lists it among its policy features.
     */
    var NO_POLICY_NAME = {
      'notifications': true, 'credential-management': true,
      'device-motion': true, 'device-orientation': true,
      'persistent-storage': true, 'device-enumeration': true
    };
    var delegationDenied = Object.create(null);
    (boot.delegationDeniedFeatures || []).forEach(function (feature) {
      delegationDenied[feature] = true;
    });
    var policyFeatures = null; // null: not read yet; false: no list
    function delegationDenies(feature) {
      if (NO_POLICY_NAME[feature]) return false;
      if (delegationDenied[feature]) return true;
      try {
        var policy = o.document.permissionsPolicy ||
          o.document.featurePolicy;
        if (!policy || typeof policy.allowsFeature !== 'function') {
          return false;
        }
        if (policyFeatures === null) {
          policyFeatures = typeof policy.features === 'function'
            ? policy.features() : false;
        }
        if (Array.isArray(policyFeatures) &&
            policyFeatures.indexOf(feature) === -1) {
          return false;
        }
        return !policy.allowsFeature(feature);
      } catch (err) {
        return false;
      }
    }

    /*
     * Asks the shell about a feature request and resolves with the
     * per-feature result { allowed: [...], denied: [...] } naming
     * every feature asked for: a request for several features can
     * be partly allowed, and a caller that can proceed with part
     * of it (getUserMedia with one of camera / microphone) does.
     * The bridge answers in the same shape; a plain boolean from
     * it is read as all or nothing. A feature this document's
     * delegation already denies (delegationDenies) is refused
     * here and never reaches the shell's prompt; the rest of a
     * multi-feature request is asked about as usual.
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
          var askable = features.filter(function (feature) {
            return !delegationDenies(feature);
          });
          if (!askable.length) {
            resolve(result([]));
            return;
          }
          var how = permissionPolicy(askable, cleaned, policy);
          if (how === 'auto') {
            resolve(result(askable));
            return;
          }
          var key = sessionGrantKey(askable, cleaned);
          if (how === 'session' && sessionGrants[key]) {
            resolve(result(askable));
            return;
          }
          var req = { opener: o, features: askable.slice() };
          if (cleaned) req.detail = cleaned;
          callShell('requestPermission', [
            req,
            function (answer) {
              var allowed = answer === true ? askable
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

    /*
     * A facade that is itself an EventTarget, wearing the native
     * interface's prototype (PermissionStatus, Notification)
     * through one intermediate prototype of its own: its
     * listeners see the facade as target, currentTarget and this,
     * a page dispatching an event on it by hand reaches its
     * handlers, and addEventListener is the native one, brand
     * check and all - the instance carries EventTarget's own
     * internal slots, only its prototype is swapped. The
     * intermediate carries the facade's on* accessors
     * (defineEventHandler), as the native interface's prototype
     * carries its own, so deleting facade.onchange removes
     * nothing and assigning again runs the setter instead of
     * creating an own data property over a trampoline still
     * holding the old handler. instanceof the interface and
     * EventTarget both hold through the intermediate; the price
     * is that Object.getPrototypeOf(facade) is the intermediate,
     * not the interface's prototype, so an equality check
     * against that prototype fails where a native instance's
     * would pass (and the on* names are inherited, not own keys,
     * as natively). The other price is the reliance itself: an
     * engine whose EventTarget methods refused a swapped
     * prototype would break the facade's events where a hidden
     * delegate target would not, and the native interface's own
     * methods (Notification's close, say) still brand-check
     * against the native interface, so those stay shadowed by
     * the facade's own. If the prototype cannot be swapped the
     * facade is a plain EventTarget: its events still behave,
     * only instanceof the interface is lost.
     */
    var facadeProtos = new WeakMap();
    function eventFacade(proto) {
      var facade = new o.EventTarget();
      var intermediate = Object.create(proto || o.EventTarget.prototype);
      try {
        Object.setPrototypeOf(facade, intermediate);
        facadeProtos.set(facade, intermediate);
      } catch (err) { /* a plain EventTarget still carries the events */ }
      return facade;
    }

    /* An on* handler property on such a facade, with the native
     * registration semantics: the handler takes its place in the
     * listener order when first set, keeps that place when
     * replaced, and leaves the order when set to a non-function.
     * The accessor stands on the facade's intermediate prototype
     * (eventFacade), never as an own property a page could delete
     * and then shadow with a plain assignment. Registration goes
     * through EventTarget.prototype directly, so a page shadowing
     * the facade's own addEventListener cannot move or lose the
     * handler. */
    function defineEventHandler(facade, key, type) {
      var handler;
      var registered = false;
      function trampoline(ev) {
        if (handler) handler.call(facade, ev);
      }
      Object.defineProperty(facadeProtos.get(facade) || facade, key, {
        get: function () { return handler; },
        set: function (value) {
          handler = typeof value === 'function' ? value : null;
          if (handler && !registered) {
            o.EventTarget.prototype.addEventListener.call(
              facade, type, trampoline);
            registered = true;
          } else if (!handler && registered) {
            o.EventTarget.prototype.removeEventListener.call(
              facade, type, trampoline);
            registered = false;
          }
        },
        enumerable: true,
        configurable: true
      });
    }

    /* Fires an event on a facade from inside, through the native
     * dispatch whatever the page shadowed on the facade itself. */
    function fireOnFacade(facade, type) {
      try {
        o.EventTarget.prototype.dispatchEvent.call(
          facade, new o.Event(type));
      } catch (err) { /* ignore */ }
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
     * is derived from the snapshot. prepareArgs, when given, runs
     * after an allow on the confirmed snapshot and may resolve to
     * the arguments the native call receives (showNotification
     * resolving its image addresses through the proxy); it cannot
     * widen the confirmed request, which was derived and re-derived
     * before it runs.
     */
    function wrapPromiseMethod(obj, key, ctor, featuresFor, onDeny,
      normalizeArgs, prepareArgs) {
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
              if (!prepareArgs) return nativeFn.apply(that, snapshot);
              return o.Promise.resolve(prepareArgs(snapshot))
                .then(function (prepared) {
                  return nativeFn.apply(that, prepared);
                });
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
            /* No watch is started, so none is recorded: a stub
             * entry per call would accumulate for the document's
             * life. The id is still this patch's own. */
            var id = ++watchSeq;
            if (typeof error === 'function') {
              nativeSetTimeout.call(o, function () {
                error(geoError(1, 'The request to use geolocation was denied.'));
              }, 0);
            }
            return id;
          });
          installWrapper(geoProto, 'clearWatch', function (id) {
            var entry = watches[id];
            if (!entry) {
              /* An id this patch did not hand out names no watch
               * of the page's: forwarding it natively could clear
               * a real watch whose native id happens to match. */
              return;
            }
            entry.cancelled = true;
            delete watches[id];
            if (entry.realId !== null) nativeClearWatch.call(this, entry.realId);
          });
        }
      }
    });

    /* Clipboard read is prompted on. Write runs natively under the
     * browser's focus and gesture rules and is reported to the
     * shell, which names the real site: a write the user did not
     * expect is visible, without an asynchronous prompt spending
     * the gesture the write needs. */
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
          /* A cross-origin embed its page did not delegate
           * clipboard-write to cannot write, as natively. */
          if (delegationDenies('clipboard-write')) {
            return o.Promise.reject(notAllowed('clipboard-write'));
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
          if (delegationDenies('web-share')) {
            return o.Promise.reject(notAllowed('share'));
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
          if (delegationDenies('web-share')) return false;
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

    /* A sequence of dictionaries a request is derived from (payment
     * method data, identity providers), fixed as an array of plain
     * dictionaries: a sequence given as any iterable is consumed
     * here, once, so the entries derived from are the entries the
     * native call receives. A value that is no sequence at all is
     * left for the native conversion to refuse. */
    function dictionarySequence(value, members) {
      if (!value || typeof value !== 'object') return value;
      var list;
      if (Array.isArray(value)) {
        list = value.slice();
      } else if (typeof o.Symbol === 'function' && o.Symbol.iterator &&
          typeof value[o.Symbol.iterator] === 'function') {
        list = [];
        var iterator = value[o.Symbol.iterator]();
        var step;
        while (!(step = iterator.next()).done) {
          list.push(step.value);
          if (list.length > 10000) {
            throw new o.TypeError('The argument is too large to confirm.');
          }
        }
      } else {
        return value;
      }
      return list.map(function (entry) {
        return plainDictionary(entry, members);
      });
    }
    /* The origins a list of URL strings names, deduplicated and
     * sorted: the detail form a prompt and a stored grant compare.
     * A string that is no http(s) URL names no origin here; the
     * native call judges it itself. */
    function urlOrigins(values) {
      var origins = [];
      values.forEach(function (value) {
        if (typeof value !== 'string') return;
        var absolute = toAbsolute(value);
        var origin = absolute ? originOf(absolute) : null;
        if (origin && origins.indexOf(origin) === -1) origins.push(origin);
      });
      return origins.sort();
    }

    /*
     * PaymentRequest. show is the payment request, and
     * canMakePayment / hasEnrolledInstrument look like mere reports,
     * but for a URL-form payment method the browser fetches that
     * method's manifest from the real URL itself - outside the
     * service worker, query and all - before either check answers.
     * The constructor is therefore wrapped to remember, per request,
     * the origins its URL-form methods name (standardized methods
     * like basic-card name none and fetch nothing): a check on a
     * request with no URL-form method runs natively with no prompt,
     * as before, and a check or show on one with them asks first,
     * naming those origins in the detail, so the manifest is fetched
     * directly only for hosts the user was shown. A request this
     * patch did not construct (the native constructor reached some
     * other way) names no origins here, so its checks and show ask
     * with no detail rather than fetch unconfirmed. The native
     * request itself is constructed from the snapshot, synchronously,
     * so its validation and brand are the native ones; a refused
     * check resolves false, as a check with no instrument to report
     * does, and a refused show rejects NotAllowedError.
     */
    install(function () {
      var NativePaymentRequest = o.PaymentRequest;
      if (typeof NativePaymentRequest !== 'function') return;
      var paymentDetails = new WeakMap();
      function detailOf(request) {
        return paymentDetails.has(request)
          ? paymentDetails.get(request) : undefined;
      }
      function PaymentRequest(_methodData, _details, _options) {
        if (!(this instanceof PaymentRequest)) {
          throw new o.TypeError(
            "Failed to construct 'PaymentRequest': Please use the 'new' operator.");
        }
        var args = Array.prototype.slice.call(arguments);
        args[0] = dictionarySequence(args[0], ['supportedMethods', 'data']);
        if (Array.isArray(args[0])) {
          args[0].forEach(function (entry) {
            if (entry && typeof entry === 'object' &&
                'supportedMethods' in entry) {
              entry.supportedMethods = stringPosition(entry.supportedMethods);
            }
          });
        }
        var snapshot = snapshotArgs(args);
        var request = new NativePaymentRequest(
          snapshot[0], snapshot[1], snapshot[2]);
        var methods = Array.isArray(snapshot[0])
          ? snapshot[0].map(function (entry) {
              return entry && typeof entry === 'object'
                ? entry.supportedMethods : undefined;
            }) : [];
        var origins = urlOrigins(methods.filter(function (method) {
          /* Only an absolute URL is a URL-form method identifier; a
           * relative string is a standardized identifier the browser
           * does not fetch, however it resolves against the page. */
          return typeof method === 'string' && !!originOf(method);
        }));
        paymentDetails.set(request,
          origins.length ? { paymentMethods: origins } : null);
        return request;
      }
      PaymentRequest.prototype = NativePaymentRequest.prototype;
      try {
        Object.defineProperty(PaymentRequest, 'length',
          { value: NativePaymentRequest.length, configurable: true });
      } catch (err) { /* the shape is cosmetic */ }
      Object.getOwnPropertyNames(NativePaymentRequest).forEach(function (key) {
        if (key === 'prototype' || key === 'length' || key === 'name') return;
        try {
          Object.defineProperty(PaymentRequest, key,
            Object.getOwnPropertyDescriptor(NativePaymentRequest, key));
        } catch (err) { /* ignore */ }
      });
      var installed = false;
      try {
        o.PaymentRequest = PaymentRequest;
        installed = o.PaymentRequest === PaymentRequest;
      } catch (err) { /* fall through to defineProperty */ }
      if (!installed) {
        try {
          Object.defineProperty(o, 'PaymentRequest', {
            value: PaymentRequest, writable: true, configurable: true
          });
        } catch (err) { /* requests stay unknown and ask unnamed */ }
      }
      var proto = NativePaymentRequest.prototype;
      if (typeof proto.show === 'function') {
        var nativeShow = proto.show;
        installWrapper(proto, 'show', function () {
          if (!isInstance(this, NativePaymentRequest)) {
            return o.Promise.reject(new o.TypeError('Illegal invocation'));
          }
          var self = this;
          var snapshot;
          try {
            snapshot = snapshotArgs(Array.prototype.slice.call(arguments));
          } catch (err) {
            return o.Promise.reject(err);
          }
          return confirmAll(['payment'], detailOf(self) || null)
            .then(function (allowed) {
              if (!allowed) throw notAllowed('payment');
              return nativeShow.apply(self, snapshot);
            });
        }, function () {
          return o.Promise.reject(notAllowed('payment'));
        });
      }
      ['canMakePayment', 'hasEnrolledInstrument'].forEach(function (key) {
        if (typeof proto[key] !== 'function') return;
        var nativeCheck = proto[key];
        installWrapper(proto, key, function () {
          if (!isInstance(this, NativePaymentRequest)) {
            return o.Promise.reject(new o.TypeError('Illegal invocation'));
          }
          var self = this;
          var detail = detailOf(self);
          if (detail === null) {
            try {
              return o.Promise.resolve(nativeCheck.call(self));
            } catch (err) {
              return o.Promise.reject(err);
            }
          }
          return confirmAll(['payment'], detail || null)
            .then(function (allowed) {
              return allowed ? nativeCheck.call(self) : false;
            });
        }, function () {
          return o.Promise.resolve(false);
        });
      });
    });

    /* Credential Management and WebAuthn: a publicKey option is a
     * WebAuthn ceremony, an identity option a federated sign-in
     * (FedCM), an otp option a one-time code from a message
     * (WebOTP), and anything else (password, federated)
     * credential access for this origin. Each is its own feature,
     * so an always-allow for one never covers another. A denied
     * password or federated get resolves null, as a declined
     * credential picker does; the rest reject NotAllowedError, as
     * their native ceremonies do when refused. The options are
     * snapshotted, so a member added while the prompt is up cannot
     * turn one confirmation into another ceremony.
     *
     * Three of these ceremonies have no success path in a proxied
     * document and are refused before any prompt, in the error
     * form the native call itself answers with: a passkey
     * ceremony is bound to the document's origin, which here is
     * the proxy's, so the site's relying-party id fails the
     * browser's domain check (SecurityError) and an omitted id
     * would mint a credential for the proxy origin the site
     * cannot verify; a federated sign-in names the proxy origin
     * to the identity provider as the relying party and fails
     * retrieving a token (NetworkError); and a digital credential
     * request is denied by the tab frame's delegation, which no
     * prompt answer lifts (NotAllowedError). Prompting first
     * would ask the user to allow a request that then always
     * fails. A document whose real origin is this origin itself
     * is not proxied in that sense, and its passkey and federated
     * ceremonies prompt and run as usual. */
    function ceremonyUnavailable() {
      var real = currentRealUrl();
      if (!real) return false;
      try {
        return real.origin !== getLocation(o).origin;
      } catch (err) {
        return false;
      }
    }
    var credentialFeatures = function (kind) {
      return function (args) {
        var options = args[0];
        if (options && typeof options === 'object') {
          if (options.digital && kind !== 'store') {
            throw deniedError('NotAllowedError',
              "The 'digital-credentials-" + kind +
              "' feature is not enabled in this document.");
          }
          if (options.publicKey) {
            if (ceremonyUnavailable()) {
              throw deniedError('SecurityError',
                'This is an invalid domain.');
            }
            return [kind === 'get'
              ? 'publickey-credentials-get'
              : 'publickey-credentials-create'];
          }
          if (kind === 'get' && options.identity) {
            if (ceremonyUnavailable()) {
              throw deniedError('NetworkError',
                'Error retrieving a token.');
            }
            /* The browser connects to the identity provider itself
             * once this is allowed, so the prompt names the origins
             * the providers' config URLs resolve to. A provider
             * naming no readable http(s) config URL contributes no
             * origin; the native call refuses it itself. */
            var identity = options.identity;
            var providers = identity && typeof identity === 'object' &&
              Array.isArray(identity.providers) ? identity.providers : [];
            return {
              features: ['identity-credentials-get'],
              detail: {
                identityProviders: urlOrigins(providers.map(
                  function (provider) {
                    return provider && typeof provider === 'object'
                      ? provider.configURL : undefined;
                  }))
              }
            };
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
      /* The identity providers decide which origin the prompt names,
       * so they are fixed as plain dictionaries with their config
       * URLs converted once, as the payment method data is above. */
      if (args[0] && typeof args[0] === 'object' &&
          args[0].identity && typeof args[0].identity === 'object') {
        var identity = plainDictionary(args[0].identity,
          ['providers', 'context', 'mode']);
        identity.providers = dictionarySequence(identity.providers,
          ['configURL', 'clientId', 'nonce', 'loginHint', 'domainHint',
           'params', 'fields', 'accountLabel']);
        if (Array.isArray(identity.providers)) {
          identity.providers.forEach(function (provider) {
            if (provider && typeof provider === 'object' &&
                'configURL' in provider) {
              provider.configURL = stringPosition(provider.configURL);
            }
          });
        }
        ['context', 'mode'].forEach(function (member) {
          if (member in identity) {
            identity[member] = stringPosition(identity[member]);
          }
        });
        args[0].identity = identity;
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
     * ceremony whose stored credentials they describe, and refused
     * with it where that ceremony cannot run. */
    ['signalAllAcceptedCredentials', 'signalCurrentUserDetails',
     'signalUnknownCredential'].forEach(function (key) {
      install(function () {
        wrapPromiseMethod(o.PublicKeyCredential, key, null,
          function () {
            if (ceremonyUnavailable()) {
              throw deniedError('SecurityError',
                'This is an invalid domain.');
            }
            return ['publickey-credentials-create'];
          });
      });
    });
    /* navigator.login.setStatus only declares the site's login state
     * for federated credential prompts; the credential access itself
     * is confirmed at credentials.get, so declaring a state asks for
     * nothing here. */

    /* App badging: the badge stands on the installed app for this
     * origin, which here is the shell, shared by every site and
     * naming none of them, so a proxied page badging it would mark
     * the shell for a site the user cannot tell from the badge.
     * Both methods resolve without badging anything, as they do in
     * a browser tab with no installed app to badge; the contents
     * argument is still converted, so a value the native WebIDL
     * conversion refuses is refused here too. */
    install(function () {
      var proto = o.Navigator && o.Navigator.prototype;
      if (!proto) return;
      ['setAppBadge', 'clearAppBadge'].forEach(function (key) {
        if (typeof proto[key] !== 'function') return;
        installWrapper(proto, key, function (contents) {
          if (!isInstance(this, o.Navigator)) {
            return o.Promise.reject(new o.TypeError('Illegal invocation'));
          }
          if (key === 'setAppBadge' && contents !== undefined) {
            if (typeof contents === 'bigint') {
              return o.Promise.reject(new o.TypeError(
                'The provided value is not of type \'unsigned long long\'.'));
            }
            try {
              Number(contents);
            } catch (err) {
              return o.Promise.reject(err);
            }
          }
          return o.Promise.resolve();
        }, function () { return o.Promise.resolve(); });
      });
    });

    /* Protocol handler registration: the vendor replaces both
     * methods with no-ops, so a handler is never registered for
     * the proxy origin. Left there, an invalid scheme or a
     * cross-origin handler address is silently accepted where a
     * browser tab refuses it. The registration is judged as the
     * native call judges it against the site's own origin - the
     * scheme syntax, the scheme allowlist (or a web+ scheme), a
     * handler address carrying %s on the site's origin - and a
     * valid registration then stands as the no-op it is: nothing
     * is registered, and the scheme is never handed to the site. */
    install(function () {
      var proto = o.Navigator && o.Navigator.prototype;
      if (!proto ||
          typeof proto.registerProtocolHandler !== 'function') return;
      var HANDLER_SCHEMES = {
        bitcoin: true, geo: true, im: true, irc: true, ircs: true,
        magnet: true, mailto: true, matrix: true, mms: true,
        news: true, nntp: true, openpgp4fpr: true, sip: true,
        sms: true, smsto: true, ssh: true, tel: true, urn: true,
        webcal: true, xmpp: true
      };
      installWrapper(proto, 'registerProtocolHandler',
        function (scheme, url) {
          if (!isInstance(this, o.Navigator)) {
            throw new o.TypeError('Illegal invocation');
          }
          scheme = String(scheme);
          if (!/^[A-Za-z][A-Za-z0-9+.-]*$/.test(scheme)) {
            throw deniedError('SecurityError',
              "Failed to execute 'registerProtocolHandler' on " +
              "'Navigator': The scheme name '" + scheme +
              "' is not allowed by URI syntax (RFC3986).");
          }
          var lower = scheme.toLowerCase();
          if (!HANDLER_SCHEMES[lower] &&
              lower.indexOf('web+') !== 0) {
            throw deniedError('SecurityError',
              "Failed to execute 'registerProtocolHandler' on " +
              "'Navigator': The scheme '" + scheme +
              "' doesn't belong to the scheme allowlist. Please " +
              "prefix non-allowlisted schemes with the string 'web+'.");
          }
          var real = currentRealUrl();
          var handler;
          try {
            handler = new URL(String(url), real ? real.href : undefined);
          } catch (err) {
            throw deniedError('SyntaxError',
              "Failed to execute 'registerProtocolHandler' on " +
              "'Navigator': The url provided ('" + String(url) +
              "') is not a valid URL.");
          }
          if (handler.href.indexOf('%s') === -1) {
            throw deniedError('SyntaxError',
              "Failed to execute 'registerProtocolHandler' on " +
              "'Navigator': The url provided ('" + handler.href +
              "') does not contain '%s'.");
          }
          if (!real || handler.origin !== real.origin) {
            throw deniedError('SecurityError',
              "Failed to execute 'registerProtocolHandler' on " +
              "'Navigator': Can only register custom handler in " +
              "the document's origin.");
          }
          return undefined;
        },
        function () { return undefined; });
    });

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

    /* Battery: refused outright, in the form a permissions
     * policy that denies the battery feature answers with, since
     * the delegation and header denial alone do not stop a
     * browser that does not gate getBattery on the policy. The
     * method stays present where the browser has it, so feature
     * detection reads as it does on a policy-denied page; no
     * BatteryManager is ever handed out, so its level, charging
     * state and change events stay unread. */
    install(function () {
      var proto = o.Navigator && o.Navigator.prototype;
      if (!proto || typeof proto.getBattery !== 'function') return;
      installWrapper(proto, 'getBattery', function () {
        if (!isInstance(this, o.Navigator)) {
          return o.Promise.reject(new o.TypeError('Illegal invocation'));
        }
        return o.Promise.reject(notAllowed('battery'));
      }, function () {
        return o.Promise.reject(notAllowed('battery'));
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
        fixedFeatures(['notifications']), null, function (args) {
          if (args[1] && typeof args[1] === 'object') {
            args[1] = namespaceNotificationTag(args[1]);
          }
        }, function (args) {
          /* The image addresses are fetched through the proxy and
           * handed over as data: form (browserImageUrl), after the
           * allow, so a refused notification fetches nothing. */
          if (!args[1] || typeof args[1] !== 'object') return args;
          return resolveNotificationOptions(args[1])
            .then(function (opts) {
              var prepared = args.slice();
              prepared[1] = opts;
              return prepared;
            });
        });
    });
    install(function () {
      wrapPromiseMethod(
        o.ServiceWorkerRegistration && o.ServiceWorkerRegistration.prototype,
        'getNotifications', o.ServiceWorkerRegistration,
        fixedFeatures(['notifications']), emptyDeviceList, function (args) {
          /* Tags are namespaced by origin on the way in
           * (namespaceNotificationTag); a filter by tag names the
           * same namespaced tag. */
          var here = currentRealUrl();
          if (here && args[0] && typeof args[0] === 'object' &&
              typeof args[0].tag === 'string' && args[0].tag) {
            var filter = {};
            Object.keys(args[0]).forEach(function (key) {
              filter[key] = args[0][key];
            });
            filter.tag = here.origin + '\n' + filter.tag;
            args[0] = filter;
          }
        });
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
     * allowed without a prompt answers 'granted' - the shell will
     * not ask; the native call still decides its own outcome -
     * with two exceptions whose blanket 'granted' would state
     * more than that: persistent storage, where 'granted' is the
     * browser's word for storage that is actually persisted, so
     * the answer follows persisted() for the shared origin and
     * is 'prompt' while persist() would still have to be asked
     * for; and encrypted media, whose identifying form is
     * prompted on and whose query descriptor cannot name a form,
     * so the answer is the shell's standing state for it, as for
     * a prompted feature. A feature whose allowance this
     * document already holds answers 'granted' too. Otherwise
     * the shell is asked through the bridge:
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
     * reads is the shell's current one. A feature this document's
     * delegation denies answers 'denied', as do battery, whose
     * request API is refused outright above, and the motion
     * sensors the delegation denies. Features outside the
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
      /* Not gated features: battery is refused outright, and the
       * motion sensors are denied by the tab frame's delegation,
       * so their query answers say so instead of the browser's
       * grant or prompt for the proxy origin. */
      FEATURE_OF_QUERY.battery = 'battery';
      FEATURE_OF_QUERY.accelerometer = 'accelerometer';
      FEATURE_OF_QUERY.gyroscope = 'gyroscope';
      FEATURE_OF_QUERY.magnetometer = 'magnetometer';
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
      /* Captured as the patch installs, before page scripts run,
       * so a persisted() the page replaces cannot answer the
       * persistent-storage query for it. The storage manager is
       * the shared origin's, as persist() itself is. */
      var storageManager = o.navigator && o.navigator.storage;
      var nativePersisted = storageManager &&
        typeof storageManager.persisted === 'function'
        ? storageManager.persisted : null;
      function persistedState() {
        if (!nativePersisted) return o.Promise.resolve('prompt');
        try {
          return nativePersisted.call(storageManager).then(
            function (persisted) {
              return persisted ? 'granted' : 'prompt';
            },
            function () { return 'prompt'; });
        } catch (err) {
          return o.Promise.resolve('prompt');
        }
      }
      function permissionStateOf(feature, detail) {
        if (feature === 'battery' || delegationDenies(feature)) {
          return o.Promise.resolve('denied');
        }
        /* A feature whose request API this document does not have
         * or cannot complete answers denied, as its request does:
         * idle detection is not exposed in a frame, and the
         * passkey and federated ceremonies are refused above. */
        if (feature === 'idle-detection' && !o.IdleDetector) {
          return o.Promise.resolve('denied');
        }
        if ((feature === 'publickey-credentials-get' ||
             feature === 'publickey-credentials-create' ||
             feature === 'identity-credentials-get') &&
            ceremonyUnavailable()) {
          return o.Promise.resolve('denied');
        }
        var cleaned = cleanDetail(detail);
        if (cleaned === undefined) return o.Promise.resolve('prompt');
        var how = permissionPolicy([feature], cleaned, null);
        if (how === 'auto') {
          if (feature === 'persistent-storage') {
            return persistedState();
          }
          if (feature === 'encrypted-media') {
            return shellPermissionState(feature, cleaned);
          }
          return o.Promise.resolve('granted');
        }
        if (how === 'session' &&
            sessionGrants[sessionGrantKey([feature], cleaned)]) {
          return o.Promise.resolve('granted');
        }
        return shellPermissionState(feature, cleaned);
      }
      /* One facade per query name and detail, as the native query
       * answers with one status per descriptor. The setter that
       * refreshes a standing facade's state is kept beside it here,
       * never on the facade a page is handed. */
      var facades = Object.create(null);
      function wrapStatus(nativeStatus, name, feature, detail, state) {
        var facadeKey = name + '\n' + sessionGrantKey([feature],
          cleanDetail(detail));
        var existing = facades[facadeKey];
        if (existing) {
          existing.setState(state);
          return existing.facade;
        }
        var current = state;
        var facade = eventFacade(
          o.PermissionStatus && o.PermissionStatus.prototype);
        Object.defineProperties(facade, {
          name: { value: name, enumerable: true },
          state: {
            get: function () { return current; },
            enumerable: true
          }
        });
        defineEventHandler(facade, 'onchange', 'change');
        /* The one way the state moves, whichever path learned of
         * it - a native change re-asked of the shell, or a fresh
         * query refreshing the standing facade: 'change' fires
         * exactly when the state actually changes, so a refresh
         * is not silent and a native change the shell's answer
         * does not move is not an empty event. Listeners and
         * onchange run in registration order, on the facade
         * itself, as natively. */
        function setState(next) {
          if (next === current) return;
          current = next;
          fireOnFacade(facade, 'change');
        }
        try {
          nativeStatus.addEventListener('change', function () {
            permissionStateOf(feature, detail).then(setState);
          });
        } catch (err) { /* no change events to forward */ }
        facades[facadeKey] = {
          facade: facade,
          setState: setState
        };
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
          /* The facade returned below is itself an EventTarget
           * wearing this constructor's prototype, so its events
           * name it as target, currentTarget and this, and its
           * on* handlers run in registration order with its
           * listeners, as natively. */
          var facade = eventFacade(Notification.prototype);
          var real = null;
          var closed = false;
          /* Own data properties, as the native attributes are
           * getter-only on the prototype: assigning through them
           * throws in strict mode. */
          var fields = {
            title: titleText,
            dir: opts.dir || 'auto',
            lang: opts.lang || '',
            body: opts.body || '',
            tag: opts.tag || '',
            icon: opts.icon || '',
            badge: opts.badge || '',
            image: opts.image || '',
            data: opts.data === undefined ? null : opts.data,
            renotify: !!opts.renotify,
            requireInteraction: !!opts.requireInteraction,
            silent: opts.silent === undefined ? null : !!opts.silent,
            vibrate: Array.isArray(opts.vibrate) ? opts.vibrate.slice() : [],
            timestamp: Date.now(),
            actions: []
          };
          var descriptors = {};
          Object.keys(fields).forEach(function (key) {
            descriptors[key] = {
              value: fields[key], enumerable: true, configurable: true
            };
          });
          Object.defineProperties(facade, descriptors);
          var fire = function (type) { fireOnFacade(facade, type); };
          ['click', 'show', 'error', 'close'].forEach(function (type) {
            defineEventHandler(facade, 'on' + type, type);
          });
          /* close is the facade's own: the native one brand-checks
           * against Notification's internal slots, which the
           * facade does not carry. addEventListener and kin are
           * EventTarget's own, inherited as natively. */
          Object.defineProperties(facade, {
            close: {
              value: function () {
                closed = true;
                if (real) {
                  try { real.close(); } catch (err) { /* ignore */ }
                }
              }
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
              /* The image addresses are fetched through the proxy
               * and handed over as data: form (browserImageUrl),
               * after the allow, so a refused notification fetches
               * nothing. */
              return resolveNotificationOptions(opts)
                .then(function (resolved) {
                  if (closed) return;
                  try {
                    real = new NativeNotification(titleText, resolved);
                  } catch (err) {
                    fire('error');
                    return;
                  }
                  ['show', 'error', 'close', 'click']
                    .forEach(function (type) {
                      try {
                        real.addEventListener(type, function () {
                          fire(type);
                        });
                      } catch (err) { /* ignore */ }
                    });
                });
            });
          });
          return facade;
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


    /*
     * A site's own service worker cannot register: the proxy's
     * worker owns this origin's scope, and the vendor deletes
     * navigator.serviceWorker so a registration cannot claim it.
     * Deleted outright, though, the property is undefined and the
     * usual feature test ('serviceWorker' in navigator, then
     * .register) throws instead of failing as a registration
     * failure. The facade keeps the shape - no controller, a
     * register() that rejects, no registrations - without giving
     * the site a worker, offline support or push.
     */
    install(function () {
      if (!o.navigator) return;
      try {
        if (o.navigator.serviceWorker) return;
      } catch (err) { /* install the facade below */ }
      var container = eventFacade(
        o.ServiceWorkerContainer && o.ServiceWorkerContainer.prototype);
      var rejectRegister = function () {
        return o.Promise.reject(new o.TypeError(
          "Failed to register a ServiceWorker: the site's service " +
          'worker cannot run under the proxy origin.'));
      };
      Object.defineProperties(container, {
        controller: { value: null, enumerable: true, configurable: true },
        ready: {
          value: new o.Promise(function () { /* never settles */ }),
          enumerable: true, configurable: true
        },
        register: { value: rejectRegister, configurable: true },
        getRegistration: {
          value: function () { return o.Promise.resolve(undefined); },
          configurable: true
        },
        getRegistrations: {
          value: function () { return o.Promise.resolve([]); },
          configurable: true
        },
        startMessages: {
          value: function () { /* no worker to start */ },
          configurable: true
        }
      });
      ['controllerchange', 'message', 'messageerror'].forEach(function (type) {
        defineEventHandler(container, 'on' + type, type);
      });
      try {
        Object.defineProperty(o.navigator, 'serviceWorker', {
          value: container, enumerable: true, configurable: true
        });
      } catch (err) { /* the property stays absent */ }
    });

    /* ---- beforeunload ---------------------------------------------------- */
    /*
     * Closing the tab removes the iframe; the page's beforeunload
     * handler never runs, so a page holding unsaved work closes
     * without the warning a browser shows. The patch reports whether
     * the tab's top document has a handler, and the shell asks before
     * closing. Presence is all that is reported: whether the handler
     * would actually warn cannot be known without running it, so a
     * page that always registers one is asked about even when it
     * would have let the tab close. A handler in a nested frame is
     * not reported.
     */
    install(function () {
      if (!shell || typeof shell.noteBeforeUnload !== 'function') return;
      if (tabTop !== o) return;
      var handlers = [];
      var attrHandler = false;
      function report() {
        try {
          callShell('noteBeforeUnload', [{
            opener: o, present: handlers.length > 0 || attrHandler ||
              typeof o.onbeforeunload === 'function'
          }]);
        } catch (err) { /* the shell is gone */ }
      }
      var nativeAdd = o.addEventListener;
      var nativeRemove = o.removeEventListener;
      o.addEventListener = function (type, listener, options) {
        if (type === 'beforeunload' && listener &&
            (typeof listener === 'function' ||
             typeof listener.handleEvent === 'function') &&
            handlers.indexOf(listener) === -1) {
          handlers.push(listener);
          report();
        }
        return nativeAdd.call(o, type, listener, options);
      };
      o.removeEventListener = function (type, listener, options) {
        if (type === 'beforeunload') {
          var at = handlers.indexOf(listener);
          if (at !== -1) {
            handlers.splice(at, 1);
            nativeSetTimeout.call(o, report, 0);
          }
        }
        return nativeRemove.call(o, type, listener, options);
      };
      var onbeforeunloadValue = null;
      try {
        Object.defineProperty(o, 'onbeforeunload', {
          configurable: true,
          enumerable: true,
          get: function () { return onbeforeunloadValue; },
          set: function (value) {
            onbeforeunloadValue =
              typeof value === 'function' ? value : null;
            report();
          }
        });
      } catch (err) { /* the native property stands */ }
      /* A handler the document was parsed with (body onbeforeunload)
       * is already on the window when the patch runs; the body may
       * not be parsed yet at that point, so the attribute is read
       * again as parsing finishes, and watched thereafter: a body
       * onbeforeunload set or removed after load is a handler gained
       * or lost just as an addEventListener one is. */
      try {
        if (typeof o.onbeforeunload === 'function') report();
      } catch (err) { /* ignore */ }
      var checkAttr = function () {
        try {
          var body = o.document &&
            (o.document.body || o.document.documentElement);
          var present = !!(body && hasAttr.call(body, 'onbeforeunload'));
          if (present !== attrHandler) {
            attrHandler = present;
            report();
          }
        } catch (err) { /* ignore */ }
      };
      nativeSetTimeout.call(o, checkAttr, 0);
      try {
        o.document.addEventListener('DOMContentLoaded', checkAttr);
        nativeAdd.call(o, 'load', checkAttr);
        var attrObserver = new o.MutationObserver(checkAttr);
        attrObserver.observe(o.document, {
          attributes: true, subtree: true,
          attributeFilter: ['onbeforeunload']
        });
      } catch (err) { /* the timed check stands */ }
    });

    /* ---- embed and object ------------------------------------------------ */
    /*
     * An <embed> / <object> load does not fire the service
     * worker's fetch event in Chromium (the plugin load, the PDF
     * viewer included, bypasses it as a download request does),
     * so the rewritten address reaches the server as a plain
     * request for a proxied path and 404s, and the target is
     * never asked. The vendor attribute table therefore takes
     * embed src / object data off the element, the original
     * standing only as its encoded stash, and the load is made
     * here instead: the resource is fetched through the proxy
     * (the page's own fetch, as a download's is) and handed to
     * the element as a blob address, which the viewer can also
     * save from - a proxied address it could not. The price is
     * the whole resource in memory before it shows, with no
     * range streaming while it arrives.
     *
     * A scriptable document (HTML, XHTML, SVG, XML) is never
     * handed over as a blob: that would be an unpatched document
     * on the proxy origin. It stands in an iframe on the proxied
     * address instead, patched as any framed page is, with the
     * element's own attributes carried over. Where the type is
     * known before the fetch (the type attribute), no fetch is
     * spent learning it; where only the response says, the
     * iframe fetches the document again.
     *
     * A blob: / data: scriptable document is refused the same
     * way a blob: / data: tab is: nothing loads, and the element
     * is told so with an error event. A sandboxed frame without
     * allow-downloads gets the PDF in an iframe on the proxied
     * address, so the viewer's save stays refused as the sandbox
     * asks instead of saving from the blob.
     */
    (function embedObject() {
      var handled = new o.WeakMap(); // element -> { url, objectUrl }
      function scriptable(essence) {
        return essence === 'text/html' ||
          essence === 'application/xhtml+xml' ||
          essence === 'image/svg+xml' || essence === 'text/xml' ||
          essence === 'application/xml' || /\+xml$/.test(essence);
      }
      function essenceOf(value) {
        return String(value || '').split(';')[0].trim().toLowerCase();
      }
      /* The native form of an object address this document
       * creates: the vendor createObjectURL hands the page a
       * blob: address naming the real origin, the same pathname
       * on the proxy origin being the address the browser holds
       * (the vendor patch in scramjet.js; vendor/scramjet/UPSTREAM.md). */
      function nativeObjectUrl(blob) {
        var created = o.URL.createObjectURL(blob);
        return nativeBlobAddress(created) || created;
      }
      function replaceWithIframe(el, url) {
        var iframe = o.document.createElement('iframe');
        var names = nativeAttrNames ? nativeAttrNames(el) : [];
        (names || []).forEach(function (name) {
          if (name.indexOf('scramjet-attr-') === 0) return;
          if (['src', 'data', 'type', 'codebase', 'archive',
            'classid', 'pluginspage', 'pluginurl', 'href']
            .indexOf(name) !== -1) return;
          var value = nativeGetAttr ? nativeGetAttr(el, name) : null;
          if (value != null && nativeSetAttr) {
            nativeSetAttr(iframe, name, value);
          }
        });
        if (nativeSetAttr) {
          /* The original beside the proxied form, as the
           * rewriting stashes its own: without it the page
           * reading this iframe's src attribute back got the
           * app origin and the proxied path plain. */
          nativeSetAttr(iframe, 'scramjet-attr-src', stashEncode(url));
          nativeSetAttr(iframe, 'src', proxiedTarget(url, null, true));
        } else {
          setAttr.call(iframe, 'src', proxiedTarget(url, null, true));
        }
        if (el.parentNode) {
          el.parentNode.insertBefore(iframe, el);
          el.remove();
        }
      }
      function fail(el) {
        try {
          el.dispatchEvent(new o.Event('error'));
        } catch (err) { /* ignore */ }
      }
      function load(el) {
        if (!el.isConnected) return;
        var attr = el.localName === 'embed' ? 'src' : 'data';
        var raw = getAttr.call(el, attr);
        if (!raw) return;
        var scheme = schemeOf(raw);
        var url = scheme === 'http:' || scheme === 'https:'
          ? toAbsolute(raw)
          : scheme === 'blob:' || scheme === 'data:' ? raw : null;
        if (!url) return;
        var prev = handled.get(el);
        if (prev && prev.url === url) return;
        var entry = { url: url, objectUrl: prev && prev.objectUrl };
        handled.set(el, entry);
        var essence = essenceOf(getAttr.call(el, 'type'));
        var isHttp = scheme === 'http:' || scheme === 'https:';
        var pdf = essence === 'application/pdf' ||
          (isHttp && /\.pdf$/i.test(new URL(url).pathname));
        if (isHttp && scriptable(essence)) {
          replaceWithIframe(el, url);
          return;
        }
        if (isHttp && pdf && !sandboxAllows('allow-downloads')) {
          replaceWithIframe(el, url);
          return;
        }
        if (!isHttp && scriptable(essence)) {
          fail(el);
          return;
        }
        var fetched;
        try {
          fetched = scheme === 'data:'
            ? o.Promise.resolve({
                ok: true,
                headers: { get: function () { return null; } },
                blob: function () {
                  return o.Promise.resolve(dataUrlBlob(url));
                }
              })
            : o.fetch(url, { credentials: 'include' });
        } catch (err) {
          fail(el);
          return;
        }
        o.Promise.resolve(fetched).then(function (response) {
          if (!response || !response.ok) throw new o.Error('load failed');
          var responseEssence = essenceOf(
            response.headers.get('content-type'));
          return response.blob().then(function (blob) {
            if (!el.isConnected || handled.get(el) !== entry) return;
            var blobEssence = essenceOf(blob.type) || responseEssence;
            if (scriptable(blobEssence) || scriptable(responseEssence)) {
              if (isHttp) replaceWithIframe(el, url);
              else fail(el);
              return;
            }
            var objectUrl = nativeObjectUrl(blob);
            if (entry.objectUrl) {
              try { o.URL.revokeObjectURL(entry.objectUrl); }
              catch (err) { /* ignore */ }
            }
            entry.objectUrl = objectUrl;
            if (!essence && blobEssence && nativeSetAttr) {
              nativeSetAttr(el, 'type', blobEssence);
            }
            if (nativeSetAttr) nativeSetAttr(el, attr, objectUrl);
            else setAttr.call(el, attr, objectUrl);
          });
        }).then(null, function () {
          if (handled.get(el) === entry) fail(el);
        });
      }
      function scanNode(node) {
        if (!node || node.nodeType !== 1) return;
        if (node.localName === 'embed' || node.localName === 'object') {
          load(node);
        }
        if (node.firstElementChild && node.querySelectorAll) {
          var found = node.querySelectorAll('embed, object');
          for (var i = 0; i < found.length; i++) load(found[i]);
        }
      }
      function scanDocument() {
        try {
          var found = o.document.querySelectorAll('embed, object');
          for (var i = 0; i < found.length; i++) load(found[i]);
        } catch (err) { /* ignore */ }
      }
      scanDocument();
      try {
        var observer = new o.MutationObserver(function (records) {
          records.forEach(function (record) {
            if (record.type === 'attributes') {
              scanNode(record.target);
            } else {
              for (var i = 0; i < record.addedNodes.length; i++) {
                scanNode(record.addedNodes[i]);
              }
            }
          });
        });
        observer.observe(o.document, {
          childList: true, subtree: true, attributes: true,
          attributeFilter: ['src', 'data', 'type',
            'scramjet-attr-src', 'scramjet-attr-data']
        });
      } catch (err) { /* the scan above stands */ }
      if (o.document.readyState === 'loading') {
        o.document.addEventListener('DOMContentLoaded', scanDocument);
      }
    })();

    /* ---- drag, copy and cut ---------------------------------------------- */
    /*
     * A native link drag and a selection copy or cut are built by
     * the browser from the document as it stands: the rewritten href, $io query
     * and all, and the scramjet-attr-* originals beside it. Left
     * alone, dragging or copying a link out of the tab hands the
     * proxied address - with the real origin plain in its query - to
     * whatever receives it. These handlers run after the page's own
     * (bubble phase on the window): a page that prevented the default
     * or set its own drag / clipboard data keeps it, and only the
     * browser's own data has its proxied addresses put back to the
     * real ones the page itself sees. The context menu's copy link
     * address is the browser's and cannot be reached from here.
     */
    /* keepComma is for a whole attribute value, where a comma
     * can be fragment text of the one address standing there; in
     * running text and in a srcset candidate a comma is the
     * separator after the address, and eating it would join the
     * address to what follows (a srcset's next candidate, say). */
    function realUrlInText(text, keepComma) {
      if (typeof text !== 'string' || text.indexOf('/sj/') === -1) {
        return text;
      }
      return text.replace(keepComma
        ? /(?:https?:\/\/[^\s"'<>]+?)?\/sj\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/(~[^\s"'<>]*)/g
        : /(?:https?:\/\/[^\s"'<>,]+?)?\/sj\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/(~[^\s"'<>,]*)/g,
        function (whole, encoded) {
          try {
            var hashAt = encoded.indexOf('#');
            var hash = hashAt === -1 ? '' : encoded.slice(hashAt);
            var beforeHash = hashAt === -1 ? encoded : encoded.slice(0, hashAt);
            var queryAt = beforeHash.indexOf('?');
            var segment = queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt);
            var kept = [];
            if (queryAt !== -1) {
              beforeHash.slice(queryAt + 1).split('&').forEach(function (pair) {
                var key = pair.split('=')[0];
                try { key = decodeURIComponent(key); } catch (err) { /* keep */ }
                if (key.charAt(0) !== '$') kept.push(pair);
              });
            }
            var real = codecDecode(segment);
            if (kept.length) {
              real += (real.indexOf('?') === -1 ? '?' : '&') + kept.join('&');
            }
            return real + (hash ? '#' + decodeFragment(hash.slice(1)) : '');
          } catch (err) {
            return whole;
          }
        });
    }
    /* The candidates of a srcset value, read as the browser
     * reads them: an address up to the next space, a trailing
     * comma on it meaning no descriptor, else descriptors
     * (1x, 480w) up to the comma. The one reader for putting
     * real addresses back, judging pasted candidates and
     * putting pasted ones in proxied form. */
    function srcsetCandidates(value) {
      var out = [];
      var i = 0;
      while (i < value.length) {
        while (i < value.length && /[\s,]/.test(value[i])) i++;
        if (i >= value.length) break;
        var start = i;
        while (i < value.length && !/\s/.test(value[i])) i++;
        var url = value.slice(start, i);
        var descriptor = '';
        if (url.charAt(url.length - 1) === ',') {
          url = url.replace(/,+$/, '');
        } else {
          var dStart = i;
          while (i < value.length && value[i] !== ',') i++;
          descriptor = value.slice(dStart, i).trim();
          if (i < value.length) i++;
        }
        if (url) out.push({ url: url, descriptor: descriptor });
      }
      return out;
    }
    function srcsetJoined(candidates) {
      return candidates.map(function (candidate) {
        return candidate.url +
          (candidate.descriptor ? ' ' + candidate.descriptor : '');
      }).join(', ');
    }
    function realUrlInSrcset(value) {
      return srcsetJoined(srcsetCandidates(value).map(
        function (candidate) {
          candidate.url = realUrlInText(candidate.url);
          return candidate;
        }));
    }
    /* Attributes whose value the browser loads from the element
     * itself, connected or not: putting the real address back on
     * the clone would make this browser fetch it directly, outside
     * the proxy, before the clipboard data is even written. Those
     * values are held aside under a data: placeholder that loads
     * nothing and put back into the serialised markup as text, so
     * the recipient still receives the real address and this
     * browser never requests it. A link's href loads nothing and
     * is put back on the element as before. */
    var LOADABLE_ATTRS = {
      src: true, srcset: true, imagesrcset: true, poster: true,
      data: true, background: true, style: true
    };
    function scrubClone(root, held) {
      var changed = false;
      var els = [root];
      var found = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (var i = 0; i < found.length; i++) els.push(found[i]);
      els.forEach(function (el) {
        /* The raw attributes, through the natives: the page-visible
         * attribute list hides the scramjet-attr-* originals and
         * getAttribute answers the original value for a rewritten
         * one, so through those the clone looks already clean and
         * the browser's own copy would carry the proxied href and
         * the encoded original beside it. */
        var names = nativeAttrNames ? nativeAttrNames(el) : null;
        if (!names) {
          if (!el.attributes) return;
          names = [];
          for (var j = 0; j < el.attributes.length; j++) {
            names.push(el.attributes[j].name);
          }
        }
        names.forEach(function (name) {
          if (name.indexOf('scramjet-attr-') === 0) {
            if (nativeRemoveAttr) nativeRemoveAttr(el, name);
            else el.removeAttribute(name);
            changed = true;
            return;
          }
          var value = nativeGetAttr
            ? nativeGetAttr(el, name) : el.getAttribute(name);
          if (typeof value === 'string' && value.indexOf('/sj/') !== -1) {
            var real = name === 'srcset' || name === 'imagesrcset'
              ? realUrlInSrcset(value)
              : realUrlInText(value, true);
            if (real !== value) {
              var loadable = LOADABLE_ATTRS[name] ||
                (name === 'href' && el.localName !== 'a' &&
                 el.localName !== 'area');
              if (loadable && held) {
                var token = 'yoroxy-held-' + held.length + '-' +
                  Date.now().toString(36);
                var placeholder = name === 'style'
                  ? '--yoroxy-held:' + token : 'data:,' + token;
                held.push({ placeholder: placeholder, real: real });
                if (nativeSetAttr) nativeSetAttr(el, name, placeholder);
                else el.setAttribute(name, placeholder);
              } else if (nativeSetAttr) nativeSetAttr(el, name, real);
              else el.setAttribute(name, real);
              changed = true;
            }
          }
        });
      });
      return changed;
    }
    /* ---- paste, drop and insertHTML -------------------------------------- */
    /*
     * The mirror of the scrub above. Copy and drag hand the real
     * address out; pasting or dropping that rich text back into a
     * contentEditable, or pasting a link copied anywhere else,
     * inserts it natively - the browser builds the nodes itself,
     * no JS API the rewriting hooks is crossed, and an img loads
     * the real address directly while a link stands in the
     * document with the real href. execCommand('insertHTML') and
     * insertImage cross no hook either, and createLink writes the
     * address it is given raw. innerHTML, insertAdjacentHTML,
     * outerHTML, setHTMLUnsafe, createContextualFragment,
     * DOMParser and document.write all stand rewritten already
     * (measured), and a textarea, an input and a plain-text
     * paste insert text only.
     *
     * The insertion is therefore taken over only where it would
     * place an absolute or protocol-relative address in the
     * document (a relative one in pasted markup resolves against
     * this app's origin, measured, and stands natively; a page's
     * own insertHTML resolves relative addresses against the
     * document base, which can name the real site, so there a
     * relative address is taken over too). The markup is parsed
     * in a template - the innerHTML rewriting runs over it there
     * exactly as it does for a page's own innerHTML, stash
     * originals included - what the rewriting does not reach is
     * put in proxied form here, and the result is serialised
     * from the raw attributes and inserted with the native
     * insertHTML, so the edit keeps the browser's own undo,
     * selection and input event. A paste or drop is judged at
     * beforeinput, after the page's paste, drop and beforeinput
     * handlers have had their say: one that prevented the
     * default keeps its insertion, and a file paste, a plain
     * text paste and markup carrying no such address all stand
     * native. The price is the input event's inputType (the
     * native insertHTML reports none, not insertFromPaste) and,
     * for a move drag within the editor, an undo that removes
     * the inserted copy without restoring the source the browser
     * already deleted (deleteByDrag stands).
     *
     * Pasted markup is also sanitised as the browser's own paste
     * sanitises it (measured): script, style, link, meta, title,
     * base, object, embed, applet, frame and use elements, event
     * handler attributes, javascript: / vbscript: addresses and
     * an iframe's srcdoc come off, and a noscript is unwrapped
     * to the children the native paste extracts. A page's own
     * insertHTML is not sanitised: it is the page's markup, as
     * with innerHTML, and only its addresses are rewritten.
     */
    var INSERT_URL_ATTRS = {
      href: true, src: true, srcset: true, imagesrcset: true,
      action: true, formaction: true, data: true, poster: true,
      cite: true, background: true, longdesc: true, usemap: true,
      manifest: true, ping: true, 'xlink:href': true,
      codebase: true, archive: true, classid: true, icon: true,
      dynsrc: true, lowsrc: true, profile: true
    };
    var INSERT_REMOVE = {
      script: true, style: true, link: true, meta: true,
      title: true, base: true, object: true, embed: true,
      applet: true, frame: true, frameset: true, use: true
    };
    var INSERT_VOID = {
      area: true, base: true, br: true, col: true, embed: true,
      hr: true, img: true, input: true, link: true, meta: true,
      param: true, source: true, track: true, wbr: true
    };
    var INSERT_RAW_TEXT = {
      script: true, style: true, xmp: true, iframe: true,
      noembed: true, noframes: true, plaintext: true
    };
    /* The native execCommand, captured by its wrapper below, so
     * an insertion taken over here is not judged a second time
     * by that wrapper. */
    var nativeExecCommandFn = null;

    /* 'absolute' for an http(s) or protocol-relative address,
     * 'relative' for a path the document base would resolve,
     * null for a fragment or another scheme (data:, blob:,
     * mailto:, javascript: and their kin stand as written). */
    function insertUrlKind(value) {
      if (typeof value !== 'string') return null;
      var text = value.replace(/[\t\n\r]/g, '').trim();
      if (!text || text.charAt(0) === '#') return null;
      if (/^(?:https?:)?\/\//i.test(text)) return 'absolute';
      if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return null;
      return 'relative';
    }
    /* A data: document in a frame loads its own markup as it
     * stands, real addresses inside it included, and a blob:
     * address naming another origin stands plain in a load
     * position: the rewriting encodes both whole, as innerHTML
     * leaves them. */
    function insertEncodedWhole(name, value) {
      if ((name === 'src' || name === 'data') &&
          /^\s*data:(?:text\/html|application\/xhtml)/i
            .test(value)) return true;
      if (!/^\s*blob:/i.test(value)) return false;
      var origin = blobEmbeddedOrigin(value.trim());
      return !!origin && origin !== 'null' && origin !== appOrigin;
    }
    /* A meta refresh value split at its first url=, the target
     * unquoted, or null where it names no target. */
    function insertRefresh(value) {
      var match = /^(.*?url\s*=\s*)(.+)$/i.exec(value);
      return match
        ? [match[1], match[2].replace(/^['"]|['"]$/g, '')] : null;
    }
    function insertAttrNames(el) {
      var names = nativeAttrNames ? nativeAttrNames(el) : null;
      if (names) return names;
      return el.getAttributeNames ? el.getAttributeNames() : [];
    }
    /* Every element under root, template contents included: a
     * nested template's markup is inert until a page clones it,
     * and then it stands as it was left here. */
    function insertElements(root, comments) {
      var out = [];
      var stack = [];
      var children = root.childNodes || [];
      for (var i = children.length - 1; i >= 0; i--) stack.push(children[i]);
      while (stack.length) {
        var node = stack.pop();
        if (!node || node.nodeType !== 1) {
          if (comments && node && node.nodeType === 8) {
            comments.push(node);
          }
          continue;
        }
        out.push(node);
        var kids = node.localName === 'template' && node.content
          ? node.content.childNodes : node.childNodes;
        for (var j = kids.length - 1; j >= 0; j--) stack.push(kids[j]);
      }
      return out;
    }
    function insertSrcsetHas(value, includeRelative) {
      return srcsetCandidates(value).some(function (candidate) {
        return insertKindMatters(
          insertUrlKind(candidate.url), includeRelative);
      });
    }
    function insertCssHas(text, includeRelative) {
      var re = /url\(\s*(['"]?)([^'")]+)\1\s*\)|@import\s+(['"])([^'"]+)\3/gi;
      var m;
      while ((m = re.exec(text))) {
        if (insertKindMatters(
            insertUrlKind(m[2] || m[4] || ''), includeRelative)) {
          return true;
        }
      }
      return false;
    }
    function insertKindMatters(kind, includeRelative) {
      return kind === 'absolute' ||
        (includeRelative && kind === 'relative');
    }
    /* Whether inserting this fragment as it stands would place
     * an address of the judged kind in the document. Judged on
     * the values the page reads back, which for a rewritten
     * attribute is the original the markup carried. */
    function insertNeedsRewrite(root, includeRelative) {
      var els = insertElements(root);
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (el.localName === 'style' &&
            insertCssHas(el.textContent || '', includeRelative)) {
          return true;
        }
        var names = insertAttrNames(el);
        for (var j = 0; j < names.length; j++) {
          var name = names[j].toLowerCase();
          if (name === 'srcdoc') return true;
          var value = getAttr.call(el, names[j]);
          if (typeof value !== 'string') continue;
          if (name === 'style') {
            if (insertCssHas(value, includeRelative)) return true;
          } else if (name === 'srcset' || name === 'imagesrcset') {
            if (insertSrcsetHas(value, includeRelative)) return true;
          } else if (INSERT_URL_ATTRS[name]) {
            if (insertKindMatters(insertUrlKind(value),
                includeRelative) ||
                insertEncodedWhole(name, value)) return true;
          } else if (name === 'content' &&
              el.localName === 'meta' &&
              /^refresh$/i.test(getAttr.call(el, 'http-equiv') || '')) {
            var refresh = insertRefresh(value);
            if (refresh && insertKindMatters(
                insertUrlKind(refresh[1]), includeRelative)) {
              return true;
            }
          }
        }
      }
      return false;
    }
    function insertIsProxied(raw) {
      return typeof raw === 'string' &&
        raw.indexOf(framePrefix || '/sj/') !== -1;
    }
    function insertProxiedSrcset(value) {
      return srcsetJoined(srcsetCandidates(value).map(
        function (candidate) {
          var abs = insertUrlKind(candidate.url)
            ? toAbsolute(candidate.url) : null;
          if (abs) candidate.url = proxiedTarget(abs);
          return candidate;
        }));
    }
    /* The fragment with every address in proxied form: the
     * template parse's own rewriting stands, and what it does
     * not reach (a MathML link, a menuitem icon, a ping it left
     * standing) is put in the same form here, original stashed
     * beside it as the rewriting stashes its own. */
    function insertScrub(root, sanitize) {
      var comments = sanitize ? [] : null;
      var els = insertElements(root, comments);
      if (comments) {
        comments.forEach(function (node) { node.remove(); });
      }
      els.forEach(function (el) {
        var local = el.localName;
        if (sanitize && local === 'plaintext') {
          el.replaceWith(o.document.createTextNode(el.textContent || ''));
          return;
        }
        if (sanitize && local === 'noscript') {
          var parent = el.parentNode;
          if (parent) {
            while (el.firstChild) parent.insertBefore(el.firstChild, el);
            el.remove();
          }
          return;
        }
        if (sanitize && INSERT_REMOVE[local]) {
          el.remove();
          return;
        }
        if (local === 'style' && !insertIsProxied(el.textContent) &&
            insertCssHas(el.textContent || '', false)) {
          el.textContent = rewriteCssText(el.textContent);
        }
        insertAttrNames(el).slice().forEach(function (name) {
          var lower = name.toLowerCase();
          var raw = nativeGetAttr ? nativeGetAttr(el, name) : null;
          var value = getAttr.call(el, name);
          var drop = function () {
            if (nativeRemoveAttr) nativeRemoveAttr(el, name);
            else removeAttr.call(el, name);
            if (nativeRemoveAttr) {
              nativeRemoveAttr(el, 'scramjet-attr-' + name);
            }
          };
          if (sanitize && (/^on/.test(lower) || lower === 'srcdoc')) {
            drop();
            return;
          }
          if (typeof value !== 'string') return;
          var bare = sanitize ? value.replace(/[\t\n\r]/g, '') : '';
          if (sanitize && INSERT_URL_ATTRS[lower] &&
              /^\s*(?:javascript|vbscript)\s*:/i.test(bare)) {
            drop();
            return;
          }
          if (sanitize &&
              (local === 'animate' || local === 'set' ||
               local === 'animatetransform' ||
               local === 'animatemotion') &&
              (lower === 'values' || lower === 'to' ||
               lower === 'from' || lower === 'by') &&
              /(?:javascript|vbscript)\s*:/i.test(bare)) {
            drop();
            return;
          }
          if (lower === 'ping' && raw) {
            /* A ping standing plain is taken off the element
             * and stashed, as the rewriting leaves it; the
             * patch sends it through the proxy on click. */
            if (nativeSetAttr) {
              nativeSetAttr(el, 'scramjet-attr-ping', stashEncode(value));
            }
            if (nativeRemoveAttr) nativeRemoveAttr(el, 'ping');
            else removeAttr.call(el, 'ping');
            return;
          }
          if (lower === 'style') {
            if (raw && nativeSetAttr && !insertIsProxied(raw) &&
                insertCssHas(raw, false)) {
              nativeSetAttr(el, 'scramjet-attr-style',
                stashEncode(value));
              nativeSetAttr(el, 'style', rewriteCssText(value));
            }
            return;
          }
          if (lower === 'content' && local === 'meta' &&
              /^refresh$/i.test(getAttr.call(el, 'http-equiv') || '')) {
            var refresh = insertRefresh(value);
            if (refresh) {
              var absRefresh = insertUrlKind(refresh[1])
                ? toAbsolute(refresh[1]) : null;
              if (absRefresh && nativeSetAttr) {
                nativeSetAttr(el, 'scramjet-attr-content',
                  stashEncode(value));
                nativeSetAttr(el, 'content',
                  refresh[0] + proxiedTarget(absRefresh));
              }
            }
            return;
          }
          if (!INSERT_URL_ATTRS[lower] || !nativeSetAttr) return;
          if (lower === 'srcset' || lower === 'imagesrcset') {
            if (raw && !insertIsProxied(raw) &&
                insertSrcsetHas(raw, false)) {
              nativeSetAttr(el, 'scramjet-attr-' + name,
                stashEncode(value));
              nativeSetAttr(el, name, insertProxiedSrcset(value));
            }
            return;
          }
          if (raw && !insertIsProxied(raw) &&
              insertEncodedWhole(lower, raw)) {
            /* Encoded whole, as the rewriting encodes a data:
             * or blob: address it reaches. */
            var origin = '';
            try {
              var here = getLocation(o).origin;
              if (here && here !== 'null') origin = here;
            } catch (err) { /* the path form stands */ }
            nativeSetAttr(el, 'scramjet-attr-' + name,
              stashEncode(value));
            nativeSetAttr(el, name,
              origin + framePrefix + codecEncode(value.trim()));
            return;
          }
          if (raw && insertUrlKind(raw) === 'absolute' &&
              !insertIsProxied(raw)) {
            var abs = toAbsolute(value) || toAbsolute(raw);
            if (abs) {
              nativeSetAttr(el, 'scramjet-attr-' + name,
                stashEncode(value));
              nativeSetAttr(el, name, proxiedTarget(abs));
            }
          }
        });
      });
    }
    function insertEscape(text) {
      return text.replace(/&/g, '&amp;').replace(/\u00a0/g, '&nbsp;');
    }
    function insertEscapeText(text) {
      return insertEscape(text)
        .replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    function insertEscapeAttr(text) {
      return insertEscape(text).replace(/"/g, '&quot;');
    }
    /* The fragment serialised from the raw attributes the
     * browser holds, stash originals included: the page-visible
     * serialisation hands the real addresses back, and inserting
     * that is the hole being closed. */
    function insertSerialize(node) {
      if (node.nodeType === 3) return insertEscapeText(node.data);
      if (node.nodeType === 8) return '<!--' + node.data + '-->';
      if (node.nodeType !== 1) return '';
      var el = node;
      var tag = el.namespaceURI === 'http://www.w3.org/1999/xhtml'
        ? el.localName : el.tagName;
      var out = '<' + tag;
      insertAttrNames(el).forEach(function (name) {
        var value = nativeGetAttr
          ? nativeGetAttr(el, name) : getAttr.call(el, name);
        out += ' ' + name + '="' +
          insertEscapeAttr(value == null ? '' : String(value)) + '"';
      });
      out += '>';
      if (INSERT_VOID[el.localName] &&
          el.namespaceURI === 'http://www.w3.org/1999/xhtml') {
        return out;
      }
      if (INSERT_RAW_TEXT[el.localName]) {
        return out + (el.textContent || '') + '</' + tag + '>';
      }
      var kids = el.localName === 'template' && el.content
        ? el.content.childNodes : el.childNodes;
      if (el.localName === 'title' || el.localName === 'textarea') {
        var text = '';
        for (var i = 0; i < kids.length; i++) {
          text += kids[i].nodeType === 3 ? kids[i].data : '';
        }
        return out + insertEscape(text).replace(/</g, '&lt;') +
          '</' + tag + '>';
      }
      for (var j = 0; j < kids.length; j++) {
        out += insertSerialize(kids[j]);
      }
      return out + '</' + tag + '>';
    }
    function insertSerializeChildren(root) {
      var out = '';
      var kids = root.childNodes || [];
      for (var i = 0; i < kids.length; i++) out += insertSerialize(kids[i]);
      return out;
    }
    /* Markup with its addresses in proxied form, or null where
     * the insertion stands native: no address of the judged
     * kind in it, or no native attribute access to serialise
     * the raw form with. */
    function rewrittenInsertHtml(html, sanitize, includeRelative) {
      if (typeof html !== 'string' || !html ||
          !nativeGetAttr || !nativeAttrNames) return null;
      var tpl = o.document.createElement('template');
      tpl.innerHTML = html;
      if (!insertNeedsRewrite(tpl.content, includeRelative)) return null;
      insertScrub(tpl.content, sanitize);
      return insertSerializeChildren(tpl.content);
    }
    /* The native editing command, bypassing the wrapper below
     * so an insertion taken over here is not judged again. */
    function nativeExec() {
      var fn = nativeExecCommandFn || o.document.execCommand;
      return fn.apply(o.document, arguments);
    }
    install(function () {
      o.addEventListener('dragstart', function (ev) {
        if (ev.defaultPrevented || !ev.dataTransfer) return;
        try {
          ['text/uri-list', 'text/plain', 'text/html'].forEach(function (type) {
            var data = '';
            try { data = ev.dataTransfer.getData(type) || ''; } catch (err) { /* unreadable */ }
            if (!data || data.indexOf('/sj/') === -1 &&
                data.indexOf('scramjet-attr-') === -1) return;
            var real = data;
            if (type === 'text/html') {
              /* A srcset in the dragged markup keeps its
               * descriptors and commas (realUrlInSrcset); the
               * stash attributes come off whole. */
              real = real.replace(
                /\b(srcset|imagesrcset)(\s*=\s*")([^"]*)"/gi,
                function (whole, name, eq, value) {
                  return name + eq + realUrlInSrcset(value) + '"';
                }).replace(
                /\b(srcset|imagesrcset)(\s*=\s*')([^']*)'/gi,
                function (whole, name, eq, value) {
                  return name + eq + realUrlInSrcset(value) + "'";
                }).replace(/\s+scramjet-attr-[a-z0-9-]+="[^"]*"/gi, '')
                .replace(/\s+scramjet-attr-[a-z0-9-]+='[^']*'/gi, '');
            }
            real = realUrlInText(real);
            if (real !== data) ev.dataTransfer.setData(type, real);
          });
        } catch (err) { /* the browser's data stands */ }
      });
      var onCopyCut = function (ev) {
        if (ev.defaultPrevented || !ev.clipboardData) return;
        try {
          /* Data the page set itself is the page's: native copy data
           * is not readable back in the event, so anything present
           * came from a page handler that ran before this one. */
          if (ev.clipboardData.getData('text/plain') ||
              ev.clipboardData.getData('text/html')) return;
          var selection = o.getSelection && o.getSelection();
          if (!selection || selection.isCollapsed || !selection.rangeCount) return;
          var holder = o.document.createElement('div');
          for (var i = 0; i < selection.rangeCount; i++) {
            var range = selection.getRangeAt(i);
            var fragment = range.cloneContents();
            /* A selection of only a link's text clones no link
             * element, but the browser's own text/html still wraps
             * it in the link as it stands - proxied href and stash
             * included. Wrap the clone in a copy of that link here
             * so scrubClone below puts the real address back and
             * takes the stash off, as it does when the selection
             * includes the link itself. A range reaching outside
             * the link clones the partial link element already. */
            var link = null;
            var node = range.commonAncestorContainer;
            while (node && node.nodeType !== 1) node = node.parentNode;
            while (node) {
              if (node.localName === 'a' &&
                  ((nativeGetAttr && nativeGetAttr(node, 'href')) ||
                   getAttr.call(node, 'href'))) {
                link = node;
                break;
              }
              node = node.parentElement;
            }
            if (link) {
              var rawHref = nativeGetAttr
                ? nativeGetAttr(link, 'href') : null;
              var names = nativeAttrNames ? nativeAttrNames(link) : null;
              var hasStash = (names || []).some(function (name) {
                return name.indexOf('scramjet-attr-') === 0;
              });
              if ((rawHref && rawHref.indexOf('/sj/') !== -1) || hasStash) {
                var wrap = o.document.createElement('a');
                (names || []).forEach(function (name) {
                  var value = nativeGetAttr(link, name);
                  if (value != null && nativeSetAttr) {
                    nativeSetAttr(wrap, name, value);
                  }
                });
                if (!names && rawHref && nativeSetAttr) {
                  nativeSetAttr(wrap, 'href', rawHref);
                }
                wrap.appendChild(fragment);
                fragment = wrap;
              }
            }
            holder.appendChild(fragment);
          }
          var plain = selection.toString();
          var realPlain = realUrlInText(plain);
          var held = [];
          var scrubbed = scrubClone(holder, held);
          if (!scrubbed && realPlain === plain) return;
          var html = holder.innerHTML;
          held.forEach(function (entry) {
            html = html.split(entry.placeholder).join(
              entry.real.replace(/&/g, '&amp;')
                .replace(/"/g, '&quot;').replace(/</g, '&lt;'));
          });
          ev.clipboardData.setData('text/plain', realPlain);
          ev.clipboardData.setData('text/html', html);
          ev.preventDefault();
          /* A cut whose clipboard data was replaced here still
           * cuts: preventing the default would otherwise leave
           * the selection standing. The deletion goes through
           * the native editing command, so the input event
           * fires and undo restores the cut content, as a native
           * cut leaves them; deleteFromDocument fired neither
           * and undo could not bring the content back. A cut
           * nothing was scrubbed from never reaches this - the
           * browser's own cut ran. */
          if (ev.type === 'cut') {
            var deleted = false;
            try {
              deleted = nativeExec('delete');
            } catch (err) { /* the fallback below stands */ }
            if (!deleted) selection.deleteFromDocument();
          }
        } catch (err) { /* the browser's copy or cut stands */ }
      };
      o.addEventListener('copy', onCopyCut);
      o.addEventListener('cut', onCopyCut);
      /* Paste and drop insertion, judged at beforeinput after
       * the page's own handlers: markup carrying an absolute or
       * protocol-relative address is inserted in proxied form
       * instead (the section above), and everything else - a
       * file, plain text, markup with no such address, a
       * textarea or input (text only), an insertion the page
       * already claimed - stands native. */
      o.addEventListener('beforeinput', function (ev) {
        if (ev.defaultPrevented) return;
        if (ev.inputType !== 'insertFromPaste' &&
            ev.inputType !== 'insertFromDrop') return;
        var dt = ev.dataTransfer;
        if (!dt || (dt.types && dt.types.indexOf('Files') !== -1)) return;
        var path = ev.composedPath ? ev.composedPath() : null;
        var target = path && path[0] ? path[0] : ev.target;
        if (target && (target.localName === 'textarea' ||
            target.localName === 'input')) return;
        if (target && target.nodeType === 1 &&
            !target.isContentEditable &&
            o.document.designMode !== 'on') return;
        var html;
        try { html = dt.getData('text/html') || ''; } catch (err) {
          return;
        }
        if (!html) return;
        try {
          var rewritten = rewrittenInsertHtml(html, true, false);
          if (rewritten === null) {
            if (nativeGetAttr && nativeAttrNames) return;
            /* Without the native attribute access the raw form
             * cannot be serialised, and inserting the markup as
             * it stands would load its addresses directly: the
             * plain text stands instead. */
            var plain = '';
            try { plain = dt.getData('text/plain') || ''; } catch (err) {
              /* no text either */
            }
            if (!plain) return;
            ev.preventDefault();
            nativeExec('insertText', false, plain);
            return;
          }
          ev.preventDefault();
          nativeExec('insertHTML', false, rewritten);
        } catch (err) { /* the native insertion stands */ }
      });
      /* A file dropped on the page where no page handler took it
       * would navigate the frame to the file, which Yoroxy
       * cannot open; the drop is refused and named instead. A
       * page handler that prevented the default (an upload zone)
       * keeps its drop, and only a real drag is announced. */
      var fileDrag = function (ev) {
        var types = ev.dataTransfer ? ev.dataTransfer.types : null;
        return !!types && types.indexOf('Files') !== -1;
      };
      o.addEventListener('dragover', function (ev) {
        if (ev.defaultPrevented || !fileDrag(ev)) return;
        ev.preventDefault();
        ev.dataTransfer.dropEffect = 'copy';
      });
      o.addEventListener('drop', function (ev) {
        if (ev.defaultPrevented || !fileDrag(ev)) return;
        ev.preventDefault();
        if (ev.isTrusted) notifyShell('file-drop-blocked');
      });
    });

    /* execCommand: copy and cut are reported to the shell as a
     * clipboard write, and the three commands that place an
     * address in the document - insertHTML, insertImage and
     * createLink - are put in proxied form first (the paste and
     * drop section above), as innerHTML would leave them. Every
     * other command stands native. Without the native attribute
     * access the proxied form cannot be serialised or written,
     * and the native command would place the address as given:
     * a command carrying such an address is refused instead, as
     * a paste without that access falls back to plain text. */
    install(function () {
      var proto = o.Document && o.Document.prototype;
      if (!proto || typeof proto.execCommand !== 'function') return;
      var nativeExecCommand = proto.execCommand;
      nativeExecCommandFn = nativeExecCommand;
      installWrapper(proto, 'execCommand', function (command, showUI, value) {
        var name = String(command).toLowerCase();
        try {
          if (name === 'inserthtml' && typeof value === 'string') {
            var rewritten = rewrittenInsertHtml(value, false, true);
            if (rewritten !== null) {
              return nativeExecCommand.call(
                this, command, showUI, rewritten);
            }
            if ((!nativeGetAttr || !nativeAttrNames) && value) {
              var judged = o.document.createElement('template');
              judged.innerHTML = value;
              if (insertNeedsRewrite(judged.content, true)) {
                return false;
              }
            }
          } else if (name === 'insertimage' &&
              typeof value === 'string' && value) {
            if (!nativeGetAttr || !nativeAttrNames) {
              if (insertUrlKind(value) ||
                  insertEncodedWhole('src', value)) return false;
            } else {
              /* Through insertHTML, so the image stands as an
               * innerHTML image stands, stash original included,
               * rather than with a proxied src the page reads back
               * as its own. */
              var tpl = o.document.createElement('template');
              tpl.innerHTML = '<img src="' +
                insertEscapeAttr(value) + '">';
              insertScrub(tpl.content, false);
              return nativeExecCommand.call(this, 'insertHTML', showUI,
                insertSerializeChildren(tpl.content));
            }
          } else if (name === 'createlink' &&
              typeof value === 'string' &&
              insertUrlKind(value) === 'absolute') {
            if (!nativeGetAttr || !nativeSetAttr) return false;
            var linked = nativeExecCommand.apply(this, arguments);
            if (linked && nativeSetAttr) {
              var abs = toAbsolute(value);
              var selection = o.getSelection && o.getSelection();
              var scope = selection && selection.rangeCount
                ? selection.getRangeAt(0).commonAncestorContainer
                : null;
              while (scope && scope.nodeType !== 1) {
                scope = scope.parentNode;
              }
              var links = scope && scope.querySelectorAll
                ? Array.prototype.slice.call(
                    scope.querySelectorAll('a')) : [];
              if (scope && scope.localName === 'a') links.push(scope);
              for (var i = 0; i < links.length; i++) {
                var raw = nativeGetAttr
                  ? nativeGetAttr(links[i], 'href') : null;
                if (abs && raw === value) {
                  nativeSetAttr(links[i], 'scramjet-attr-href',
                    stashEncode(value));
                  nativeSetAttr(links[i], 'href', proxiedTarget(abs));
                }
              }
            }
            return linked;
          }
        } catch (err) { /* the native command stands */ }
        var result = nativeExecCommand.apply(this, arguments);
        if (result && (name === 'copy' || name === 'cut')) {
          notifyShell('clipboard-write');
        }
        return result;
      });
    });

    /* ---- ping ------------------------------------------------------------ */
    /*
     * A link's ping attribute is taken off the element by the
     * vendor attribute table, synchronously on every path that
     * sets it - the parsed document, innerHTML, setAttribute and
     * its kin, the ping property - with the original kept encoded
     * in its scramjet-attr-ping stash, so the browser never POSTs
     * it to the real address itself on click and the page reading
     * the attribute back gets its own value. The patch sends the
     * ping through the proxy instead (sendPings, reading the
     * stash back through getAttribute).
     *
     * takePing is the backstop for a ping attribute standing in
     * plain form anyway, however it arrived: onLinkCapture runs
     * it in the capture phase, before the activation can read the
     * attribute, and the value moves here for sendPings. A ping
     * standing only as its stash is left alone.
     */
    var pingValues = new o.WeakMap();
    function takePing(el) {
      try {
        var ping = nativeGetAttr
          ? nativeGetAttr(el, 'ping') : getAttr.call(el, 'ping');
        if (ping) {
          pingValues.set(el, ping);
          removeAttr.call(el, 'ping');
        }
      } catch (err) { /* ignore */ }
    }

    /* ---- unrewritten URL attributes -------------------------------------- */
    /*
     * background, cite, longdesc and the html manifest attribute
     * are rewritten with the document (the vendor attribute table),
     * so a background is never fetched as written while parsing.
     * usemap and a meta media address (og:image and kin) are not:
     * an absolute address in one sits plain in the document. Each
     * is put in proxied form here (the table's own already stand
     * in proxied form under this frame's prefix, and are skipped),
     * with the original kept encoded in its scramjet-attr-*
     * counterpart, so the page reading the attribute back gets its
     * own value (the vendor patch in scramjet.js decodes it) while
     * the document and any fetch carry only the proxied form. A
     * protocol-relative value names an origin and is scrubbed like
     * an absolute one; a relative value names no origin and is left
     * alone. Open shadow trees are scrubbed and watched with the
     * document; a closed shadow tree cannot be reached. base href
     * is not touched: it is what relative addresses resolve
     * against.
     */
    install(function () {
      var ATTRS = ['background', 'cite', 'longdesc', 'usemap', 'manifest'];
      function scrubAttr(el, name) {
        try {
          /* The raw value, through the native: getAttribute answers
           * the stashed original for a scrubbed attribute, so a
           * plain value written over a scrubbed one (a meta content
           * or usemap set after the first scrub) would read as the
           * old original and stand plain. A raw value already in
           * proxied form under this frame's prefix is the table's
           * or this scrub's own work and is left alone. */
          var value = nativeGetAttr
            ? nativeGetAttr(el, name) : getAttr.call(el, name);
          if (!value || !/^\s*(?:https?:)?\/\//i.test(value)) return;
          var real = toAbsolute(value);
          if (!real) return;
          if (framePrefix) {
            try {
              var parsed = new URL(real);
              if (parsed.pathname.indexOf(framePrefix) === 0 &&
                  parsed.origin === getLocation(o).origin) {
                return;
              }
            } catch (err) { /* toAbsolute already parsed it */ }
          }
          /* Without the native setter the plain value must not
           * stand either: the element's own setAttribute writes
           * the same pair. */
          var write = nativeSetAttr || function (target, attr, v) {
            setAttr.call(target, attr, v);
          };
          write(el, 'scramjet-attr-' + name, stashEncode(value));
          write(el, name, proxiedTarget(real));
        } catch (err) { /* ignore */ }
      }
      /* Every key a meta media address is named by: property,
       * name and itemprop are all read, as a meta can carry more
       * than one of them and any one can be the media key. */
      var META_KEYS = [
        'og:image', 'og:image:url', 'og:image:secure_url',
        'og:video', 'og:video:url', 'og:video:secure_url',
        'og:audio', 'og:audio:url', 'og:audio:secure_url',
        'twitter:image', 'twitter:image:src', 'twitter:player',
        'twitter:player:stream', 'msapplication-tileimage',
        'thumbnail', 'image'
      ];
      function scrubMeta(el) {
        try {
          var named = ['property', 'name', 'itemprop'].some(
            function (attr) {
              var key = getAttr.call(el, attr);
              return !!key &&
                META_KEYS.indexOf(key.toLowerCase()) !== -1;
            });
          if (!named) return;
          scrubAttr(el, 'content');
        } catch (err) { /* ignore */ }
      }
      var observer = null;
      var watchedRoots = new o.WeakSet();
      function watch(root) {
        if (!observer || !root || watchedRoots.has(root)) return;
        watchedRoots.add(root);
        try {
          observer.observe(root, {
            childList: true, subtree: true,
            attributes: true,
            attributeFilter: ATTRS.concat(
              ['content', 'property', 'name', 'itemprop'])
          });
        } catch (err) { /* the scan stands */ }
      }
      function scrubTree(root) {
        if (!root || root.nodeType !== 1) return;
        ATTRS.forEach(function (name) {
          if (hasAttr.call(root, name)) scrubAttr(root, name);
        });
        if (root.localName === 'meta') scrubMeta(root);
        if (root.shadowRoot) {
          watch(root.shadowRoot);
          scrubChildren(root.shadowRoot);
        }
        if (!root.firstElementChild || !root.querySelectorAll) return;
        /* One scan for every element: a bulk insertion is reported
         * node by node, and each added node pays this scan. Every
         * element is visited, not only attribute carriers, so an
         * open shadow host is found and its tree scrubbed. A node
         * with no element children has no descendant to visit; it
         * was judged above itself. */
        var els = root.querySelectorAll('*');
        for (var i = 0; i < els.length; i++) {
          var el = els[i];
          ATTRS.forEach(function (name) {
            if (hasAttr.call(el, name)) scrubAttr(el, name);
          });
          if (el.localName === 'meta') scrubMeta(el);
          if (el.shadowRoot) {
            watch(el.shadowRoot);
            scrubChildren(el.shadowRoot);
          }
        }
      }
      function scrubChildren(root) {
        for (var i = 0; i < root.childNodes.length; i++) {
          scrubTree(root.childNodes[i]);
        }
      }
      try {
        observer = new o.MutationObserver(function (records) {
          records.forEach(function (record) {
            if (record.type === 'attributes') {
              /* content / name / property / itemprop are scrubbed
               * only on a meta element, where they name the media
               * address; the same attributes on any other element
               * are the page's own data and stand. */
              if (record.target.localName === 'meta' &&
                  ['content', 'property', 'name', 'itemprop']
                    .indexOf(record.attributeName) !== -1) {
                scrubMeta(record.target);
              } else if (ATTRS.indexOf(record.attributeName) !== -1) {
                scrubAttr(record.target, record.attributeName);
              }
              return;
            }
            record.addedNodes.forEach(scrubTree);
          });
        });
        watch(o.document);
      } catch (err) { /* no observer: the scan stands */ }
      var scan = function () {
        try {
          if (o.document.documentElement) {
            scrubTree(o.document.documentElement);
          }
        } catch (err) { /* ignore */ }
      };
      scan();
      if (o.document && o.document.readyState === 'loading') {
        o.document.addEventListener('DOMContentLoaded', scan);
      }
    });

    /* ---- media session --------------------------------------------------- */
    /*
     * Media session artwork is fetched by the browser as written, like
     * a notification icon, outside the service worker: each image is
     * fetched through the proxy here and handed to the native
     * metadata as a data: address (browserImageUrl), same-origin,
     * cross-origin and relative alike. The native list is set at
     * once with the addresses that need no fetch (data: / blob:) and
     * set again, in the page's order, once the fetches land; a list
     * the page replaces in the meantime is not overwritten by the
     * older list's late arrivals. The page reads its own artwork
     * list back unchanged.
     */
    install(function () {
      var NativeMediaMetadata = o.MediaMetadata;
      if (typeof NativeMediaMetadata !== 'function') return;
      function MediaMetadata(init) {
        if (!(this instanceof MediaMetadata)) {
          throw new o.TypeError(
            "Failed to construct 'MediaMetadata': Please use the 'new' operator.");
        }
        var given = init && typeof init === 'object' ? init : {};
        var nativeInit = {};
        Object.keys(given).forEach(function (key) {
          if (key !== 'artwork') nativeInit[key] = given[key];
        });
        var originalArtwork = Array.isArray(given.artwork)
          ? given.artwork : null;
        var real = new NativeMediaMetadata(nativeInit);
        var nativeSet = function (key, value) {
          try {
            var desc = Object.getOwnPropertyDescriptor(
              NativeMediaMetadata.prototype, key);
            if (desc && desc.set) desc.set.call(real, value);
          } catch (err) { /* the shadow value stands */ }
        };
        var artworkGeneration = 0;
        var applyArtwork = function () {
          var generation = ++artworkGeneration;
          var entries = (originalArtwork || []).filter(function (entry) {
            return entry && typeof entry === 'object' &&
              entry.src != null && entry.src !== '';
          });
          var nativeList = function (srcs) {
            var list = [];
            entries.forEach(function (entry, index) {
              if (!srcs[index]) return;
              var copy = {};
              Object.keys(entry).forEach(function (key) {
                copy[key] = entry[key];
              });
              copy.src = srcs[index];
              list.push(copy);
            });
            return list;
          };
          nativeSet('artwork', nativeList(entries.map(function (entry) {
            var immediate = immediateBrowserImage(String(entry.src));
            return immediate === undefined ? null : immediate;
          })));
          o.Promise.all(entries.map(function (entry) {
            return browserImageUrl(entry.src);
          })).then(function (srcs) {
            if (generation === artworkGeneration) {
              nativeSet('artwork', nativeList(srcs));
            }
          });
        };
        ['title', 'artist', 'album'].forEach(function (key) {
          Object.defineProperty(real, key, {
            configurable: true, enumerable: true,
            get: function () { return nativeInit[key] || ''; },
            set: function (value) {
              nativeInit[key] = String(value);
              nativeSet(key, nativeInit[key]);
            }
          });
        });
        Object.defineProperty(real, 'artwork', {
          configurable: true, enumerable: true,
          get: function () {
            return (originalArtwork || []).map(function (entry) {
              var copy = {};
              Object.keys(entry || {}).forEach(function (key) {
                copy[key] = entry[key];
              });
              /* A browser answers artwork addresses resolved
               * against the document: a relative src reads back
               * absolute, a data: / blob: address as written. */
              copy.src = entry && entry.src != null
                ? (toAbsolute(entry.src) || String(entry.src)) : '';
              copy.sizes = entry && entry.sizes != null
                ? String(entry.sizes) : '';
              copy.type = entry && entry.type != null
                ? String(entry.type) : '';
              return copy;
            });
          },
          set: function (value) {
            originalArtwork = Array.isArray(value) ? value : null;
            applyArtwork();
          }
        });
        applyArtwork();
        return real;
      }
      MediaMetadata.prototype = NativeMediaMetadata.prototype;
      try {
        o.MediaMetadata = MediaMetadata;
      } catch (err) { /* the native constructor stands */ }
    });

    /* ---- autoplay and nested delegation ---------------------------------- */
    /*
     * The browser's autoplay allowance is held by the proxy origin
     * as a whole: operating the shell is interacting with that
     * origin, so a first-visit site could autoplay with sound,
     * which an ordinary browser refuses until the user has
     * interacted with the site itself. Audible playback therefore
     * stands only where it would in an ordinary tab: the user has
     * interacted with this document, or with a document of the
     * same real origin earlier in this shell, or every cross-origin
     * embedding of this document delegated autoplay
     * (boot.autoplayAllowed, collected by the plugin). Muted
     * playback stands as it does natively. The price is a video
     * with no audio track that autoplays unmuted: nothing here can
     * tell it from an audible one before it plays, so it too waits
     * for interaction unless the page mutes it, as pages that
     * autoplay video ordinarily do. A play() the gate refuses
     * rejects as the browser's own autoplay refusal does; playback
     * started by the autoplay attribute, or made audible by a
     * script unmuting it, is paused as it starts.
     *
     * Fullscreen stands on the same delegation collection: a
     * cross-origin embed its page did not delegate fullscreen to
     * (allow / allowfullscreen) cannot enter it, and
     * fullscreenEnabled reads false there, as natively. Picture in
     * picture needs no such gate: its default delegation already
     * reaches a cross-origin embed in an ordinary browser.
     * Document picture-in-picture cannot stand at all here - it
     * requires a top-level document and a proxied page is a frame -
     * and the native refusal is left as it is.
     */
    function audibleAutoplayAllowed() {
      return !!boot.autoplayAllowed || gesture.count > 0;
    }
    function mediaAudible(el) {
      try {
        return !!el && !el.muted && el.volume > 0;
      } catch (err) {
        return false;
      }
    }
    install(function () {
      var proto = o.HTMLMediaElement && o.HTMLMediaElement.prototype;
      if (!proto || typeof proto.play !== 'function') return;
      var nativePlay = proto.play;
      installWrapper(proto, 'play', function () {
        if (!isInstance(this, o.HTMLMediaElement)) {
          return o.Promise.reject(new o.TypeError('Illegal invocation'));
        }
        if (mediaAudible(this) && !audibleAutoplayAllowed()) {
          return o.Promise.reject(deniedError('NotAllowedError',
            "play() failed because the user didn't interact with " +
            'the document first.'));
        }
        return nativePlay.apply(this, arguments);
      }, function () {
        return o.Promise.reject(notAllowed('autoplay'));
      });
      /* Playback no play() call started - the autoplay attribute -
       * and playback a script makes audible by unmuting: paused
       * as it starts, where the gate above would have refused it.
       * Capture on the window; media in a shadow tree, whose
       * events do not cross to the document, is judged only by
       * the play() gate above. */
      var holdAudible = function (ev) {
        var el = ev && ev.target;
        if (!el || (el.localName !== 'audio' &&
            el.localName !== 'video')) return;
        if (!mediaAudible(el) || audibleAutoplayAllowed()) return;
        try {
          if (!el.paused) el.pause();
        } catch (err) { /* the element stands as it was */ }
      };
      o.addEventListener('play', holdAudible, true);
      o.addEventListener('volumechange', holdAudible, true);
    });
    /* URL-valued reads the vendor traps leave in proxied form: a
     * medium's currentSrc, a submitter's formAction, a link's
     * imageSrcset, a base element's href and a stylesheet's (and
     * an @import rule's) href name the /sj/ address, or the app
     * origin for base, where the same reads on a link, an image
     * or a form name the site's address - a page building a
     * share or callback address from one of them builds one
     * that opens nowhere outside this shell. Each getter
     * answers the real address the proxied form names; a value
     * in no proxied form (empty, blob:, data:, a sheet with no
     * href) stands as the native getter answers it, and the
     * element attributes the browser loads from are untouched.
     * imageSrcset reflects its content attribute as written, as
     * img.srcset does, so the attribute is the answer. A base
     * href resolves its attribute against this document's real
     * address, as a browser resolves it against the document
     * base; no attribute answers that address, an empty one
     * answers empty, as natively. */
    install(function () {
      function decoded(value) {
        if (typeof value !== 'string' || !value) return value;
        try {
          var real = decodeProxied(value);
          return real ? real.href : value;
        } catch (err) {
          return value;
        }
      }
      function wrapUrlGetter(ctorName, prop, transform) {
        var ctor = o[ctorName];
        var proto = ctor && ctor.prototype;
        if (!proto) return;
        var desc = Object.getOwnPropertyDescriptor(proto, prop);
        if (!desc || typeof desc.get !== 'function' ||
            !desc.configurable) return;
        var nativeGet = desc.get;
        try {
          Object.defineProperty(proto, prop, {
            configurable: true,
            enumerable: desc.enumerable,
            get: facadeFunction(function () {
              if (!isInstance(this, ctor)) {
                throw new o.TypeError('Illegal invocation');
              }
              return transform.call(this, nativeGet.call(this));
            }, 'get ' + prop),
            set: desc.set
          });
        } catch (err) { /* this read stays in proxied form */ }
      }
      wrapUrlGetter('HTMLMediaElement', 'currentSrc', decoded);
      wrapUrlGetter('HTMLButtonElement', 'formAction', decoded);
      wrapUrlGetter('HTMLInputElement', 'formAction', decoded);
      wrapUrlGetter('StyleSheet', 'href', decoded);
      wrapUrlGetter('CSSImportRule', 'href', decoded);
      wrapUrlGetter('HTMLLinkElement', 'imageSrcset', function () {
        return getAttr.call(this, 'imagesrcset') || '';
      });
      wrapUrlGetter('HTMLBaseElement', 'href', function (value) {
        var real = decoded(value);
        if (real !== value) return real;
        var attr = getAttr.call(this, 'href');
        if (attr === '') return '';
        var here = currentRealUrl();
        if (!here) return value;
        if (attr === null) return here.href;
        try {
          return decoded(new URL(attr, here).href);
        } catch (err) {
          return value;
        }
      });
    });
    /* A linked stylesheet whose load answers an error status
     * stands empty and readable in a browser, its rules
     * insertable and deletable; a sheet the service worker
     * answers with an error status is not origin-clean, so
     * cssRules and the rule entry points throw SecurityError
     * where the same sheet from the network answers an empty
     * list. The same throw stands on a same-site sheet in an
     * about: document, whose load does not reach the site.
     * For a sheet naming this document's own origin - its
     * embedder's, for an about: document - a constructed
     * sheet stands behind the reads and the rule entry
     * points, empty as the failed sheet is; a rule inserted
     * there reads back through cssRules but does not apply
     * to the document, where a browser applies it. A sheet
     * naming another origin, and any sheet in a sandboxed
     * document, keeps the native throw, as a browser throws
     * there. */
    install(function () {
      var proto = o.CSSStyleSheet && o.CSSStyleSheet.prototype;
      if (!proto) return;
      var shadows = new o.WeakMap();
      function effectiveOrigin() {
        if (sandboxOpaqueDocument()) return null;
        if (boot.aboutDocument && boot.documentBaseUrl) {
          return originOf(boot.documentBaseUrl);
        }
        var here = currentRealUrl();
        return here ? here.origin : null;
      }
      function shadowFor(sheet) {
        var href;
        try { href = sheet.href; } catch (err) { return null; }
        var origin = effectiveOrigin();
        if (!href || !origin || originOf(href) !== origin) return null;
        var shadow = shadows.get(sheet);
        if (!shadow) {
          shadow = new o.CSSStyleSheet();
          shadows.set(sheet, shadow);
        }
        return shadow;
      }
      function isSecurityError(err) {
        return !!err && err.name === 'SecurityError';
      }
      ['cssRules', 'rules'].forEach(function (prop) {
        var desc = Object.getOwnPropertyDescriptor(proto, prop);
        if (!desc || typeof desc.get !== 'function' ||
            !desc.configurable) return;
        var nativeGet = desc.get;
        try {
          Object.defineProperty(proto, prop, {
            configurable: true,
            enumerable: desc.enumerable,
            get: facadeFunction(function () {
              if (!isInstance(this, o.CSSStyleSheet)) {
                throw new o.TypeError('Illegal invocation');
              }
              try {
                return nativeGet.call(this);
              } catch (err) {
                var shadow = isSecurityError(err) &&
                  shadowFor(this);
                if (!shadow) throw err;
                return shadow.cssRules;
              }
            }, 'get ' + prop)
          });
        } catch (err) { /* this read stays as it was */ }
      });
      ['insertRule', 'deleteRule', 'addRule', 'removeRule']
        .forEach(function (method) {
          var nativeMethod = proto[method];
          if (typeof nativeMethod !== 'function') return;
          installWrapper(proto, method, function () {
            if (!isInstance(this, o.CSSStyleSheet)) {
              throw new o.TypeError('Illegal invocation');
            }
            try {
              return nativeMethod.apply(this, arguments);
            } catch (err) {
              var shadow = isSecurityError(err) && shadowFor(this);
              if (!shadow) throw err;
              return shadow[method].apply(shadow, arguments);
            }
          });
        });
    });
    /* Web Audio: a context created before interaction starts
     * suspended in an ordinary tab, and resume() waits for a
     * gesture; the shared proxy origin would let both run at once.
     * A context that starts running is suspended back, and resume()
     * resolves once the user interacts with the document, then
     * resumes natively. An offline context renders nothing audible
     * and stands. */
    install(function () {
      var NativeAudioContext = o.AudioContext || o.webkitAudioContext;
      if (typeof NativeAudioContext !== 'function') return;
      var proto = NativeAudioContext.prototype;
      if (!proto || typeof proto.resume !== 'function') return;
      var nativeResume = proto.resume;
      installWrapper(proto, 'resume', function () {
        if (!isInstance(this, NativeAudioContext)) {
          return o.Promise.reject(new o.TypeError('Illegal invocation'));
        }
        if (audibleAutoplayAllowed()) {
          return nativeResume.apply(this, arguments);
        }
        var that = this;
        return new o.Promise(function (resolve, reject) {
          var onGesture = function (ev) {
            if (!ev.isTrusted) return;
            o.removeEventListener('pointerdown', onGesture, true);
            o.removeEventListener('keydown', onGesture, true);
            try {
              resolve(nativeResume.call(that));
            } catch (err) {
              reject(err);
            }
          };
          o.addEventListener('pointerdown', onGesture, true);
          o.addEventListener('keydown', onGesture, true);
        });
      }, function () {
        return o.Promise.reject(notAllowed('autoplay'));
      });
      function AudioContext(options) {
        if (!(this instanceof AudioContext)) {
          throw new o.TypeError(
            "Failed to construct 'AudioContext': Please use the 'new' operator.");
        }
        var context = options === undefined
          ? new NativeAudioContext() : new NativeAudioContext(options);
        if (!audibleAutoplayAllowed() && context.state === 'running' &&
            typeof context.suspend === 'function') {
          try {
            var suspended = context.suspend();
            if (suspended && typeof suspended.then === 'function') {
              suspended.then(null, function () { /* stands running */ });
            }
          } catch (err) { /* stands running */ }
        }
        return context;
      }
      AudioContext.prototype = NativeAudioContext.prototype;
      try {
        o.AudioContext = AudioContext;
      } catch (err) { /* the native constructor stands */ }
      if (o.webkitAudioContext) {
        try {
          o.webkitAudioContext = AudioContext;
        } catch (err) { /* the native constructor stands */ }
      }
    });
    install(function () {
      var proto = o.Element && o.Element.prototype;
      if (!proto) return;
      ['requestFullscreen', 'webkitRequestFullscreen'].forEach(
        function (key) {
          if (typeof proto[key] !== 'function') return;
          var nativeRequest = proto[key];
          installWrapper(proto, key, function () {
            if (delegationDenies('fullscreen')) {
              return o.Promise.reject(new o.TypeError(
                'Disallowed by permissions policy'));
            }
            return nativeRequest.apply(this, arguments);
          }, function () {
            return o.Promise.reject(new o.TypeError(
              'Disallowed by permissions policy'));
          });
        });
      var docProto = o.Document && o.Document.prototype;
      var desc = docProto && Object.getOwnPropertyDescriptor(
        docProto, 'fullscreenEnabled');
      if (desc && desc.get && desc.configurable) {
        var nativeGet = desc.get;
        try {
          Object.defineProperty(docProto, 'fullscreenEnabled', {
            configurable: true,
            enumerable: desc.enumerable,
            get: function () {
              if (delegationDenies('fullscreen')) return false;
              return nativeGet.call(this);
            }
          });
        } catch (err) { /* the native getter stands */ }
      }
    });

    /* ---- CSS values the vendor rewriter does not reach ------------------- */
    /*
     * Scramjet rewrites the CSS text it is handed - url(), an @import
     * string and the image-set string form (the vendor patch in
     * scramjet.js) - on the paths it hooks: a style element or
     * attribute, an external sheet, CSSStyleSheet insertRule / replace /
     * replaceSync, setProperty, cssText, the HTMLElement style proxy and
     * CSSStyleValue.parse. It does not reach Web Animations keyframes,
     * addRule, a grouping rule's insertRule, a keyframes rule's
     * appendRule, direct assignment on a rule's declaration, an SVG or
     * MathML element's style, the Typed OM entry points beside parse
     * (StylePropertyMap set / append, parseAll, CSSUnparsedValue), or
     * CSS.registerProperty's initialValue. A real address in any of
     * those was fetched as written, and commitStyles wrote it into the
     * style attribute in plain form.
     *
     * One scanner below rewrites those values, mirroring the vendor
     * rewriteCss forms: url(), an @import string, and a string at the
     * top level of image-set() / -webkit-image-set() (a type("...")
     * string and a url("...") inside it are not image addresses).
     * Strings elsewhere are text, not load targets, and stand; a
     * fragment-only url(#id) is a same-document reference and stands.
     * An address already in proxied form under this frame's prefix
     * stands on both sides - the vendor rewriteCss leaves it too - so
     * a value crossing both rewriters is rewritten once. Relative
     * addresses resolve against the document base, or against the
     * owning sheet's address on the rule and sheet entry points,
     * where that is the base the browser would use.
     */
    var nativeCssSetProperty = boot.nativeCssSetProperty
      ? function (decl, name, value) {
          return callHost(boot.nativeCssSetProperty, null,
            [decl, name, value]);
        }
      : null;
    var nativeCssGetPropertyValue = boot.nativeCssGetPropertyValue
      ? function (decl, name) {
          return callHost(boot.nativeCssGetPropertyValue, null,
            [decl, name]);
        }
      : null;

    /* A CSS escape sequence read as the character it names, so an
     * escaped function name or address is judged as the browser
     * parses it. */
    function cssUnescape(text) {
      return String(text).replace(
        /\\(?:\r\n|[\n\r\f])|\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([\s\S])/g,
        function (match, hex, ch) {
          if (hex) {
            var cp = parseInt(hex, 16);
            return cp === 0 || cp > 0x10ffff ||
              (cp >= 0xd800 && cp <= 0xdfff)
              ? '\uFFFD' : String.fromCodePoint(cp);
          }
          return ch || '';
        });
    }

    function cssStringEnd(text, start) {
      var quote = text[start];
      for (var i = start + 1; i < text.length; i++) {
        var ch = text[i];
        if (ch === '\\') i++;
        else if (ch === quote) return i + 1;
        else if (ch === '\n' || ch === '\r' || ch === '\f') break;
      }
      return text.length;
    }

    /* The index of the ')' matching the '(' at open, or -1. Strings
     * and comments inside do not count, and an escaped parenthesis
     * is text. */
    function cssParenEnd(text, open) {
      var depth = 0;
      for (var i = open; i < text.length;) {
        var ch = text[i];
        if (ch === '/' && text[i + 1] === '*') {
          var commentEnd = text.indexOf('*/', i + 2);
          i = commentEnd === -1 ? text.length : commentEnd + 2;
          continue;
        }
        if (ch === '"' || ch === "'") {
          i = cssStringEnd(text, i);
          continue;
        }
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth === 0) return i;
        }
        i++;
      }
      return -1;
    }

    /* The identifier at start, escapes included, or null. */
    function readCssIdent(text, start) {
      var i = start;
      while (i < text.length) {
        var ch = text[i];
        if (ch === '\\') {
          var esc = /^\\(?:[0-9a-fA-F]{1,6}[ \t\n\r\f]?|[\s\S])/
            .exec(text.slice(i));
          if (!esc) break;
          i += esc[0].length;
          continue;
        }
        var code = text.charCodeAt(i);
        if (/[-_a-zA-Z0-9]/.test(ch) || code >= 0x80) {
          i++;
          continue;
        }
        break;
      }
      return i > start ? { text: text.slice(start, i), end: i } : null;
    }

    /* An address already in proxied form under this frame's prefix,
     * as a path or absolute on this app's origin. The vendor
     * rewriteCss leaves the same forms, so neither side rewrites
     * the other's work a second time. */
    function isProxiedCssUrl(text) {
      if (!framePrefix) return false;
      if (text.indexOf(framePrefix) === 0) return true;
      try {
        var u = new URL(text);
        return u.origin === getLocation(o).origin &&
          u.pathname.indexOf(framePrefix) === 0;
      } catch (err) {
        return false;
      }
    }

    /* The proxied form of one CSS address, or null when it stands:
     * empty, fragment-only, already proxied, or a scheme the
     * browser does not load as a CSS resource. A blob: / data:
     * address is encoded whole, as the vendor rewriter encodes it,
     * so a blob origin naming the real site does not sit plain in
     * a load position. The form written is the vendor rewriter's:
     * absolute on this app's origin under the frame prefix, so the
     * vendor unrewriteCss reads it back instead of logging it as
     * an unexpected address. */
    function rewriteCssUrl(raw, base) {
      var text = cssUnescape(raw).trim();
      if (!text || text[0] === '#' || !framePrefix) return null;
      if (isProxiedCssUrl(text)) return null;
      var origin = '';
      try {
        var appOrigin = getLocation(o).origin;
        if (appOrigin && appOrigin !== 'null') origin = appOrigin;
      } catch (err) { /* the path form stands */ }
      if (/^data:/i.test(text)) {
        return origin + framePrefix + codecEncode(text);
      }
      if (/^blob:/i.test(text)) {
        /* Another site's blob stands as written and the browser
         * refuses it; encoding it whole would load it through
         * the proxy, every blob being held on the proxy origin. */
        var here = currentRealUrl();
        if (!here || blobEmbeddedOrigin(text) !== here.origin) {
          return null;
        }
        return origin + framePrefix + codecEncode(text);
      }
      var abs;
      try {
        abs = new URL(text, base || o.document.baseURI);
      } catch (err) {
        return null;
      }
      if (abs.protocol !== 'http:' && abs.protocol !== 'https:') {
        return null;
      }
      return proxiedTarget(abs.href);
    }

    /* The real address inside a proxied CSS address, or null when
     * it is not one under this frame's prefix. */
    function unrewriteCssUrl(raw) {
      var text = cssUnescape(raw).trim();
      if (!framePrefix) return null;
      var u;
      try {
        u = new URL(text, getLocation(o).href);
      } catch (err) {
        return null;
      }
      if (u.origin !== getLocation(o).origin ||
          u.pathname.indexOf(framePrefix) !== 0) return null;
      var encoded = u.pathname.slice(framePrefix.length);
      if (!encoded) return null;
      var real;
      try {
        real = codecDecode(encoded);
      } catch (err) {
        return null;
      }
      if (!/^(?:https?:\/\/|blob:|data:)/i.test(real)) return null;
      return real + (u.hash
        ? '#' + decodeFragment(u.hash.slice(1)) : '');
    }

    function scanCss(text, base, mode, inImageSet) {
      var out = '';
      var i = 0;
      while (i < text.length) {
        var ch = text[i];
        if (ch === '/' && text[i + 1] === '*') {
          var commentEnd = text.indexOf('*/', i + 2);
          var stop = commentEnd === -1 ? text.length : commentEnd + 2;
          out += text.slice(i, stop);
          i = stop;
          continue;
        }
        if (ch === '"' || ch === "'") {
          var strEnd = cssStringEnd(text, i);
          var token = text.slice(i, strEnd);
          if (inImageSet && token.length >= 2 &&
              token[token.length - 1] === ch) {
            var inner = token.slice(1, -1);
            var next = mode === 'rewrite'
              ? rewriteCssUrl(inner, base) : unrewriteCssUrl(inner);
            out += next == null ? token : ch + next + ch;
          } else {
            out += token;
          }
          i = strEnd;
          continue;
        }
        if (ch === '@') {
          var atIdent = readCssIdent(text, i + 1);
          if (atIdent &&
              cssUnescape(atIdent.text).toLowerCase() === 'import') {
            out += '@' + atIdent.text;
            i = atIdent.end;
            /* Whitespace and comments up to the address stand; a
             * string there is the imported sheet, a url() is
             * handled by the function path below. */
            while (i < text.length) {
              if (/\s/.test(text[i])) {
                out += text[i];
                i++;
                continue;
              }
              if (text[i] === '/' && text[i + 1] === '*') {
                var cEnd = text.indexOf('*/', i + 2);
                var cStop = cEnd === -1 ? text.length : cEnd + 2;
                out += text.slice(i, cStop);
                i = cStop;
                continue;
              }
              break;
            }
            if (text[i] === '"' || text[i] === "'") {
              var q = text[i];
              var qEnd = cssStringEnd(text, i);
              var qToken = text.slice(i, qEnd);
              if (qToken.length >= 2 &&
                  qToken[qToken.length - 1] === q) {
                var qInner = qToken.slice(1, -1);
                var qNext = mode === 'rewrite'
                  ? rewriteCssUrl(qInner, base)
                  : unrewriteCssUrl(qInner);
                out += qNext == null ? qToken : q + qNext + q;
              } else {
                out += qToken;
              }
              i = qEnd;
            }
            continue;
          }
          out += ch;
          i++;
          continue;
        }
        if (/[-_a-zA-Z]/.test(ch) || ch === '\\' ||
            text.charCodeAt(i) >= 0x80) {
          var ident = readCssIdent(text, i);
          if (!ident) {
            out += ch;
            i++;
            continue;
          }
          if (text[ident.end] === '(') {
            var close = cssParenEnd(text, ident.end);
            if (close === -1) {
              out += text.slice(i);
              break;
            }
            var name = cssUnescape(ident.text).toLowerCase();
            var body = text.slice(ident.end + 1, close);
            if (name === 'url') {
              var trimmed = body.trim();
              var quote = trimmed[0] === '"' || trimmed[0] === "'"
                ? trimmed[0] : null;
              var raw = quote && trimmed.length >= 2 &&
                  trimmed[trimmed.length - 1] === quote
                ? trimmed.slice(1, -1) : trimmed;
              var rewritten = mode === 'rewrite'
                ? rewriteCssUrl(raw, base) : unrewriteCssUrl(raw);
              out += rewritten == null
                ? ident.text + '(' + body + ')'
                : ident.text + '(' +
                  (quote ? quote + rewritten + quote : rewritten) + ')';
            } else if (name === 'image-set' ||
                name === '-webkit-image-set') {
              out += ident.text + '(' +
                scanCss(body, base, mode, true) + ')';
            } else {
              /* Any other function: a url() or image-set() nested
               * in it (a var() fallback, a cross-fade()) is still
               * a load target; its strings are not. */
              out += ident.text + '(' +
                scanCss(body, base, mode, false) + ')';
            }
            i = close + 1;
            continue;
          }
          out += ident.text;
          i = ident.end;
          continue;
        }
        out += ch;
        i++;
      }
      return out;
    }

    function rewriteCssText(text, base) {
      if (typeof text !== 'string') return text;
      if (text.indexOf('(') === -1 && text.indexOf('@') === -1) {
        return text;
      }
      return scanCss(text, base, 'rewrite', false);
    }

    function unrewriteCssText(text) {
      if (typeof text !== 'string' || !framePrefix ||
          text.indexOf(framePrefix) === -1) return text;
      return scanCss(text, null, 'unrewrite', false);
    }

    /* The base a sheet's relative addresses resolve against: its
     * own address, read back from proxied form when it stands in
     * one, or null for a constructed sheet (the document base). */
    function sheetBase(sheet) {
      try {
        var href = sheet && sheet.href;
        if (!href) return null;
        return unrewriteCssUrl(href) || href;
      } catch (err) {
        return null;
      }
    }

    function ruleBase(rule) {
      try {
        return sheetBase(rule && rule.parentStyleSheet);
      } catch (err) {
        return null;
      }
    }

    function declarationBase(decl) {
      try {
        return ruleBase(decl && decl.parentRule);
      } catch (err) {
        return null;
      }
    }

    /* Replaces obj[key] with a wrapper that rewrites the arguments
     * first. A rewrite failure is not swallowed into a native call
     * with the original arguments: that call would load the real
     * address as written. */
    function wrapCssMethod(obj, key, rewriteArgs) {
      if (!obj || typeof obj[key] !== 'function') return;
      var nativeFn = obj[key];
      installWrapper(obj, key, function () {
        var args = Array.prototype.slice.call(arguments);
        rewriteArgs.call(this, args);
        return nativeFn.apply(this, args);
      });
    }

    /* A constructor whose arguments are rewritten first, keeping
     * the native prototype and statics so instanceof and subclassing
     * answer as they did. */
    function wrapCssConstructor(name, rewriteArgs) {
      var Native = o[name];
      if (typeof Native !== 'function') return;
      function Wrapper() {
        if (!new.target) {
          throw new o.TypeError("Failed to construct '" + name +
            "': Please use the 'new' operator.");
        }
        var args = Array.prototype.slice.call(arguments);
        rewriteArgs.call(this, args);
        return Reflect.construct(Native, args, new.target);
      }
      Wrapper.prototype = Native.prototype;
      try { Object.setPrototypeOf(Wrapper, Native); } catch (err) { /* statics stay native-only */ }
      try {
        Object.defineProperty(Wrapper, 'name',
          { value: name, configurable: true });
        Object.defineProperty(Wrapper, 'length',
          { value: Native.length, configurable: true });
      } catch (err) { /* the shape is cosmetic */ }
      try {
        o[name] = Wrapper;
      } catch (err) {
        try {
          Object.defineProperty(o, name,
            { value: Wrapper, writable: true, configurable: true });
        } catch (err2) { /* the native constructor stands */ }
      }
    }

    /* ---- Web Animations keyframes ---------------------------------------- */
    /* Keyframe values are specified values the browser loads from
     * as written; commitStyles then writes them into the style
     * attribute. The caller's keyframes are copied, not mutated, so
     * the page reads its own values back from its own object. */
    function rewriteKeyframeValue(value) {
      if (typeof value === 'string') return rewriteCssText(value);
      if (Array.isArray(value)) {
        return value.map(function (entry) {
          return typeof entry === 'string'
            ? rewriteCssText(entry) : entry;
        });
      }
      return value;
    }

    function rewriteKeyframes(keyframes) {
      function copyFrame(frame) {
        if (!frame || typeof frame !== 'object') return frame;
        var copy = {};
        Object.keys(frame).forEach(function (key) {
          copy[key] = key === 'easing' || key === 'composite'
            ? frame[key] : rewriteKeyframeValue(frame[key]);
        });
        return copy;
      }
      if (Array.isArray(keyframes)) return keyframes.map(copyFrame);
      if (keyframes && typeof keyframes === 'object') {
        return copyFrame(keyframes);
      }
      return keyframes;
    }

    install(function () {
      wrapCssMethod(o.Element && o.Element.prototype, 'animate',
        function (args) { args[0] = rewriteKeyframes(args[0]); });
      wrapCssConstructor('KeyframeEffect', function (args) {
        args[1] = rewriteKeyframes(args[1]);
      });
      /* setKeyframes lives on KeyframeEffect.prototype; the
       * AnimationEffect name is wrapped too where a browser puts
       * it there, so neither spelling reaches the native setter
       * with a plain address. */
      wrapCssMethod(o.KeyframeEffect && o.KeyframeEffect.prototype,
        'setKeyframes',
        function (args) { args[0] = rewriteKeyframes(args[0]); });
      wrapCssMethod(o.AnimationEffect && o.AnimationEffect.prototype,
        'setKeyframes',
        function (args) { args[0] = rewriteKeyframes(args[0]); });
    });

    /* ---- CSSOM rule entry points ------------------------------------------ */
    /* CSSStyleSheet insertRule / replace / replaceSync are the
     * vendor rewriter's; addRule, a grouping rule's insertRule and
     * a keyframes rule's appendRule are not. */
    install(function () {
      wrapCssMethod(o.CSSStyleSheet && o.CSSStyleSheet.prototype,
        'addRule', function (args) {
          if (typeof args[1] === 'string') {
            args[1] = rewriteCssText(args[1], sheetBase(this));
          }
        });
      wrapCssMethod(o.CSSGroupingRule && o.CSSGroupingRule.prototype,
        'insertRule', function (args) {
          if (typeof args[0] === 'string') {
            args[0] = rewriteCssText(args[0], ruleBase(this));
          }
        });
      wrapCssMethod(o.CSSKeyframesRule && o.CSSKeyframesRule.prototype,
        'appendRule', function (args) {
          if (typeof args[0] === 'string') {
            args[0] = rewriteCssText(args[0], ruleBase(this));
          }
        });
    });

    /* ---- rule declarations and SVG / MathML style ------------------------- */
    /* The properties whose values carry a load target. The
     * generated properties have no descriptor on
     * CSSStyleDeclaration.prototype, so an accessor defined there
     * is what a direct assignment on a rule's declaration (a
     * @font-face src included) reaches; the value is stored through
     * the native setProperty, not the vendor-hooked one, so a
     * fragment-only reference and a string that merely mentions
     * url() stand as written instead of being rewritten a second
     * time by the vendor regex. */
    var CSS_URL_PROPERTIES = {
      background: 'background',
      backgroundImage: 'background-image',
      borderImage: 'border-image',
      borderImageSource: 'border-image-source',
      listStyle: 'list-style',
      listStyleImage: 'list-style-image',
      content: 'content',
      cursor: 'cursor',
      src: 'src',
      mask: 'mask',
      maskImage: 'mask-image',
      maskBorder: 'mask-border',
      maskBorderSource: 'mask-border-source',
      WebkitMask: '-webkit-mask',
      WebkitMaskImage: '-webkit-mask-image',
      shapeOutside: 'shape-outside',
      clipPath: 'clip-path',
      filter: 'filter',
      fill: 'fill',
      stroke: 'stroke',
      marker: 'marker',
      markerStart: 'marker-start',
      markerMid: 'marker-mid',
      markerEnd: 'marker-end',
      offsetPath: 'offset-path'
    };

    install(function () {
      var proto = o.CSSStyleDeclaration &&
        o.CSSStyleDeclaration.prototype;
      if (!proto) return;
      Object.keys(CSS_URL_PROPERTIES).forEach(function (prop) {
        var hyphen = CSS_URL_PROPERTIES[prop];
        try {
          Object.defineProperty(proto, prop, {
            configurable: true,
            enumerable: true,
            get: function () {
              var value = nativeCssGetPropertyValue
                ? nativeCssGetPropertyValue(this, hyphen)
                : this.getPropertyValue(hyphen);
              return unrewriteCssText(value);
            },
            set: function (value) {
              if (typeof value === 'symbol') {
                throw new o.TypeError(
                  'Failed to convert value to a string.');
              }
              var text = rewriteCssText(
                value == null ? '' : String(value),
                declarationBase(this));
              if (nativeCssSetProperty) {
                nativeCssSetProperty(this, hyphen, text);
              } else {
                this.setProperty(hyphen, text);
              }
            }
          });
        } catch (err) { /* this property stays as it was */ }
      });
    });

    /* An SVG or MathML element's style declaration, proxied the
     * way the vendor rewriter proxies an HTMLElement's: a string
     * assignment is rewritten (a custom property included, which
     * no prototype accessor can name), a string read is read back
     * in real form, and methods run on the declaration itself.
     * cssText is the vendor trap's and stands as assigned, so it
     * is rewritten once, there. */
    var styleProxies = new o.WeakMap();
    function styleProxy(decl) {
      if (!decl || typeof decl !== 'object') return decl;
      var existing = styleProxies.get(decl);
      if (existing) return existing;
      var proxy = new o.Proxy(decl, {
        get: function (target, prop) {
          var value = Reflect.get(target, prop, target);
          if (typeof value === 'function') {
            return function () {
              return Reflect.apply(value, target, arguments);
            };
          }
          if (typeof prop !== 'string' || typeof value !== 'string' ||
              prop in o.CSSStyleDeclaration.prototype) return value;
          return unrewriteCssText(value);
        },
        set: function (target, prop, value) {
          if (typeof prop === 'string' && prop !== 'cssText' &&
              typeof value === 'string' && value !== '') {
            value = rewriteCssText(value, declarationBase(target));
          }
          return Reflect.set(target, prop, value, target);
        }
      });
      styleProxies.set(decl, proxy);
      return proxy;
    }

    install(function () {
      ['SVGElement', 'MathMLElement'].forEach(function (name) {
        var ctor = o[name];
        var proto = ctor && ctor.prototype;
        if (!proto) return;
        var desc = Object.getOwnPropertyDescriptor(proto, 'style');
        if (!desc || typeof desc.get !== 'function' ||
            !desc.configurable) return;
        var nativeGet = desc.get;
        var nativeSet = desc.set;
        try {
          Object.defineProperty(proto, 'style', {
            configurable: true,
            enumerable: desc.enumerable,
            get: function () {
              return styleProxy(nativeGet.call(this));
            },
            set: function (value) {
              if (!nativeSet) return;
              nativeSet.call(this, typeof value === 'string'
                ? rewriteCssText(value) : value);
            }
          });
        } catch (err) { /* this element's style stays native */ }
      });
    });

    /* ---- Typed OM and registered properties ------------------------------- */
    /* CSSStyleValue.parse is the vendor rewriter's; parseAll, a
     * StylePropertyMap write and a CSSUnparsedValue are not. A
     * CSSUnparsedValue whose members are all strings is judged on
     * the joined text, so an address split across members is
     * rewritten too; one carrying a variable reference is judged
     * member by member, and the variable's own value is rewritten
     * where it is set. */
    install(function () {
      wrapCssMethod(o.StylePropertyMap && o.StylePropertyMap.prototype,
        'set', function (args) {
          for (var i = 1; i < args.length; i++) {
            if (typeof args[i] === 'string') {
              args[i] = rewriteCssText(args[i]);
            }
          }
        });
      wrapCssMethod(o.StylePropertyMap && o.StylePropertyMap.prototype,
        'append', function (args) {
          for (var i = 1; i < args.length; i++) {
            if (typeof args[i] === 'string') {
              args[i] = rewriteCssText(args[i]);
            }
          }
        });
      wrapCssMethod(o.CSSStyleValue, 'parseAll', function (args) {
        if (typeof args[1] === 'string') {
          args[1] = rewriteCssText(args[1]);
        }
      });
      wrapCssConstructor('CSSUnparsedValue', function (args) {
        var members = args[0];
        if (!members || typeof members === 'string') return;
        var list = Array.from(members);
        if (list.every(function (m) { return typeof m === 'string'; })) {
          var joined = list.join('');
          var rewritten = rewriteCssText(joined);
          if (rewritten !== joined) args[0] = [rewritten];
          return;
        }
        args[0] = list.map(function (m) {
          return typeof m === 'string' ? rewriteCssText(m) : m;
        });
      });
      /* An @property rule's initial-value is rewritten with the
       * rule text; the same registration through
       * CSS.registerProperty was not. The caller's descriptor is
       * copied, not mutated. */
      wrapCssMethod(o.CSS, 'registerProperty', function (args) {
        var descriptor = args[0];
        if (!descriptor || typeof descriptor !== 'object' ||
            typeof descriptor.initialValue !== 'string') return;
        var copy = {};
        Object.keys(descriptor).forEach(function (key) {
          copy[key] = descriptor[key];
        });
        copy.initialValue = rewriteCssText(descriptor.initialValue);
        args[0] = copy;
      });
    });

    /* ---- tab visibility -------------------------------------------------- */
    /*
     * A background tab's frame is hidden with visibility and
     * content-visibility (container.css), which stops its
     * rendering lifecycle as a background browser tab's does,
     * but the document itself still reads visible: document.hidden
     * is false, visibilityState is 'visible' and no
     * visibilitychange fires when the shell switches tabs. The
     * plugin watches the tab frame's is-active class and reports
     * it here (boot.registerTabVisibility, answering the state
     * the document starts in); the document then reads hidden
     * while its tab is in the background, visibilitychange fires
     * on each switch, and hasFocus answers false there, as in a
     * background browser tab. The shell window itself being
     * hidden stands as the browser reports it, through the
     * native getters and its own visibilitychange. A dialog in
     * a background tab is suppressed by the dialog section
     * below, which reads document.hidden.
     */
    install(function () {
      if (!registerTabVisibility) return;
      var proto = o.Document && o.Document.prototype;
      if (!proto) return;
      var hiddenDesc = Object.getOwnPropertyDescriptor(proto, 'hidden');
      var stateDesc = Object.getOwnPropertyDescriptor(
        proto, 'visibilityState');
      if (!hiddenDesc || typeof hiddenDesc.get !== 'function' ||
          !stateDesc || typeof stateDesc.get !== 'function') return;
      var nativeHidden = hiddenDesc.get;
      /* The window survives navigations and this section is
       * installed per document, so a listener left from a
       * document the tab has left must not announce on the
       * document that replaced it. */
      var installDoc = o.document;
      var tabVisible = true;
      var lastHidden = null;
      var dispatching = false;
      function isHidden() {
        if (!tabVisible) return true;
        try { return !!nativeHidden.call(o.document); }
        catch (err) { return false; }
      }
      function note(nativeEvent) {
        var hidden = isHidden();
        if (lastHidden === hidden) return;
        var first = lastHidden === null;
        lastHidden = hidden;
        if (first || nativeEvent || dispatching) return;
        dispatching = true;
        try {
          o.document.dispatchEvent(new o.Event('visibilitychange'));
        } catch (err) { /* ignore */ }
        dispatching = false;
      }
      try {
        tabVisible = registerTabVisibility(function (visible) {
          /* Only a change of the tab's own standing is this
           * section's to announce: the shell window going
           * hidden or visible is the browser's event, already
           * delivered, and a class change that leaves the tab
           * where it was announces nothing. */
          if (o.document !== installDoc) return;
          if ((visible !== false) === tabVisible) return;
          tabVisible = visible !== false;
          note(false);
        }) !== false;
      } catch (err) {
        return; /* the document reads as the browser reports it */
      }
      Object.defineProperty(proto, 'hidden', {
        get: facadeFunction(function () {
          if (this !== o.document) {
            return nativeHidden.call(this);
          }
          return isHidden();
        }, 'get'),
        enumerable: true,
        configurable: true
      });
      Object.defineProperty(proto, 'visibilityState', {
        get: facadeFunction(function () {
          if (this !== o.document) {
            return stateDesc.get.call(this);
          }
          return isHidden() ? 'hidden' : 'visible';
        }, 'get'),
        enumerable: true,
        configurable: true
      });
      if (typeof proto.hasFocus === 'function') {
        var nativeHasFocus = proto.hasFocus;
        installWrapper(proto, 'hasFocus', function () {
          if (this === o.document && !tabVisible) return false;
          return nativeHasFocus.apply(this, arguments);
        }, function () { return false; });
      }
      /* The shell window going hidden is the browser's own
       * visibilitychange, already delivered to the page; it is
       * noted here so the next tab switch is judged against the
       * state the page last saw, not dispatched a second time. */
      o.document.addEventListener('visibilitychange', function (ev) {
        if (ev.isTrusted) note(true);
      }, true);
      note(false);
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
        /* A sandboxed frame without allow-modals shows no dialog,
         * visible or not, and the shell is not told: the embedding
         * site chose the restriction. */
        if (!sandboxAllows('allow-modals')) return true;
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
      if (typeof o.print === 'function') {
        var nativePrint = o.print;
        installWrapper(o, 'print', function () {
          if (!sandboxAllows('allow-modals')) return undefined;
          return nativePrint.call(o);
        }, function () { return undefined; });
      }
      /* A printed page's link destinations are read from the
       * document as it stands, proxied hrefs and all, so a saved
       * PDF's links would name proxied addresses that work
       * nowhere outside this shell. For the print itself, link
       * hrefs are put back to the real addresses and restored
       * after; a href loads nothing, so the swap fetches nothing,
       * and subresource addresses are left proxied, as changing
       * those would make this browser fetch them directly. The
       * browser's own print header and footer still name the
       * proxied document address, which no page script can
       * change. */
      var printHeld = null;
      o.addEventListener('beforeprint', function () {
        if (printHeld) return;
        printHeld = [];
        try {
          var links = o.document.querySelectorAll('a[href], area[href]');
          for (var i = 0; i < links.length; i++) {
            var raw = nativeGetAttr
              ? nativeGetAttr(links[i], 'href') : null;
            if (typeof raw !== 'string' || raw.indexOf('/sj/') === -1) {
              continue;
            }
            var real = realUrlInText(raw, true);
            if (real === raw) continue;
            printHeld.push({ el: links[i], raw: raw });
            if (nativeSetAttr) nativeSetAttr(links[i], 'href', real);
          }
        } catch (err) { /* the printed links stand as they are */ }
      });
      o.addEventListener('afterprint', function () {
        if (!printHeld) return;
        var held = printHeld;
        printHeld = null;
        held.forEach(function (entry) {
          try {
            if (nativeSetAttr) {
              nativeSetAttr(entry.el, 'href', entry.raw);
            }
          } catch (err) { /* the element is gone */ }
        });
      });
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
     * reload, home, bookmarks), the Ctrl page zoom and Alt
     * interface zoom chords (Plus or =, Minus, 0; a held key
     * repeats, as in a browser), the find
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
        } else if (ev.altKey && !ev.ctrlKey && !ev.metaKey &&
            (ev.key === '+' || ev.key === '=' || ev.code === 'NumpadAdd' ||
             ev.key === '-' || ev.key === '_' ||
             ev.code === 'NumpadSubtract' ||
             ev.key === '0' || ev.code === 'Numpad0')) {
          /* Interface zoom, the Alt form of the page zoom chord,
           * as common/shortcut-keys.js reads it; a held key
           * repeats, and an accesskey claiming the key keeps it
           * for the page, as with the other Alt chords. */
          action = ev.key === '+' || ev.key === '=' ||
              ev.code === 'NumpadAdd' ? 'interfaceZoomIn'
            : ev.key === '0' || ev.code === 'Numpad0'
              ? 'interfaceZoomReset'
            : 'interfaceZoomOut';
          key = typeof ev.key === 'string' ? ev.key.toLowerCase() : null;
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
        } else if (ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey &&
            ev.code === 'KeyP') {
          if (ev.repeat) return;
          action = 'print';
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
          else if (ev.code === 'KeyZ') { action = 'toastAction'; key = 'z'; }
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
      /* Escape is the page's first: this listener runs in the
       * bubble phase, after the page's own handlers, and a page
       * that claimed the key (preventDefault, or stopping its
       * propagation before it reaches the window) keeps it.
       * Unclaimed, it closes the shell's layers - the drawer,
       * the find bar, a panel, or stops loading - as Escape
       * with focus in the interface does, so the find bar
       * closes from the page as it does in a browser. */
      o.addEventListener('keydown', function (ev) {
        if (!ev.isTrusted || ev.isComposing || ev.keyCode === 229 ||
            ev.repeat || ev.defaultPrevented) return;
        if (ev.key !== 'Escape' || ev.altKey || ev.ctrlKey ||
            ev.metaKey || ev.shiftKey) return;
        if (forward('escape', null)) ev.preventDefault();
      });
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

    /* ---- window.name ----------------------------------------------------- */
    /*
     * A frame's browsing-context name is not always the page's:
     * the tab frame's is the shell's own element name, and an
     * unnamed nested frame's is a random name the controller
     * mints onto the element and the browsing context so target
     * rewriting can name the frame. The native window.name would
     * leak either to the page, and at the top the shell's name
     * poller would read a mint that landed there as the page
     * renaming itself, claiming the random name for the tab.
     * window.name is therefore held here: at the top it is the
     * tab's claimed name - '' when it claims none - reported to
     * the shell on every set so the claim moves at once; in a
     * nested frame it starts as the name the page gave the frame
     * (boot.initialWindowName, '' for a minted name) and a set
     * stays in the frame. Either way the value is written
     * through to the native name so a form target naming it
     * still finds this frame, except that an empty nested name
     * writes the minted name back (boot.mintedFrameName), so
     * the frame stays findable by the internal name target
     * rewriting uses while the page reads ''. A temporary POST
     * name at the top is the one set that is not a rename: the
     * patch notes it with the shell first (noteTempWindowName),
     * and that note arms the shell to adopt the next set
     * without renaming.
     */
    install(function () {
      if (!shell) return;
      var top = isTabTop();
      if (top && typeof shell.windowName !== 'function') return;
      var desc = Object.getOwnPropertyDescriptor(o, 'name');
      if (!desc || typeof desc.get !== 'function' ||
          typeof desc.set !== 'function') return;
      var claimed = '';
      if (top) {
        try {
          var initial = callShell('windowName', [o]);
          if (typeof initial === 'string') claimed = initial.slice(0, 200);
        } catch (err) { /* no claimed name */ }
      } else if (typeof boot.initialWindowName === 'string') {
        claimed = boot.initialWindowName.slice(0, 200);
      }
      var minted = !top && typeof boot.mintedFrameName === 'string' &&
        boot.mintedFrameName ? boot.mintedFrameName : null;
      var current = claimed;
      function nativeName() {
        return current === '' && minted ? minted : current;
      }
      Object.defineProperty(o, 'name', {
        get: facadeFunction(function () { return current; }, 'get'),
        set: facadeFunction(function (value) {
          current = String(value).slice(0, 200);
          try { desc.set.call(o, nativeName()); } catch (err) { /* ignore */ }
          if (top && typeof shell.renameWindow === 'function') {
            try { callShell('renameWindow', [o, current]); }
            catch (err) { /* the poller still sees the change */ }
          }
          if (!top) {
            /* The rename moves the named property in the
             * embedder document, with no mutation there for
             * its observer to see: report it so the embedder's
             * patch syncs its named accessors before this
             * script continues. */
            try {
              var parent = getParent(o);
              if (parent && parent !== o) {
                parent.dispatchEvent(
                  new o.CustomEvent('yoroxy-frame-name'));
              }
            } catch (err) { /* the embedder syncs on its observer */ }
          }
        }, 'set'),
        enumerable: true,
        configurable: true
      });
      /* The native name follows the page-visible one from the
       * start, replacing the frame's internal name at the top
       * and standing as the minted name in an unnamed nested
       * frame. */
      try { desc.set.call(o, nativeName()); } catch (err) { /* ignore */ }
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
     * relationship an OAuth-style popup needs to report back: an
     * exact targetOrigin naming the opener delivers, and a
     * message from the opener names this facade as its source.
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
      var selfGetter = facadeFunction(function () { return facade; }, 'get');
      Object.defineProperties(facade, {
        postMessage: {
          value: facadeFunction(function (message, targetOrigin, transfer) {
            postToHandle(handle, facade, message, targetOrigin,
              transfer);
          }, 'postMessage')
        },
        closed: {
          get: facadeFunction(function () {
            try {
              return !!callHost(function () { return handle.closed; }, null, []);
            } catch (err) {
              return true;
            }
          }, 'get'),
          enumerable: true
        },
        opener: { get: facadeFunction(function () { return null; }, 'get') },
        $scramjet__opener: {
          get: facadeFunction(function () { return null; }, 'get')
        },
        self: { get: selfGetter },
        window: { get: selfGetter },
        /* The vendor judge answers a facade as it stands, and
         * reads the recipient's real origin off it for the
         * postMessage targetOrigin judgement, as on a
         * window.open handle facade. */
        __yoroxyFacade: { value: true },
        __yoroxyRealOrigin: {
          get: facadeFunction(function () {
            return handleRealOrigin(handle, null);
          }, 'get')
        }
      });
      registerHandleFacade(handleWindowOf(handle), facade);
      try { Object.preventExtensions(facade); } catch (err) { /* ignore */ }
      /* The native opener is replaceable: a page assigning
       * window.opener (an OAuth page clearing it, say) reads its own
       * value back. The Scramjet property name answers the same. */
      var replaced = false;
      var replacement = null;
      var openerGetter = facadeFunction(function () {
        return replaced ? replacement : facade;
      }, 'get');
      var openerSetter = facadeFunction(function (value) {
        replaced = true;
        replacement = value;
      }, 'set');
      ['opener', '$scramjet__opener'].forEach(function (key) {
        try {
          Object.defineProperty(o, key, {
            get: openerGetter,
            set: openerSetter,
            enumerable: true,
            configurable: true
          });
        } catch (err) { /* this name stays as it was */ }
      });
    });

    /* ---- detached link click() ------------------------------------------ */
    /* A click() on a link that is not connected to the document
     * dispatches on the element alone: the window listeners above
     * never see it, and the native activation would open a real
     * browser page for a _blank target (or navigate this frame to
     * the address as it stands). The element's click is hooked so a
     * detached link goes through the same plan a connected click
     * does. The click event is dispatched first, so the page's own
     * handlers on the element run and can cancel or retarget it, and
     * the plan is read from the element as they left it. The
     * dispatch itself is kept from running the link's activation
     * (below), so one click is one download or navigation. A
     * javascript: link naming this frame keeps its native click,
     * script and all; a connected link is untouched. */
    (function detachedLinkClick() {
      var nativeClick = o.HTMLElement && o.HTMLElement.prototype.click;
      var nativeSvgClick = o.SVGElement && o.SVGElement.prototype.click;
      if (typeof nativeClick !== 'function') return;
      function nativeClickFor(el) {
        return o.SVGElement && el instanceof o.SVGElement &&
          typeof nativeSvgClick === 'function' ? nativeSvgClick : nativeClick;
      }
      function click() {
        var el = this;
        if (!el || el.isConnected || linkHref(el) === null) {
          return nativeClickFor(el).apply(el, arguments);
        }
        if (schemeOf(linkHref(el) || '') === 'javascript:' &&
            parseTarget(elementTarget(el, 'target')).kind === 'self') {
          return nativeClickFor(el).apply(el, arguments);
        }
        var event;
        /* A dispatched click on a link runs its activation in
         * the browser even detached and untrusted: left standing,
         * a download link both starts the browser's own download
         * of the proxied address (cancelled on its 404) and is
         * planned below. The href and target are neutralized for
         * the dispatch, as a connected click's are, and restored
         * before the plan is read from the element as the page's
         * handlers left it; a handler that set its own href in
         * the meantime keeps it (neutralize's own rule). */
        var restoreTarget = neutralize(el, 'target');
        var restoreHref = neutralize(el, 'href', NEUTRAL_HREF);
        try {
          event = new o.MouseEvent('click', {
            bubbles: true, cancelable: true, view: o
          });
          el.dispatchEvent(event);
        } catch (err) {
          restoreHref();
          restoreTarget();
          return undefined;
        }
        restoreHref();
        restoreTarget();
        if (event.defaultPrevented) return undefined;
        try { takePing(el); } catch (err) { /* ignore */ }
        var ev = {
          type: 'click', button: 0, ctrlKey: false, metaKey: false,
          shiftKey: false, altKey: false, isTrusted: false,
          defaultPrevented: false,
          preventDefault: function () { this.defaultPrevented = true; }
        };
        var fresh = null;
        try { fresh = planLink(ev, false, [el]); } catch (err) { /* ignore */ }
        if (!fresh) {
          /* A plain self link: navigate this frame to the proxied
           * form ourselves, since the native activation would use
           * the address as it stands on the element. */
          var url = toAbsolute(linkHref(el) || '');
          if (url) {
            sendPings(el);
            navigateWindow(o, url);
          }
          return undefined;
        }
        executeLinkPlan(fresh, ev);
        return undefined;
      }
      [o.HTMLAnchorElement, o.HTMLAreaElement, o.SVGAElement]
        .forEach(function (ctor) {
          if (!ctor || !ctor.prototype) return;
          try {
            Object.defineProperty(ctor.prototype, 'click', {
              value: click, writable: true, configurable: true
            });
          } catch (err) { /* this element keeps its native click */ }
        });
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

  /* The patch source is rewritten like a page script before it is
   * evaluated in a document: the client's indirectEval does that
   * rewrite on every install, and rewriting this source costs
   * tens of milliseconds, which a page touching many child frames
   * pays once per frame on first access. The rewrite is a
   * function of the client's prefix and its sandbox-opaque /
   * third-party marks (the controller's config is fixed for
   * this document's life); the document's base address is not
   * an input, as the source names no address for the rewrite
   * to resolve against it, so the last
   * rewritten form is kept and reused for a document whose
   * rewrite inputs match, evaluated through the client's native
   * eval instead. One entry only: the source is hundreds of
   * kilobytes, and a document whose inputs differ simply
   * rewrites again. The sourcemap the rewrite registers is
   * captured with the source and registered in each document's
   * client box that does not hold it yet, so function toString
   * in the page unrewrites patch functions as it does after a
   * fresh rewrite. Any failure before the evaluation falls back
   * to the client's indirectEval, the route this replaces. */
  var rewrittenPatch = null;
  function prepareRewrittenPatch(client) {
    var rewriteJs = global.$scramjet && global.$scramjet.rewriteJs;
    if (typeof rewriteJs !== 'function' || !client ||
        !client.context || !client.meta || !client.natives ||
        typeof client.natives.call !== 'function') return null;
    var prefix = client.context.prefix &&
      client.context.prefix.pathname;
    if (!prefix) return null;
    var key = prefix + '\n' +
      (client.__yoroxySandboxOpaque ? '1' : '0') + '\n' +
      (client.__yoroxyCrossSiteEmbedded ? '1' : '0');
    if (rewrittenPatch && rewrittenPatch.key === key) {
      return rewrittenPatch;
    }
    var map = null;
    var tag = null;
    var hadPush = Object.prototype.hasOwnProperty.call(
      global, '$scramjet$pushsourcemap');
    var savedPush = global.$scramjet$pushsourcemap;
    global.$scramjet$pushsourcemap = function (m, t) {
      map = m;
      tag = t;
    };
    var source;
    try {
      source = rewriteJs(PATCH_SOURCE, '(indirect eval proxy)',
        client.context, client.meta);
    } finally {
      if (hadPush) global.$scramjet$pushsourcemap = savedPush;
      else delete global.$scramjet$pushsourcemap;
    }
    if (typeof source !== 'string' || !source) return null;
    rewrittenPatch = { key: key, source: source, map: map, tag: tag };
    return rewrittenPatch;
  }
  function evalPatch(context, win) {
    var prepared = null;
    try {
      prepared = prepareRewrittenPatch(context.client);
    } catch (err) { /* the indirectEval below stands */ }
    if (!prepared) {
      context.client.indirectEval(PATCH_SOURCE);
      return;
    }
    var client = context.client;
    if (prepared.map && prepared.tag && client.box &&
        client.box.sourcemaps &&
        !client.box.sourcemaps[prepared.tag]) {
      try {
        win.$scramjet$pushsourcemap(prepared.map, prepared.tag);
      } catch (err) { /* toString answers the rewritten form */ }
    }
    client.natives.call('eval', null, prepared.source);
  }

  function createScramjetPatchPlugin(getShell) {
    var ManagedPlugin = global.$scramjetController.ManagedPlugin;
    /* The shell's own frame walks read the real windows: the
     * vendor traps answer a page the judged window (facade or
     * null), so the plugin reads through the native getters of
     * this realm, which answer for any frame in the tab. */
    function nativeGetter(obj, prop) {
      var desc = obj && Object.getOwnPropertyDescriptor(obj, prop);
      return desc && desc.get ? desc.get : null;
    }
    var nativeFrameElementGetter = nativeGetter(global, 'frameElement');
    var nativeParentGetter = nativeGetter(global, 'parent');
    var nativeContentWindowGetter = nativeGetter(
      global.HTMLIFrameElement && global.HTMLIFrameElement.prototype,
      'contentWindow');
    var nativeFramesGetter = nativeGetter(global, 'frames');
    function frameElementOf(win) {
      try { return nativeFrameElementGetter ? nativeFrameElementGetter.call(win) : win.frameElement; }
      catch (err) { return null; }
    }
    function parentOf(win) {
      try { return nativeParentGetter ? nativeParentGetter.call(win) : win.parent; }
      catch (err) { return win; }
    }
    function contentWindowOf(el) {
      try { return nativeContentWindowGetter ? nativeContentWindowGetter.call(el) : el.contentWindow; }
      catch (err) { return null; }
    }
    var plugin = new ManagedPlugin('yoroxy-patch', []);
    var installed = new WeakSet();
    /* Real origins the user has interacted with inside a proxied
     * document of this shell (a trusted pointerdown / keydown the
     * plugin sees in that document), for the patch's autoplay gate:
     * the browser's own autoplay allowance is held by the proxy
     * origin as a whole, so operating the shell would otherwise let
     * a first-visit site autoplay with sound. Held in memory for
     * the shell's life, like the site mute; it names origins the
     * user visited, so it is never stored. */
    var interactedOrigins = new Set();
    /* The internal name the controller minted onto an unnamed
     * nested frame's element, by element: the mint is reported
     * on the init context of the document that caused it
     * (mintedFrameName, vendor/scramjet/UPSTREAM.md), and the
     * record is what tells a later document of the same frame
     * that its native window.name is still that internal name
     * rather than a name the page gave or set. Held weakly, so
     * a discarded frame element takes its record with it. */
    var mintedFrameNames = new WeakMap();
    /* The storage namespace of a frame sandboxed without
     * allow-same-origin, by frame element: such a document is an
     * opaque origin in a browser, so its storage and cookies are
     * neither its address site's nor its embedder's. The vendor
     * storage patches read the namespace off the client
     * (__yoroxySandboxOpaque, vendor/scramjet/UPSTREAM.md); it is
     * minted once per frame element and held weakly, so the
     * frame's documents share one namespace for the frame's life
     * and two sandboxed frames never share one. */
    var sandboxOpaqueNamespaces = new WeakMap();
    /* The client of each proxied window, for the patch's
     * isSandboxOpaque judgement on a facade's target window. */
    var clientsByWindow = new WeakMap();
    /* The worker-constructor wrap slot of each proxied window,
     * shared by every patch install in that window (a frame
     * touched in its initial blank document installs there and
     * again in the committed document, and the first install's
     * wrap stands under the second's): the outer wrap marks
     * the address it judged in the slot, and the inner wrap
     * passes that one address through. Held weakly by window
     * and handed over in boot, so the page cannot reach it. */
    var workerWrapStates = new WeakMap();
    /* Tab visibility for the patch: the tab frame's is-active
     * class is the shell's mark of the front tab (tab-manager.js
     * moves it on a switch), so the plugin watches it and tells
     * each document of the tab whether its tab is in front.
     * Listeners are held by frame element, keyed weakly by
     * document: the listener closure names its document, so a
     * strong set of them would keep every document the pooled
     * element ever carried alive until the next switch, while
     * the WeakMap value stands exactly as long as its document
     * does. The WeakRefs are only the observer's way to walk
     * the documents still standing. */
    var visibilityByFrame = new WeakMap();
    function registerTabVisibility(frameElement, doc, listener) {
      if (!frameElement || !frameElement.classList) return true;
      var entry = visibilityByFrame.get(frameElement);
      if (!entry) {
        entry = { listeners: new WeakMap(), docs: new Set(), observer: null };
        visibilityByFrame.set(frameElement, entry);
        entry.observer = new MutationObserver(function () {
          var visible = frameElement.classList.contains('is-active');
          entry.docs.forEach(function (ref) {
            var held = ref.deref();
            if (!held || !held.defaultView ||
                held.defaultView.document !== held) {
              entry.docs.delete(ref);
              return;
            }
            (entry.listeners.get(held) || []).forEach(function (fn) {
              try { fn(visible); } catch (err) { /* ignore */ }
            });
          });
        });
        entry.observer.observe(frameElement, {
          attributes: true, attributeFilter: ['class']
        });
      }
      var held = entry.listeners.get(doc);
      if (!held) {
        held = [];
        entry.listeners.set(doc, held);
        entry.docs.add(new WeakRef(doc));
      }
      held.push(listener);
      return frameElement.classList.contains('is-active');
    }
    /* The features a nested frame's embedding can delegate: the
     * prompted features with a Permissions-Policy name, and the
     * unprompted ones the tab delegation names. A cross-origin
     * embed the page did not delegate one of these to does not hold
     * it in an ordinary browser (the default allowlist is 'self',
     * the embedding origin); here every proxied document is the
     * proxy origin, so without this the embed would hold them all. */
    var DELEGATION_FEATURES = Y.config.PERMISSION_FEATURES.filter(
      function (feature) {
        return ['notifications', 'credential-management',
          'device-motion', 'device-orientation',
          'persistent-storage', 'device-enumeration']
          .indexOf(feature) === -1;
      }).concat(['autoplay', 'clipboard-write', 'fullscreen',
        'media-playback-while-not-visible', 'picture-in-picture',
        'web-share']);
    /* The recorded name of a navigation download, read from its
     * disposition the way the page patch reads a download click's
     * (repairRawFilename / starFilename there, in the page realm):
     * a filename* is decoded as the charset it names, and a plain
     * filename carrying raw Shift_JIS or UTF-8 bytes is read back
     * from the byte values it arrived as. The vendor
     * response-header layer rewrites the same forms for the name
     * the browser saves under; the three stay in step, so the
     * recorded name is the saved name. */
    function dispositionFilename(disposition) {
      var star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i
        .exec(disposition);
      if (star) {
        var encoded = star[2].trim().replace(/^"|"$/g, '');
        var bytes = [];
        var ok = true;
        for (var i = 0; i < encoded.length; i++) {
          if (encoded[i] === '%' && /^[0-9a-f]{2}$/i
              .test(encoded.slice(i + 1, i + 3))) {
            bytes.push(parseInt(encoded.slice(i + 1, i + 3), 16));
            i += 2;
          } else if (encoded.charCodeAt(i) <= 0xff) {
            bytes.push(encoded.charCodeAt(i));
          } else { ok = false; break; }
        }
        if (ok) {
          try {
            var named = new TextDecoder(
              star[1].trim() || 'utf-8', { fatal: true })
              .decode(new Uint8Array(bytes));
            if (named) return named;
          } catch (err) { /* the plain name below */ }
        }
      }
      var plain = /filename\s*=\s*(?:"([^"]*)"|([^;]*))/i
        .exec(disposition);
      if (!plain) return '';
      var value = (plain[1] != null ? plain[1] : plain[2]).trim();
      var raw = true;
      var j;
      for (j = 0; j < value.length; j++) {
        var code = value.charCodeAt(j);
        if (code < 0x20 || code > 0x7e) { raw = false; break; }
      }
      if (raw) return value;
      var rawBytes = [];
      for (j = 0; j < value.length; j++) {
        if (value.charCodeAt(j) > 0xff) return value;
        rawBytes.push(value.charCodeAt(j));
      }
      var readAs = function (label) {
        try {
          return new TextDecoder(label, { fatal: true })
            .decode(new Uint8Array(rawBytes));
        } catch (err) { return null; }
      };
      var utf8 = readAs('utf-8');
      if (utf8 !== null) {
        var peeled = [];
        var control = false;
        for (j = 0; j < utf8.length; j++) {
          var c = utf8.charCodeAt(j);
          if (c > 0xff) { peeled = null; break; }
          if (c >= 0x80 && c <= 0x9f) control = true;
          peeled.push(c);
        }
        if (!control || !peeled) return utf8;
        rawBytes = peeled;
        utf8 = readAs('utf-8');
        if (utf8 !== null) return utf8;
      }
      var sjis = readAs('shift_jis');
      return sjis !== null ? sjis : value;
    }
    plugin.install = function (frame) {
      /* A navigation whose response the browser downloads lands
       * no document, leaving a fresh tab blank and loading for
       * good. The fetch hook sees the response before the browser
       * does; the shell records and announces the download and
       * settles the tab (bridge-proxy.js noteNavigationDownload).
       * What the browser downloads, judged narrowly so a page it
       * would show is never taken for a download: an attachment
       * disposition, or a type it has no viewer for -
       * application/octet-stream, and an application type outside
       * the ones it renders (PDF, JSON, XML and its kin, script).
       * An inline disposition with a file name on such a type
       * downloads under that name. A subframe's own load carries
       * isIframe: its download is recorded and announced, and
       * settles no tab. embed/object loads are not navigations
       * and are not noted here (the page patch loads those
       * itself). The vendor response-header patch in scramjet.js
       * judges the same way to name the saved file
       * (vendor/scramjet/UPSTREAM.md); the two stay in step. */
      try {
        plugin.tap(frame.hooks.fetch.response, function (context, props) {
          try {
            var parsed = context && context.parsed;
            var response = props && props.response;
            if (!parsed || !response) return;
            if (parsed.destination !== 'document' &&
                parsed.destination !== 'iframe' &&
                parsed.destination !== 'frame') return;
            if (!(response.status >= 200 && response.status < 300)) return;
            var disposition = (response.headers &&
              response.headers.get('content-disposition')) || '';
            var essence = ((response.headers &&
              response.headers.get('content-type')) || '')
              .split(';')[0].trim().toLowerCase();
            var renderable = essence === 'application/pdf' ||
              essence === 'application/json' ||
              essence === 'application/xml' ||
              essence === 'application/xhtml+xml' ||
              essence === 'application/javascript' ||
              essence === 'application/ecmascript' ||
              essence === 'application/ld+json' ||
              essence === 'application/manifest+json' ||
              /\+xml$/.test(essence) || /\+json$/.test(essence);
            var downloads = /^\s*attachment\b/i.test(disposition) ||
              essence === 'application/octet-stream' ||
              (essence.indexOf('application/') === 0 && !renderable);
            if (!downloads) return;
            var filename = dispositionFilename(disposition);
            var shell = getShell();
            if (shell && typeof shell.noteNavigationDownload === 'function' &&
                frame.element) {
              shell.noteNavigationDownload({
                opener: contentWindowOf(frame.element),
                url: parsed.url && parsed.url.href,
                filename: filename,
                subframe: parsed.isIframe === true
              });
            }
          } catch (err) { /* the response stands as it was */ }
        });
      } catch (err) { /* no fetch hook: the tab stands as it was */ }
      plugin.tap(frame.hooks.init.post, function (context) {
        var win = context.window;
        try {
          // The window proxy survives navigations; install once per
          // document. The patch claims the document as it starts
          // (markInstalled), so a part-installed document is never
          // patched twice; an attempt that failed before the patch
          // ran can still be retried.
          var doc = win.document;
          if (!doc || installed.has(doc)) return;
          var client = context.client;
          if (client) clientsByWindow.set(win, client);
          var tabTopWin = frame.element ? contentWindowOf(frame.element) || win : win;
          /* The sandbox restrictions on this document, one token
           * list per sandboxed ancestor frame up to the tab's top
           * document. The vendor table takes the sandbox attribute
           * off the frame element (the original kept as its encoded
           * stash, which the parent document's getAttribute reads
           * back), so the tokens are collected here, in the shell
           * realm, and enforced by the patch in the page. A frame
           * element that cannot be reached (an opaque srcdoc frame)
           * ends the walk: its sandbox stands natively there. */
          var sandboxRestrictions = [];
          /* The features an ancestor frame's allow list denies
           * outright, on the same walk: an entry naming a feature
           * with the sole allowlist 'none'. Any other entry (a
           * bare feature name, 'self', an origin) delegates it,
           * and the document's own permissions policy, where the
           * browser exposes one, is the patch's other witness.
           * A cross-origin embed - the frame's real origin is not
           * its parent document's - is also denied every
           * delegation feature its allow list does not delegate
           * to it (a bare name, '*', 'src', or its own origin
           * named; 'self' names the parent, not it), as an
           * ordinary browser denies them: the vendor table takes
           * the sandbox attribute off, and every proxied document
           * shares the proxy origin, so the native delegation
           * would otherwise grant a nested embed what its page
           * never delegated. allowfullscreen delegates fullscreen
           * the same way. The tab frame element's own allow list
           * stands over the tab's top document the same way, and
           * through it over every frame in the tab: its 'none'
           * entries are collected below as well, where the walk
           * up to the top document does not reach. Only those
           * entries are taken from it - the shell delegates the
           * rest to the proxied document itself, and no sandbox
           * restriction is read off the tab frame. */
          var delegationDeniedFeatures = [];
          var denyFeature = function (feature) {
            if (delegationDeniedFeatures.indexOf(feature) === -1) {
              delegationDeniedFeatures.push(feature);
            }
          };
          /* One allow list, judged as above: a 'none' entry
           * denies its feature outright, any other entry is
           * returned as the delegation it names. */
          var parseAllow = function (allowValue) {
            var delegated = Object.create(null);
            if (allowValue !== null && allowValue !== undefined) {
              String(allowValue).toLowerCase().split(';')
                .forEach(function (entry) {
                  var tokens = entry.trim().split(/\s+/)
                    .filter(Boolean);
                  if (!tokens.length) return;
                  if (tokens.length === 2 && tokens[1] === "'none'") {
                    denyFeature(tokens[0]);
                    return;
                  }
                  delegated[tokens[0]] = tokens.slice(1);
                });
            }
            return delegated;
          };
          /* The real origin of a proxied window, decoded from its
           * location under this frame's prefix, or null for a
           * document that is not a proxied page (about:blank, a
           * srcdoc frame), which stands on its parent's origin. */
          var realUrlOf = function (w) {
            try {
              var href = w.location.href;
              var parsed = new URL(href);
              if (!frame.prefix ||
                  parsed.pathname.indexOf(frame.prefix) !== 0) {
                return null;
              }
              return Y.urlCodec.decode(
                parsed.pathname.slice(frame.prefix.length));
            } catch (err) {
              return null;
            }
          };
          var realOriginOf = function (w) {
            var url = realUrlOf(w);
            try { return url ? new URL(url).origin : null; }
            catch (err) { return null; }
          };
          var autoplayDelegated = false;
          try {
            var cursor = win;
            for (var depth = 0; cursor && cursor !== tabTopWin && depth < 32;
                 depth++) {
              var frameEl = frameElementOf(cursor);
              if (!frameEl) break;
              var sandboxValue = frameEl.getAttribute('sandbox');
              if (sandboxValue !== null) {
                sandboxRestrictions.push(String(sandboxValue).toLowerCase()
                  .split(/\s+/).filter(Boolean));
              }
              var delegated = parseAllow(frameEl.getAttribute('allow'));
              if (frameEl.hasAttribute &&
                  frameEl.hasAttribute('allowfullscreen')) {
                delegated.fullscreen = delegated.fullscreen || [];
              }
              var childOrigin = realOriginOf(cursor);
              var cursorParent = parentOf(cursor);
              var parentOrigin = cursorParent && cursorParent !== cursor
                ? realOriginOf(cursorParent) : null;
              if (childOrigin && parentOrigin &&
                  childOrigin !== parentOrigin) {
                DELEGATION_FEATURES.forEach(function (feature) {
                  var tokens = delegated[feature];
                  var held = !!tokens && (tokens.length === 0 ||
                    tokens.indexOf('*') !== -1 ||
                    tokens.indexOf('src') !== -1 ||
                    tokens.indexOf(childOrigin) !== -1);
                  if (!held) denyFeature(feature);
                  else if (feature === 'autoplay') {
                    autoplayDelegated = true;
                  }
                });
              }
              if (!cursorParent || cursorParent === cursor) break;
              cursor = cursorParent;
            }
          } catch (err) { /* the restrictions collected so far stand */ }
          try {
            if (frame.element) {
              parseAllow(frame.element.getAttribute('allow'));
            }
          } catch (err) { /* the tab frame's list stands unread */ }
          /* The restrictions this tab itself was opened under,
           * inherited from the sandboxed document that opened it
           * without allow-popups-to-escape-sandbox (bridge-proxy.js
           * records them on the tab): they stand over the tab's
           * top document and accumulate into every frame in it,
           * as the sandboxing flags of an auxiliary context do.
           * Copies, so the tab's lists are not reachable or
           * mutable through this document's boot. */
          try {
            var inherited = frame.element &&
              frame.element.__yoroxyTab &&
              frame.element.__yoroxyTab.sandboxRestrictions;
            if (Array.isArray(inherited)) {
              inherited.forEach(function (list) {
                if (Array.isArray(list)) {
                  sandboxRestrictions.push(list.slice());
                }
              });
            }
          } catch (err) { /* no inherited restrictions stand */ }
          /* A sandbox list without allow-same-origin at any level
           * makes this document opaque for storage and cookies:
           * mark the client before the patch (and any page script)
           * runs in it, so the vendor namespace decision - made
           * when storage is used, from the document as it then
           * stands - names this frame's own namespace, never the
           * embedder's or the address site's. A document no list
           * makes opaque clears a mark an earlier document of the
           * frame left, as removing the sandbox attribute and
           * navigating does. */
          try {
            client.__yoroxySandboxRestricted =
              sandboxRestrictions.length > 0;
            var sandboxOpaque = sandboxRestrictions.some(function (list) {
              return list.indexOf('allow-same-origin') === -1;
            });
            if (!sandboxOpaque) {
              client.__yoroxySandboxOpaque = null;
            } else {
              var opaqueFrameEl = frameElementOf(win);
              /* A tab's top document keys its namespace to the
               * tab, not the element: tab elements are pooled
               * and reused for later tabs, which must not read
               * an earlier restricted tab's entries. */
              var opaqueKey = opaqueFrameEl &&
                opaqueFrameEl.__yoroxyTab
                ? opaqueFrameEl.__yoroxyTab : opaqueFrameEl;
              var opaqueNamespace = opaqueKey
                ? sandboxOpaqueNamespaces.get(opaqueKey) : null;
              if (!opaqueNamespace) {
                var opaqueBytes = new Uint8Array(16);
                try {
                  global.crypto.getRandomValues(opaqueBytes);
                } catch (err) {
                  for (var b = 0; b < opaqueBytes.length; b++) {
                    opaqueBytes[b] = Math.floor(Math.random() * 256);
                  }
                }
                opaqueNamespace = 'null@sandbox@' +
                  Array.prototype.map.call(opaqueBytes, function (byte) {
                    return ('0' + byte.toString(16)).slice(-2);
                  }).join('');
                if (opaqueKey) {
                  sandboxOpaqueNamespaces.set(opaqueKey,
                    opaqueNamespace);
                }
              }
              client.__yoroxySandboxOpaque = opaqueNamespace;
            }
          } catch (err) { /* the namespace stands as it was */ }
          /* Whether audible autoplay stands for this document
           * before any interaction in it: the user has interacted
           * with a document of this real origin in this shell, or
           * every cross-origin embedding of it delegated autoplay
           * (autoplayDelegated, with no level denying it). The
           * patch adds interaction in the document itself. */
          /* A document that is not itself a proxied page (about:blank,
           * srcdoc) stands on the nearest proxied ancestor's origin,
           * as it does natively. */
          var effectiveOriginOf = function (w) {
            var node = w;
            for (var i = 0; node && i < 32; i++) {
              var origin = realOriginOf(node);
              if (origin) return origin;
              var nodeParent = parentOf(node);
              if (!nodeParent || nodeParent === node) break;
              node = nodeParent;
            }
            return null;
          };
          var documentOrigin = effectiveOriginOf(win);
          /* The ancestor origins location.ancestorOrigins
           * answers: each ancestor document up to the tab's top
           * document, nearest first, an about: ancestor standing
           * on its embedder's origin and a sandboxed-opaque
           * ancestor (its own frame element's list, or one above
           * it, without allow-same-origin) as 'null'. The shell
           * above the tab is not an ancestor a site sees. */
          var ancestorOrigins = [];
          try {
            var chain = [];
            var anc = context.isTopLevel ? null : parentOf(win);
            for (var ai = 0; anc && anc !== win && ai < 32; ai++) {
              chain.push(anc);
              if (anc === tabTopWin) break;
              var ancParent = parentOf(anc);
              if (!ancParent || ancParent === anc) break;
              anc = ancParent;
            }
            var opaqueAbove = false;
            var opaqueByIndex = chain.map(function () { return false; });
            for (var ci = chain.length - 1; ci >= 0; ci--) {
              var ancEl = frameElementOf(chain[ci]);
              var ancSandbox = ancEl && ancEl !== frame.element
                ? ancEl.getAttribute('sandbox') : null;
              if (ancSandbox !== null &&
                  String(ancSandbox).toLowerCase().split(/\s+/)
                    .indexOf('allow-same-origin') === -1) {
                opaqueAbove = true;
              }
              opaqueByIndex[ci] = opaqueAbove;
            }
            ancestorOrigins = chain.map(function (node, index) {
              return opaqueByIndex[index]
                ? 'null' : effectiveOriginOf(node) || 'null';
            });
          } catch (err) { ancestorOrigins = []; }
          /* An about: document (about:blank, about:srcdoc) stands
           * on its embedder: the patch judges its navigation by
           * its sandbox restrictions alone, and resolves its
           * relative references against the nearest proxied
           * ancestor's real address, as a browser resolves a
           * srcdoc document's against its embedder. The address
           * is read as this document starts, so a later embedder
           * navigation does not move the base under it. */
          var aboutDocument = false;
          var documentBaseUrl = null;
          try {
            aboutDocument = /^about:/i.test(win.location.href);
          } catch (err) { /* not an about: document */ }
          if (aboutDocument) {
            var baseNode = parentOf(win);
            for (var bi = 0; baseNode && bi < 32; bi++) {
              documentBaseUrl = realUrlOf(baseNode);
              if (documentBaseUrl) break;
              var baseParent = parentOf(baseNode);
              if (!baseParent || baseParent === baseNode) break;
              baseNode = baseParent;
            }
          }
          /* The cookie context of this document, judged once as it
           * starts and marked on the client for the vendor
           * document.cookie and WebSocket judges: a nested
           * document embedded cross-site, or nested under a
           * cross-site frame (the $tp=1 its address was written
           * with), stands in a third-party context, where a
           * browser reads and carries SameSite=None with Secure
           * only. The boot copy lets the patch mark the
           * navigations and addresses it writes itself. */
          var cookieTopOrigin = effectiveOriginOf(tabTopWin);
          var cookieThirdParty = false;
          if (!context.isTopLevel) {
            var inheritedThird = false;
            try {
              inheritedThird = new URL(win.location.href)
                .searchParams.get('$tp') === '1';
            } catch (err) { /* no address to read the mark from */ }
            /* The site judge is the vendor cookie judge's own
             * (registrable domain, Public Suffix List included),
             * reached through the controller so the list stands
             * in scramjet.js alone. With no judge to ask, a
             * nested document stands third-party. */
            var siteOfOrigin = frame.controller &&
              frame.controller.yoroxySiteOfOrigin;
            cookieThirdParty = inheritedThird || !siteOfOrigin ||
              siteOfOrigin(cookieTopOrigin) !==
                siteOfOrigin(documentOrigin);
          }
          try {
            if (client) {
              client.__yoroxyCrossSiteEmbedded = cookieThirdParty;
              client.__yoroxySubframe = !context.isTopLevel;
            }
          } catch (err) { /* the marks stand as they were */ }
          var autoplayAllowed =
            (!!documentOrigin && interactedOrigins.has(documentOrigin)) ||
            (autoplayDelegated &&
              delegationDeniedFeatures.indexOf('autoplay') === -1);
          /* Record interaction with this document's real origin for
           * later documents of the same site. The listener is the
           * plugin's own, in the shell realm; a page cannot read it
           * back off the document. */
          try {
            var recordInteraction = function (ev) {
              if (!ev.isTrusted) return;
              var origin = effectiveOriginOf(win);
              if (origin) interactedOrigins.add(origin);
            };
            win.addEventListener('pointerdown', recordInteraction, true);
            win.addEventListener('keydown', recordInteraction, true);
          } catch (err) { /* autoplay stays gated to this document */ }
          /* The frame's page-visible window.name as this document
           * starts, and its minted internal name when it has one:
           * a mint reported on this init is recorded against the
           * frame element, and a native name still equal to the
           * recorded mint reads as '' to the page, while any
           * other native name is the page's own (given on the
           * element, or set by an earlier document of the frame,
           * as window.name persists across navigations). */
          var frameElement = frameElementOf(win);
          if (context.mintedFrameName && frameElement) {
            try {
              mintedFrameNames.set(frameElement, frameElement.name);
            } catch (err) { /* the name stands unrecorded */ }
          }
          var mintedFrameName = frameElement
            ? mintedFrameNames.get(frameElement) || null : null;
          if (mintedFrameName && frameElement.name !== mintedFrameName) {
            mintedFrameName = null;
          }
          var nativeWindowName = '';
          try { nativeWindowName = String(win.name || ''); }
          catch (err) { /* unreadable: no name */ }
          win.__yoroxyPatchBoot = {
            shell: getShell(),
            workerTransportToken: frame.controller
              ? frame.controller.yoroxyWorkerTransportToken || null
              : null,
            workerWrapState: (function () {
              var state = workerWrapStates.get(win);
              if (!state) {
                state = {
                  Worker: { passThrough: null },
                  SharedWorker: { passThrough: null }
                };
                workerWrapStates.set(win, state);
              }
              return state;
            })(),
            registerTabVisibility: function (listener) {
              return registerTabVisibility(frame.element, doc, listener);
            },
            initialWindowName: mintedFrameName &&
              nativeWindowName === mintedFrameName
              ? '' : nativeWindowName,
            mintedFrameName: mintedFrameName,
            framePrefix: frame.prefix,
            /* This plugin runs in the controller-host document,
             * which stands on the app origin itself. */
            appOrigin: global.location.origin,
            /* A copy: the patch holds it in a closure in the page
             * realm, and the shell's list must not be reachable or
             * mutable through it. */
            permissionFeatures: Y.config.PERMISSION_FEATURES.slice(),
            codecEncode: Y.urlCodec.encode,
            codecDecode: Y.urlCodec.decode,
            markInstalled: function () { installed.add(doc); },
            sandboxRestrictions: sandboxRestrictions,
            delegationDeniedFeatures: delegationDeniedFeatures,
            aboutDocument: aboutDocument,
            documentBaseUrl: documentBaseUrl,
            autoplayAllowed: autoplayAllowed,
            initiatorOrigin: documentOrigin,
            topOrigin: cookieTopOrigin,
            cookieThirdParty: cookieThirdParty,
            siteOfOrigin: frame.controller
              ? frame.controller.yoroxySiteOfOrigin || null
              : null,
            tabTop: tabTopWin,
            getLocation: function (obj) { return obj.location; },
            getParent: function (obj) { return parentOf(obj); },
            judgeWindow: function (w) {
              return client && client.__yoroxyJudgeWindow
                ? client.__yoroxyJudgeWindow(w) : w;
            },
            registerWindowFacade: function (fn, handleFacadeFor) {
              if (client) {
                client.__yoroxyWrapWindow = fn;
                client.__yoroxyHandleFacade = handleFacadeFor;
              }
            },
            tabIdOfWindow: function (w) {
              var el = frameElementOf(w);
              return el ? el.getAttribute('data-tab-id') : null;
            },
            isSandboxOpaque: function (w) {
              var target = clientsByWindow.get(w);
              return !!(target && target.__yoroxySandboxOpaque);
            },
            getFrames: function (w) {
              return nativeFramesGetter ? nativeFramesGetter.call(w) : w.frames;
            },
            nativePostMessage: function (w, message, target, transfer) {
              w.postMessage(message, target, transfer);
            },
            handlePostMessage: function (handle, message, target, transfer) {
              handle.postMessage(message, target, transfer);
            },
            nativeAssign: function (win, url) { win.location.assign(url); },
            nativeReplace: function (win, url) { win.location.replace(url); },
            setHash: function (win, hash) { win.location.hash = hash; },
            isTopLevel: !!context.isTopLevel,
            ancestorOrigins: ancestorOrigins,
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
            nativeRemoveAttribute: client && client.natives
              ? function (el, name) {
                  return client.natives.call('Element.prototype.removeAttribute', el, name);
                }
              : null,
            nativeGetAttributeNames: client && client.natives
              ? function (el) {
                  return client.natives.call('Element.prototype.getAttributeNames', el);
                }
              : null,
            nativeGetOwnPropertyDescriptor: function (obj, key) {
              return Object.getOwnPropertyDescriptor(obj, key);
            },
            /* The declaration accessors the patch defines store
             * through the native setProperty: the vendor-hooked one
             * would rewrite the already-rewritten value a second
             * time and turn a fragment-only reference into a
             * proxied document address. */
            nativeCssSetProperty: client && client.natives
              ? function (decl, name, value) {
                  return client.natives.call('CSSStyleDeclaration.prototype.setProperty', decl, name, value);
                }
              : null,
            nativeCssGetPropertyValue: client && client.natives
              ? function (decl, name) {
                  return client.natives.call('CSSStyleDeclaration.prototype.getPropertyValue', decl, name);
                }
              : null
          };
          /* The patch runs in the page realm, rewritten like a
           * page script; evalPatch reuses the last rewritten form
           * where the rewrite inputs match (above). */
          evalPatch(context, win);
          installed.add(doc);
        } catch (err) {
          if (global.console) global.console.warn('[Yoroxy] patch install failed: ' +
            (err && err.name || 'Error'));
        } finally {
          try { delete win.__yoroxyPatchBoot; } catch (err) { /* ignore */ }
        }
      });
    };
    return plugin;
  }

  Y.createScramjetPatchPlugin = createScramjetPatchPlugin;
})(window);
