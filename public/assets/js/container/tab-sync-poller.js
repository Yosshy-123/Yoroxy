/*
 * Keeps a tab's displayed fields (kind / url / title / back-forward state)
 * in sync with its iframe, and polls to catch changes that fire no event
 * (document.title edits - and, in browsers without a Navigation API,
 * pushState / hashchange).
 *
 * refresh() recomputes the displayed fields and returns whether they
 * changed. A load that has committed in the frame is shown at
 * its committed address with Back / Forward measured from it,
 * though its entry is recorded only when a step, a duplicate
 * or a close needs the position (recordCommittedLoad): a
 * document that replaces itself before its load event must
 * not become an entry of its own. It ends a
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
  var clearPending = Y.tabModel.clearPending;
  var truncate = Y.text.truncate;
  var stripControlBidi = Y.text.stripControlBidi;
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
   * from the page and can be arbitrarily long. Control and
   * bidi-override characters come off here, as they do from a
   * stored title, so the tab, its tooltip, history and
   * suggestions all show the title that is recorded. */
  function titleOf(win) {
    var doc = '';
    try { doc = (win.document.title || '').slice(0, C.MAX_TAB_TITLE + 512); } catch (err) { /* ignore */ }
    return truncate(stripControlBidi(doc).trim(), C.MAX_TAB_TITLE);
  }

  /*
   * The URL a frame location is recorded as, in full: the identity
   * every same-URL judgement is made on. Internal pages keep their
   * search and fragment for every page name, so the address shown,
   * the history entry and a duplicate all agree. Null when the
   * location is a proxied form that does not decode (malformed, or
   * past the codec's length cap - a very long real URL): loc.url
   * there is this app's own proxied URL, and returning it would
   * record, display and reopen the proxied form as if it were the
   * page's address. Callers refuse on null instead.
   */
  function identityUrl(href) {
    /* loc.url is the mapped address (a Settings sub-page keeps its
     * path); the raw search of the document is not part of it,
     * except the error page's, which loc.url already carries. */
    var loc = Y.url.fromLocation(href);
    return loc.undecodable ? null : loc.url;
  }

  /* The same URL as shown, capped at MAX_BRIDGE_URL. Display only:
   * identity judgements use identityUrl and the history's stored
   * form, never this capped form, which two different URLs can
   * share and one long URL never equals. An undecodable location
   * shows as '' - no address is known, and the proxied form must
   * not stand in for it. */
  /* The initiator origin a proxied href was written with, in
   * codec form in its $io parameter, or null where it names
   * none (an address-bar navigation, an internal page): the
   * entry a landing makes records it, so a step back to that
   * entry carries cookies as the navigation that made it did. */
  function initiatorOfHref(href) {
    try {
      var io = new URL(href).searchParams.get('$io');
      if (!io || io.charAt(0) !== '~') return null;
      var origin = new URL(Y.urlCodec.decode(io)).origin;
      return /^https?:$/.test(new URL(origin).protocol) ? origin : null;
    } catch (err) {
      return null;
    }
  }

  /* The initiator of a loading document's first entry, recorded
   * from its pushState / replaceState before the commit was
   * seen: the frame's href by then names the document itself,
   * not the navigation that brought it. A shell navigation
   * names its initiator on the tab; a page-started one was
   * started by the document on the committed entry. */
  function initialEntryInitiator(tab) {
    if (tab.pending) return tab.pendingInitiatorOrigin || null;
    try {
      var snap = tab.history.snapshot();
      var url = snap.urls[tab.history.committedIndex()];
      return url ? new URL(url).origin : null;
    } catch (err) {
      return null;
    }
  }

  function displayUrl(href) {
    return truncate(identityUrl(href), C.MAX_BRIDGE_URL);
  }

  /*
   * The tab's whole current address, for an operation that needs
   * all of it (copy, bookmark, duplicate, an undo snapshot, the
   * saved session): tab.url itself while it is under the display
   * cap, else the frame's identity URL read back and checked
   * against the capped form. Null when the whole address cannot be
   * had - a navigation still pending (the frame still shows the
   * page being left, so its identity is not the destination), or
   * a frame that no longer shows what tab.url names - so the
   * caller refuses instead of using the capped form as if it were
   * the address.
   */
  function fullUrl(tab) {
    if (!tab || tab.closed || typeof tab.url !== 'string' || !tab.url) {
      return null;
    }
    if (tab.url.length < C.MAX_BRIDGE_URL) return tab.url;
    if (tab.pending) return null;
    var identity;
    try {
      identity = identityUrl(tab.iframe.contentWindow.location.href);
    } catch (err) {
      return null;
    }
    return identity !== null && identity.length >= C.MAX_BRIDGE_URL &&
      identity.slice(0, C.MAX_BRIDGE_URL) === tab.url ? identity : null;
  }

  /*
   * The navigation descriptor that reopens what the tab is on, in
   * full: a web address whole (fullUrl), an internal page with its
   * section, search and fragment, or blank. Null when the whole
   * form cannot be had (see fullUrl), so the caller refuses rather
   * than reopening a capped form. A pending destination under the
   * cap is its own descriptor; a pending error page keeps only its
   * name in the pending state, so its descriptor is read from the
   * frame when the error page has already arrived there.
   */
  function descriptorOf(tab) {
    if (!tab || tab.closed) return null;
    if (tab.pending) {
      if (tab.pendingInternal !== 'error') {
        if (typeof tab.pending !== 'string' ||
            tab.pending.length >= C.MAX_BRIDGE_URL) return null;
        var pendingDesc = Y.url.resolve(tab.pending, null);
        return pendingDesc.kind === 'none' ? null : pendingDesc;
      }
    } else if (tab.kind === 'web') {
      /* The frame must still be on a decodable web page: a stale
       * record over an internal page, or a proxied form past the
       * codec cap, is refused rather than reopened as tab.url. */
      var frameLoc;
      try {
        frameLoc = Y.url.fromLocation(tab.iframe.contentWindow.location.href);
      } catch (err) {
        return null;
      }
      if (frameLoc.kind !== 'web' || frameLoc.undecodable) return null;
      var full = fullUrl(tab);
      return full ? { kind: 'web', url: full, via: 'url' } : null;
    } else if (tab.kind === 'blank') {
      return { kind: 'blank' };
    }
    var href;
    try {
      href = tab.iframe.contentWindow.location.href;
    } catch (err) {
      return null;
    }
    var loc = Y.url.fromLocation(href);
    if (loc.kind === 'blank') return { kind: 'blank' };
    if (loc.kind !== 'internal') {
      /* The frame's kind must be the tab's: an internal tab whose
       * frame has moved to a web page (or the reverse, above) is
       * not reopened as the other kind from a stale record. An
       * undecodable web location refuses through fullUrl. */
      if (tab.pending || tab.kind !== 'web' || loc.kind !== 'web') return null;
      var webFull = fullUrl(tab);
      return webFull ? { kind: 'web', url: webFull, via: 'url' } : null;
    }
    if (tab.pending && tab.pendingInternal !== loc.name) return null;
    if (loc.name === 'settings' && loc.path) {
      /* loc.url carries the section and the rest of the search. */
      return Y.url.resolve(loc.url, null);
    }
    var parsed;
    try {
      parsed = new URL(href);
    } catch (err) {
      return null;
    }
    return { kind: 'internal', name: loc.name,
      search: parsed.search, hash: parsed.hash };
  }

  /*
   * Records a load that has committed in the frame - a new
   * document standing on the pending destination, or on an
   * address of its own for a page-started load - before its load
   * event, so the history position, Back / Forward and the
   * address bar name the same page while it loads: Back during
   * the load steps from the committed entry, not from the page
   * before it. A load that has not committed (the old document
   * still stands) and a reload (its entry already stands)
   * record nothing here; their load event records them. The
   * document is marked loadPushDoc, so a pushState during the
   * rest of the load records its step and the load event only
   * brings the title. Returns whether it recorded.
   */
  function recordCommittedLoad(tab) {
    if (!tab || tab.closed || tab.loadState !== 'loading' || tab.reloadLoad) {
      return false;
    }
    var win, doc, href;
    try {
      win = tab.iframe.contentWindow;
      doc = win.document;
      href = win.location.href;
    } catch (err) { return false; }
    if (!doc || doc === tab.recordedDoc || doc === tab.loadPushDoc ||
        href === 'about:blank') return false;
    var identity = identityUrl(href);
    if (!identity) return false;
    if (tab.loadPushDoc &&
        ((tab.replaceNextAt &&
          performance.now() - tab.replaceNextAt < C.LOADING_TIMEOUT_MS) ||
          loadType(win) === 'replace')) {
      /* A document of this load already recorded its entry and
       * said the next load replaces it (location.replace, a
       * meta refresh): the replacing document stands on that
       * entry, not a new one. */
      tab.loadPushDoc = doc;
      if (tab.pending) tab.committedLoadDoc = doc;
      tab.history.observe(identity, {
        type: 'replace', title: titleOf(win),
        initiatorOrigin: initiatorOfHref(href)
      });
      return true;
    }
    var loc = Y.url.fromLocation(href);
    if (loc.kind === 'blank') return false;
    if (tab.pending) {
      var pendingMatches =
        truncate(identity, C.MAX_BRIDGE_URL) === tab.pending ||
        (tab.pendingInternal && loc.kind === 'internal' &&
          loc.name === tab.pendingInternal);
      if (!pendingMatches &&
          (!tab.recordedDoc || tab.history.matchesCurrent(identity))) {
        /* Not the pending destination standing in the frame: a
         * redirect that committed stands on its own address and
         * is recorded below, but a tab that has had no document
         * yet may still show a pooled frame's old page, which
         * is not an entry of this tab. */
        return false;
      }
    } else if (tab.history.matchesCurrent(identity)) {
      return false;
    }
    tab.loadPushDoc = doc;
    if (tab.pending) tab.committedLoadDoc = doc;
    var title = titleOf(win);
    if (tab.history.pendingIndex() !== -1 &&
        (tab.history.matchesPending(identity) ||
          (tab.pending && !tab.history.matchesCurrent(identity) &&
            truncate(tab.history.pendingUrl(), C.MAX_BRIDGE_URL) ===
              tab.pending))) {
      /* A step across documents, committed - on its entry's
       * address, or on the address that entry redirected to:
       * it settles on its entry now, keeping that entry's
       * state and the entries ahead of it. */
      tab.history.observe(identity, { type: 'traverse', title: title });
      return true;
    }
    if (tab.restoreEntry && tab.pending &&
        truncate(tab.restoreEntry.url, C.MAX_BRIDGE_URL) === tab.pending &&
        !tab.history.matchesCurrent(identity)) {
      /* A duplicate or reopen whose first load redirected: the
       * entry it starts from stands at the redirected address. */
      tab.history.observe(identity, {
        type: 'replace', title: title, state: tab.restoreEntry.state,
        keepInitiator: true
      });
      return true;
    }
    if (tab.restoreEntry && tab.history.matchesCurrent(identity) &&
        Y.tabHistory.storedKey(identity) ===
          Y.tabHistory.storedKey(tab.restoreEntry.url)) {
      /* A duplicate or reopen loading onto the entry it starts
       * from: that entry stands, in this document now. */
      tab.history.observe(identity, {
        type: 'replace', title: title, state: tab.restoreEntry.state,
        keepInitiator: true
      });
      return true;
    }
    var replace = (tab.replaceNavToken &&
        tab.replaceNavToken === tab.navToken) ||
      (tab.replaceNextAt &&
        performance.now() - tab.replaceNextAt < C.LOADING_TIMEOUT_MS);
    var navType = loadType(win);
    var type = replace || navType === 'replace' ? 'replace'
      : tab.pending ? 'push' : navType || 'push';
    tab.history.observe(identity, {
      type: type, entry: true, title: title,
      initiatorOrigin: initiatorOfHref(href),
      state: tab.restoreEntry &&
        Y.tabHistory.storedKey(identity) ===
          Y.tabHistory.storedKey(tab.restoreEntry.url)
        ? tab.restoreEntry.state : undefined
    });
    return true;
  }

  /*
   * The load that has committed in the frame but whose entry is
   * not recorded yet, for a display that names where the tab
   * stands (the History page, the Back / Forward list):
   * { url, title, replace }, or null. Recording is not brought
   * forward for a display - a document that replaces itself
   * before its load event must not become an entry of its own
   * (recordCommittedLoad) - so the display stands the committed
   * address in itself: past the recorded position, or over the
   * entry it replaces or steps to (replace). A reload records
   * nothing new and its entry already stands, and a load whose
   * document already recorded its entry (loadPushDoc) stands in
   * the history as it is; neither is named here. The old
   * document still standing is the recorded document and names
   * nothing, as in refresh.
   */
  function committedLoad(tab) {
    if (!tab || tab.closed || tab.loadState !== 'loading' ||
        tab.reloadLoad) return null;
    var win, doc, href;
    try {
      win = tab.iframe.contentWindow;
      doc = win.document;
      href = win.location.href;
    } catch (err) { return null; }
    if (!doc || doc === tab.recordedDoc || doc === tab.loadPushDoc ||
        href === 'about:blank') return null;
    var identity = identityUrl(href);
    if (!identity) return null;
    var loc = Y.url.fromLocation(href);
    if (loc.kind === 'blank') return null;
    if (tab.pending) {
      if (!(truncate(identity, C.MAX_BRIDGE_URL) === tab.pending ||
          (tab.recordedDoc && !tab.history.matchesCurrent(identity)) ||
          (tab.pendingInternal && loc.kind === 'internal' &&
            loc.name === tab.pendingInternal))) return null;
    } else if (tab.history.matchesCurrent(identity)) {
      return null;
    }
    var replace = tab.history.pendingIndex() !== -1 ||
      (tab.replaceNavToken && tab.replaceNavToken === tab.navToken) ||
      (tab.replaceNextAt &&
        performance.now() - tab.replaceNextAt < C.LOADING_TIMEOUT_MS) ||
      (!tab.pending && loadType(win) === 'replace') ||
      (tab.restoreEntry && tab.pending &&
        truncate(tab.restoreEntry.url, C.MAX_BRIDGE_URL) === tab.pending);
    return { url: identity, title: titleOf(win), replace: !!replace };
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
        /* A document with no patch in it (an internal page, a
         * blank tab) reads the frame element's internal name as
         * its window.name, and the controller renames that
         * element on navigation: that name is the shell's, not
         * a page rename, and is adopted without one. A proxied
         * page reads its claimed name instead (the patch's
         * window.name), which this never matches by accident
         * unless the page claimed the internal name itself, a
         * claim the bridge has already recorded. */
        if (tab.lastWindowName === null ||
            (tab.iframe && seenName === tab.iframe.name)) {
          tab.lastWindowName = seenName;
        } else if (seenName !== tab.lastWindowName) {
          tab.lastWindowName = seenName;
          nameChanged = true;
          if (onNameChanged) onNameChanged(tab, seenName);
        }
      }
    } catch (err) { /* ignore */ }

    var kind, url, title, internalName = null;
    var urlTruncated;

    /* Unchanged href, nothing pending: kind / url / internalName cannot have
     * moved, so only the title and back / forward state are re-read. */
    if (!tab.pending && tab.loadState !== 'loading' && hrefKey(href) === tab.lastRefreshHref && tab.url) {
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
    if (tab.loadState === 'loading' && performance.now() - tab.loadStarted > C.LOADING_TIMEOUT_MS) {
      /* Give up waiting, but remember what was pending: if the load does
       * arrive later, the manager records it as this navigation (a new
       * entry, or the traversal target it was heading for) instead of
       * guessing from the browser's report. */
      tab.lateLoad = tab.pending ? {
        url: tab.pending,
        targetIndex: tab.history.pendingIndex(),
        /* The replacement intent moves with the timed-out load,
         * named by that load's token: the manager honours it
         * only while that token still stands, so a Stop, reload,
         * superseding navigation or traversal in between (each
         * advances the token or drops the late load) cannot
         * lend it to a different landing. A mark naming any
         * other token is not this load's and is not carried. */
        replaceToken: tab.replaceNavToken === tab.navToken
          ? tab.replaceNavToken : 0
      } : null;
      tab.replaceNavToken = 0;
      tab.loadState = 'failed';
      /* Whether this load left a beforeunload document: the timeout
       * notice must not claim a page is still loading when the user
       * may have chosen to stay on it. */
      tab.loadTimeoutBeforeUnload = !!tab.pendingBeforeUnload;
      clearPending(tab);
      tab.replaceNextAt = 0;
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
      urlTruncated = !!tab.pendingUrlTruncated;
      title = tab.pendingTitle;
      internalName = tab.pendingInternal;
      /* A load that committed on another address than the
       * pending one (a redirect, or a pushState during the
       * load) stands at that address: the address bar names
       * it, not the destination it replaced.
       * The old document still standing (a load not committed,
       * or one a beforeunload handler may have cancelled) is
       * the recorded document and names nothing here. */
      var frameDoc = null;
      try { frameDoc = win.document; } catch (err) { /* ignore */ }
      if (tab.loadState === 'loading' && frameDoc &&
          (frameDoc === tab.loadPushDoc ||
            frameDoc === tab.committedLoadDoc ||
            (tab.recordedDoc && frameDoc !== tab.recordedDoc)) &&
          href !== 'about:blank') {
        var committedLoc = Y.url.fromLocation(href);
        var committedIdentity = identityUrl(href);
        if (committedIdentity && committedLoc.kind !== 'blank' &&
            truncate(committedIdentity, C.MAX_BRIDGE_URL) !== tab.pending &&
            !(tab.pendingInternal && committedLoc.kind === 'internal' &&
              committedLoc.name === tab.pendingInternal)) {
          kind = committedLoc.kind;
          url = displayUrl(href);
          urlTruncated = committedIdentity.length > C.MAX_BRIDGE_URL;
          internalName = committedLoc.kind === 'internal'
            ? committedLoc.name : null;
          title = kind === 'internal'
            ? ((internalName === 'settings' && committedLoc.path &&
                Y.tabModel.SETTINGS_TITLES[committedLoc.path]) ||
              INTERNAL_TITLES[internalName] || 'Untitled')
            : (titleOf(win) || 'Loading…');
        } else if (committedIdentity && kind === 'web') {
          /* The load committed on the pending address itself:
           * its document's title stands, not the pending
           * 'Loading…' (or the page being left, when a
           * beforeunload handler held the title back). */
          title = titleOf(win) || title;
        }
      }
    } else {
      var loc = Y.url.fromLocation(href);
      kind = loc.kind;
      url = displayUrl(href);
      var identity = identityUrl(href);
      urlTruncated = !!identity && identity.length > C.MAX_BRIDGE_URL;
      if (kind === 'internal') {
        internalName = loc.name;
        title = (loc.name === 'settings' && loc.path &&
          Y.tabModel.SETTINGS_TITLES[loc.path]) ||
          INTERNAL_TITLES[loc.name] || 'Untitled';
      } else if (kind === 'blank') {
        title = 'Untitled';
      } else {
        title = titleOf(win) || (tab.loadState === 'loading' ? 'Loading…' : (Y.url.hostOf(url) || 'Untitled'));
      }
    }

    var canBack = tab.history.canGoBack();
    var canForward = tab.history.canGoForward();
    if (tab.loadState === 'loading' && !tab.reloadLoad &&
        tab.history.pendingIndex() === -1) {
      /* A load that committed in the frame stands one entry
       * past the recorded position (its entry is recorded when
       * a step needs it, above): Back reaches the recorded
       * entry and nothing is ahead, unless the load replaces
       * that entry. */
      var loadDoc = null;
      try { loadDoc = win.document; } catch (err) { /* ignore */ }
      var loadIdentity = identityUrl(href);
      if (loadDoc && loadDoc !== tab.recordedDoc &&
          loadDoc !== tab.loadPushDoc && href !== 'about:blank' &&
          loadIdentity &&
          (tab.pending
            ? truncate(loadIdentity, C.MAX_BRIDGE_URL) === tab.pending ||
              (!!tab.recordedDoc &&
                !tab.history.matchesCurrent(loadIdentity))
            : !tab.history.matchesCurrent(loadIdentity))) {
        var replaceLoad = (tab.replaceNavToken &&
            tab.replaceNavToken === tab.navToken) ||
          (tab.replaceNextAt &&
            performance.now() - tab.replaceNextAt < C.LOADING_TIMEOUT_MS);
        if (!replaceLoad) {
          canBack = tab.history.committedIndex() >= 0;
          canForward = false;
        }
      }
    }

    var changed = nameChanged || loadingTimedOut || tab.kind !== kind || tab.url !== url || tab.title !== title ||
      tab.internalName !== internalName || tab.canGoBack !== canBack ||
      tab.canGoForward !== canForward ||
      !!tab.urlTruncated !== urlTruncated;
    tab.kind = kind;
    tab.url = url;
    tab.urlTruncated = urlTruncated;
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
   * event records the final URL - except a pushState / replaceState
   * report ('note', with the address it leaves in note.previousUrl
   * and its state in note.state) from the loading document itself:
   * that document's first entry is recorded from the address it
   * leaves, then the step, and its load event records nothing a
   * second time. Without that, a page that pushStates while it
   * loads lost its initial entry and Back left the page entirely.
   *
   *   source  'load'  a document was loaded (load event): a new document
   *           'event' the Navigation API reported a same-document change;
   *                   `type` is its navigationType
   *           'poll'  the poller saw the URL change without a load (no
   *                   Navigation API): a same-document change
   *           'note'  the patch reported pushState / replaceState
   *
   * See tab-history.js for what each type does to the stack.
   */
  function recordNavigation(tab, type, source, note) {
    var frameWin = null;
    var frameDoc = null;
    try {
      frameWin = tab.iframe.contentWindow;
      frameDoc = frameWin.document;
    } catch (err) { /* ignore */ }
    var delayedWebNav = tab.pending && tab.pendingKind === 'web' &&
      tab.navStartedToken !== tab.navToken;
    if (source === 'note' && note && note.previousUrl && frameDoc &&
        frameDoc !== tab.recordedDoc && frameDoc !== tab.loadPushDoc &&
        !delayedWebNav && tab.pendingKind !== 'internal' &&
        !tab.pendingInternal) {
      /* The loading document's first entry, recorded now: a
       * replaceState replaces that entry, so the address it
       * stands on is the entry; a pushState leaves it, so the
       * address it leaves is. A reload's entry already stands. */
      tab.loadPushDoc = frameDoc;
      if (tab.reloadLoad) {
        /* The reloaded document's first step: the entry it
         * reloads belongs to this document instance now, not
         * to the one the entries before it belong to. */
        tab.history.regroupCurrent();
      } else if (tab.restoreEntry &&
          tab.history.pendingIndex() === -1 &&
          tab.history.matchesCurrent(
            type === 'replace'
              ? identityUrl(frameWin.location.href) : note.previousUrl) &&
          Y.tabHistory.storedKey(
            type === 'replace'
              ? identityUrl(frameWin.location.href) : note.previousUrl) ===
            Y.tabHistory.storedKey(tab.restoreEntry.url)) {
        /* A duplicate or reopen whose page steps during its
         * first load, before the poll recorded the commit: the
         * entry it starts from stands, in this document now,
         * and the step below is recorded from it. */
        if (type === 'replace') {
          tab.history.observe(identityUrl(frameWin.location.href), {
            type: 'replace', title: titleOf(frameWin), state: note.state,
            keepInitiator: true
          });
          return;
        }
        tab.history.observe(note.previousUrl, {
          type: 'replace', title: titleOf(frameWin),
          state: tab.restoreEntry.state, keepInitiator: true
        });
      } else {
        var initialType =
          (tab.replaceNavToken && tab.replaceNavToken === tab.navToken) ||
          (tab.replaceNextAt &&
            performance.now() - tab.replaceNextAt < C.LOADING_TIMEOUT_MS)
            ? 'replace' : 'push';
        if (type === 'replace') {
          tab.history.observe(identityUrl(frameWin.location.href), {
            type: initialType,
            entry: true,
            title: titleOf(frameWin),
            state: note.state,
            initiatorOrigin: initialEntryInitiator(tab)
          });
          return;
        }
        tab.history.observe(note.previousUrl, {
          type: initialType,
          entry: true,
          title: titleOf(frameWin),
          initiatorOrigin: initialEntryInitiator(tab)
        });
      }
    }
    /* A pushState / replaceState report while a step is in
     * flight says where it was made from, by the address it
     * leaves: the step's target (it has landed in the document,
     * as in a popstate handler - the patch also says so
     * directly, which settles the same-address case the address
     * alone cannot) or the committed entry (it has not landed).
     * The two are recorded differently (tab-history.js); a
     * report from neither is the page navigating on its own. */
    var pendingNoteMode = null;
    if (source === 'note' && note && tab.history.pendingIndex() !== -1) {
      var previous = note.previousUrl;
      if (note.inPopstate) {
        pendingNoteMode = 'landed';
      } else if (previous && tab.history.matchesPending(previous) &&
          !tab.history.matchesCurrent(previous)) {
        pendingNoteMode = 'landed';
      } else if (previous && tab.history.matchesCurrent(previous)) {
        pendingNoteMode = 'committed';
      } else if (type === 'replace' && frameWin &&
          tab.history.matchesPending(identityUrl(frameWin.location.href))) {
        pendingNoteMode = 'landed';
      }
    }
    if (tab.pending || tab.loadState === 'loading') {
      /* A step the loading document itself reported, recorded
       * above, stands even while its load is still pending. */
      if (source === 'note' && frameDoc && frameDoc === tab.loadPushDoc) {
        /* fall through to record the step */
      } else if (pendingNoteMode ||
          ((source === 'event' || source === 'poll') &&
            tab.history.pendingIndex() !== -1 && frameWin &&
            tab.history.matchesPending(identityUrl(frameWin.location.href)) &&
            !(source === 'poll' &&
              tab.history.matchesCurrent(identityUrl(frameWin.location.href))))) {
        /* A step landing in the document while a load is still
         * pending - Back to an entry of the loading document,
         * or a native landing that supersedes the load - settles
         * here instead of the entry's address being loaded
         * again. The pending load is superseded with it; a
         * document still loading keeps its loading state until
         * its load event. A poll seeing the address both entries
         * share settles nothing: it cannot tell the landing
         * from the page still standing there. */
        if (pendingNoteMode === 'landed' || source !== 'note') {
          if (tab.pending) {
            clearPending(tab);
            tab.navToken = 0;
            tab.replaceNavToken = 0;
            tab.lateLoad = null;
          }
          if (!frameDoc || frameDoc !== tab.loadPushDoc) {
            tab.loadState = 'loaded';
          }
        }
        /* fall through to record the landing / step */
      } else {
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
      tab.loadState = 'loaded';
      clearPending(tab);
      tab.replaceNavToken = 0;
      tab.lateLoad = null;
      }
    }
    var win, href;
    try {
      win = tab.iframe.contentWindow;
      href = win.location.href;
    } catch (err) { return; }
    var url = identityUrl(href);
    var urlKey = Y.tabHistory.storedKey(url);
    if (source === 'load') {
      tab.reloadLoad = false;
      if (frameDoc && frameDoc === tab.loadPushDoc) {
        /* Recorded from its pushState while it loaded: the load
         * event only brings the title, and a same-document step
         * no report carried (a hash change during the load). */
        tab.loadPushDoc = null;
        tab.recordedDoc = frameDoc;
        if (tab.history.matchesCurrent(url)) {
          tab.history.setTitle(titleOf(win));
        } else {
          tab.history.observe(url, {
            type: 'push', sameDocument: true, title: titleOf(win)
          });
        }
        return;
      }
      if (frameDoc) tab.recordedDoc = frameDoc;
    }
    /* A fragment step the shell recorded itself is also reported by the
     * navigation event or seen by the poll; recording it again would add a
     * duplicate entry. A pushState report ('note') is a distinct entry even
     * for the same URL, so it is never suppressed this way. The
     * suppression covers only that one report. Navigation events
     * arrive in the order the steps happened, so the shell step's
     * own event is still the first event naming its URL even if a
     * pushState report ('note') landed in between; the poll only
     * sees where the frame ended up, so a note in between spends
     * the poll's suppression (a hash step back to the same
     * fragment after that note is a new entry). A report of
     * another URL, a load, or the window passing spends it on
     * every path. */
    if (tab.fragmentRecorded) {
      var fragmentAge = performance.now() - tab.fragmentRecorded.at;
      if (source === 'note') {
        if (tab.navigationEvents) {
          tab.fragmentRecorded.eventOnly = true;
        } else if (urlKey !== tab.fragmentRecorded.url) {
          /* No events to order by: a note away from the fragment
           * spends the poll's suppression, while a note to the
           * fragment itself leaves the poll seeing the one step
           * it must not record twice. */
          tab.fragmentRecorded = null;
        }
      } else if ((source === 'event' ||
            (source === 'poll' && !tab.fragmentRecorded.eventOnly)) &&
          urlKey === tab.fragmentRecorded.url &&
          fragmentAge < FRAGMENT_RECORDED_MS) {
        tab.fragmentRecorded = null;
        return;
      } else {
        tab.fragmentRecorded = null;
      }
    }
    /* While a Back / Forward step is in flight, a report of another URL is
     * the page navigating on its own (pushState, replaceState, its own
     * history move, a poll seeing a new URL): the step is abandoned and the
     * report is recorded as the navigation it is, not as the step's
     * outcome. The step's timer is made stale with its generation. A report
     * of the step's own URL settles it below. */
    if (source !== 'load' && !pendingNoteMode &&
        tab.history.pendingIndex() !== -1 &&
        !tab.history.matchesPending(url)) {
      /* A poll still seeing the committed entry's URL is the step not
       * having landed yet, not a navigation: the step's own fallback
       * decides when the native move did not take. A report of an
       * entry between the committed entry and the target is a
       * composed step passing through it (Back pressed twice before
       * the first landed): the step is still in flight, and only
       * its final landing settles it. A pushState report ('note')
       * is never progress: the page made that entry itself. */
      if (source === 'poll' && tab.history.matchesCurrent(url)) return;
      /* A poll seeing an entry of the committed document - one
       * a pushState made from the committed entry during the
       * step, already reported by its note - is the document
       * standing there while the step is in flight, not a
       * navigation of its own. */
      if (source === 'poll' && tab.history.inCurrentDocument(url)) return;
      if (source !== 'note' && tab.history.pendingProgress(url)) return;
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
    /* A native step that landed on its entry proves this document's
     * entries are traversable (in the launcher's about:blank window
     * they are not): tab-traversal.js then waits for the landing
     * instead of loading the entry's URL after a fixed wait a slow
     * landing can miss. A load, and a pushState report, prove
     * nothing about traversal. */
    if ((source === 'poll' || source === 'event') &&
        tab.history.pendingIndex() !== -1 &&
        tab.history.matchesPending(url)) {
      tab.nativeTraversalWorks = true;
    }
    /* A same-document step is not the load the mark named. */
    if (source !== 'load') tab.replaceNextAt = 0;
    var sameDocument = source === 'event' || source === 'poll' || source === 'note';
    tab.history.observe(url, {
      type: source === 'load' && type === undefined ? loadType(win) : type,
      sameDocument: sameDocument,
      initiatorOrigin: initiatorOfHref(href),
      key: currentKey(win),
      title: titleOf(win),
      state: note ? note.state : undefined,
      fromCommitted: pendingNoteMode === 'committed',
      landedUrl: pendingNoteMode === 'landed' && note
        ? (note.previousUrl || url) : undefined
    });
  }

  /*
   * The patch reports pushState / replaceState (proxied documents have no
   * Navigation API to tell them apart). The frame's URL is read synchronously
   * here, while it is the URL that call produced, and observed at once.
   */
  function noteHistory(tab, type, previousUrl, state, inPopstate) {
    if (tab.closed || (type !== 'push' && type !== 'replace')) return;
    recordNavigation(tab, type, 'note', {
      previousUrl: typeof previousUrl === 'string' ? previousUrl : null,
      state: state,
      inPopstate: !!inPopstate
    });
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
            (delayedWebNav || (!tab.pending && tab.loadState !== 'loading'))) {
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
    fullUrl: fullUrl,
    descriptorOf: descriptorOf,
    hrefKey: hrefKey,
    recordNavigation: recordNavigation,
    recordCommittedLoad: recordCommittedLoad,
    committedLoad: committedLoad,
    noteHistory: noteHistory,
    startSyncPoller: startSyncPoller
  };
})(window);
