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
 *             userActivated, source, sandboxRestrictions })
 *       -> { blocked: boolean, window: WindowHandle | null }
 *          url is an http(s) address, 'about:blank' (navigates
 *          a named tab there), or '' (window.open's empty
 *          address: obtains the named tab without navigating
 *          it, a created tab starts blank)
 *   closeTabOf(win)               -> boolean
 *   traverse(win, delta)          -> boolean   history.back/forward/go of a tab's page
 *   replaceNext(win)              -> boolean   the page's next load replaces it (meta refresh)
 *   consumeNativeTraverse(win, delta) -> boolean
 *                                             the shell started this traversal itself
 *   noteHistory(win, type, previousUrl, state, inPopstate)
 *                                 -> boolean   pushState / replaceState in the tab;
 *                                              inPopstate says the call was
 *                                              made from a popstate handler
 *   initialHistoryState(win, url) -> { state } | null
 *                                              the state a document starting
 *                                              at url begins with
 *   historyLength(win)            -> number | null
 *                                              how many entries the tab
 *                                              win stands in holds, as
 *                                              its history.length reads;
 *                                              any frame of the tab may
 *                                              ask, as a browser answers
 *                                              the joint length to each
 *   prepareFormTarget({ opener, active, name, noopener, noreferrer,
 *                           source, userActivated, sandboxRestrictions })
 *                                 -> { frameName, tabId, framePrefix } | { abort }
 *   noteTempWindowName(win)       -> boolean   a POST form is about to set
 *                                              (or restore) a temporary
 *                                              window.name on the tab's top
 *                                              document; the note arms the
 *                                              shell to adopt the one set
 *                                              that follows without a
 *                                              rename, and a second note
 *                                              with no set between disarms
 *   windowName(win)               -> string    the name the tab whose top
 *                                              document win is claims, or
 *                                              '' when it claims none
 *   renameWindow(win, name)       -> boolean   the top document set its
 *                                              window.name; the tab's
 *                                              claim moves to it (capped),
 *                                              unless a temporary-name
 *                                              note armed this set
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
 *                                              (common/
 *                                              permission-detail.js); a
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
 *                                              Alt chords, the Ctrl zoom,
 *                                              find and print chords, F3,
 *                                              F5, Escape, the mouse
 *                                              buttons), index
 *                                              the digit 1-9 for
 *                                              activateAt and null for the
 *                                              rest. True when the shell
 *                                              took it.
 *   notify({ opener, kind, detail }) -> boolean
 *                                 a page event the shell announces:
 *                                 kind is 'clipboard-write',
 *                                 'fullscreen',
 *                                 'download-failed',
 *                                 'opaque-navigation-blocked',
 *                                 'dialog-suppressed',
 *                                 'plaintext-fragment' or
 *                                 'file-drop-blocked'; detail is an
 *                                 optional short string (a failed
 *                                 download's file name, a suppressed
 *                                 dialog's type). The shell names the
 *                                 site from the opener document itself.
 *   saveDownload({ opener, blob, filename, url, trusted }) -> boolean
 *                                 the patch fetched a download through
 *                                 the proxy; the shell saves the blob
 *                                 under filename in this document, where
 *                                 no rewriting touches it. url is the
 *                                 same-origin http(s) address it came
 *                                 from, or null for a blob: / data:
 *                                 download. Every saved download is
 *                                 recorded and announced; a download
 *                                 no trusted click started is saved
 *                                 only within the per-tab rate limit
 *                                 the page notices share.
 *   noteNavigationDownload({ opener, url, filename, subframe })
 *                                 -> boolean
 *                                 a tab navigation's response is an
 *                                 attachment, so the browser downloads
 *                                 it and no document lands: the shell
 *                                 records and announces the download,
 *                                 closes a fresh tab left blank by it,
 *                                 and ends an existing tab's loading
 *                                 (a subframe's download settles
 *                                 nothing). Called by the patch
 *                                 plugin's fetch hook, not by a page.
 *   noteNavigationNoContent({ opener, url, subframe })
 *                                 -> boolean
 *                                 a tab navigation's response is
 *                                 204 or 205, so the browser keeps
 *                                 the standing document and fires
 *                                 no load event: the shell ends
 *                                 the tab's loading instead of
 *                                 leaving it pending to the load
 *                                 timeout (a subframe's settles
 *                                 nothing). Called by the patch
 *                                 plugin's fetch hook, not by a page.
 *   noteBeforeUnload({ opener, present }) -> boolean
 *                                 the tab's top document gained or lost
 *                                 a beforeunload handler, so closing
 *                                 the tab can ask first.
 *   openerHandle(win)             -> handle | null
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
  var PERMISSION_FEATURE_SET = Object.create(null);
  C.PERMISSION_FEATURES.forEach(function (feature) { PERMISSION_FEATURE_SET[feature] = 1; });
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
    var makeHandle = Y.windowHandle.createFactory({ tabs: tabs, guard: guard });
    var isValidUrl = Y.windowHandle.isValidUrl;
    var groupSeq = 0;

    /* The opener group a tab belongs to, minting one for a tab that has
     * none yet. Named tabs only resolve inside their group, so a site can
     * only reuse names its own opener chain created. */
    function groupOf(tab) {
      if (!tab.groupId) {
        tab.groupId = 'group-' + (++groupSeq);
        /* A name the tab set before it had a group was never
         * claimed (the registry claims inside a group): claim
         * it now, or a named open from its own opener chain
         * duplicates the tab instead of reusing it. */
        if (tabs.claimName) tabs.claimName(tab);
      }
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

    /* The sandbox restrictions a pop-up inherits from its opener
     * document (scramjet-patch.js popupSandboxRestrictions): a
     * list of token lists, rebuilt here from validated tokens
     * only, or null when there are none. An empty list stands:
     * it is sandbox="" and restricts everything. The patch is
     * the only caller, and a page forging a call could only
     * restrict its own pop-up further. */
    function normalizeSandboxRestrictions(value) {
      if (!Array.isArray(value) || !value.length) return null;
      /* More lists than the cap: the excess may carry the
       * restriction that matters (an outer sandbox=""), so
       * truncating would drop it silently. Fold to the empty
       * list, which restricts everything and dominates every
       * other list, instead. The token cap inside a list
       * needs no fold: dropping allow tokens only restricts
       * further. */
      if (value.length > 32 &&
          value.slice(32).some(function (list) {
            return Array.isArray(list);
          })) {
        return [[]];
      }
      var out = [];
      for (var i = 0; i < value.length && i < 32; i++) {
        var list = value[i];
        if (!Array.isArray(list)) continue;
        var tokens = [];
        for (var j = 0; j < list.length && j < 32; j++) {
          var token = list[j];
          if (typeof token === 'string' &&
              /^[a-z][a-z-]{0,63}$/.test(token) &&
              tokens.indexOf(token) === -1) tokens.push(token);
        }
        out.push(tokens);
      }
      return out.length ? out : null;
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
    /* The per-tab sliding-window rate limit the pop-up gate (when
     * navigator.userActivation is unavailable), the page notices,
     * the navigation-download notes and script-started downloads
     * share: at most this many
     * in the window, a stamp exactly one window old expired.
     * True, with the slot taken, when the event may proceed. */
    var RATE_LIMIT = 3;
    var RATE_WINDOW_MS = 10000;

    function takeRateSlot(tab, field) {
      var now = performance.now();
      var bucket = tab[field].filter(function (at) {
        return now - at < RATE_WINDOW_MS;
      });
      tab[field] = bucket;
      if (bucket.length >= RATE_LIMIT) return false;
      bucket.push(now);
      return true;
    }

    function allowScriptOpen(openerTab, claimed) {
      if (claimed === false) return false;
      var active = activation();
      if (active === true) return true;
      if (active === false) return false;
      /* navigator.userActivation unavailable: rate limit instead */
      return takeRateSlot(openerTab, 'popupTimes');
    }

    /* The navigation target for a page-asked open: the address,
     * with the asking document's origin as its initiator where
     * the shell could decode one, and that document as the
     * navigation's referrer source - a _blank link, form or
     * window.open sends its Referer and fetch site as a browser
     * sends them, where a shell navigation naming no referrer
     * went out as an address-bar one and an Origin-checking
     * site refused a regular submission. A noreferrer open
     * names no referrer, and a sandbox-opaque document names
     * none either and stands as the opaque initiator instead
     * (the patch's claim, which can only suppress its own
     * headers further). about:blank loads nothing and stands
     * as written. */
    function webTarget(url, initiatorOrigin, referrer) {
      if (url === 'about:blank') return url;
      if (!initiatorOrigin && !referrer) return url;
      var target = { kind: 'web', url: url, via: 'url' };
      if (initiatorOrigin) target.initiatorOrigin = initiatorOrigin;
      if (referrer && referrer.url) target.referrerUrl = referrer.url;
      if (referrer && referrer.opaque) target.opaqueInitiator = true;
      return target;
    }

    /* `url` and `name` are fixed copies taken when the pop-up was blocked:
     * the toast action runs later and must not re-read the request object,
     * which the calling page could have mutated in between. */
    function showBlocked(openerTab, url, name, sandboxRestrictions, initiatorOrigin, referrer) {
      var target = String(url);
      /* The opener document's origin when the pop-up was blocked:
       * the navigation the user lets through is still the one
       * that page asked for, and its cookies are judged so. */
      var initiator = initiatorOrigin || null;
      var referrerSource = referrer || null;
      var tabName = name;
      var groupId = openerTab ? groupOf(openerTab) : null;
      var openerId = openerTab ? openerTab.id : null;
      /* The site named is the asking document's, decoded from
       * its own location: openerTab.url names the tab's pending
       * destination while a load is in flight, which is not the
       * document that asked. */
      var host = initiator ? Y.url.hostOf(initiator) : '';
      var destination = target === '' || target === 'about:blank'
        ? 'a blank tab' : Y.url.hostOf(target);
      toast({
        kind: 'warning',
        message: 'Pop-up blocked: ' + (host || 'this site') + ' tried to open ' +
          (destination || 'a new tab') + '.',
        actionLabel: 'Open',
        timeout: 10000,
        /* The same site retrying the same pop-up is one event: the first
         * toast and its action stand, repeats inside the window drop.
         * The asking origin stands in the key: another frame in the
         * same tab asking for the same target is a different event,
         * named for its own site and opened as its own navigation. */
        dedupeKey: 'popup\n' + (openerId || '') + '\n' +
          (initiator || '') + '\n' + target + '\n' + (tabName || ''),
        onAction: function () {
          var existing = tabName ? tabs.findByName(tabName, groupId) : null;
          if (existing) {
            /* An empty address only obtains the named tab; an
             * explicit about:blank navigates it there. */
            if (target !== '') {
              tabs.navigate(existing, webTarget(target, initiator, referrerSource));
            }
            tabs.activate(existing.id);
            return;
          }
          var created = tabs.createTab({
            target: webTarget(target === '' ? 'about:blank' : target,
              initiator, referrerSource),
            active: true,
            openerId: openerTab && !openerTab.closed ? openerId : null,
            origin: 'script',
            name: tabName,
            groupId: groupId,
            /* The pop-up the user lets through stands under the
             * restrictions it would have inherited unblocked,
             * and starts with the opener's session storage as
             * it stands now, as a fresh window.open child's
             * does. */
            sandboxRestrictions: sandboxRestrictions,
            sessionFrom: openerTab && !openerTab.closed
              ? openerTab : null
          });
          /* The child reports back to the opener document standing
           * now, as a fresh window.open child's does. */
          if (created && openerTab && !openerTab.closed) {
            guard.trustCurrentOrigin(openerTab, created);
          }
        }
      });
    }

    function openTab(req) {
      req = req || {};
      /* '' is window.open's empty address: it obtains the named
       * context without navigating one that already stands, and
       * a context it creates starts blank. It is not an address
       * isValidUrl judges; 'about:blank' is, and navigates. */
      if (req.url !== '' && !isValidUrl(req.url)) {
        return { blocked: false, window: null };
      }

      var openerTab = req.opener ? tabs.tabForWindow(req.opener) : null;
      /* Fail closed: a caller the shell cannot place in a tab gets no tab. */
      if (!openerTab || openerTab.closed) return { blocked: true, window: null };
      var source = req.source === 'script' ? 'script' : 'link';
      /* noopener (noreferrer implies it): no opener link, and the tab is
       * not script/link-opened for close purposes either. */
      var noopener = !!(req.noopener || req.noreferrer);
      var name = noopener ? null : normalizeName(req.name);
      var url = String(req.url);
      var sandboxRestrictions =
        normalizeSandboxRestrictions(req.sandboxRestrictions);

      /* A background tab does not pop tabs into the foreground. */
      if (source === 'script' && !isActiveTab(openerTab)) {
        return { blocked: true, window: null };
      }
      /* The origin of the document asking, decoded from its own
       * proxied location by the shell, never the page's claim:
       * the navigation's cookies are judged as a browser judges
       * one that document started. */
      var initiatorOrigin = requestingOrigin(req.opener);
      /* The referrer source is decoded from the asking
       * document's own proxied location by the shell, never
       * the page's claim, as its origin is. */
      var referrer = {
        url: req.noreferrer ? null : requestingUrl(req.opener),
        opaque: !!req.sandboxOpaque
      };
      if (source === 'script' && !allowScriptOpen(openerTab, req.userActivated)) {
        showBlocked(openerTab, url, name, sandboxRestrictions,
          initiatorOrigin, referrer);
        return { blocked: true, window: null };
      }

      /* A named tab is reused, like a named browsing context, but only
       * inside the opener's group. A reused tab keeps the
       * restrictions it was created under, as a browsing
       * context keeps its sandboxing flags; only a tab created
       * here inherits the opener's. */
      var existing = name ? tabs.findByName(name, groupOf(openerTab)) : null;
      if (existing) {
        if (url !== '') {
          tabs.navigate(existing, webTarget(url, initiatorOrigin, referrer));
        }
        if (req.active !== false) tabs.activate(existing.id);
        return { blocked: false,
          window: makeHandle(existing, openerTab, url, req.opener) };
      }

      var tab = tabs.createTab({
        target: webTarget(url === '' ? 'about:blank' : url,
          initiatorOrigin, referrer),
        active: req.active !== false,
        openerId: noopener ? null : openerTab.id,
        origin: noopener ? 'user' : source,
        name: name,
        groupId: noopener ? newGroup() : groupOf(openerTab),
        sandboxRestrictions: sandboxRestrictions,
        /* An auxiliary tab starts with a clone of the opener's
         * session storage, noopener included: the clone is the
         * browsing context's, not the opener link's. */
        sessionFrom: openerTab
      });
      if (!tab) return { blocked: true, window: null }; /* MAX_TABS (toast shown by the shell) */
      /* window.opener.postMessage(msg, '*') in the child reaches
       * the opener document that opened it - the origin in the
       * opener tab at this moment, and no later site. */
      if (!noopener) guard.trustCurrentOrigin(openerTab, tab);
      return { blocked: false,
        window: noopener ? null : makeHandle(tab, openerTab, url, req.opener) };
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
      return tabs.goFromPage(tab, delta);
    }

    function replaceNext(win) {
      var tab = topTabOf(win);
      if (!tab) return false;
      tabs.replaceNext(tab);
      return true;
    }

    function consumeNativeTraverse(win, delta) {
      if (!topTabOf(win)) return false;
      return tabs.consumeNativeTraverse(win, delta);
    }

    function noteHistory(win, type, previousUrl, state, inPopstate) {
      if (type !== 'push' && type !== 'replace') return false;
      var tab = topTabOf(win);
      if (!tab) return false;
      tabs.noteHistory(tab, type,
        typeof previousUrl === 'string' ? previousUrl : null, state,
        inPopstate === true);
      return true;
    }

    /* The state a document starting at `url` begins with, when
     * it loads onto a history entry that has one: { state }, or
     * null. Only the tab's own top document may ask. */
    function initialHistoryState(win, url) {
      var tab = topTabOf(win);
      if (!tab || typeof url !== 'string') return null;
      return tabs.initialHistoryState(tab, url);
    }

    /* The tab's history length as its pages read it: the recorded
     * entries, with a load that has committed in the frame but is
     * not recorded yet stood in as the display stands it in
     * (container.js displayHistory) - past the recorded position
     * for a push, over the entry it replaces otherwise, the
     * entries ahead of a committed push left out as its landing
     * drops them. A same-document fragment step stands counted
     * once the poll records it. Null when win stands in no tab:
     * the patch then answers the frame's own length. */
    function historyLength(win) {
      var tab = win ? tabs.tabForWindow(win) : null;
      if (!tab || tab.closed) return null;
      var committed = Y.tabSyncPoller.committedLoad(tab);
      var index = tab.history.committedIndex();
      if (committed && !(committed.replace && index >= 0)) {
        return index + 2;
      }
      return tab.history.length();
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
      var sandboxRestrictions =
        normalizeSandboxRestrictions(options.sandboxRestrictions);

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
          dedupeKey: 'popup-form\n' + openerTab.id + '\n' +
            (requestingOrigin(options.opener) || '') + '\n' +
            (name || '')
        });
        return { abort: true };
      }
      if (existing) {
        /* The receiving tab needs its Scramjet frame before the form
         * posts into it, so the request is owned by that tab. Check the
         * prefix before bringing the tab forward: a submission that
         * cannot be owned by it stops here, with the opener still in
         * front. */
        var existingPrefix = null;
        try { existingPrefix = tabs.framePrefix(existing); }
        catch (err) { /* judged as no prefix below */ }
        if (!existingPrefix) return abortFormTarget();
        /* A Ctrl-click submission stands in the background: the
         * receiving tab is not brought forward. */
        if (options.active !== false) tabs.activate(existing.id);
        /* The receiving frame is found by its browsing-context
         * name, which the patch keeps equal to the tab's claimed
         * name; the element's own name is that only before the
         * patch has run in it. */
        return { frameName: existing.name || existing.iframe.name, tabId: existing.id, framePrefix: existingPrefix };
      }
      var tab = tabs.createTab({
        target: 'about:blank',
        active: options.active !== false,
        openerId: noopener ? null : openerTab.id,
        origin: noopener ? 'user' : source,
        name: name,
        groupId: noopener ? newGroup() : groupOf(openerTab),
        sandboxRestrictions: sandboxRestrictions,
        /* A form's new tab is an auxiliary tab too: it starts
         * with a clone of the opener's session storage. */
        sessionFrom: openerTab
      });
      if (!tab) return { abort: true }; /* MAX_TABS (toast shown by the shell) */
      var framePrefix = null;
      try { framePrefix = tabs.framePrefix(tab); }
      catch (err) { /* judged as no prefix below */ }
      if (!framePrefix) {
        /* Close the tab just created for this submission instead of
         * leaving a stray blank tab. No trust is granted for a
         * submission that never happened. */
        tabs.close(tab.id);
        return abortFormTarget();
      }
      if (!noopener) guard.trustCurrentOrigin(openerTab, tab);
      return { frameName: tab.iframe.name, tabId: tab.id, framePrefix: framePrefix };
    }

    /* A POST form targeting the tab's own top document by a temporary
     * window.name (scramjet-patch.js) is not the page renaming itself.
     * The note comes just before the set (and just before the
     * restore): it arms the shell to adopt the one set that follows
     * without a registry rename, and resetting the poller's
     * last-seen name makes the poller adopt it the same way. A
     * second note with no set between disarms, which is how the
     * patch unwinds a set that threw. Only the tab's top document
     * may ask. */
    function noteTempWindowName(win) {
      var tab = topTabOf(win);
      if (!tab) return false;
      tab.tempWindowNameArmed = !tab.tempWindowNameArmed;
      tab.lastWindowName = null;
      return true;
    }

    /* The name the tab whose top document win is claims, for the
     * patch's window.name (scramjet-patch.js): the frame's own
     * internal name never reaches the page. */
    function windowName(win) {
      var tab = topTabOf(win);
      return tab && tab.name ? tab.name : '';
    }

    /* The top document set its window.name: the tab's claim moves
     * to it at once, so a named target resolves to this tab
     * without waiting for the name poller. A set a temporary-name
     * note armed is adopted without renaming. The poller's
     * last-seen name follows either way, so it does not report
     * the same change again. */
    function renameWindow(win, name) {
      var tab = topTabOf(win);
      if (!tab || tab.closed) return false;
      var capped = typeof name === 'string'
        ? name.slice(0, C.MAX_WINDOW_NAME) : '';
      if (tab.tempWindowNameArmed) {
        tab.tempWindowNameArmed = false;
        tab.lastWindowName = capped;
        return true;
      }
      tabs.rename(tab, capped);
      tab.lastWindowName = tab.name || '';
      return true;
    }

    /* The real address of the document in `win` right now, decoded
     * from its proxied location, or null when it is not a proxied
     * web page. A nested frame answers for itself, so a
     * subframe's request is attributed to the subframe's site,
     * not the tab's top site; an about: document (srcdoc,
     * about:blank) stands on its embedder, so the walk continues
     * to the nearest proxied ancestor, whose address is its
     * initiator and referrer source as a browser names them.
     * The address comes from decoding the proxied path itself,
     * never from the location as displayed: a location in
     * proxied form that does not decode, and any other page on
     * this app's origin, has no requesting address here -
     * reading its href as a real URL would attribute the
     * request to this app. */
    function requestingUrl(win) {
      try {
        for (var depth = 0; win && depth < 32; depth++) {
          var here = new URL(win.location.href);
          if (here.protocol === 'about:') {
            var parent = win.parent;
            if (!parent || parent === win) return null;
            win = parent;
            continue;
          }
          if (here.origin !== Y.url.appOrigin()) return null;
          var decoded = Y.url.decodeProxyPath(here.pathname, '', '');
          if (!decoded) return null;
          var u = new URL(decoded);
          if (u.protocol !== 'http:' && u.protocol !== 'https:') {
            return null;
          }
          return u.href;
        }
        return null;
      } catch (err) {
        return null;
      }
    }

    /* The asking document's real origin, from the same address.
     * The fragment and query play no part, so neither can change
     * the attribution. */
    function requestingOrigin(win) {
      var url = requestingUrl(win);
      if (!url) return null;
      var origin = new URL(url).origin;
      return origin.length <= MAX_PERMISSION_ORIGIN ? origin : null;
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
        if (typeof feature !== 'string' || !PERMISSION_FEATURE_SET[feature]) return null;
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
       * (common/permission-detail.js) and handed on in canonical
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
    Y.uiMessages.SHORTCUT_ACTIONS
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
     * The opener handle for the tab whose top document `win`
     * is: the same window handle a window.open result stands
     * on (window-handle.js), made for the opener tab with
     * this tab as its holder and no requested address, so no
     * new postMessage trust is named by asking. The patch
     * wraps it in the page-realm facade window.opener stands
     * as, in a window.open result's shape. Only
     * that top document may ask, and only while the opener
     * tab it was opened from still exists; a tab opened with
     * noopener, by the user, or whose opener has closed has
     * no handle.
     *
     * Delivery is the postMessage guard's, in the
     * child-to-opener direction (postmessage-guard.js): an
     * explicit targetOrigin must equal the site origin of
     * the document actually in the opener tab now, and '*'
     * or an omitted targetOrigin delivers only to a trusted
     * origin for that tab, never to whatever site the opener
     * tab has since been navigated to.
     */
    function openerHandle(win) {
      var tab = topTabOf(win);
      if (!tab || tab.closed || !tab.openerId) return null;
      var openerTab = tabs.find ? tabs.find(tab.openerId) : null;
      if (!openerTab || openerTab.closed || openerTab === tab) return null;
      return makeHandle(openerTab, tab, null, win);
    }

    var NOTICE_KINDS = Object.create(null);
    ['clipboard-write', 'fullscreen', 'download-failed',
      'opaque-navigation-blocked', 'dialog-suppressed',
      'plaintext-fragment', 'file-drop-blocked']
      .forEach(function (kind) { NOTICE_KINDS[kind] = 1; });

    /* The one download file-name disposition, from the settings
     * store (common/settings/store.js cleanDownloadFilename, loaded
     * before this file in the container bundle): the name saved
     * here is the name recorded and announced. '' means no usable
     * name; the caller falls back to 'Download'. */
    var cleanDownloadFilename = Y.settings.cleanDownloadFilename;

    /* Page-supplied text as a toast shows it (a file name, a
     * notice's detail): capped at this many characters. */
    var TOAST_TEXT_MAX = 120;

    function toastFilename(filename) {
      return Y.text.truncate(filename, TOAST_TEXT_MAX);
    }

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
        /* Latched below, once the notice is actually shown: a
         * warning the rate limit swallowed must not count as the
         * one showing this origin gets. */
      }
      if (!takeRateSlot(tab, 'noticeTimes')) return false;
      if (req.kind === 'plaintext-fragment') {
        tab.fragmentNoticeOrigin = origin;
      }
      var host = Y.url.hostOf(origin) || origin;
      var detail = '';
      if (typeof req.detail === 'string') {
        /* The same invisible-or-reordering set a page title
         * loses (common/text.js stripControlBidi), not a
         * narrower copy of it: a detail carrying a line
         * separator or a tag character must not reach the
         * toast as a second line or hidden text. */
        detail = Y.text.truncate(
          Y.text.stripControlBidi(req.detail), TOAST_TEXT_MAX);
      }
      var message;
      if (req.kind === 'clipboard-write') {
        message = host + ' copied to your clipboard.';
      } else if (req.kind === 'fullscreen') {
        message = host + ' is now fullscreen. Press Esc to exit.';
      } else if (req.kind === 'opaque-navigation-blocked') {
        message = host + ' tried to open a tab or navigate the top ' +
          'level from an embedded frame, which was blocked.';
      } else if (req.kind === 'dialog-suppressed') {
        if (detail === 'print') {
          message = host + ' tried to print from a background ' +
            'tab, which was suppressed.';
        } else {
          var dialogType = ['alert', 'confirm', 'prompt']
            .indexOf(detail) !== -1 ? detail : 'dialog';
          message = host + ' tried to show a ' + dialogType +
            ' dialog from a background tab, which was suppressed.';
        }
      } else if (req.kind === 'plaintext-fragment') {
        message = 'The part of this address after # is readable in ' +
          'the proxied address (from ' + host + ').';
      } else if (req.kind === 'file-drop-blocked') {
        message = 'Files can\'t be opened in Yoroxy. The dropped ' +
          'file was not opened.';
      } else {
        message = 'Download failed' + (detail ? ': ' + detail : '') +
          ' (from ' + host + '). The file was not saved.';
      }
      /* What the page was stopped from doing, and the
       * readable fragment, warn as the shell's own file-drop
       * warning does; a copy or a fullscreen the user can see
       * happened is plain information. */
      toast({
        message: message,
        kind: req.kind === 'clipboard-write' ||
          req.kind === 'fullscreen' ? undefined : 'warning',
        /* The origin stands in the key: the same notice from
         * another frame in the tab names that frame's site,
         * not the first one's. */
        dedupeKey: 'notice\n' + tab.id + '\n' + origin + '\n' +
          req.kind + '\n' + detail
      });
      return true;
    }

    /* The patch fetched a download through the proxy and hands the
     * blob over: saving it from this document is what makes the
     * browser download it at all, since a download request for the
     * proxied URL bypasses the service worker (scramjet-patch.js
     * startDownload). The blob is the page's, from its own realm, so
     * it is judged by shape, not by instanceof. A download no
     * trusted click started - a synthetic click, however many a
     * page loops through - is saved only within the per-tab rate
     * limit the page notices share, and the excess is refused
     * with a warning: the saving click below is the shell's own,
     * so no browser automatic-download prompt stands in its way,
     * and an uncounted loop would fill the user's downloads
     * folder without a word. A trusted click is the user's own
     * act each time and is not counted. Every download actually
     * saved is recorded in the download list while that feature
     * is on and announced, whoever started it, as a navigation
     * download is: hiding a page-started download from the list
     * would only hide it from the user. The announcement is the
     * start it now is - the file is already in hand, so it is
     * not made for a download that then fails to arrive. The
     * address is kept only when it is an http(s) address on the
     * opener's own origin and never with credentials (the store
     * refuses those). */
    function saveDownload(req) {
      req = req || {};
      var tab = req.opener ? tabs.tabForWindow(req.opener) : null;
      if (!tab || tab.closed) return false;
      var origin = requestingOrigin(req.opener);
      if (!origin) return false;
      var blob = req.blob;
      if (!blob || typeof blob.size !== 'number' ||
          typeof blob.type !== 'string' ||
          typeof blob.arrayBuffer !== 'function') return false;
      if (req.trusted !== true &&
          !takeRateSlot(tab, 'downloadTimes')) {
        toast({
          kind: 'warning',
          message: (Y.url.hostOf(origin) || origin) +
            ' tried to download more files than a page may start ' +
            'on its own, so the extra downloads were blocked.',
          dedupeKey: 'notice\n' + tab.id + '\n' + origin +
            '\ndownload-blocked'
        });
        return false;
      }
      var filename = cleanDownloadFilename(req.filename) || 'Download';
      var objectUrl;
      try {
        objectUrl = URL.createObjectURL(blob);
        var a = global.document.createElement('a');
        a.href = objectUrl;
        a.download = filename;
        (global.document.body || global.document.documentElement)
          .appendChild(a);
        a.click();
        a.remove();
      } catch (err) {
        if (objectUrl) {
          try { URL.revokeObjectURL(objectUrl); } catch (ignore) { /* ignore */ }
        }
        return false;
      }
      /* The browser takes the blob at the click; the object URL is
       * revoked once that task has passed, not in it. */
      setTimeout(function () {
        try { URL.revokeObjectURL(objectUrl); } catch (err) { /* ignore */ }
      }, 0);
      var downloadUrl = null;
      if (typeof req.url === 'string' && req.url.length <= C.MAX_STORED_URL) {
        try {
          var parsedDownload = new URL(req.url);
          if ((parsedDownload.protocol === 'http:' ||
              parsedDownload.protocol === 'https:') &&
              parsedDownload.origin === origin &&
              !parsedDownload.username && !parsedDownload.password) {
            downloadUrl = parsedDownload.href;
          }
        } catch (err) { /* no address kept */ }
      }
      var recorded = !!Y.settings.recordDownload({
        filename: filename,
        url: downloadUrl,
        source: Y.url.hostOf(origin) || origin
      });
      var host = Y.url.hostOf(origin) || origin;
      /* The origin and whether the toast carries its action
       * stand in the key: the same file name from another
       * site, or a showing whose View downloads action the
       * standing one lacks (or the reverse), is not a repeat
       * of it. */
      var hasAction = !!(recorded && shellOpenDownloads);
      toast({
        message: 'Download started: ' + toastFilename(filename) +
          ' (from ' + host + ').',
        dedupeKey: 'notice\n' + tab.id + '\n' + origin +
          '\ndownload\n' + filename + '\n' +
          (hasAction ? 'action' : 'no-action'),
        actionLabel: hasAction ? 'View downloads' : undefined,
        onAction: hasAction
          ? function () { shellOpenDownloads(); } : undefined
      });
      return true;
    }

    /* A navigation that became a download (see the header): the
     * response is the browser's to download, so nothing here saves
     * it - this only records and announces it, and settles the tab
     * the navigation was loading. The settling waits a second: the
     * fetch hook runs before the response reaches the browser, and
     * closing the tab or stopping the frame in that moment could
     * cancel the download the browser has not taken yet. The wait
     * is a plain delay, not a signal that the download started;
     * when it ends the tab is settled only if it still stands as
     * the navigation left it, so a tab the user has since taken
     * elsewhere is left alone. */
    function noteNavigationDownload(req) {
      req = req || {};
      var tab = req.opener ? topTabOf(req.opener) : null;
      if (!tab || tab.closed) return false;
      var url = null;
      if (typeof req.url === 'string' && req.url.length <= C.MAX_STORED_URL) {
        try {
          var parsed = new URL(req.url);
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            url = parsed;
          }
        } catch (err) { /* no address */ }
      }
      if (!url) return false;
      var filename = cleanDownloadFilename(req.filename);
      if (!filename) {
        var segment = url.pathname.split('/').filter(Boolean).pop() || '';
        try { segment = decodeURIComponent(segment); } catch (err) { /* raw */ }
        filename = cleanDownloadFilename(segment);
      }
      filename = filename || 'Download';
      /* Recording and announcing, whoever started the navigation:
       * the browser has taken the file either way, and hiding a
       * page-started download from the list would only hide it
       * from the user. Two bounds keep a page from flooding
       * either: the same address noted again within a second is
       * the same download seen twice (a refresh the browser and
       * the patch both followed, say), not a second one, and a
       * tab's navigation downloads are recorded and announced at
       * most as often as its other notices. The tab settling
       * below runs either way: a download the list does not take
       * still leaves no document behind. */
      var now = performance.now();
      var lastNote = tab.lastNavigationDownload;
      var duplicate = !!lastNote && lastNote.url === url.href &&
        now - lastNote.at < 1000;
      if (!duplicate) {
        tab.lastNavigationDownload = { url: url.href, at: now };
      }
      if (!duplicate && takeRateSlot(tab, 'downloadNoteTimes')) {
        var recorded = !!Y.settings.recordDownload({
          filename: filename,
          /* An address carrying credentials is recorded with
           * no address: the entry stands, the secret does not. */
          url: url.username || url.password ? null : url.href,
          source: Y.url.hostOf(url.origin) || url.origin
        });
        var host = Y.url.hostOf(url.origin) || url.origin;
        var hasAction = !!(recorded && shellOpenDownloads);
        toast({
          message: 'Download started: ' + toastFilename(filename) +
            ' (from ' + host + ').',
          dedupeKey: 'notice\n' + tab.id + '\n' + url.origin +
            '\ndownload\n' + filename + '\n' +
            (hasAction ? 'action' : 'no-action'),
          actionLabel: hasAction ? 'View downloads' : undefined,
          onAction: hasAction
            ? function () { shellOpenDownloads(); } : undefined
        });
      }
      /* A subframe's download lands no document in that frame and
       * leaves the tab's own page standing: nothing to settle. */
      if (req.subframe === true) return true;
      /* A fresh tab the download leaves empty: no history entry
       * has landed, and the tab still stands on the download
       * address itself (its pending destination or its url). The
       * tab is already a web tab on that address by the time the
       * response is noted - not a blank tab on about:blank - so
       * kind and about:blank name nothing here. Judged again when
       * the wait ends, so a tab taken elsewhere in between is
       * neither closed nor stopped. */
      var freshTab = function () {
        return tab.history.snapshot().urls.length === 0 &&
          (tab.pending === url.href || tab.url === url.href);
      };
      var fresh = freshTab();
      /* The load this download belongs to, named by its
       * generation - the navigation token and when it started -
       * not by its address strings: a tab taken elsewhere and
       * back to the same address inside the wait is a different
       * load, and this timer must neither close nor stop it. */
      var navTokenAt = tab.navToken;
      var loadStartedAt = tab.loadStarted;
      setTimeout(function () {
        if (tab.closed || tab.navToken !== navTokenAt ||
            tab.loadStarted !== loadStartedAt) return;
        if (freshTab()) {
          tabs.close(tab.id);
        } else if (!fresh && tab.loadState === 'loading') {
          /* The standing page is loaded; the download took the
           * navigation, nobody stopped it. */
          tabs.stop(tab, 'loaded');
        }
      }, 1000);
      return true;
    }

    /* A navigation answered 204 / 205 (see the header): the
     * browser keeps the standing document, so nothing records
     * or announces - this only settles the tab the navigation
     * was loading, as a navigation download's settling does,
     * with the same wait and the same generation guard: the
     * fetch hook runs before the response reaches the browser,
     * and stopping the frame in that moment could cancel more
     * than the navigation the browser is already abandoning.
     * A fresh tab stands on its blank document, loaded, as a
     * browser tab opened on such a response does. */
    function noteNavigationNoContent(req) {
      req = req || {};
      var tab = req.opener ? topTabOf(req.opener) : null;
      if (!tab || tab.closed) return false;
      var url = null;
      if (typeof req.url === 'string' &&
          req.url.length <= C.MAX_STORED_URL) {
        try {
          var parsed = new URL(req.url);
          if (parsed.protocol === 'http:' ||
              parsed.protocol === 'https:') {
            url = parsed;
          }
        } catch (err) { /* no address */ }
      }
      if (!url) return false;
      if (req.subframe === true) return true;
      var navTokenAt = tab.navToken;
      var loadStartedAt = tab.loadStarted;
      setTimeout(function () {
        if (tab.closed || tab.navToken !== navTokenAt ||
            tab.loadStarted !== loadStartedAt) return;
        if (tab.loadState === 'loading') {
          tabs.stop(tab, 'loaded');
        }
      }, 1000);
      return true;
    }

    /* The tab's top document has (or no longer has) a beforeunload
     * handler. Only the top document reports: a handler in a nested
     * frame does not hold the tab's close. */
    function noteBeforeUnload(req) {
      req = req || {};
      var tab = req.opener ? topTabOf(req.opener) : null;
      if (!tab || tab.closed) return false;
      tab.beforeUnload = req.present === true;
      /* Which document reported: a handler registered while the
       * document was still parsing is reported before its load
       * event, and the load handler's reset must not clear a report
       * that belongs to the document that just loaded. */
      try {
        tab.beforeUnloadDoc = req.present === true
          ? req.opener.document : null;
      } catch (err) { tab.beforeUnloadDoc = null; }
      return true;
    }

    var bridge = { openTab: openTab, closeTabOf: closeTabOf, traverse: traverse, replaceNext: replaceNext, consumeNativeTraverse: consumeNativeTraverse, noteHistory: noteHistory, initialHistoryState: initialHistoryState, historyLength: historyLength, prepareFormTarget: prepareFormTarget, noteTempWindowName: noteTempWindowName, windowName: windowName, renameWindow: renameWindow, requestPermission: requestPermission, permissionState: permissionState, confirmAction: confirmAction, shortcut: shortcut, notify: notify, saveDownload: saveDownload, noteNavigationDownload: noteNavigationDownload, noteNavigationNoContent: noteNavigationNoContent, noteBeforeUnload: noteBeforeUnload, openerHandle: openerHandle };
    /* The functions are frozen with the object: a property hung on
     * one would widen the bridge surface past the pinned keys. */
    Object.keys(bridge).forEach(function (name) {
      Object.freeze(bridge[name]);
    });
    return Object.freeze(bridge);
  }

  Y.createBridgeProxy = createBridgeProxy;
})(window);
