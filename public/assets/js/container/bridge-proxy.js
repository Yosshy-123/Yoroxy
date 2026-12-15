/*
 * The API proxied pages use to ask the shell for tabs: window.__yoroxyShell.
 *
 * The Scramjet patch (scramjet-patch.js) holds a reference to it in a
 * closure and calls it synchronously, because window.open() has to return
 * a value. Everything that crosses it is validated: the callers are proxied
 * web pages. It holds the proxied-page-facing functions and nothing else
 * (the New Tab / Error / Settings pages use postMessage instead, see
 * bridge-internal.js).
 *
 *   openTab({ url, active, name, opener, noopener, noreferrer,
 *             userActivated, source })
 *       -> { blocked: boolean, window: WindowHandle | null }
 *   closeTabOf(win)               -> boolean
 *   traverse(win, delta)          -> boolean   history.back/forward/go of a tab's page
 *   replaceNext(win)              -> boolean   the page's next load replaces it (meta refresh)
 *   consumeNativeTraverse(win)    -> boolean   the shell started this traversal itself
 *   noteHistory(win, type)        -> boolean   pushState / replaceState in the tab
 *   prepareFormTarget({ opener, name, noopener, source, userActivated })
 *                                 -> { frameName, tabId, framePrefix } | { abort }
 *   noteTempWindowName(win)       -> boolean   a POST form is about to set
 *                                              (or has restored) a temporary
 *                                              window.name on the tab's top
 *                                              document
 *   requestPermission({ opener, features, detail }, respond)
 *                                 -> boolean   a powerful-feature request
 *                                              from the opener document;
 *                                              respond(result) is called
 *                                              exactly once, asynchronously,
 *                                              with the per-feature result
 *                                              { allowed: [...],
 *                                                denied: [...] } naming
 *                                              every feature asked for, so
 *                                              a partly allowed request
 *                                              can proceed with its
 *                                              allowed part. The real
 *                                              origin is derived here from
 *                                              the requesting document,
 *                                              never taken from the
 *                                              caller, and that document
 *                                              itself is handed to the
 *                                              shell with the request.
 *                                              `detail` is the granularity
 *                                              inside the one feature
 *                                              (config.js
 *                                              Y.permissionDetail); a
 *                                              detail outside that shape
 *                                              denies the request.
 *   permissionState({ opener, features, detail }, respond)
 *                                 -> boolean   the shell's standing
 *                                              decision for the opener
 *                                              document's origin:
 *                                              respond(state) exactly
 *                                              once, asynchronously, with
 *                                              'granted' when a stored
 *                                              always-allow entry covers
 *                                              the request exactly,
 *                                              'denied' while a block
 *                                              cooldown for it runs, and
 *                                              'prompt' otherwise. Nothing
 *                                              is asked or stored.
 *   confirmAction({ opener, kind, scheme }, respond)
 *                                 -> boolean   a one-off action the
 *                                              user confirms in the
 *                                              shell: kind is
 *                                              'external-scheme', for a
 *                                              trusted click on a link
 *                                              whose scheme is not
 *                                              http(s) and not a known
 *                                              external scheme (mailto:,
 *                                              tel:, sms:). Only the
 *                                              scheme crosses; the
 *                                              address stays in the page.
 *                                              respond(allowed) exactly
 *                                              once, asynchronously;
 *                                              nothing is stored.
 *   shortcut({ opener, action, index })
 *                                 -> boolean   a shell shortcut pressed
 *                                              in the opener document (any
 *                                              frame of the active tab);
 *                                              action is one of the names
 *                                              ui/shortcuts.js uses (the
 *                                              Alt chords, the Ctrl zoom
 *                                              and find chords, F3, F5,
 *                                              the mouse buttons), index
 *                                              the digit 1-9 for
 *                                              activateAt and null for the
 *                                              rest. True when the shell
 *                                              took it.
 *   notify({ opener, kind, detail }) -> boolean
 *                                 a page event the shell announces:
 *                                 kind is 'clipboard-write',
 *                                 'fullscreen', 'fullscreen-exit',
 *                                 'download',
 *                                 'opaque-navigation-blocked',
 *                                 'dialog-suppressed' or
 *                                 'plaintext-fragment'; detail is an
 *                                 optional short string (a download's
 *                                 file name, a suppressed dialog's
 *                                 type). The shell names the site from
 *                                 the opener document itself.
 *   openerHandle(win)             -> { postMessage, closed } | null
 *                                              for the tab whose top
 *                                              document `win` is, a handle
 *                                              to its opener tab, or null
 *                                              when it has none. Delivery
 *                                              is the postMessage guard's,
 *                                              child to opener.
 *
 * Nothing returned contains a Window, Document or Element of the shell.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

  var RESERVED_NAMES = Object.create(null);
  ['', '_blank', '_self', '_top', '_parent'].forEach(function (n) { RESERVED_NAMES[n] = 1; });

  /* What the browser says about user activation in the shell window itself:
   * true / false, or null when navigator.userActivation does not exist. */
  function browserActivation() {
    var ua = global.navigator && global.navigator.userActivation;
    return ua ? ua.isActive === true : null;
  }

  /*
   * The powerful features the patch may ask about: config
   * PERMISSION_FEATURES (common/config.js) is the one definition, so
   * the shell's prompt, its stored always-allow entries and the tab
   * frame's allow delegation all name the same thing.
   */
  var PERMISSION_FEATURES = Object.create(null);
  C.PERMISSION_FEATURES.forEach(function (feature) { PERMISSION_FEATURES[feature] = 1; });
  var MAX_PERMISSION_FEATURES = C.MAX_PERMISSION_FEATURES;
  var MAX_PERMISSION_ORIGIN = C.MAX_PERMISSION_ORIGIN;
  /* In-flight caps: the shell queues and joins identical requests, so
   * these only bound how many page calls may wait on an answer. */
  var MAX_PERMISSION_IN_FLIGHT = 64;
  var MAX_PERMISSION_PER_TAB = 32;
  /* A safety net only: the shell's own dialog timeout and queue bound
   * answer far sooner. A request still unanswered after this is denied
   * rather than left pending for the life of the document. */
  var PERMISSION_TIMEOUT_MS = 20 * 60 * 1000;

  /*
   * deps: { tabs, activation?, toast?(options), requestPermission?,
   *         permissionState?, confirmAction?, shortcut?,
   *         openDownloads?() }
   *   activation: () => true | false | null  (replaceable for tests)
   *   requestPermission: ({ tab, origin, features, detail, document })
   *     -> Promise<{ allowed: [...], denied: [...] }>
   *     the shell's prompt; it owns the dialog queue, the joining of
   *     identical requests and any stored always-allow decision, and
   *     is asked on every request. Without it every request is denied.
   *   permissionState: ({ tab, origin, features, detail })
   *     -> 'granted' | 'denied' | 'prompt'
   *     the shell's standing decision, read fresh. Without it the
   *     answer is 'prompt'.
   *   confirmAction: ({ tab, origin, kind, scheme })
   *     -> Promise<boolean>
   *     the shell's one-off confirmation. Without it every action
   *     is refused.
   *   shortcut: (action, index) -> boolean
   *     the shell performing a shortcut pressed inside the active
   *     tab's page, as the interface performs the same shortcut.
   *     Without it no shortcut is taken.
   */
  function createBridgeProxy(deps) {
    var tabs = deps.tabs;
    var activation = deps.activation || browserActivation;
    var toast = deps.toast || function () {};
    var shellRequestPermission = typeof deps.requestPermission === 'function'
      ? deps.requestPermission
      : null;
    var shellPermissionState = typeof deps.permissionState === 'function'
      ? deps.permissionState
      : null;
    var shellConfirmAction = typeof deps.confirmAction === 'function'
      ? deps.confirmAction
      : null;
    var shellShortcut = typeof deps.shortcut === 'function' ? deps.shortcut : null;
    var shellOpenDownloads = typeof deps.openDownloads === 'function'
      ? deps.openDownloads : null;
    var guard = Y.createPostMessageGuard({ tabs: tabs });
    var makeHandle = Y.createWindowHandleFactory({ tabs: tabs, guard: guard });
    var isValidUrl = Y.windowHandle.isValidUrl;
    var groupSeq = 0;

    /* The opener group a tab belongs to, minting one for a tab that has
     * none yet. Named tabs only resolve inside their group, so a site can
     * only reuse names its own opener chain created. */
    function groupOf(tab) {
      if (!tab.groupId) tab.groupId = 'group-' + (++groupSeq);
      return tab.groupId;
    }

    /* A group no existing tab belongs to: a noopener tab starts its own
     * name scope, so names it or its opener chain later claim cannot be
     * resolved from the opener's group, and the opener's names cannot be
     * resolved from it. */
    function newGroup() {
      return 'group-' + (++groupSeq);
    }

    function isActiveTab(tab) {
      return tabs.getActive() === tab;
    }

    /* Names are exact: link / form targets are trimmed by the patch (as
     * browsers trim the target attribute), window.open names are not. */
    function normalizeName(name) {
      if (typeof name !== 'string') return null;
      /* The same cap the registry applies to w.name =. */
      name = name.slice(0, C.MAX_WINDOW_NAME);
      if (RESERVED_NAMES[name.toLowerCase()]) return null;
      return name;
    }

    /* The tab whose top document `win` is, or null. Only that document may
     * drive its tab through the bridge; a frame inside the tab may not. */
    function topTabOf(win) {
      var tab = win ? tabs.tabForWindow(win) : null;
      if (!tab) return null;
      try { if (tab.iframe.contentWindow !== win) return null; } catch (err) { return null; }
      return tab;
    }

    /*
     * Pop-up gate for script-initiated tabs (links clicked by the user never
     * pass through here). `claimed` is what the page's own handler reported;
     * it can say "no" (the page already used up its activation) but its "yes"
     * is not believed: the shell asks the browser. Activation propagates from
     * a click in a tab's iframe to the shell window, its ancestor.
     */
    function allowScriptOpen(openerTab, claimed) {
      if (claimed === false) return false;
      var active = activation();
      if (active === true) return true;
      if (active === false) return false;
      /* navigator.userActivation unavailable: rate limit instead */
      var bucket = openerTab.popupTimes;
      var now = performance.now();
      while (bucket.length && now - bucket[0] > C.POPUP_RATE_WINDOW_MS) bucket.shift();
      if (bucket.length >= C.POPUP_RATE_LIMIT) return false;
      bucket.push(now);
      return true;
    }

    /* `url` and `name` are fixed copies taken when the pop-up was blocked:
     * the toast action runs later and must not re-read the request object,
     * which the calling page could have mutated in between. */
    function showBlocked(openerTab, url, name) {
      var target = String(url);
      var tabName = name;
      var groupId = openerTab ? groupOf(openerTab) : null;
      var openerId = openerTab ? openerTab.id : null;
      var host = openerTab ? Y.url.hostOf(openerTab.url) : '';
      var destination = target === 'about:blank' ? 'a blank tab' : Y.url.hostOf(target);
      toast({
        kind: 'warning',
        message: 'Pop-up blocked: ' + (host || 'this site') + ' tried to open ' +
          (destination || 'a new tab') + '.',
        actionLabel: 'Open',
        timeout: 10000,
        /* The same site retrying the same pop-up is one event: the first
         * toast and its action stand, repeats inside the window drop. */
        dedupeKey: 'popup\n' + (openerId || '') + '\n' + target + '\n' + (tabName || ''),
        onAction: function () {
          var existing = tabName ? tabs.findByName(tabName, groupId) : null;
          if (existing) {
            if (target !== 'about:blank') tabs.navigate(existing, target);
            tabs.activate(existing.id);
            return;
          }
          tabs.createTab({
            target: target,
            active: true,
            openerId: openerTab && !openerTab.closed ? openerId : null,
            origin: 'script',
            name: tabName,
            groupId: groupId
          });
        }
      });
    }

    function openTab(req) {
      req = req || {};
      if (!isValidUrl(req.url)) return { blocked: false, window: null };

      var openerTab = req.opener ? tabs.tabForWindow(req.opener) : null;
      /* Fail closed: a caller the shell cannot place in a tab gets no tab. */
      if (!openerTab || openerTab.closed) return { blocked: true, window: null };
      var source = req.source === 'script' ? 'script' : 'link';
      /* noopener (noreferrer implies it): no opener link, and the tab is
       * not script/link-opened for close purposes either. */
      var noopener = !!(req.noopener || req.noreferrer);
      var name = noopener ? null : normalizeName(req.name);
      var url = String(req.url);

      /* A background tab does not pop tabs into the foreground. */
      if (source === 'script' && !isActiveTab(openerTab)) {
        return { blocked: true, window: null };
      }
      if (source === 'script' && !allowScriptOpen(openerTab, req.userActivated)) {
        showBlocked(openerTab, url, name);
        return { blocked: true, window: null };
      }

      /* A named tab is reused, like a named browsing context, but only
       * inside the opener's group. */
      var existing = name ? tabs.findByName(name, groupOf(openerTab)) : null;
      if (existing) {
        if (url !== 'about:blank') tabs.navigate(existing, url);
        if (req.active !== false) tabs.activate(existing.id);
        return { blocked: false, window: makeHandle(existing, openerTab, url, { reused: true }) };
      }

      var tab = tabs.createTab({
        target: url,
        active: req.active !== false,
        openerId: noopener ? null : openerTab.id,
        origin: noopener ? 'user' : source,
        name: name,
        groupId: noopener ? newGroup() : groupOf(openerTab)
      });
      if (!tab) return { blocked: true, window: null }; /* MAX_TABS (toast shown by the shell) */
      return { blocked: false, window: noopener ? null : makeHandle(tab, openerTab, url) };
    }

    function closeTabOf(win) {
      var tab = topTabOf(win);
      /* like browsers: only tabs opened by a script or a link may be closed
       * by script, and only by their own top document */
      if (!tab || (tab.origin !== 'script' && tab.origin !== 'link')) return false;
      tabs.close(tab.id);
      return true;
    }

    /*
     * The page called history.back() / forward() / go(delta): move the tab
     * through the shell's own history, which is the one Back / Forward show.
     * Only the tab's own top document may do this (not a frame inside it).
     */
    function traverse(win, delta) {
      var tab = topTabOf(win);
      if (!tab) return false;
      if (typeof delta !== 'number' || !isFinite(delta) || Math.floor(delta) !== delta ||
          delta === 0 || Math.abs(delta) > 1000) return false;
      return tabs.go(tab, delta);
    }

    function replaceNext(win) {
      var tab = topTabOf(win);
      if (!tab) return false;
      tabs.replaceNext(tab);
      return true;
    }

    function consumeNativeTraverse(win) {
      if (!topTabOf(win)) return false;
      return tabs.consumeNativeTraverse(win);
    }

    function noteHistory(win, type) {
      if (type !== 'push' && type !== 'replace') return false;
      var tab = topTabOf(win);
      if (!tab) return false;
      tabs.noteHistory(tab, type);
      return true;
    }

    /* Every failure to prepare a form target is an abort with a notice
     * (or a notice the shell already showed, for the tab limit): the
     * patch stops the submission instead of letting it fall back to the
     * current frame, which would navigate the opener away and submit
     * into a browsing context the form did not name. */
    function abortFormTarget() {
      toast({
        kind: 'error',
        message: 'Form submission blocked: the target tab could not be prepared.',
        timeout: 10000
      });
      return { abort: true };
    }

    function prepareFormTarget(options) {
      options = options || {};
      var openerTab = options.opener ? tabs.tabForWindow(options.opener) : null;
      if (!openerTab || openerTab.closed) return abortFormTarget();
      var source = options.source === 'script' ? 'script' : 'link';
      var noopener = !!(options.noopener || options.noreferrer);
      var name = noopener ? null : normalizeName(options.name);

      /* Reusing a named tab and a user-submitted form are not pop-ups;
       * only a script creating a fresh tab passes the gate. A blocked
       * form gets a notice without an action: opening the action URL as
       * a plain navigation would not submit anything. */
      var existing = name ? tabs.findByName(name, groupOf(openerTab)) : null;
      if (existing && existing.closed) existing = null;
      if (!existing && source === 'script' &&
          (!isActiveTab(openerTab) || !allowScriptOpen(openerTab, options.userActivated))) {
        toast({
          kind: 'warning',
          message: 'Pop-up blocked: a form submission to a new tab was blocked.',
          timeout: 10000,
          dedupeKey: 'popup-form\n' + openerTab.id + '\n' + (name || '')
        });
        return { abort: true };
      }
      if (existing) {
        /* The receiving tab needs its Scramjet frame before the form
         * posts into it, so the request is owned by that tab. Check the
         * prefix before bringing the tab forward: a submission that
         * cannot be owned by it stops here, with the opener still in
         * front. */
        var existingPrefix = tabs.framePrefix(existing);
        if (!existingPrefix) return abortFormTarget();
        tabs.activate(existing.id);
        return { frameName: existing.iframe.name, tabId: existing.id, framePrefix: existingPrefix };
      }
      var tab = tabs.createTab({
        target: 'about:blank',
        active: true,
        openerId: noopener ? null : openerTab.id,
        origin: noopener ? 'user' : source,
        name: name,
        groupId: noopener ? newGroup() : groupOf(openerTab)
      });
      if (!tab) return { abort: true }; /* MAX_TABS (toast shown by the shell) */
      var framePrefix = tabs.framePrefix(tab);
      if (!framePrefix) {
        /* Close the tab just created for this submission instead of
         * leaving a stray blank tab. */
        tabs.close(tab.id);
        return abortFormTarget();
      }
      return { frameName: tab.iframe.name, tabId: tab.id, framePrefix: framePrefix };
    }

    /* A POST form targeting the tab's own top document by a temporary
     * window.name (scramjet-patch.js) is not the page renaming itself.
     * Resetting the poller's last-seen name makes it adopt the temporary
     * name, and then the restored one, without a registry rename either
     * way. Only the tab's top document may ask. */
    function noteTempWindowName(win) {
      var tab = topTabOf(win);
      if (!tab) return false;
      tab.lastWindowName = null;
      return true;
    }

    /* The real origin of the document in `win` right now, decoded from
     * its proxied location, or null when it is not a proxied web page.
     * A nested frame answers for itself, so a subframe's request is
     * attributed to the subframe's site, not the tab's top site. The
     * origin comes from decoding the proxied path itself, never from
     * the location as displayed: a location in proxied form that does
     * not decode, and any other page on this app's origin, has no
     * requesting origin here - reading its href as a real URL would
     * attribute the request to this app. The fragment and query play
     * no part, so neither can change the attribution. */
    function requestingOrigin(win) {
      try {
        var here = new URL(win.location.href);
        if (here.origin !== Y.url.appOrigin()) return null;
        var decoded = Y.url.decodeProxyPath(here.pathname, '', '');
        if (!decoded) return null;
        var u = new URL(decoded);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
        return u.origin.length <= MAX_PERMISSION_ORIGIN ? u.origin : null;
      } catch (err) {
        return null;
      }
    }

    /* The canonical form of a feature list, or null: a non-empty list
     * of known features, deduplicated, within the size cap. */
    function normalizeFeatures(features) {
      if (!Array.isArray(features) || !features.length ||
          features.length > MAX_PERMISSION_FEATURES) return null;
      var seen = Object.create(null);
      var out = [];
      for (var i = 0; i < features.length; i++) {
        var feature = features[i];
        if (typeof feature !== 'string' || !PERMISSION_FEATURES[feature]) return null;
        if (!seen[feature]) {
          seen[feature] = 1;
          out.push(feature);
        }
      }
      return out.length ? out : null;
    }

    var permissionInFlight = 0;
    var permissionPerTab = Object.create(null); // tab id -> waiting count

    /*
     * A powerful-feature request from a proxied document. The caller is
     * placed in its tab and the origin derived from the document that
     * is actually asking; the shell is then asked on every request
     * (any always-allow decision is the shell's to make and store, so
     * revoking it takes effect on the next request). The answer is
     * delivered only if the same document is still there to receive
     * it: a tab that closed, or a frame that navigated to another
     * document or origin while the prompt was up, is denied. Every
     * failure is a denial, and respond is called exactly once.
     */
    function requestPermission(req, respond) {
      if (typeof respond !== 'function') return false;
      var settled = false;
      /* The answer names every feature asked for, allowed or
       * denied, whatever shape the shell's answer took. */
      function answer(features, allowed) {
        if (settled) return;
        settled = true;
        var granted = (features || []).filter(function (feature) {
          return allowed.indexOf(feature) !== -1;
        });
        try {
          respond({
            allowed: granted,
            denied: (features || []).filter(function (feature) {
              return granted.indexOf(feature) === -1;
            })
          });
        } catch (err) { /* the page's callback */ }
      }
      function deny(features) {
        setTimeout(function () { answer(features, []); }, 0);
        return false;
      }
      req = req || {};
      var opener = req.opener || null;
      var tab = opener ? tabs.tabForWindow(opener) : null;
      var features = normalizeFeatures(req.features);
      /* The detail is validated against the one definition
       * (config.js Y.permissionDetail) and handed on in canonical
       * form; a detail outside that shape denies the request rather
       * than being dropped, which would ask about a narrower request
       * than the one being made. */
      var detail = features
        ? Y.permissionDetail.normalize(
          req.detail === undefined ? null : req.detail, features)
        : undefined;
      if (!tab || tab.closed || !features || detail === undefined ||
          !shellRequestPermission) return deny(features);
      var origin = requestingOrigin(opener);
      var doc = null;
      try { doc = opener.document; } catch (err) { /* unreadable: denied below */ }
      if (!origin || !doc) return deny(features);
      if (permissionInFlight >= MAX_PERMISSION_IN_FLIGHT ||
          (permissionPerTab[tab.id] || 0) >= MAX_PERMISSION_PER_TAB) {
        return deny(features);
      }

      permissionInFlight++;
      permissionPerTab[tab.id] = (permissionPerTab[tab.id] || 0) + 1;
      var timer = setTimeout(function () { finish([]); }, PERMISSION_TIMEOUT_MS);
      function finish(allowed) {
        if (settled) return;
        clearTimeout(timer);
        permissionInFlight--;
        if (permissionPerTab[tab.id] > 1) permissionPerTab[tab.id]--;
        else delete permissionPerTab[tab.id];
        /* The requesting document must still be the one that asked;
         * an allowance for a document that has gone is no allowance. */
        var current = allowed.length > 0 && !tab.closed &&
          (!tabs.find || tabs.find(tab.id) === tab);
        if (current) {
          try { current = opener.document === doc; } catch (err) { current = false; }
        }
        if (current) current = requestingOrigin(opener) === origin;
        answer(features, current ? allowed : []);
      }
      var decision;
      try {
        decision = shellRequestPermission({ tab: tab, origin: origin, features: features, detail: detail, document: doc });
      } catch (err) {
        finish([]);
        return false;
      }
      Promise.resolve(decision).then(
        function (result) {
          /* The shell answers per feature; a plain boolean is read
           * as all or nothing. Anything else denies. */
          if (result === true) finish(features);
          else if (result && Array.isArray(result.allowed)) {
            finish(features.filter(function (feature) {
              return result.allowed.indexOf(feature) !== -1;
            }));
          } else finish([]);
        },
        function () { finish([]); }
      );
      return true;
    }

    /*
     * The shell's standing decision for a feature request from a
     * proxied document, for permissions.query: the origin is
     * derived from the document asking, as in requestPermission,
     * and the answer is 'granted' only when a stored always-allow
     * entry covers the request exactly, 'denied' while a block
     * cooldown runs, and 'prompt' otherwise - including every
     * failure, which leads a site that checks first to the request
     * API, where the shell asks.
     */
    function permissionState(req, respond) {
      if (typeof respond !== 'function') return false;
      var settled = false;
      function answer(state) {
        if (settled) return;
        settled = true;
        try {
          respond(state === 'granted' || state === 'denied'
            ? state : 'prompt');
        } catch (err) { /* the page's callback */ }
      }
      req = req || {};
      var opener = req.opener || null;
      var tab = opener ? tabs.tabForWindow(opener) : null;
      var features = normalizeFeatures(req.features);
      var detail = features
        ? Y.permissionDetail.normalize(
          req.detail === undefined ? null : req.detail, features)
        : undefined;
      var origin = opener ? requestingOrigin(opener) : null;
      if (!tab || tab.closed || !features || detail === undefined ||
          !origin || !shellPermissionState) {
        setTimeout(function () { answer('prompt'); }, 0);
        return false;
      }
      var state;
      try {
        state = shellPermissionState({
          tab: tab, origin: origin, features: features, detail: detail
        });
      } catch (err) {
        state = 'prompt';
      }
      setTimeout(function () { answer(state); }, 0);
      return true;
    }

    var CONFIRM_SCHEMES_REFUSED = Object.create(null);
    ['http:', 'https:', 'mailto:', 'tel:', 'sms:', 'javascript:',
      'data:', 'blob:', 'about:', 'file:']
      .forEach(function (scheme) { CONFIRM_SCHEMES_REFUSED[scheme] = 1; });
    var MAX_CONFIRMS_IN_FLIGHT = 8;
    var confirmsInFlight = 0;

    /*
     * A one-off action the shell confirms with the user: a trusted
     * click on a link whose scheme is unknown, which would hand
     * the address to another app. The click happens in the active
     * tab, so a request naming another tab is refused; the origin
     * is derived from the document asking, and only the scheme -
     * validated to the shape a URL parser produces, and never a
     * known or blocked scheme - crosses. The address itself stays
     * in the page, which hands it to the browser once confirmed.
     * Nothing is stored: the next such click asks again.
     */
    function confirmAction(req, respond) {
      if (typeof respond !== 'function') return false;
      var settled = false;
      function answer(allowed) {
        if (settled) return;
        settled = true;
        try { respond(allowed === true); } catch (err) { /* the page's callback */ }
      }
      function refuse() {
        setTimeout(function () { answer(false); }, 0);
        return false;
      }
      req = req || {};
      var opener = req.opener || null;
      var tab = opener ? tabs.tabForWindow(opener) : null;
      var scheme = typeof req.scheme === 'string'
        ? req.scheme.toLowerCase() : '';
      var origin = opener ? requestingOrigin(opener) : null;
      var doc = null;
      try { doc = opener && opener.document; } catch (err) { /* refused below */ }
      if (!tab || tab.closed || !isActiveTab(tab) || !origin || !doc ||
          req.kind !== 'external-scheme' ||
          !/^[a-z][a-z0-9+.-]{0,63}:$/.test(scheme) ||
          CONFIRM_SCHEMES_REFUSED[scheme] || !shellConfirmAction ||
          confirmsInFlight >= MAX_CONFIRMS_IN_FLIGHT) {
        return refuse();
      }
      confirmsInFlight++;
      var timer = setTimeout(function () { finish(false); }, PERMISSION_TIMEOUT_MS);
      function finish(allowed) {
        if (settled) return;
        clearTimeout(timer);
        confirmsInFlight--;
        /* The document that asked must still be there to act. */
        var current = allowed === true && !tab.closed &&
          (!tabs.find || tabs.find(tab.id) === tab);
        if (current) {
          try { current = opener.document === doc; } catch (err) { current = false; }
        }
        if (current) current = requestingOrigin(opener) === origin;
        answer(current);
      }
      var decision;
      try {
        decision = shellConfirmAction({
          tab: tab, origin: origin, kind: 'external-scheme', scheme: scheme
        });
      } catch (err) {
        finish(false);
        return false;
      }
      Promise.resolve(decision).then(
        function (allowed) { finish(allowed === true); },
        function () { finish(false); }
      );
      return true;
    }

    var SHORTCUT_ACTIONS = Object.create(null);
    ['newTab', 'closeActive', 'focusAddress', 'activateAt', 'back',
      'forward', 'reload', 'home', 'openHistory',
      'openBookmarks', 'openDownloads', 'bookmarkPage', 'reopenClosed',
      'nextTab', 'prevTab', 'zoomIn', 'zoomOut', 'zoomReset',
      'find', 'findNext', 'findPrev']
      .forEach(function (action) { SHORTCUT_ACTIONS[action] = 1; });

    /*
     * A shell shortcut pressed with focus inside a tab's page. The
     * opener may be any frame of the tab - focus can sit in a nested
     * frame - but only the active tab's page can be focused, so a
     * request naming another tab is not a key press and is refused:
     * a background page must not close or switch the tab in front.
     * The action and index are validated to the exact shapes the
     * interface's shortcut message carries (protocol/ui-messages.js
     * 'ui:shortcut'). True only when the shell took the shortcut.
     */
    function shortcut(req) {
      req = req || {};
      if (!shellShortcut || typeof req.action !== 'string' ||
          !SHORTCUT_ACTIONS[req.action]) return false;
      var index = req.index === undefined ? null : req.index;
      if (req.action === 'activateAt') {
        if (typeof index !== 'number' || Math.floor(index) !== index ||
            index < 1 || index > 9) return false;
      } else if (index !== null) {
        return false;
      }
      var tab = req.opener ? tabs.tabForWindow(req.opener) : null;
      if (!tab || tab.closed || !isActiveTab(tab)) return false;
      try {
        return shellShortcut(req.action, index) === true;
      } catch (err) {
        return false;
      }
    }

    /*
     * The opener handle for the tab whose top document `win` is: the
     * patch wraps it in a page-realm facade exposing postMessage and
     * closed, which is the part of the opener relationship a popup
     * reporting back needs. Only that top document may ask, and only
     * while the opener tab it was opened from still exists; a tab
     * opened with noopener, by the user, or whose opener has closed
     * has no handle. Nothing of the opener tab - its location,
     * document or name - is in the handle.
     *
     * Delivery is the postMessage guard's, in the child-to-opener
     * direction (postmessage-guard.js): an explicit targetOrigin must
     * equal the site origin of the document actually in the opener
     * tab now, and '*' or an omitted targetOrigin delivers only to a
     * trusted origin for that tab, never to whatever site the opener
     * tab has since been navigated to.
     */
    function openerHandle(win) {
      var tab = topTabOf(win);
      if (!tab || tab.closed || !tab.openerId) return null;
      var openerTab = tabs.find ? tabs.find(tab.openerId) : null;
      if (!openerTab || openerTab.closed || openerTab === tab) return null;
      var handle = {
        postMessage: function (message, targetOrigin, transfer) {
          if (tab.closed || openerTab.closed) return;
          if (targetOrigin && typeof targetOrigin === 'object') {
            if (transfer === undefined) transfer = targetOrigin.transfer;
          }
          var target = Y.tabRegistry.frameWindow(openerTab);
          if (!target) return;
          /* Check and send in one synchronous step, as the window
           * handle does (window-handle.js): the receiving document
           * cannot change between them, and the browser-side
           * targetOrigin is this app's own origin, the origin the
           * tab's iframe lives on. */
          var send = function () {
            target.postMessage(message, Y.url.appOrigin(), transfer);
          };
          try {
            guard.deliver(openerTab, tab, targetOrigin, send);
          } catch (err) {
            if (err && err.name === 'DataCloneError') throw err;
            console.warn('[Yoroxy] postMessage to an opener handle failed', err);
          }
        }
      };
      Object.defineProperty(handle, 'closed', {
        get: function () {
          return openerTab.closed ||
            !!(tabs.find && tabs.find(openerTab.id) !== openerTab);
        }
      });
      return handle;
    }

    var NOTICE_KINDS = Object.create(null);
    ['clipboard-write', 'fullscreen', 'fullscreen-exit', 'download',
      'opaque-navigation-blocked', 'dialog-suppressed',
      'plaintext-fragment']
      .forEach(function (kind) { NOTICE_KINDS[kind] = 1; });
    var NOTICE_RATE_LIMIT = 3;
    var NOTICE_RATE_WINDOW_MS = 10000;

    /* A page event the user should hear about, announced by the
     * shell so the notice cannot be drawn by the page or attributed
     * to another site: the origin is derived from the opener
     * document, the detail is capped plain text, and a tab may raise
     * only a few notices in a window so a page cannot flood the
     * toast bar. */
    function notify(req) {
      req = req || {};
      if (typeof req.kind !== 'string' || !NOTICE_KINDS[req.kind]) return false;
      var tab = req.opener ? tabs.tabForWindow(req.opener) : null;
      if (!tab || tab.closed) return false;
      var origin = requestingOrigin(req.opener);
      if (!origin) return false;
      /* The fragment warning is once per tab and site: a page
       * whose fragment changes as it routes would otherwise toast
       * on every step. Only the tab's top document reports it. */
      if (req.kind === 'plaintext-fragment') {
        if (topTabOf(req.opener) !== tab) return false;
        if (tab.fragmentNoticeOrigin === origin) return false;
        tab.fragmentNoticeOrigin = origin;
      }
      /* A download is recorded in the download list while that
       * feature is on, before the notice rate limit below: the
       * patch reports only a trusted click on a download link, and
       * the list itself is capped. The address is kept only when
       * it is an http(s) address on the opener's own origin - the
       * form the patch reports - and never with credentials (the
       * store refuses those). */
      var downloadRecorded = false;
      if (req.kind === 'download' && Y.settings &&
          Y.settings.recordDownload) {
        var downloadUrl = null;
        if (typeof req.url === 'string' && req.url.length <= 8192) {
          try {
            var parsedDownload = new URL(req.url);
            if ((parsedDownload.protocol === 'http:' ||
                parsedDownload.protocol === 'https:') &&
                parsedDownload.origin === origin) {
              downloadUrl = parsedDownload.href;
            }
          } catch (err) { /* no address kept */ }
        }
        var filename = typeof req.detail === 'string' ? req.detail : '';
        if (!filename && downloadUrl) {
          /* A download attribute with no name takes the file name
           * from the address, as the browser does. */
          try {
            var base = new URL(downloadUrl).pathname.split('/').pop();
            filename = decodeURIComponent(base || '');
          } catch (err) { /* the store names it Download */ }
        }
        downloadRecorded = !!Y.settings.recordDownload({
          filename: filename,
          url: downloadUrl,
          source: Y.url.hostOf(origin) || origin
        });
      }
      var now = performance.now();
      tab.noticeTimes = (tab.noticeTimes || []).filter(function (at) {
        return now - at < NOTICE_RATE_WINDOW_MS;
      });
      if (tab.noticeTimes.length >= NOTICE_RATE_LIMIT) return false;
      tab.noticeTimes.push(now);
      var host = Y.url.hostOf(origin) || origin;
      var detail = '';
      if (typeof req.detail === 'string') {
        detail = req.detail.split('').filter(function (ch) {
          var code = ch.charCodeAt(0);
          return code >= 0x20 && code !== 0x7f;
        }).join('').slice(0, 120);
      }
      var message;
      if (req.kind === 'clipboard-write') {
        message = host + ' copied to your clipboard.';
      } else if (req.kind === 'fullscreen') {
        message = host + ' is now fullscreen. Press Esc to exit.';
      } else if (req.kind === 'fullscreen-exit') {
        message = host + ' left fullscreen.';
      } else if (req.kind === 'opaque-navigation-blocked') {
        message = host + ' tried to open a tab or navigate the top ' +
          'level from an embedded frame, which was blocked.';
      } else if (req.kind === 'dialog-suppressed') {
        var dialogType = ['alert', 'confirm', 'prompt'].indexOf(detail) !== -1
          ? detail : 'dialog';
        message = host + ' tried to show a ' + dialogType +
          ' dialog from a background tab, which was suppressed.';
      } else if (req.kind === 'plaintext-fragment') {
        message = 'The part of this address after # is readable in ' +
          'the proxied address (from ' + host + ').';
      } else {
        message = 'Download started' + (detail ? ': ' + detail : '') +
          ' (from ' + host + ').';
      }
      toast({
        message: message,
        timeout: 6000,
        dedupeKey: 'notice\n' + tab.id + '\n' + req.kind + '\n' + detail,
        actionLabel: downloadRecorded && shellOpenDownloads
          ? 'View downloads' : undefined,
        onAction: downloadRecorded && shellOpenDownloads
          ? function () { shellOpenDownloads(); } : undefined
      });
      return true;
    }

    return Object.freeze({ openTab: openTab, closeTabOf: closeTabOf, traverse: traverse, replaceNext: replaceNext, consumeNativeTraverse: consumeNativeTraverse, noteHistory: noteHistory, prepareFormTarget: prepareFormTarget, noteTempWindowName: noteTempWindowName, requestPermission: requestPermission, permissionState: permissionState, confirmAction: confirmAction, shortcut: shortcut, notify: notify, openerHandle: openerHandle });
  }

  Y.createBridgeProxy = createBridgeProxy;
})(window);
