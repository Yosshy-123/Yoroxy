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
 *                                 -> { frameName, tabId, framePrefix } | { abort } | null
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
   * deps: { tabs, activation?, toast?(options) }
   *   activation: () => true | false | null  (replaceable for tests)
   */
  function createBridgeProxy(deps) {
    var tabs = deps.tabs;
    var activation = deps.activation || browserActivation;
    var toast = deps.toast || function () {};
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

    function isActiveTab(tab) {
      return tabs.getActive() === tab;
    }

    /* Names are exact: link / form targets are trimmed by the patch (as
     * browsers trim the target attribute), window.open names are not. */
    function normalizeName(name) {
      if (typeof name !== 'string') return null;
      /* The same 200-character cap the registry applies to w.name =. */
      name = name.slice(0, 200);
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
      var now = Date.now();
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
      toast({
        message: 'Pop-up blocked: ' + (host || 'this site') + ' tried to open a new tab.',
        actionLabel: 'Open',
        timeout: 10000,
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
        groupId: groupOf(openerTab)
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

    function prepareFormTarget(options) {
      options = options || {};
      var openerTab = options.opener ? tabs.tabForWindow(options.opener) : null;
      if (!openerTab || openerTab.closed) return null;
      var source = options.source === 'script' ? 'script' : 'link';
      var noopener = !!(options.noopener || options.noreferrer);
      var name = noopener ? null : normalizeName(options.name);

      /* Reusing a named tab and a user-submitted form are not pop-ups;
       * only a script creating a fresh tab passes the gate. A blocked
       * form gets a notice without an action: opening the action URL as
       * a plain navigation would not submit anything. */
      var existing = name ? tabs.findByName(name, groupOf(openerTab)) : null;
      if (!existing && source === 'script' &&
          (!isActiveTab(openerTab) || !allowScriptOpen(openerTab, options.userActivated))) {
        toast({
          message: 'Pop-up blocked: a form submission to a new tab was blocked.',
          timeout: 10000
        });
        return null;
      }
      if (existing) {
        tabs.activate(existing.id);
        return { frameName: existing.iframe.name, tabId: existing.id, framePrefix: tabs.framePrefix(existing) };
      }
      var tab = tabs.createTab({
        target: 'about:blank',
        active: true,
        openerId: noopener ? null : openerTab.id,
        origin: noopener ? 'user' : source,
        name: name,
        groupId: groupOf(openerTab)
      });
      if (!tab) return null;
      /* The receiving tab needs its Scramjet frame before the form posts
       * into it, so the request is owned by that tab. Without a prefix
       * the submission cannot be owned by it: close the tab just created
       * for it instead of leaving a stray blank tab, and tell the patch
       * to stop the submission. */
      var framePrefix = tabs.framePrefix(tab);
      if (!framePrefix) {
        tabs.close(tab.id);
        return { abort: true };
      }
      return { frameName: tab.iframe.name, tabId: tab.id, framePrefix: framePrefix };
    }

    return Object.freeze({ openTab: openTab, closeTabOf: closeTabOf, traverse: traverse, replaceNext: replaceNext, consumeNativeTraverse: consumeNativeTraverse, noteHistory: noteHistory, prepareFormTarget: prepareFormTarget });
  }

  Y.createBridgeProxy = createBridgeProxy;
})(window);
