/*
 * Keeps a tab's displayed fields (kind / url / title / back-forward state)
 * in sync with its iframe, and polls to catch changes that fire no event
 * (document.title edits - and, in browsers without a Navigation API,
 * pushState / hashchange).
 *
 * refresh() recomputes the displayed fields and returns whether they
 * changed. It writes no history - recordNavigation() does, called by the tab
 * manager from the frame's load and navigation events - but it does end a
 * load that has run past LOADING_TIMEOUT_MS (clearing the pending state and
 * cancelling a traversal in flight; see tab.lateLoad in tab-model.js).
 * Back / forward availability comes from the history's effective position
 * alone (see tab-history.js), never from the loading state.
 *
 * Displayed URLs are capped at MAX_BRIDGE_URL characters, and the hrefs kept
 * for change detection are keyed the same way: a longer href is kept as a
 * cheap key (its length and a hash of sampled slices, see hrefKey), so a
 * page with an enormous URL cannot pin it on the tab several times over,
 * and polling it never hashes or compares the whole string.
 *
 * The tab's iframe title follows the page title, so assistive technology
 * names the frame after the page in it.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var INTERNAL_TITLES = Y.tabModel.INTERNAL_TITLES;
  var truncate = Y.text.truncate;
  var hash32 = Y.tabHistory.hash32;

  /* How long a fragment step the shell recorded itself suppresses the same
   * step reported back by the navigation event or the poll. */
  var FRAGMENT_RECORDED_MS = 2000;
  var HREF_SAMPLE_CHARS = 64;

  /*
   * The form of an href kept for change detection: itself when short, else
   * a cheap key - its length and the FNV-1a hash of slices sampled at the
   * start, the quarter points and the end. Polling runs several times a
   * second, so a long href is never hashed or compared in full; the price
   * is that a same-document change confined to an unsampled stretch can be
   * missed by the poll. Loads, navigation events and the patch's own
   * pushState reports still record such a step.
   */
  function hrefKey(href) {
    if (typeof href !== 'string' || href.length <= C.MAX_BRIDGE_URL) return href;
    var len = href.length;
    var sample = len + '\n' +
      href.slice(0, HREF_SAMPLE_CHARS) + '\n' +
      href.slice(len >> 2, (len >> 2) + HREF_SAMPLE_CHARS) + '\n' +
      href.slice(len >> 1, (len >> 1) + HREF_SAMPLE_CHARS) + '\n' +
      href.slice((len >> 2) * 3, (len >> 2) * 3 + HREF_SAMPLE_CHARS) + '\n' +
      href.slice(len - HREF_SAMPLE_CHARS);
    return len.toString(36) + '-' + hash32(sample).toString(36);
  }

  /* The frame is named after the page in it. */
  function syncFrameTitle(tab) {
    var title = tab.title || 'Tab content';
    if (tab.iframe && tab.iframe.title !== title) tab.iframe.title = title;
  }

  /* A document title, capped before it is trimmed and stored: titles come
   * from the page and can be arbitrarily long. */
  function titleOf(win) {
    var doc = '';
    try { doc = (win.document.title || '').slice(0, C.MAX_TAB_TITLE + 512).trim(); } catch (err) { /* ignore */ }
    return truncate(doc, C.MAX_TAB_TITLE);
  }

  /*
   * The URL a frame location is recorded as, in full: the identity
   * every same-URL judgement is made on. Internal pages keep their
   * search and fragment for every page name, so the address shown,
   * the history entry and a duplicate all agree.
   */
  function identityUrl(href) {
    var loc = Y.url.fromLocation(href);
    if (loc.kind === 'internal') {
      /* loc.url is the mapped address (a Settings sub-page keeps its
       * path); the raw search of the document is not part of it,
       * except the error page's, which loc.url already carries. */
      return loc.url;
    }
    return loc.url;
  }

  /* The same URL as shown, capped at MAX_BRIDGE_URL. Display only:
   * identity judgements use identityUrl and the history's stored
   * form, never this capped form, which two different URLs can
   * share and one long URL never equals. */
  function displayUrl(href) {
    return truncate(identityUrl(href), C.MAX_BRIDGE_URL);
  }

  /* Recomputes the displayed fields from the iframe. Returns true if
   * changed. `onNameChanged(tab, name)`, when given, is told when the
   * page renamed its own window (window.name = ...): the frame's
   * browsing-context name starts as the iframe's name attribute, which
   * is not the tab's window name, so only a change from the last seen
   * value counts as a rename. */
  function refresh(tab, onNameChanged) {
    var win, href;
    try {
      win = tab.iframe.contentWindow;
      href = win.location.href;
    } catch (err) {
      return false;
    }

    /* A failed proxied load surfaces as the engine's raw plain-text
     * error ("Internal Service Worker Error: ..."). Replace that one
     * document, in place, with a plain-language error and a Reload
     * button; the address and history stay the failed page's. Only a
     * text/plain document starting with that exact prefix is touched. */
    try {
      var doc = win.document;
      if (doc && doc.contentType === 'text/plain' && tab.swErrorHref !== href &&
          doc.body && doc.body.textContent.indexOf('Internal Service Worker Error') === 0) {
        tab.swErrorHref = href;
        doc.title = 'This site can\'t be reached';
        doc.body.innerHTML = '';
        var box = doc.createElement('div');
        box.setAttribute('style', 'font-family:system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:0 24px;color:#202124');
        var h = doc.createElement('h1');
        h.textContent = 'This site can\'t be reached';
        h.setAttribute('style', 'font-size:24px;font-weight:500');
        var para = doc.createElement('p');
        para.textContent = 'The page could not be loaded. Check the address, or reload to try again.';
        para.setAttribute('style', 'color:#5f6368;line-height:1.6');
        var btn = doc.createElement('button');
        btn.textContent = 'Reload';
        btn.setAttribute('style', 'background:#1a73e8;color:#fff;border:0;border-radius:999px;padding:9px 22px;font-size:14px;cursor:pointer');
        btn.addEventListener('click', function () { win.location.reload(); });
        box.appendChild(h); box.appendChild(para); box.appendChild(btn);
        doc.body.appendChild(box);
      }
    } catch (err) { /* ignore */ }

    var nameChanged = false;
    try {
      var winName = win.name;
      if (typeof winName === 'string') {
        /* Only the capped form is kept or compared: a page that sets
         * window.name to an enormous string directly (bypassing the
         * patch's capped setter) must not pin it on the tab, and the
         * registry keeps no more than the cap either, so a change past
         * the cap is not a rename. A temporary POST name and its
         * restoration are adopted the same way (lastWindowName is reset
         * to null for both, see bridge-proxy.js noteTempWindowName):
         * the capped adoption compares equal on the next poll, so no
         * spurious rename follows either way. */
        var seenName = winName.slice(0, C.MAX_WINDOW_NAME);
        if (tab.lastWindowName === null) {
          tab.lastWindowName = seenName;
        } else if (seenName !== tab.lastWindowName) {
          tab.lastWindowName = seenName;
          nameChanged = true;
          if (onNameChanged) onNameChanged(tab, seenName);
        }
      }
    } catch (err) { /* ignore */ }

    var kind, url, title, internalName = null;

    /* Unchanged href, nothing pending: kind / url / internalName cannot have
     * moved, so only the title and back / forward state are re-read. */
    if (!tab.pending && !tab.loading && hrefKey(href) === tab.lastRefreshHref && tab.url) {
      var lightTitle = tab.title;
      if (tab.kind === 'web') {
        lightTitle = titleOf(win) || (Y.url.hostOf(tab.url) || 'Untitled');
      }
      var lightBack = tab.history.canGoBack();
      var lightForward = tab.history.canGoForward();
      var lightChanged = nameChanged || tab.title !== lightTitle || tab.canGoBack !== lightBack ||
        tab.canGoForward !== lightForward;
      tab.title = lightTitle;
      if (tab.kind === 'web') tab.history.setTitle(lightTitle);
      tab.canGoBack = lightBack;
      tab.canGoForward = lightForward;
      syncFrameTitle(tab);
      return lightChanged;
    }

    var loadingTimedOut = false;
    if (tab.loading && performance.now() - tab.loadStarted > C.LOADING_TIMEOUT_MS) {
      /* Give up waiting, but remember what was pending: if the load does
       * arrive later, the manager records it as this navigation (a new
       * entry, or the traversal target it was heading for) instead of
       * guessing from the browser's report. */
      tab.lateLoad = tab.pending ? {
        url: tab.pending,
        targetIndex: tab.history.pendingIndex()
      } : null;
      tab.loading = false;
      tab.loadState = 'failed';
      tab.pending = null;
      tab.pendingKind = null;
      tab.pendingTitle = null;
      tab.pendingInternal = null;
      tab.history.cancelTraversal();
      tab.traversalToken = (tab.traversalToken || 0) + 1;
      /* The shell tells the user the load timed out and offers a
       * retry; the flag is consumed there (container.js). */
      tab.loadTimeoutNotice = true;
      loadingTimedOut = true;
    }

    if (tab.pending) {
      kind = tab.pendingKind;
      url = tab.pending;
      title = tab.pendingTitle;
      internalName = tab.pendingInternal;
    } else {
      var loc = Y.url.fromLocation(href);
      kind = loc.kind;
      url = displayUrl(href);
      if (kind === 'internal') {
        internalName = loc.name;
        title = (loc.name === 'settings' && loc.path &&
          Y.tabModel.SETTINGS_TITLES[loc.path]) ||
          INTERNAL_TITLES[loc.name] || 'Untitled';
      } else if (kind === 'blank') {
        title = 'Untitled';
      } else {
        title = titleOf(win) || (tab.loading ? 'Loading…' : (Y.url.hostOf(url) || 'Untitled'));
      }
    }

    var canBack = tab.history.canGoBack();
    var canForward = tab.history.canGoForward();

    var changed = nameChanged || loadingTimedOut || tab.kind !== kind || tab.url !== url || tab.title !== title ||
      tab.internalName !== internalName || tab.canGoBack !== canBack ||
      tab.canGoForward !== canForward;
    tab.kind = kind;
    tab.url = url;
    tab.title = title;
    if (kind === 'web' && !tab.pending) tab.history.setTitle(title);
    tab.internalName = internalName;
    tab.canGoBack = canBack;
    tab.canGoForward = canForward;
    tab.lastRefreshHref = tab.pending ? null : hrefKey(href);
    syncFrameTitle(tab);
    return changed;
  }

  /* The Navigation API key of the entry the frame is on, or null. */
  function currentKey(win) {
    try {
      var nav = win.navigation;
      return nav && nav.currentEntry ? nav.currentEntry.key || null : null;
    } catch (err) {
      return null;
    }
  }

  /*
   * What the browser says a just-loaded document replaced or pushed, when that
   * can be believed. In a window that records no session history for the frame
   * (the about:blank window the launcher opens) every load is reported as a
   * 'replace' and the frame has a single entry, so nothing is believed there:
   * undefined means "treat it as a new entry".
   */
  function loadType(win) {
    try {
      var nav = win.navigation;
      if (!nav || !nav.activation || nav.entries().length < 2) return undefined;
      var type = nav.activation.navigationType;
      return type === 'replace' || type === 'reload' || type === 'traverse' ? type : undefined;
    } catch (err) {
      return undefined;
    }
  }

  /*
   * Feeds the URL the frame has settled on to the tab's history. Does
   * nothing while a navigation is pending or the page is loading - the load
   * event records the final URL.
   *
   *   source  'load'  a document was loaded (load event): a new document
   *           'event' the Navigation API reported a same-document change;
   *                   `type` is its navigationType
   *           'poll'  the poller saw the URL change without a load (no
   *                   Navigation API): a same-document change
   *
   * See tab-history.js for what each type does to the stack.
   */
  function recordNavigation(tab, type, source) {
    if (tab.pending || tab.loading) {
      /* A same-document step reported while a shell web navigation is
       * still waiting for the controller - its load has not been handed
       * to the frame (tab.navStartedToken, tab-manager.js) - is the
       * page's own navigation (pushState, a hash link) or a native
       * traversal landing, not the delayed load's outcome. It supersedes
       * that load: the token is invalidated (tokens are positive, so 0
       * can never be reissued to a later navigation and revive the stale
       * one) and the pending state is cleared, so the step is recorded
       * below as the navigation it is and the delayed load, when the
       * controller finally starts, finds itself superseded and does not
       * overwrite the page. */
      if (source === 'load' || !tab.pending || tab.pendingKind !== 'web' ||
          tab.navStartedToken === tab.navToken) return;
      tab.navToken = 0;
      tab.awaiting = false;
      tab.wantBlank = false;
      tab.loading = false;
      tab.loadState = 'loaded';
      tab.pending = null;
      tab.pendingKind = null;
      tab.pendingTitle = null;
      tab.pendingInternal = null;
      tab.lateLoad = null;
    }
    var win, href;
    try {
      win = tab.iframe.contentWindow;
      href = win.location.href;
    } catch (err) { return; }
    var url = identityUrl(href);
    var urlKey = Y.tabHistory.storedKey(url);
    /* A fragment step the shell recorded itself is also reported by the
     * navigation event or seen by the poll; recording it again would add a
     * duplicate entry. A pushState report ('note') is a distinct entry even
     * for the same URL, so it is never suppressed this way. */
    if ((source === 'event' || source === 'poll') && tab.fragmentRecorded &&
        urlKey === tab.fragmentRecorded.url &&
        performance.now() - tab.fragmentRecorded.at < FRAGMENT_RECORDED_MS) {
      tab.fragmentRecorded = null;
      return;
    }
    /* While a Back / Forward step is in flight, a report of another URL is
     * the page navigating on its own (pushState, replaceState, its own
     * history move, a poll seeing a new URL): the step is abandoned and the
     * report is recorded as the navigation it is, not as the step's
     * outcome. The step's timer is made stale with its generation. A report
     * of the step's own URL settles it below. */
    if (source !== 'load' && tab.history.pendingIndex() !== -1 &&
        !tab.history.matchesPending(url)) {
      /* A poll still seeing the committed entry's URL is the step not
       * having landed yet, not a navigation: the step's own fallback
       * decides when the native move did not take. */
      if (source === 'poll' && tab.history.matchesCurrent(url)) return;
      tab.history.cancelTraversal();
      tab.traversalToken = (tab.traversalToken || 0) + 1;
    }
    /* A poll that sees the URL already current records nothing: the poll
     * only notices that the raw href moved, and a pushState to that URL was
     * already reported synchronously by the patch ('note'), which is the
     * report that makes a same-URL entry. Recording the poll as well would
     * duplicate the entry. */
    if (source === 'poll' && tab.history.pendingIndex() === -1 &&
        tab.history.matchesCurrent(url)) return;
    var sameDocument = source === 'event' || source === 'poll' || source === 'note';
    tab.history.observe(url, {
      type: source === 'load' && type === undefined ? loadType(win) : type,
      sameDocument: sameDocument,
      key: currentKey(win),
      title: titleOf(win)
    });
  }

  /*
   * The patch reports pushState / replaceState (proxied documents have no
   * Navigation API to tell them apart). The frame's URL is read synchronously
   * here, while it is the URL that call produced, and observed at once.
   */
  function noteHistory(tab, type) {
    if (tab.closed || (type !== 'push' && type !== 'replace')) return;
    recordNavigation(tab, type, 'note');
  }

  /*
   * Starts the poll. The active tab is refreshed every SYNC_ACTIVE_MS, the
   * others every SYNC_BACKGROUND_MS. `onChanged(tab)` runs when a refresh
   * changed something. Returns the interval id (pass to clearInterval).
   */
  function startSyncPoller(getTabs, getActiveId, onChanged, onNameChanged) {
    var tickCount = 0;
    var ratio = Math.max(1, Math.round(C.SYNC_BACKGROUND_MS / C.SYNC_ACTIVE_MS));
    return setInterval(function () {
      if (document.hidden) return;
      tickCount++;
      var background = tickCount % ratio === 0;
      var activeId = getActiveId();
      getTabs().forEach(function (tab) {
        if (tab.id !== activeId && !background) return;
        /* A delayed shell web navigation (pending, load not yet handed to
         * the frame) does not stop the poll: a page-started same-document
         * step in the meantime must still be seen, so it can supersede
         * the delayed load (recordNavigation). The baseline href is the
         * one the frame showed when the navigation was requested
         * (tab-navigation.js). */
        var delayedWebNav = tab.pending && tab.pendingKind === 'web' &&
          tab.navStartedToken !== tab.navToken;
        if (!tab.navigationEvents && tab.kind === 'web' &&
            (delayedWebNav || (!tab.pending && !tab.loading))) {
          /* Only a changed href can be a new same-document entry; an
           * unchanged one (the common background case) needs no URL parse.
           * Internal and blank pages never gain entries this way. */
          var href = null;
          try { href = tab.iframe.contentWindow.location.href; } catch (err) { /* ignore */ }
          var key = hrefKey(href);
          if (href !== null && key !== tab.lastPolledHref && href !== 'about:blank' &&
              Y.url.fromLocation(href).kind === 'web') {
            recordNavigation(tab, undefined, 'poll');
          }
          tab.lastPolledHref = key;
        }
        if (refresh(tab, onNameChanged)) onChanged(tab);
      });
    }, C.SYNC_ACTIVE_MS);
  }

  Y.tabSyncPoller = {
    refresh: refresh,
    identityUrl: identityUrl,
    hrefKey: hrefKey,
    recordNavigation: recordNavigation,
    noteHistory: noteHistory,
    startSyncPoller: startSyncPoller
  };
})(window);
