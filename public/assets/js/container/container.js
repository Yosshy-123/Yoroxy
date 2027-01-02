/*
 * The container (container.html): the thin, logic-bearing half of the browser
 * shell. It owns the tabs (their iframes, history, state) and the two bridges
 * of the tab pages, and it drives the browser interface, which lives in a
 * sandboxed iframe (shell-ui.html) and is reached only through the
 * validated messages of ui-channel.js:
 *
 *   to the interface    tab state, layout, toasts, focus requests
 *   from the interface  what the user did (new tab, switch, close, type an
 *                       address...) and where the interface is on screen
 *
 * The interface fills the whole window. The tab pages (#content) sit ABOVE it,
 * exactly over the hole the interface leaves, so that the hole is hit-tested,
 * scrolled and painted by the tab page and not by the interface frame. (A
 * clip-path on the interface frame is not an option: with a clip that is not a
 * single rectangle, Chromium no longer delivers wheel scrolling to the page
 * underneath.) Where the hole is, and whether the interface currently needs to
 * be on top of the pages (a context menu or the drawer is open: "modal"), is
 * what the interface reports ("ui:geometry").
 *
 * This file runs either in a real /container.html document or inside an
 * about:blank window (see index.html). Do not use location.reload()
 * here (it would discard the written document), and derive this app's
 * origin from the base URL (Y.url.appOrigin), not from the document's
 * own URL, which in the about:blank window names no origin at all.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

  function $(id) {
    return document.getElementById(id);
  }

  /*
   * Runs an independent start-up step (a bridge, a settings subscription):
   * its failure is logged and the shell still starts, instead of the step
   * taking the first tab and the interface wiring down with it. The core
   * wiring (tabs, channel) is not run through this: without it there is
   * no shell to continue with.
   */
  function tryStep(label, fn) {
    try {
      fn();
    } catch (err) {
      console.error('[Yoroxy] ' + label + ' failed: ' +
        (err && err.name || 'Error'));
    }
  }

  /* ------------------------------------------------------------- wiring */

  var shellBridge = null;
  var scramjet = Y.containerScramjet.create({
    getShell: function () { return shellBridge; },
    /* A controller that had started is gone (container-scramjet.js):
     * pages already loaded through it keep showing, but their requests
     * now route to a controller that no longer exists. Say so, once per
     * burst, instead of leaving the tabs silently broken; the next
     * navigation rebuilds the controller, and reloading a tab puts it
     * on the new one. */
    onHostLost: function () {
      if (!tabs || !toast) return;
      var anyWeb = tabs.getTabs().some(function (tab) { return tab.kind === 'web'; });
      if (!anyWeb) return;
      toast({
        kind: 'warning',
        message: 'The proxy controller restarted. Pages already open may need to be reloaded.',
        actionLabel: 'Reload active tab',
        timeout: 10000,
        dedupeKey: 'controller-lost',
        onAction: function () {
          var active = tabs.getActive();
          if (active && !active.closed && active.kind === 'web') tabs.reload(active);
        }
      });
    }
  });
  var contentEl = $('content');
  var tabs = Y.createTabManager({ content: contentEl, scramjet: scramjet });
  var uiFrame = $('ui');

  /* Find in page (container/tab-find.js): the search runs here,
   * over the tab's documents directly; the interface holds the
   * bar and reports the user's side of it ('ui:find'), and every
   * result goes back as 'ui:findResult', including the ones a
   * page change under an open bar produces on its own. */
  var find = Y.tabFind.create({
    isActive: function (tab) { return tabs.getActive() === tab; },
    onResult: function (tab, result) { sendFindResult(tab, result); }
  });
  function sendFindResult(tab, result) {
    sendToUi({
      type: 'ui:findResult', id: tab.id, query: result.query,
      current: result.current, total: result.total,
      capped: result.capped, seeded: result.seeded
    });
  }

  /* ---- to the interface: views of tabs (what the tab bar and toolbar need) ---- */

  var baseViewOf = Y.tabView.viewOf;

  /* Whether a tab's page is bookmarked, for the star. The bookmark
   * list is read into a set when it may have changed (a toggle here,
   * a settings change), not on every view: views are built on every
   * tab update, and the list lives in storage. */
  var bookmarkedUrls = Object.create(null);
  /* The addresses a standing bookmark-undo toast names
   * (bookmarkUndoToast below): a bookmark standing again -
   * re-added by the star, edited back to the address, put
   * back from the Bookmarks page or another window - ends
   * the removal its Undo would undo, so the toast is taken
   * down here instead of standing stale over it. */
  var pendingBookmarkUndos = Object.create(null);
  function refreshBookmarks() {
    bookmarkedUrls = Object.create(null);
    var items = Y.settings.getBookmarkNodes().map(function (n) {
      if (!n.folder) bookmarkedUrls[n.url] = true;
      return {
        kind: n.folder ? 'folder' : 'bookmark',
        id: n.folder ? n.id : '',
        url: n.folder ? '' : n.url,
        title: n.title || '',
        parent: n.parent || ''
      };
    });
    Object.keys(pendingBookmarkUndos).forEach(function (url) {
      if (bookmarkedUrls[url]) dismissBookmarkUndo(url);
    });
    /* The bookmarks bar shows the same list. Before the
     * interface has announced itself there is nobody to send
     * to; 'ui:ready' sends it fresh. */
    if (uiReady) {
      sendToUi({ type: 'ui:bookmarks', items: items,
        blocked: Y.settings.listBlockedText('bookmarks') });
    }
  }
  refreshBookmarks();

  function viewOf(tab) {
    var view = baseViewOf(tab);
    /* The whole address, not its capped display form: a bookmarked
     * page past the cap is still bookmarked. */
    var whole = webUrlOf(tab);
    var url = whole ? Y.url.stripCredentials(whole) : null;
    view.bookmarked = !!(url && bookmarkedUrls[url]);
    view.permissionWaiting = typeof permissionQueue !== 'undefined'
      ? permissionQueue.filter(function (entry) {
          return entry.tab === tab;
        }).length +
        /* A shown prompt suspended by switching away from its
         * tab waits for that tab to come forward again. */
        (typeof permissionActive !== 'undefined' && permissionActive &&
         permissionActive.suspended && permissionActive.tab === tab
          ? 1 : 0)
      : 0;
    return view;
  }

  function activeId() {
    var active = tabs.getActive();
    return active ? active.id : null;
  }

  /*
   * Tab-list sends are batched: creating, navigating and activating a tab
   * each ask for one within the same task, and the interface only needs the
   * final list. Requests in one microtask become a single send, of the
   * strongest type asked for ('ui:active' also re-syncs the toolbar).
   */
  /*
   * Sending to the interface, gated on the interface document being the
   * one this shell loaded. The interface frame has no name, so no page
   * can aim a navigation at it by name; a load of the frame beyond the
   * loads this shell itself started means the document was replaced
   * anyway (see the load listener at the channel below), and from then
   * until the restored interface announces itself again nothing is sent
   * to the frame - tab state must not reach a document that is not the
   * interface - and nothing it sends is acted on. Toasts raised in the
   * meantime are held for the restored interface; tab state, layout,
   * bookmarks and focus requests are not, because the restored
   * interface is sent all of those fresh when it announces itself. A permission cancel is
   * held too: the channel counts the request outstanding until the
   * cancel is sent, and the restored interface simply has no such
   * dialog to close.
   */
  var uiSwapped = false;
  /* The token in the URL query of the interface document this
   * shell last loaded (loadUi below): its 'ui:ready' must name it. */
  var uiToken = null;
  var uiSendQueue = [];
  var MAX_UI_SEND_QUEUE = 32;
  function sendToUi(msg) {
    if (!uiSwapped) {
      channel.send(msg);
      return;
    }
    /* A toast taken down while the interface is replaced: its
     * held copy is dropped, so the restored interface is never
     * shown a toast whose action is already gone, and the
     * dismissal itself is not held for a toast it never saw -
     * as the channel's own held queue treats it (ui-channel.js). */
    if (msg.type === 'ui:toastDismiss') {
      uiSendQueue = uiSendQueue.filter(function (queued) {
        return !(queued.type === 'ui:toast' && queued.id === msg.id);
      });
      return;
    }
    if (msg.type !== 'ui:toast' && msg.type !== 'ui:permissionCancel') return;
    uiSendQueue.push(msg);
    while (uiSendQueue.length > MAX_UI_SEND_QUEUE) {
      var dropped = uiSendQueue.shift();
      /* A held toast pushed out of the queue is never shown:
       * its dismissal runs now, or a confirmation waiting on it
       * would wait for an answer that can no longer come. */
      if (dropped.type === 'ui:toast' && toasts) {
        toasts.onDismiss(dropped.id);
      }
    }
  }

  var pendingTabsType = null;
  var tabsSendScheduled = false;
  function sendTabs(type) {
    if (type === 'ui:active' || pendingTabsType === null) pendingTabsType = type;
    if (tabsSendScheduled) return;
    tabsSendScheduled = true;
    var flush = function () {
      tabsSendScheduled = false;
      var sendType = pendingTabsType;
      pendingTabsType = null;
      sendToUi({ type: sendType, tabs: tabs.getTabs().map(viewOf), activeId: activeId(),
        reopenCount: typeof closedStack !== 'undefined' ? closedStack.length : 0 });
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(flush);
    else setTimeout(flush, 0);
  }

  /* ---- toasts: shown by the interface; an action comes back as a message ---- */

  var toasts = Y.toastRegistry.create(sendToUi);
  var toast = toasts.toast;

  /* The Undo a bookmark removal carries, the same from the
   * star and from the bookmarks bar: the removal is named,
   * a removal that could not be saved to storage warns, and
   * the undo's three outcomes are named the same way (the
   * Bookmarks page names them so too) - restored in silence,
   * restored in this window only with a warning, or not
   * restored as an error naming why. One toast per address:
   * a second removal of the same bookmark takes the first
   * toast down and shows its own fresh (the entry and place
   * it would restore are the new removal's), rather than
   * stacking identical text or dropping the fresh undo as a
   * repetition of the stale one, and refreshBookmarks takes
   * it down when the bookmark stands again. */
  function dismissBookmarkUndo(url) {
    delete pendingBookmarkUndos[url];
    toasts.dismissKey('bookmark-undo\n' + url);
  }
  function bookmarkUndoToast(message, unsaved, entry, at) {
    dismissBookmarkUndo(entry.url);
    pendingBookmarkUndos[entry.url] = true;
    toast({
      message: message,
      kind: unsaved ? 'warning' : 'info',
      actionLabel: 'Undo',
      /* As long as the Bookmarks page's undo bar stands
       * (internal-common.js): the same deletion offers
       * its undo for the same span on either surface. */
      timeout: 30000,
      dedupeKey: 'bookmark-undo\n' + entry.url,
      onAction: function () {
        delete pendingBookmarkUndos[entry.url];
        var restored = Y.settings.restoreBookmark(entry, at);
        refreshBookmarks();
        sendTabs('ui:tabs');
        if (restored === 'restored-unsaved') {
          toast({
            message: 'Bookmark restored in this window ' +
              'only: the change could not be saved to storage.',
            kind: 'warning'
          });
        } else if (!restored) {
          toast({
            message: Y.settings.listBlockedText('bookmarks') ||
              'The bookmark could not be restored.',
            kind: 'error'
          });
        }
      },
      onDismiss: function () {
        delete pendingBookmarkUndos[entry.url];
      }
    });
  }

  /* A toast stands for seconds while its tab may navigate, so an
   * action that reloads, retries or navigates the tab it was
   * raised for is judged again against the tab as it stands when
   * the action is taken, not as it stood when the toast was
   * shown: what the toast named is captured here - the tab's
   * address, document and navigation identity - and the action
   * runs only while the tab still stands as captured. A tab
   * that moved on is left alone; the fresh state raises its own
   * toast if it still needs one (the dedupe keys of those
   * toasts carry the same navigation identity, so the fresh
   * toast is not dropped as a repetition of the stale one). */
  function captureTabStanding(tab) {
    var doc = null;
    try {
      doc = tab.iframe ? tab.iframe.contentDocument : null;
    } catch (err) { /* no document stands */ }
    return {
      tab: tab, url: tab.url, doc: doc,
      navToken: tab.navToken, loadStarted: tab.loadStarted
    };
  }
  function tabStillStands(standing) {
    var tab = standing.tab;
    if (tab.closed || tab.url !== standing.url ||
        tab.navToken !== standing.navToken ||
        tab.loadStarted !== standing.loadStarted) return false;
    var doc = null;
    try {
      doc = tab.iframe ? tab.iframe.contentDocument : null;
    } catch (err) { /* no document stands */ }
    return doc === standing.doc;
  }

  /* ---- actions the interface asks for ---- */

  function focusContent(tab) {
    if (!tab) return;
    /* A New Tab page takes no keyboard shortcuts itself; focus
     * belongs in the address bar, as on an ordinary tab switch. */
    if (tab.internalName === 'newtab' || tab.pendingInternal === 'newtab') {
      focusAddress();
      return;
    }
    /* Window focus, not the frame element (an empty Tab stop
     * after the page's own); a still-blank document does not
     * take it from the interface, so the element is fallback. */
    try { tab.iframe.contentWindow.focus(); } catch (err) { /* ignore */ }
    if (document.activeElement !== tab.iframe) tab.iframe.focus();
  }

  /* Set while a caller that reports the tab limit itself (a typed
   * address, a bulk open or restore with its own count) creates
   * tabs, so the generic limit toast does not repeat it. The
   * limit event fires synchronously. */
  var suppressLimitToast = false;
  function withoutLimitToast(fn) {
    suppressLimitToast = true;
    try {
      return fn();
    } finally {
      suppressLimitToast = false;
    }
  }

  /* Actions on a tab that are not navigations, asked for by the
   * interface as 'ui:action' naming the tab: bookmark it, copy its
   * address, make a share link, or open its site settings. They
   * act on that tab and navigate nothing, except share/site, which
   * open Settings showing the link / the site's settings. */

  /* The tab's whole web address, or null: tab.url is capped at the
   * display limit, so past it the frame's identity URL is read
   * back (tab-sync-poller.js fullUrl) and a pending destination
   * past the cap - whose whole form the shell does not hold -
   * answers null rather than its capped form. */
  function webUrlOf(tab) {
    if (!tab || tab.closed || tab.kind !== 'web' || !tab.url) return null;
    /* A navigation away from a beforeunload document may have been
     * cancelled, leaving the old page showing under the destination's
     * pending address: the address of the page actually showing is
     * the frame's own, not the destination's. */
    if (tab.pending && tab.pendingBeforeUnload) {
      try {
        var showing = Y.tabSyncPoller.identityUrl(
          tab.iframe.contentWindow.location.href);
        if (showing) {
          var shown = new URL(showing);
          if (shown.protocol === 'http:' || shown.protocol === 'https:') {
            return shown.href;
          }
        }
      } catch (err) { /* fall through to the pending address */ }
    }
    var whole = Y.tabSyncPoller.fullUrl(tab);
    if (!whole) return null;
    try {
      var u = new URL(whole);
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
    } catch (err) {
      return null;
    }
  }

  /* Opens an internal page, reusing its tab when one is open (the
   * way a browser keeps one History / Bookmarks / Settings tab).
   * opts: { section } for a Settings sub-page, { hash } for the
   * Settings sections addressed by fragment (share / site). */
  function openInternal(name, opts) {
    opts = opts || {};
    var desc = { kind: 'internal', name: name };
    if (opts.section) desc.path = opts.section;
    if (opts.hash) desc.hash = opts.hash;
    var existing = tabs.findInternal(name);
    if (existing) {
      tabs.activate(existing.id);
      tabs.navigate(existing, desc);
    } else {
      tabs.createTab({ target: desc, active: true, origin: 'user' });
    }
  }

  function openSettingsAt(hash) {
    openInternal('settings', { hash: hash });
  }

  function shellAction(action, target) {
    var url = webUrlOf(target);
    if (!url) {
      /* Site settings need only the origin, which sits at the start
       * of even a capped address. The rest need the whole address,
       * and say so when it cannot be had instead of acting on the
       * capped form. */
      if (action === 'site' && target && target.kind === 'web' &&
          target.url) {
        try {
          openSettingsAt('#site=' + encodeURIComponent(
            Y.urlCodec.encode(new URL(target.url).origin)));
          return;
        } catch (err) { /* the refusal below */ }
      }
      toast({
        message: target && target.kind === 'web' && target.url &&
            target.url.length >= C.MAX_BRIDGE_URL
          ? 'This address is too long to use whole while it is ' +
            'still loading. Wait for the page, then try again.'
          : 'That action needs a web page tab.',
        kind: 'warning'
      });
      return;
    }
    if (action === 'bookmark') {
      /* The star, as in a browser: a page not yet bookmarked
       * is bookmarked at the end of the bar and the popup
       * opens over it to name it, file it or remove it; a
       * bookmarked page's popup edits the standing bookmark.
       * Removal is the popup's Remove (with its undo), never
       * a second press of the star. */
      var blockedText = Y.settings.listBlockedText('bookmarks');
      if (blockedText) {
        toast({ kind: 'error', message: blockedText });
        return;
      }
      var standing = null;
      Y.settings.getBookmarks().forEach(function (b) {
        if (b.url === Y.url.stripCredentials(url)) standing = b;
      });
      if (standing) {
        refreshBookmarks();
        sendToUi({ type: 'ui:bookmarkPopup', url: standing.url,
          added: false });
        return;
      }
      var added = Y.settings.addBookmark(url, target.title, null);
      refreshBookmarks();
      sendTabs('ui:tabs');
      if (added) {
        if (added.persisted === false) {
          toast({
            message: 'Bookmarked: ' +
              (target.title || Y.url.hostOf(url)) +
              ' It could not be saved to storage, so it ' +
              'stands in this window only and is lost when ' +
              'the window closes.',
            kind: 'warning'
          });
        }
        sendToUi({ type: 'ui:bookmarkPopup', url: added.url,
          added: true });
      } else {
        toast({
          kind: 'error',
          message: Y.settings.listBlockedText('bookmarks') ||
            (Y.url.hasCredentials(url)
              ? 'This address contains credentials, so it was not bookmarked.'
              : 'This page could not be bookmarked (the address is too long, or the bookmark limit is reached).')
        });
      }
      return;
    }
    if (action === 'copy') {
      /* The whole address, however long: the interface only ever
       * holds a capped form, so the copy happens here. A password
       * is left out, as everywhere the address is shown. */
      var full = Y.url.stripPassword(url);
      if (global.navigator && global.navigator.clipboard &&
          global.navigator.clipboard.writeText) {
        global.navigator.clipboard.writeText(full).then(function () {
          /* Copied: nothing to announce. */
        }, function () {
          toast({
            kind: 'error',
            message: 'The address could not be copied. It is shown ' +
              'in the address bar.'
          });
        });
      } else {
        toast({
          kind: 'error',
          message: 'Copying is not available here. The address is ' +
            'shown in the address bar.'
        });
      }
      return;
    }
    if (action === 'share') {
      var clean = Y.url.stripCredentials(url);
      if (!clean) {
        toast({ message: 'This page cannot be shared as a link.', kind: 'error' });
        return;
      }
      /* The receiving shell opens a handed-over address only
       * within the address cap (initialTarget), so a longer
       * address is refused here instead of making a link that
       * lands on a New Tab. The encoded link's own length is
       * not capped: it is the address that decides. */
      if (clean.length > C.MAX_BRIDGE_URL) {
        toast({ message: 'This address is too long to share as a link.', kind: 'error' });
        return;
      }
      if (Y.url.hasCredentials(url)) {
        toast({ kind: 'warning', message: 'The share link leaves out the credentials in this address.' });
      }
      var link = Y.url.appOrigin() + '/#goto=' +
        encodeURIComponent(Y.urlCodec.encode(clean));
      openSettingsAt('#share=' + encodeURIComponent(link));
      return;
    }
    /* site */
    var origin = new URL(url).origin;
    openSettingsAt('#site=' +
      encodeURIComponent(Y.urlCodec.encode(origin)));
    return;
  }

  /* Opening a list of bookmark addresses in new tabs, in
   * order after the tabs already open - the bookmarks bar's
   * folder and the manager's Open all alike. What could not
   * be opened is counted and said in one toast, with the
   * reason the caller names: the bar's addresses stand in the
   * saved list, so only the tab limit stops them, while the
   * manager's cross a message and an address that may not be
   * stored is skipped too. */
  function openBookmarkUrls(urls, skippedReason) {
    var opened = 0;
    var skipped = 0;
    withoutLimitToast(function () {
      (urls || []).forEach(function (url) {
        var clean = Y.url.stripCredentials(url);
        if (!clean || clean !== url) { skipped++; return; }
        var created;
        try {
          created = tabs.createTab({
            target: { kind: 'web', url: clean, via: 'url' },
            active: false, origin: 'user'
          });
        } catch (err) { created = null; }
        if (created) opened++;
        else skipped++;
      });
    });
    if (skipped) {
      toast({
        kind: 'warning',
        message: 'Opened ' + opened + ' of ' +
          (opened + skipped) + ' bookmark(s); ' + skipped +
          ' could not be opened (' + skippedReason + ').',
        timeout: 10000
      });
    }
  }

  /* A bookmarks-bar action (ui/bookmark-bar.js): the bookmark
   * is named by address and checked against the saved list as
   * it stands now, so a stale bar or menu opens, edits and
   * deletes nothing. Opening navigates through the shell, as
   * every other navigation does; the address itself is never
   * handed to the interface as a link target. */
  function bookmarkBarAction(m) {
    var nodes = Y.settings.getBookmarkNodes();
    function refuseEdit(message) {
      sendToUi({
        type: 'ui:bookmarkEditResult', url: m.url, ok: false,
        address: '', message: message
      });
    }
    function blockedToast() {
      var blocked = Y.settings.listBlockedText('bookmarks');
      if (blocked) toast({ kind: 'error', message: blocked });
      return !!blocked;
    }
    function unsavedToast(what) {
      toast({
        kind: 'warning',
        message: what + ' in this window only: the change ' +
          'could not be saved to storage.'
      });
    }
    if (m.action === 'addFolder') {
      var folder = Y.settings.createBookmarkFolder(
        m.title, m.parent || null, m.id);
      refreshBookmarks();
      if (!folder && !blockedToast()) {
        toast({ kind: 'error',
          message: nodes.length >= C.MAX_BOOKMARKS
            ? 'The folder could not be created ' +
              '(the bookmark limit is reached).'
            : 'The folder could not be created: the folder it ' +
              'was to stand in is no longer saved.' });
      } else if (folder && folder.persisted === false) {
        unsavedToast('Folder created');
      }
      return;
    }
    if (m.action === 'addCurrent') {
      var active = tabs.getActive();
      var url = active ? webUrlOf(active) : null;
      if (!url) {
        toast({ kind: 'warning',
          message: 'That action needs a web page tab.' });
        return;
      }
      if (m.parent && !nodes.some(function (n) {
        return n.folder && n.id === m.parent;
      })) {
        toast({ kind: 'error',
          message: 'That folder is no longer saved, so the ' +
            'page was not bookmarked.' });
        refreshBookmarks();
        return;
      }
      var added = Y.settings.addBookmark(
        url, active.title, m.parent || null);
      refreshBookmarks();
      sendTabs('ui:tabs');
      if (!added && !blockedToast()) {
        toast({ kind: 'error',
          message: Y.url.hasCredentials(url)
            ? 'This address contains credentials, so it was not bookmarked.'
            : 'This page could not be bookmarked (the address is too long, or the bookmark limit is reached).' });
      } else if (added && added.existing) {
        /* Filing into a chosen folder did not happen when
         * the bookmark already stands elsewhere: name both
         * folders instead of leaving the press looking as
         * if it filed the page where it was asked to. */
        var standingIn = added.parent
          ? nodes.find(function (n) {
              return n.folder && n.id === added.parent;
            }) : null;
        var askedIn = m.parent
          ? nodes.find(function (n) {
              return n.folder && n.id === m.parent;
            }) : null;
        toast({ message: (m.parent &&
            (added.parent || '') !== m.parent)
          ? 'Already bookmarked ' + (standingIn
              ? 'in "' + (standingIn.title || 'New folder') + '"'
              : 'on the bookmarks bar') +
            ', so it was not filed ' + (askedIn
              ? 'in "' + (askedIn.title || 'New folder') + '".'
              : 'there.')
          : 'Already bookmarked: ' + added.title });
      } else if (added && added.persisted === false) {
        unsavedToast('Bookmarked');
      }
      return;
    }
    if (m.action === 'sort') {
      var sorted = Y.settings.sortBookmarks(m.parent || null);
      refreshBookmarks();
      if (sorted === false) unsavedToast('Bookmarks sorted');
      else if (sorted === null && !blockedToast()) {
        toast({ kind: 'error',
          message: 'Bookmarks could not be sorted: that ' +
            'folder is no longer saved.' });
      }
      return;
    }
    if (m.id) {
      var folderAt = -1;
      nodes.forEach(function (n, i) {
        if (n.folder && n.id === m.id) folderAt = i;
      });
      if (folderAt === -1) {
        /* The folder went meanwhile (deleted in another
         * window): the action does nothing, and says so, as
         * the manager names an already-removed folder. */
        refreshBookmarks();
        toast(m.action === 'deleteFolder'
          ? { message: 'That folder was already removed.' }
          : { kind: 'error',
              message: 'That folder is no longer saved.' });
        return;
      }
      var folderNode = nodes[folderAt];
      if (m.action === 'renameFolder') {
        var renamed = Y.settings.renameBookmarkFolder(m.id, m.title);
        refreshBookmarks();
        if (renamed && renamed.persisted === false) {
          unsavedToast('Folder renamed');
        } else if (!renamed) blockedToast();
        return;
      }
      if (m.action === 'deleteFolder') {
        if (blockedToast()) { refreshBookmarks(); return; }
        var deleted = Y.settings.deleteBookmarkFolder(m.id);
        refreshBookmarks();
        sendTabs('ui:tabs');
        if (!deleted) return;
        var count = deleted.removed.filter(function (pair) {
          return !pair.node.folder;
        }).length;
        toast({
          message: 'Folder "' + folderNode.title + '" deleted' +
            (count ? ' with ' + count +
              (count === 1 ? ' bookmark.' : ' bookmarks.') : '.') +
            (deleted.persisted ? '' :
              ' The deletion could not be saved to storage, ' +
              'so it may return when this window closes.'),
          kind: deleted.persisted ? 'info' : 'warning',
          actionLabel: 'Undo',
          timeout: 30000,
          onAction: function () {
            var restored =
              Y.settings.restoreBookmarkNodes(deleted.removed);
            refreshBookmarks();
            sendTabs('ui:tabs');
            if (restored === 'restored-unsaved') {
              unsavedToast('Folder restored');
            } else if (!restored) {
              toast({ kind: 'error',
                message: Y.settings.listBlockedText('bookmarks') ||
                  'The folder could not be restored.' });
            }
          }
        });
        return;
      }
      if (m.action === 'openAll') {
        var urlsIn = function (list) {
          var inside = Object.create(null);
          inside[m.id] = true;
          var grew = true;
          while (grew) {
            grew = false;
            list.forEach(function (n) {
              if (n.folder && n.parent && inside[n.parent] &&
                  !inside[n.id]) { inside[n.id] = true; grew = true; }
            });
          }
          return list.filter(function (n) {
            return !n.folder && n.parent && inside[n.parent];
          }).map(function (n) { return n.url; });
        };
        var urls = urlsIn(nodes);
        if (!urls.length) {
          toast({ message: 'That folder holds no bookmarks.' });
          return;
        }
        /* Asked first, as the manager's Open all is: a folder
         * can hold every bookmark there is, and a hundred tabs
         * opened by one press (a middle-click included) have
         * no undo. The confirmation is the shell's toast, and
         * what opens is the folder as it stands at the answer,
         * not as it stood when it was asked. A second asking
         * for the same folder replaces the first, so two
         * standing answers cannot open it twice. */
        toasts.dismissKey('bookmark-open-all\n' + m.id);
        toast({
          message: 'Open ' + urls.length +
            (urls.length === 1 ? ' bookmark' : ' bookmarks') +
            ' in "' + folderNode.title + '" in new tabs?',
          actionLabel: 'Open all',
          timeout: 30000,
          dedupeKey: 'bookmark-open-all\n' + m.id,
          onAction: function () {
            var fresh = Y.settings.getBookmarkNodes();
            if (!fresh.some(function (n) {
              return n.folder && n.id === m.id;
            })) {
              toast({ kind: 'error',
                message: 'That folder is no longer saved.' });
              return;
            }
            var freshUrls = urlsIn(fresh);
            if (!freshUrls.length) {
              toast({ message: 'That folder holds no bookmarks.' });
              return;
            }
            openBookmarkUrls(freshUrls, 'tab limit reached');
          }
        });
        return;
      }
      if (m.action === 'move') {
        var movedFolder = Y.settings.moveBookmarkNode(
          { folderId: m.id }, m.parent || null,
          m.index === -1 ? undefined : m.index);
        refreshBookmarks();
        if (movedFolder === false) unsavedToast('Folder moved');
        else if (movedFolder === null && !blockedToast()) {
          toast({ kind: 'error',
            message: 'That folder cannot be moved there.' });
        }
        return;
      }
      return;
    }
    var at = -1;
    nodes.forEach(function (n, i) {
      if (!n.folder && n.url === m.url) at = i;
    });
    if (at === -1) {
      refreshBookmarks();
      if (m.action === 'edit') {
        refuseEdit('That bookmark is no longer saved, so ' +
          'nothing was changed.');
      } else {
        toast(m.action === 'delete'
          ? { message: 'That bookmark was already removed.' }
          : { kind: 'error',
              message: 'That bookmark is no longer saved.' });
      }
      return;
    }
    var entry = nodes[at];
    if (m.action === 'open' || m.action === 'openNew') {
      var desc = { kind: 'web', url: entry.url, via: 'url' };
      if (m.action === 'openNew') {
        var activeTab = tabs.getActive();
        var createdTab = withoutLimitToast(function () {
          return tabs.createTab({
            target: desc, active: true, origin: 'user',
            index: activeTab ? tabs.indexOf(activeTab.id) + 1 : undefined
          });
        });
        if (!createdTab) {
          toast({
            kind: 'error',
            message: 'Tab limit reached (' + C.MAX_TABS +
              '). The bookmark was not opened.'
          });
          return;
        }
      } else {
        withActive(function (t) { tabs.navigate(t, desc); });
      }
      focusContent(tabs.getActive());
      return;
    }
    if (m.action === 'edit') {
      var updated = Y.settings.updateBookmark(entry.url, {
        title: m.title, url: m.address,
        parent: m.parent === ':keep' ? undefined
          : (m.parent || null)
      });
      refreshBookmarks();
      sendTabs('ui:tabs');
      sendToUi({
        type: 'ui:bookmarkEditResult', url: entry.url,
        ok: !!updated,
        address: updated ? updated.url : '',
        message: updated ? ''
          : Y.settings.listBlockedText('bookmarks') ||
            (m.parent && m.parent !== ':keep' &&
              !nodes.some(function (n) {
                return n.folder && n.id === m.parent;
              })
              ? 'That folder is no longer saved, so nothing ' +
                'was changed.'
              : Y.storedAddress.bookmarkEditRefusalText())
      });
      if (updated && updated.persisted === false) {
        unsavedToast('Bookmark changed');
      }
      return;
    }
    if (m.action === 'move') {
      var moved = Y.settings.moveBookmarkNode(
        { url: entry.url }, m.parent || null,
        m.index === -1 ? undefined : m.index);
      refreshBookmarks();
      if (moved === false) unsavedToast('Bookmark moved');
      else if (moved === null && !blockedToast()) {
        toast({ kind: 'error',
          message: 'That bookmark cannot be moved there.' });
      }
      return;
    }
    /* delete, with the same undo the Bookmarks page offers */
    if (blockedToast()) { refreshBookmarks(); return; }
    var removed = Y.settings.removeBookmark(entry.url);
    refreshBookmarks();
    sendTabs('ui:tabs');
    bookmarkUndoToast('Bookmark deleted.' + (removed ? '' :
      ' The deletion could not be saved to storage, so it ' +
      'may return when this window closes.'),
      !removed, entry, at);
  }

  function submitText(text, tab, newTab) {
    /* A truncated address (marked with an ellipsis, tab-view.js) is
     * not the whole address: submitting it unchanged must not open
     * the truncated form as if it were the page. */
    var trimmedText = text.trim();
    if ((tab.urlTruncated || (tab.url || '').length > C.MAX_BRIDGE_URL) &&
        trimmedText.charAt(trimmedText.length - 1) === '\u2026' &&
        Y.url.stripPassword(tab.url || '')
          .indexOf(trimmedText.slice(0, -1)) === 0) {
      var standing = captureTabStanding(tab);
      toast({
        kind: 'warning',
        message: 'This address is too long to show in full. Reloading the tab keeps the whole address.',
        actionLabel: 'Reload',
        timeout: 10000,
        onAction: function () {
          if (tabStillStands(standing)) tabs.reload(tab);
        }
      });
      return;
    }
    var desc = Y.url.resolve(text, Y.settings.load());
    if (desc.kind === 'none') return;
    if (newTab) {
      var created = withoutLimitToast(function () {
        return tabs.createTab({ target: desc, active: true, origin: 'user', index: tabs.indexOf(tab.id) + 1 });
      });
      if (!created) {
        /* At the tab limit the typed address must not just vanish: it stays
         * in the address bar, and the toast can open it in this tab. */
        var openStanding = captureTabStanding(tab);
        toast({
          kind: 'error',
          message: 'Tab limit reached (' + C.MAX_TABS + '). The address was not opened.',
          actionLabel: 'Open here',
          timeout: 10000,
          onAction: function () {
            if (tabStillStands(openStanding)) {
              tabs.navigate(tab, desc);
              focusContent(tab);
            }
          }
        });
        focusAddress();
        return;
      }
    } else {
      tabs.navigate(tab, desc);
    }
    focusContent(tabs.getActive());
  }

  function focusAddress(opts) {
    /* The delayed last-tab replacement asks conditionally: focus
     * in a tab page (or anywhere but this document's body and
     * the interface frame) is the user's place and is not taken.
     * The interface then applies the same rule inside its own
     * document (a drawer, a menu, a focused control). */
    if (opts && opts.onlyIfFocusDropped) {
      var focus = document.activeElement;
      if (focus && focus !== document.body && focus !== uiFrame) return;
      try { uiFrame.contentWindow.focus(); } catch (err) { /* ignore */ }
      sendToUi({ type: 'ui:focusAddress', onlyIfFocusDropped: true });
      return;
    }
    /* Window focus, not the frame element: focusing the element
     * fixes the sequential-focus starting point on it and Tab
     * walks the interface twice. The message alone does not
     * take focus from this document's body, hence both. */
    try { uiFrame.contentWindow.focus(); } catch (err) { /* ignore */ }
    sendToUi({ type: 'ui:focusAddress', onlyIfFocusDropped: false });
  }

  function newTab() {
    var tab = tabs.createTab({ target: { kind: 'internal', name: 'newtab' }, active: true, origin: 'user' });
    if (tab) focusAddress();
  }

  function withActive(fn) {
    var active = tabs.getActive();
    if (active) fn(active);
  }

  /* Closing tabs the user asked to close: a snapshot is kept in
   * memory for reopening (url, title, history, position), and
   * a web tab is recorded in the closed-tabs list. Tabs a page
   * closes itself are not recorded
   * here. Restoring reopens the address with its history; a tab
   * whose current address is stored truncated is restored to its
   * history position without loading the truncated form. */
  /* A copy of a tab's sandbox restriction lists, so a snapshot,
   * a session entry and the tab they came from never share a
   * list one of them could mutate. */
  function copySandboxRestrictions(value) {
    return Array.isArray(value)
      ? value.map(function (list) {
          return Array.isArray(list) ? list.slice() : list;
        })
      : null;
  }
  function sameSandboxRestrictions(a, b) {
    return JSON.stringify(copySandboxRestrictions(a)) ===
      JSON.stringify(copySandboxRestrictions(b));
  }

  function snapshotTab(tab) {
    /* A load that committed in the frame is where the tab
     * stands: the snapshot's history ends there. */
    tabs.recordCommittedLoad(tab);
    /* The whole descriptor (an internal page's section, search and
     * fragment included; a web address past the display cap read
     * back from the frame), or null when the whole form cannot be
     * had - then a web snapshot holds no address at all, so it is
     * not restorable from its capped form. */
    var descriptor = Y.tabSyncPoller.descriptorOf(tab);
    var snap = {
      url: descriptor && descriptor.kind === 'web'
        ? descriptor.url
        : (tab.kind === 'web' ? '' : tab.url),
      descriptor: descriptor,
      title: tab.title,
      kind: tab.kind,
      internalName: tab.internalName,
      index: tabs.indexOf(tab.id),
      pinned: !!tab.pinned,
      wasActive: tabs.getActive() === tab,
      sandboxRestrictions: copySandboxRestrictions(
        tab.sandboxRestrictions),
      history: tab.history.snapshot(true),
      /* The tab's session storage, taken before the close
       * deletes it: a reopened tab starts with it again, as a
       * browser's reopen restores it. In memory only, with the
       * rest of the snapshot. The element's release refreshes
       * it after the document's pagehide writes, before they
       * are forgotten (tab-manager.js releaseIframe), through
       * the record's closedSnapshot below. */
      sessionEntries: tabs.snapshotSession(tab)
    };
    tab.closedSnapshot = snap;
    return snap;
  }

  /* Tabs the user closed, most recent last, for reopening
   * (Alt+Shift+T and the menus). Snapshots live in memory only -
   * nothing is written to storage for this, whatever the saved-pages
   * settings say - and the stack is bounded (config
   * MAX_CLOSED_STACK close actions). A snapshot shares its
   * entries' history.state objects with the tab they came from
   * (tab-history.js), so closing and reopening an unchanged tab
   * keeps one copy of its states however many records name it;
   * records whose states differ each hold their own, and there
   * is no total size bound on the states the stack holds, nor
   * on the session-storage entries each snapshot carries.
   * One entry is one close
   * action, so closing
   * several tabs at once reopens them together. An entry is a
   * record, { snapshots }, shared by the stack and, for a
   * close only part of which can be restored, that close's
   * warning toast with its Undo: whichever of Undo and
   * reopening reaches it first consumes it
   * (restoreClosedRecord), so the other cannot restore the
   * same tabs again, and a partial restore leaves the rest
   * in the same record for the other. A close that can be
   * reopened whole raises no toast. */
  var closedStack = [];

  /* A snapshot whose address is past this length is not kept for
   * restoring: the history stack's own character cap is the bound
   * one tab's addresses may pin in memory. */
  var MAX_RESTORE_URL = Y.tabHistory.MAX_TOTAL_CHARS;

  function restorable(snap) {
    if (snap.descriptor) {
      return snap.descriptor.kind !== 'web' ||
        snap.descriptor.url.length <= MAX_RESTORE_URL;
    }
    if (snap.kind === 'internal' && snap.internalName) return true;
    if (snap.kind === 'blank') return true;
    return snap.kind === 'web' && !!snap.url &&
      snap.url.length <= MAX_RESTORE_URL;
  }

  /* Restores what fits and returns the snapshots that did not, so
   * the caller can keep them on the reopen stack instead of the
   * part past the tab limit being lost with the attempt. */
  function restoreTabs(snapshots, forceActive) {
    var restored = 0;
    var remaining = [];
    /* One restored tab takes the front: the one that was active,
     * else (a reopen, which asks for the front) the first. Making
     * every restored tab active in turn would leave the last. */
    var activeSnap = null;
    snapshots.forEach(function (snap) {
      if (snap.wasActive) activeSnap = snap;
    });
    if (!activeSnap && forceActive) activeSnap = snapshots[0] || null;
    withoutLimitToast(function () {
      snapshots.forEach(function (snap) {
        var desc;
        if (snap.descriptor && (snap.descriptor.kind !== 'web' ||
            snap.descriptor.url.length <= MAX_RESTORE_URL)) {
          /* The snapshot holds the whole descriptor in memory, even
           * when the history entry for it is stored truncated:
           * loading the whole address settles on that entry (its
           * stored form matches), so the history position is
           * restored with it. */
          desc = snap.descriptor;
        } else if (snap.kind === 'internal' && snap.internalName) {
          desc = { kind: 'internal', name: snap.internalName };
        } else if (snap.kind === 'web' && snap.url &&
            snap.url.length <= MAX_RESTORE_URL) {
          desc = Y.tabTraversal.describeUrl(snap.url);
        } else if (snap.kind === 'blank') {
          desc = { kind: 'blank' };
        } else {
          remaining.push(snap);
          return;
        }
        var tab = tabs.createTab({
          target: desc,
          active: snap === activeSnap,
          origin: 'user',
          index: Math.min(snap.index, tabs.getTabs().length),
          history: snap.history,
          sessionEntries: snap.sessionEntries || null,
          sandboxRestrictions: copySandboxRestrictions(
            snap.sandboxRestrictions),
          title: snap.title,
          /* A reopened tab keeps its pin; the registry clamps its
           * position into the pinned region. */
          pinned: !!snap.pinned
        });
        if (tab) restored++;
        else remaining.push(snap);
      });
    });
    if (!restored) {
      toast({
        message: 'No tab could be restored (the tab limit is reached).',
        kind: 'error'
      });
    } else if (restored < snapshots.length) {
      toast({
        message: 'Restored ' + restored + ' of ' + snapshots.length +
          ' tabs; the rest could not be restored (the tab limit ' +
          'is reached).',
        kind: 'warning'
      });
    }
    return remaining;
  }

  /*
   * The one place a closed-tab record is consumed, by a
   * partial close's Undo toast and by reopening alike. The record leaves the stack,
   * its snapshots are taken out of it before any tab is
   * restored, and what did not fit goes back into the same
   * record, in the record's place on the stack (the top, for a
   * reopen, whose record stood there). A record the other path
   * already consumed holds nothing: false, and nothing is
   * restored again. `focusRestored` is a reopen's: focus goes
   * to the front tab when any tab came back, even when the one
   * that was to take the front did not fit. An Undo focuses
   * only when it brought a tab to the front; restoring only
   * background tabs leaves focus where it is.
   */
  function restoreClosedRecord(record, forceActive, focusRestored) {
    var at = closedStack.indexOf(record);
    if (at !== -1) closedStack.splice(at, 1);
    var snapshots = record.snapshots;
    record.snapshots = [];
    if (!snapshots.length) {
      sendTabs('ui:tabs');
      return false;
    }
    var activeBefore = tabs.getActive();
    var remaining = restoreTabs(snapshots, forceActive);
    record.snapshots = remaining;
    if (remaining.length) {
      closedStack.splice(
        at === -1 ? closedStack.length
          : Math.min(at, closedStack.length), 0, record);
      while (closedStack.length > C.MAX_CLOSED_STACK) {
        closedStack.shift();
      }
    }
    var activeAfter = tabs.getActive();
    if (activeAfter && (activeAfter !== activeBefore ||
        (focusRestored && remaining.length < snapshots.length))) {
      focusContent(activeAfter);
    }
    sendTabs('ui:tabs');
    return true;
  }

  /* `afterClose`, when given, runs once the tabs have actually
   * closed - at once, or from the beforeunload question's
   * Close anyway - never while that question stands. */
  function closeWithUndo(list, message, force, afterClose) {
    var closing = list.filter(function (tab) { return tab && !tab.closed; });
    if (!closing.length) {
      if (afterClose) afterClose();
      return;
    }
    /* A page with a beforeunload handler may hold unsaved work:
     * removing its iframe would close it without the warning a
     * browser shows, so the shell asks first. Presence is all the
     * patch reports, so a page that always registers a handler is
     * asked about even when it would have let the tab close.
     * Dismissing the toast leaves the tabs open. */
    var guarded = closing.filter(function (tab) { return tab.beforeUnload; });
    if (!force && guarded.length) {
      var guardedHost = guarded.length === 1
        ? (Y.url.hostOf(guarded[0].url) || 'This page') : null;
      /* The question stands for fifteen seconds, and a tab may
       * navigate in that time, so the answer is judged again
       * against the tabs as they then stand. What was asked
       * about is captured here - each closing tab's address,
       * document and guarded state - and Close anyway closes
       * only while every tab still stands as captured. A tab
       * that moved to another guarded page is asked about
       * afresh; one that moved to an unguarded page is simply
       * left standing, since the agreement named the page that
       * was there, not whichever page replaced it. The dedupe
       * key carries each guarded tab's navigation identity, so
       * the fresh question is not dropped as a repetition of
       * this one. */
      var asked = closing.map(function (tab) {
        return {
          standing: captureTabStanding(tab),
          beforeUnload: !!tab.beforeUnload
        };
      });
      toast({
        kind: 'warning',
        message: guarded.length === 1
          ? guardedHost + ' may have unsaved changes. Close the tab anyway?'
          : guarded.length + ' of these tabs may have unsaved changes. ' +
            'Close them anyway?',
        actionLabel: 'Close anyway',
        timeout: 15000,
        dedupeKey: 'beforeunload-close\n' +
          closing.map(function (tab) { return tab.id; }).join(',') +
          '\n' + guarded.map(function (tab) {
            return tab.navToken + '/' + tab.loadStarted;
          }).join(','),
        onAction: function () {
          var unchanged = asked.every(function (entry) {
            return tabStillStands(entry.standing) &&
              !!entry.standing.tab.beforeUnload === entry.beforeUnload;
          });
          if (unchanged) {
            closeWithUndo(closing, message, true, afterClose);
          } else if (closing.some(function (tab) {
            return !tab.closed && tab.beforeUnload;
          })) {
            closeWithUndo(closing, message, false, afterClose);
          }
        }
      });
      return;
    }
    var snapshots = closing.map(snapshotTab);
    var closedTabUnsaved = false;
    closing.forEach(function (tab) {
      var url = webUrlOf(tab);
      if (url && url.length <= C.MAX_STORED_URL &&
          !Y.url.hasCredentials(url) &&
          !Y.settings.recordClosedTab(url, tab.title,
            copySandboxRestrictions(tab.sandboxRestrictions))) {
        closedTabUnsaved = true;
      }
    });
    if (closedTabUnsaved) {
      toast({
        kind: 'warning',
        message: Y.settings.unreadableList('closedTabs') !== null ||
            Y.settings.listAccessUnreadable('closedTabs')
          ? 'The closed tab was not recorded: saved closed ' +
            'tabs could not be read, so nothing new is ' +
            'recorded until the unreadable value is copied ' +
            'or discarded in Settings.'
          : 'The closed tab could not be saved to storage, ' +
            'so it may not stand in History when this window ' +
            'closes.',
        dedupeKey: 'closed-tab-save',
        timeout: 10000
      });
    }
    closing.slice().forEach(function (tab) {
      if (tabs.find(tab.id)) tabs.close(tab.id, { focus: false });
    });
    if (snapshots.some(function (snap) { return snap.wasActive; })) {
      var active = tabs.getActive();
      if (active) focusContent(active);
    }
    var undoable = snapshots.filter(restorable);
    var total = snapshots.length;
    var record = undoable.length ? { snapshots: undoable } : null;
    if (record) {
      closedStack.push(record);
      while (closedStack.length > C.MAX_CLOSED_STACK) closedStack.shift();
    }
    /* The reopen count in the menus follows the stack. */
    sendTabs('ui:tabs');
    /* A close that can be reopened whole says nothing: the tab
     * is gone from the strip, and Alt+Shift+T and the menus
     * reopen it. Only a close some of which cannot be restored
     * warns, with Undo for the rest. */
    if (undoable.length < total) {
      toast({
        message: message + (undoable.length
          ? ' Undo restores ' + undoable.length + ' of ' + total +
            '; ' + (total - undoable.length) +
            ' cannot be restored (the address is too long).'
          : total === 1
            ? ' It cannot be restored (the address is too long).'
            : ' None of them can be restored (the addresses are ' +
              'too long).'),
        kind: 'warning',
        actionLabel: undoable.length ? 'Undo' : undefined,
        timeout: 10000,
        onAction: record ? function () {
          restoreClosedRecord(record, false, false);
        } : undefined
      });
    }
    if (afterClose) afterClose();
  }

  function reopenClosed() {
    var record = closedStack[closedStack.length - 1];
    if (!record) {
      toast({ message: 'No closed tab to reopen.', kind: 'warning' });
      return;
    }
    /* What did not fit stays in the record on top of the stack:
     * closing a tab to make room and reopening again reaches
     * it, and a partial close's Undo toast, if it is still up,
     * restores that remainder and nothing already reopened. */
    restoreClosedRecord(record, true, true);
  }

  /* A tab's history as a display names it: the recorded entries,
   * with a load that has committed in the frame but is not
   * recorded yet stood in as where the tab stands
   * (tab-sync-poller.js committedLoad) - past the recorded
   * position for a push, over the entry it replaces or steps
   * to otherwise. Recording is not brought forward for a
   * display. The entries ahead of a committed push are left
   * out: its landing drops them, and Back / Forward already
   * measure from the committed load. Entries before it keep
   * their place and address, so a choice verified by both
   * still names the same entry; the stood-in entry is the
   * current one and is never chosen. */
  function displayHistory(tab) {
    var snapshot = tab.history.snapshot();
    var urls = snapshot.urls.slice();
    var titles = snapshot.titles.slice();
    var hashes = snapshot.hashes.slice();
    var index = snapshot.index;
    var committed = Y.tabSyncPoller.committedLoad(tab);
    if (committed) {
      if (committed.replace && index >= 0) {
        urls[index] = committed.url;
        titles[index] = committed.title;
        hashes[index] = null;
      } else {
        urls = urls.slice(0, index + 1);
        titles = titles.slice(0, index + 1);
        hashes = hashes.slice(0, index + 1);
        urls.push(committed.url);
        titles.push(committed.title);
        hashes.push(null);
        index += 1;
      }
    }
    return { urls: urls, titles: titles, hashes: hashes, index: index };
  }

  /* The entries for the Back / Forward list: at most fifteen,
   * nearest first, the current entry first and marked. Labels are
   * the addresses without passwords, capped; an internal page names
   * itself. A choice carries the entry's index and label back as
   * 'ui:historyGo', and the step is recomputed there. */
  function historyEntries(direction) {
    var tab = tabs.getActive();
    if (!tab) return [];
    var snapshot = displayHistory(tab);
    var index = snapshot.index;
    var out = [];
    var step = direction === 'back' ? -1 : 1;
    for (var i = index; i >= 0 && i < snapshot.urls.length &&
        out.length < C.MAX_HISTORY_MENU_ENTRIES; i += step) {
      out.push({
        index: i,
        label: Y.url.stripPassword(snapshot.urls[i])
          .slice(0, C.MAX_HISTORY_MENU_LABEL),
        title: Y.text.truncate(String((snapshot.titles && snapshot.titles[i]) ||
          (i === index ? tab.title : '') || ''), C.MAX_HISTORY_TITLE),
        current: i === index
      });
      if (step < 0 && i === 0) break;
    }
    return out;
  }

  function contextAction(id, action) {
    var tab = tabs.find(id);
    if (!tab) return;
    if (action === 'reload') tabs.reload(tab);
    else if (action === 'stop') tabs.stop(tab);
    else if (action === 'duplicate') tabs.duplicate(id);
    else if (action === 'pin') tabs.setPinned(id, true);
    else if (action === 'unpin') tabs.setPinned(id, false);
    else if (action === 'mute') tabs.setMuted(tab, true);
    else if (action === 'unmute') tabs.setMuted(tab, false);
    /* The context menu's Close tab is an explicit close and closes
     * a pinned tab too; the incidental closes (the close button,
     * middle-click, Delete, Alt+W) come through 'ui:close' below
     * and never close a pinned tab. The bulk closes spare pinned
     * tabs, as a browser's do. */
    else if (action === 'close') closeWithUndo([tab], '1 tab closed.');
    else if (action === 'closeOthers') {
      var others = tabs.getTabs().filter(function (t) {
        return t.id !== id && !t.pinned;
      });
      closeWithUndo(others,
        others.length + (others.length === 1 ? ' other tab' : ' other tabs') +
        ' closed.', false, function () {
          var kept = tabs.find(id);
          if (kept) {
            tabs.activate(id);
            /* The kept tab is the front now; focus goes to its
             * page, not to whichever tab the closes left active
             * on the way. While a beforeunload question stands
             * neither happens: the tabs are still open. */
            focusContent(kept);
          }
        });
    } else if (action === 'closeAfter') {
      var after = tabs.getTabs().slice(tabs.indexOf(id) + 1)
        .filter(function (t) { return !t.pinned; });
      closeWithUndo(after,
        after.length + (after.length === 1 ? ' tab' : ' tabs') + ' closed.');
    }
  }

  /* ---- where the interface is: place the tab pages, stack the interface ---- */

  /* Resolved on the first geometry applied, whether the interface reported
   * it or the fallback below supplied it. */
  var firstGeometry = null;
  var GEOMETRY_FALLBACK_MS = 3000;

  function px(n) {
    return Math.round(n * 100) / 100 + 'px';
  }

  /*
   * The tab pages are placed over the hole. The interface frame is underneath
   * them (never clipped) except while it is "modal": then it is put on top,
   * unclipped, and the pages cannot be reached until the menu / drawer closes.
   * Until the first geometry is applied the pages have no place to be:
   * #content carries no "is-placed" class and the stylesheet keeps it
   * hidden and unreachable (".content:not(.is-placed)"), so it cannot cover
   * the interface at its unplaced full-window size.
   */
  function applyGeometry(geometry) {
    var c = geometry.content;

    contentEl.style.left = px(c.x);
    contentEl.style.top = px(c.y);
    contentEl.style.width = px(c.w);
    contentEl.style.height = px(c.h);
    contentEl.classList.add('is-placed');

    uiFrame.classList.toggle('is-modal', !!geometry.modal);
    if (firstGeometry) {
      var resolve = firstGeometry;
      firstGeometry = null;
      resolve();
    }
  }

  /*
   * Builds the controller (host document, transport, wasm) in idle time so
   * the first web navigation does not pay the whole start-up. It starts
   * only once the interface has announced itself ("ui:ready") and reported
   * its first geometry, so it never competes with the shell's own start-up;
   * the delay and the idle wait keep it off that path, a hidden shell waits
   * until it is shown, and a data-saver connection skips it altogether.
   * Failure is silent here: the first navigation retries and surfaces the
   * error.
   */
  var uiReady = false;
  var geometryReported = false;
  var prewarmStarted = false;
  /* Start-up is over (the interface announced itself and reported
   * geometry, or the fallback said so): a prewarm held back only
   * by the connection may start when the connection allows. */
  var prewarmEligible = false;

  /* A connection that asks for less data, or is slow enough that the
   * controller's wasm would compete with the first page the user
   * actually asked for, skips the prewarm; the first navigation builds
   * the controller then, as it would without a prewarm. */
  function connectionSaver() {
    try {
      var connection = global.navigator && global.navigator.connection;
      if (!connection) return false;
      if (connection.saveData) return true;
      return connection.effectiveType === 'slow-2g' ||
        connection.effectiveType === '2g';
    } catch (err) {
      return false;
    }
  }

  /*
   * `startupOver` is the geometry fallback below: the interface has had
   * its chance to announce itself and report geometry, so the prewarm no
   * longer competes with start-up even if one of those never arrived.
   * Without it, a shell whose interface never reports geometry would
   * never prewarm at all.
   */
  function maybePrewarmController(startupOver) {
    if (prewarmStarted) return;
    if (!startupOver && (!uiReady || !geometryReported)) return;
    prewarmEligible = true;
    /* A data-saver connection holds the prewarm back without
     * spending it: the latch is set only when the prewarm is
     * actually scheduled, and a connection change retries. */
    if (connectionSaver()) {
      watchConnectionForPrewarm();
      return;
    }
    prewarmStarted = true;
    schedulePrewarm();
  }

  var prewarmConnectionWatched = false;
  function watchConnectionForPrewarm() {
    if (prewarmConnectionWatched) return;
    try {
      var connection = global.navigator && global.navigator.connection;
      if (!connection || !connection.addEventListener) return;
      prewarmConnectionWatched = true;
      connection.addEventListener('change', function () {
        if (prewarmEligible) maybePrewarmController(true);
      });
    } catch (err) { /* no connection signal: first navigation builds it */ }
  }

  /* Controller prewarm: idle time after this delay, forced by the
   * timeout. */
  var CONTROLLER_PREWARM_DELAY_MS = 1000;
  var CONTROLLER_PREWARM_IDLE_TIMEOUT_MS = 5000;

  function schedulePrewarm() {
    var warm = function () {
      if (document.hidden) {
        document.addEventListener('visibilitychange', function onVisible() {
          if (document.hidden) return;
          document.removeEventListener('visibilitychange', onVisible);
          schedulePrewarm();
        });
        return;
      }
      if (connectionSaver()) {
        /* The connection turned saver while waiting: unspend the
         * latch and let a later change schedule it again. */
        prewarmStarted = false;
        watchConnectionForPrewarm();
        return;
      }
      scramjet.ensure().catch(function () { /* surfaced on first navigation */ });
    };
    setTimeout(function () {
      if (typeof global.requestIdleCallback === 'function') {
        global.requestIdleCallback(warm, { timeout: CONTROLLER_PREWARM_IDLE_TIMEOUT_MS });
      } else {
        setTimeout(warm, 0);
      }
    }, CONTROLLER_PREWARM_DELAY_MS);
  }

  /* ------------------------------------------------------- permissions */

  /*
   * Site permission prompts. Every powerful-feature request the Scramjet
   * patch intercepts (camera, microphone, geolocation, device pickers,
   * passkeys, DRM, ... - the full list is config PERMISSION_FEATURES)
   * reaches the shell through the bridge
   * (bridge-proxy.js), which resolves the requesting window to its tab
   * and supplies the requesting document's real origin; the origin is
   * derived there, never taken from a page-supplied string. The bridge
   * calls:
   *
   *   requestPermission({ tab, origin, features, detail, document })
   *     -> Promise<{ allowed: [...], denied: [...] }>
   *   permissionState({ tab, origin, features, detail })
   *     -> 'granted' | 'denied' | 'prompt'
   *   confirmAction({ tab, origin, kind, scheme })
   *     -> Promise<boolean>
   *
   * `tab` is the tab record, `origin` the real origin
   * ("https://example.com"), `document` the requesting document (a frame
   * inside the tab may ask; omitted means the tab's top document), and
   * `features` a non-empty subset of PERMISSION_FEATURES, at most
   * C.MAX_PERMISSION_FEATURES of them. `detail` is the granularity
   * inside the one feature the request names (common/
   * permission-detail.js), or null; it is part of the request's
   * identity
   * everywhere below - the joining of identical requests, the block
   * cooldown and the stored grant - so a decision for one form of a
   * feature never answers for another. The promise never rejects and
   * answers per feature: the features a stored grant already covers
   * and the ones the user allows are `allowed`, the rest `denied`, so
   * a request for several features can be partly allowed (the prompt
   * carries a checkbox per feature) and the page can proceed with
   * the allowed part. Every failure - malformed request, tab gone,
   * dialog unanswered - denies the part it touches.
   *
   * The user decides in the interface, over the channel:
   *   container -> interface  ui:permissionRequest
   *                           { id, origin, topOrigin, features, detail }
   *   interface -> container  ui:permissionDecision
   *                           { id, decision, features }
   *                           decision: 'allow' | 'always' | 'block' |
   *                           'dismiss' (no answer, no cooldown);
   *                           features always crosses, naming the
   *                           allowed subset of an allowing answer
   *                           (empty for block / dismiss)
   *   container -> interface  ui:permissionCancel  { id }
   *                           (the request was withdrawn: tab closed or
   *                           navigated, or the dialog timed out)
   *   interface -> container  ui:permissionFocusReturn { id }
   *                           (the prompt closed with focus in it and
   *                           no interface place to return it to: it
   *                           came from the page, and goes back to
   *                           the element the page had focused when
   *                           the prompt was shown)
   * Ids are "perm-<n>", one outstanding dialog at a time, like toast
   * ids. Requests queue in order; an identical request (same tab, same
   * requesting document, origin, feature set and detail) joins the dialog
   * already queued or showing instead of opening another. A dialog is
   * only shown for the active tab: a request from a background tab is
   * held in the queue until its tab is brought forward, and a
   * showing dialog hides when its tab goes to the background and
   * shows again when it returns, so the prompt is never
   * attributed to whichever tab happens to be showing. A
   * request whose asking document is gone - the tab closed, its top
   * document replaced, or the requesting document itself replaced or
   * no longer on the origin that asked, checked when it is shown and
   * again when the answer arrives - is denied, and an "always" answer
   * for it saves nothing. A same-document step (pushState, a hash link)
   * in the top document or the requesting frame is not the document
   * going away and does not stale the request.
   *
   * A "block" answer also starts a cooldown: for
   * PERMISSION_BLOCK_COOLDOWN_MS the same origin asking for any of the
   * blocked features in the same form is denied without a dialog, in
   * memory only, so a site cannot wear the user down by asking again
   * at once. The features left unchecked in an allowing answer are
   * refused the same way. Dismissing the dialog, a dialog that times
   * out, and a withdrawn dialog are not blocks and start none.
   *
   * "Always allow" is stored by the settings store
   * (common/settings/store.js, in this bundle) as
   *   settings.permissions =
   *     [ { origin, feature, detail?, expiresAt? }, ... ]
   * where an entry covers a request only when its detail is exactly
   * the request's (an entry with no detail covers a request with
   * none).
   * at most the schema's MAX_PERMISSIONS entries. The store is read
   * fresh for every request (and again as a queued dialog would show),
   * so revoking a grant in Settings takes effect on the next request
   * and a damaged value simply prompts again. At the cap a new "always"
   * answer is not stored, behaves as allow-once, and the user is told
   * it was not saved. An http origin's "always" answer is never
   * stored either - the origin is not authenticated, so a grant for
   * it could be exercised by whoever answers for the host - and
   * behaves as allow-once, with the same notice; a stored entry for
   * an http origin is dropped when settings are read and never
   * covers a request. Proxied pages cannot
   * read or write the grants: their storage is the proxy's per-site
   * namespace, not this origin's localStorage.
   */
  var PERMISSION_FEATURES = C.PERMISSION_FEATURES;
  var MAX_PERMISSION_QUEUE = C.MAX_PERMISSION_QUEUE;
  var PERMISSION_DIALOG_TIMEOUT_MS = 120000;
  /* A request waits at most this long with its tab in the
   * background for the tab to come forward; after that it is
   * denied without a dialog (and without a cooldown), rather than
   * surfacing long after the page asked. Time queued behind
   * another prompt with its tab in front is not background time
   * and does not spend this budget. */
  var PERMISSION_BACKGROUND_TIMEOUT_MS = 60000;
  var PERMISSION_BLOCK_COOLDOWN_MS = 5 * 60 * 1000;
  var MAX_PERMISSION_COOLDOWNS = 512;
  var permissionSeq = 0;
  var permissionQueue = [];
  var permissionActive = null;
  /* The last prompt withdrawn without a decision: its focus
   * return, if the interface sends one, arrives after the
   * withdrawal settled it, and names it by id. */
  var permissionWithdrawn = null;
  var permissionCooldowns = Object.create(null); // origin + feature + detail -> expiry
  var permissionCooldownOrder = [];

  /* The tab bar badges a tab whose permission requests are waiting
   * for it to come forward; every queue change re-sends the list. */
  function syncPermissionBadges() {
    sendTabs('ui:tabs');
  }

  function permissionExpiredToast(entry) {
    toast({
      kind: 'warning',
      message: 'A permission request from ' +
        Y.originDisplay.displayOrigin(entry.origin) +
        ' expired without an answer and was refused.',
      timeout: 10000,
      dedupeKey: 'permission-expired\n' + entry.origin
    });
  }

  /* True when any of `features`, in the form `detail` names, is in its
   * block cooldown for `origin`. Expired entries are dropped as they
   * are met. */
  function inBlockCooldown(origin, features, detail) {
    var now = performance.now();
    var cooled = false;
    features.forEach(function (feature) {
      var key = Y.permissionDetail.identityKey(origin, feature, detail);
      var until = permissionCooldowns[key];
      if (!until) return;
      if (until > now) cooled = true;
      else dropBlockCooldown(key);
    });
    return cooled;
  }

  /* The order list is the cooldowns' eviction order, oldest first,
   * and holds each live key exactly once: an expired key leaves
   * both structures together, and noting a cooldown again moves
   * its key to the newest end. A stale order entry left behind
   * would otherwise evict the live cooldown a later block created
   * under the same key, and a refreshed cooldown kept at its first
   * place would be evicted ahead of older untouched ones. */
  function dropBlockCooldown(key) {
    delete permissionCooldowns[key];
    var at = permissionCooldownOrder.indexOf(key);
    if (at !== -1) permissionCooldownOrder.splice(at, 1);
  }

  function noteBlockCooldown(origin, features, detail) {
    var until = performance.now() + PERMISSION_BLOCK_COOLDOWN_MS;
    features.forEach(function (feature) {
      var key = Y.permissionDetail.identityKey(origin, feature, detail);
      var at = permissionCooldownOrder.indexOf(key);
      if (at !== -1) permissionCooldownOrder.splice(at, 1);
      permissionCooldownOrder.push(key);
      permissionCooldowns[key] = until;
    });
    while (permissionCooldownOrder.length > MAX_PERMISSION_COOLDOWNS) {
      delete permissionCooldowns[permissionCooldownOrder.shift()];
    }
  }

  /* Site data was deleted for a host (or, with no host, for
   * every site): its block cooldowns go too, or the site would
   * go on being refused without a prompt by a decision the
   * deletion claimed to remove. A cooldown key names its
   * origin first (permission-detail.js identityKey). */
  function forgetPermissionCooldowns(host) {
    permissionCooldownOrder.slice().forEach(function (key) {
      if (!host) {
        dropBlockCooldown(key);
        return;
      }
      try {
        if (new URL(key.split('\n')[0]).hostname === host) {
          dropBlockCooldown(key);
        }
      } catch (err) { /* a key naming no origin stands */ }
    });
  }

  function validPermissionOrigin(origin) {
    return Y.permissionDetail.isOrigin(origin);
  }

  /* The canonical form of a feature list, or null when it is not a
   * non-empty subset of PERMISSION_FEATURES within the size cap the
   * bridge and the protocol validator enforce. */
  function normalizePermissionFeatures(features) {
    if (!Array.isArray(features) || !features.length ||
        features.length > C.MAX_PERMISSION_FEATURES) return null;
    var wanted = Object.create(null);
    for (var i = 0; i < features.length; i++) {
      if (PERMISSION_FEATURES.indexOf(features[i]) === -1) return null;
      wanted[features[i]] = true;
    }
    return PERMISSION_FEATURES.filter(function (f) { return wanted[f]; });
  }

  /* The stored always-allow entries, read fresh from the store on every
   * call so a revocation in Settings applies to the very next request.
   * The store sanitises on load, so every entry is already well-formed,
   * deduplicated and within the cap. */
  function alwaysAllowEntries() {
    try {
      return Y.settings.getPermissions();
    } catch (err) {
      return []; /* damaged settings prompt again */
    }
  }

  /* The features of a request that still need asking about: a stored
   * entry covers a feature only when its detail is exactly the
   * request's, so a grant for MIDI without sysex does not cover a
   * request with it, and the reverse. */
  function uncoveredFeatures(entries, origin, features, detail) {
    return features.filter(function (feature) {
      return !Y.permissionDetail.findGrant(entries, origin, feature, detail);
    });
  }

  /* Remember an "always" answer through the store, in its
   * three outcomes (store.js grantPermissions): 'granted',
   * 'granted-unsaved' standing in this window only, or null
   * when it could not be stored at all (the grant cap, the
   * stored-detail caps, damaged settings) and the answer
   * stands as allow-once. */
  function saveAlwaysAllow(origin, features, detail) {
    try {
      return Y.settings.grantPermissions(origin, features, detail);
    } catch (err) {
      return null;
    }
  }

  /* A per-feature answer: `allowed` is the subset of `requested`
   * that may proceed; everything else asked for is denied. */
  function permissionResult(requested, allowed) {
    var granted = (requested || []).filter(function (feature) {
      return allowed.indexOf(feature) !== -1;
    });
    return {
      allowed: granted,
      denied: (requested || []).filter(function (feature) {
        return granted.indexOf(feature) === -1;
      })
    };
  }

  /* Answers every waiter of an entry with the per-feature result
   * for the features that waiter asked for: joined requests may
   * have asked for different sets (one part already covered by a
   * stored grant), and each is answered for its own set. */
  function answerWaiters(entry, allowed) {
    entry.waiters.forEach(function (waiter) {
      waiter.resolve(permissionResult(waiter.requested, allowed));
    });
  }

  /* The features of `features` a stored entry covers for `origin`
   * in exactly the form `detail` names. An http origin is never
   * covered: its grants are not stored (see above), and one that
   * is somehow present does not apply. */
  function coveredFeatures(entries, origin, features, detail) {
    if (origin.indexOf('https://') !== 0) return [];
    var uncovered = uncoveredFeatures(entries, origin, features, detail);
    return features.filter(function (feature) {
      return uncovered.indexOf(feature) === -1;
    });
  }

  /* The real origin of a document inside a tab, decoded from its
   * proxied location, or null when it is not a proxied web page. As
   * in bridge-proxy.js requestingOrigin, the origin is decoded from
   * the proxied path itself: a proxied form that does not decode, and
   * any other page on this app's origin, yields null rather than this
   * app's origin. */
  function documentOrigin(doc) {
    try {
      var here = new URL(doc.location.href);
      if (here.origin !== Y.url.appOrigin()) return null;
      var decoded = Y.url.decodeProxyPath(here.pathname, '', '');
      if (!decoded) return null;
      var u = new URL(decoded);
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
    } catch (err) {
      return null;
    }
  }

  /* The asking document is still there to be granted: same tab, same
   * top document, and the requesting document itself - which may be a
   * frame inside the tab - still inside that tab and still on the
   * origin that asked. Identity, not URL: a reload or a navigation to
   * the same URL is a different document, and a same-document step
   * keeps the document it started in. */
  function permissionTabCurrent(entry) {
    if (tabs.find(entry.tab.id) !== entry.tab || entry.tab.closed ||
        entry.tab.kind !== 'web') {
      return false;
    }
    try {
      if (entry.tab.iframe.contentDocument !== entry.topDocument) return false;
      var win = entry.document && entry.document.defaultView;
      if (!win) return false;
      var top = entry.tab.iframe.contentWindow;
      var w = win;
      var inside = false;
      for (var depth = 0; w && depth < 32; depth++) {
        if (w === top) { inside = true; break; }
        var wParent = Y.frameAccess.parent(w);
        if (!wParent || wParent === w) break;
        w = wParent;
      }
      return inside && documentOrigin(entry.document) === entry.origin;
    } catch (err) {
      return false;
    }
  }

  /*
   * The element the page had focused when the prompt was shown,
   * remembered on the entry: taking focus into the interface
   * blurs it (the page document's activeElement falls back to
   * its body), so nothing later can name it again. The walk
   * follows the focus chain - a nested frame's document, a
   * shadow root - to the deepest element; focusing that element
   * again restores the whole chain. Focus in the interface, or
   * nowhere, leaves the top document's body active and records
   * nothing.
   */
  function capturePermissionFocus(entry) {
    entry.focusReturn = null;
    try {
      var el = entry.topDocument && entry.topDocument.activeElement;
      while (el) {
        var next = null;
        if (el.shadowRoot && el.shadowRoot.activeElement) {
          next = el.shadowRoot.activeElement;
        } else if (Y.frameAccess.contentDocument(el) &&
            Y.frameAccess.contentDocument(el).activeElement) {
          next = Y.frameAccess.contentDocument(el).activeElement;
        }
        if (!next || next === el) break;
        el = next;
      }
      if (el && el !== entry.topDocument.body &&
          el !== entry.topDocument.documentElement) {
        entry.focusReturn = el;
      }
    } catch (err) { /* the page went away: nothing to return to */ }
  }

  /* Focus back to the captured element, or to the page itself
   * when there is none left to focus. Only while the asking tab
   * is the one in front: returning focus into a background tab
   * would take it from wherever the user now is. */
  function restorePermissionFocus(entry) {
    var el = entry.focusReturn;
    entry.focusReturn = null;
    if (entry.tab !== tabs.getActive() || entry.tab.closed) return;
    if (el && el.isConnected && !el.disabled &&
        !(el.closest && el.closest('[hidden]'))) {
      try { el.focus(); return; } catch (err) { /* gone: below */ }
    }
    focusContent(entry.tab);
  }

  /* `userDecided` marks an answer the user actually gave, as opposed
   * to a withdrawal or timeout settled as a denial: only a user's
   * "block" starts the cooldown. */
  /*
   * `grantedFeatures` is the subset of entry.features the user
   * allowed (all of them for a plain Allow / Always allow). The
   * features left out were explicitly refused in the same answer,
   * so they take the block cooldown; a dismissed prompt (Escape, a
   * click outside it) is decision 'dismiss' and starts no cooldown
   * at all - only an explicit Block, or an unchecked feature in an
   * allowing answer, does. The waiting page is answered per
   * feature: what a stored grant covered plus what the user
   * allowed may proceed, and the refused part is denied (and, for
   * 'always', the allowed part is stored).
   */
  function settlePermission(entry, decision, userDecided, grantedFeatures) {
    if (permissionActive !== entry) return;
    permissionActive = null;
    clearTimeout(entry.timer);
    /* The waiters are answered and the queue pumped from the
     * finally below, whatever the settling work does: a throw
     * in it (a storage read, a toast, a focus return) left
     * this entry's page waiting forever and every prompt
     * behind it unshown, the queue stopped for the shell's
     * life. The answer stands at the user's allowed part as
     * soon as that is known, and at nothing before it, so a
     * failure answers closed rather than not at all. */
    var holder = { answer: [] };
    try {
      holder.answer = settlePermissionAnswer(entry, decision,
        userDecided, grantedFeatures, holder);
    } finally {
      try {
        answerWaiters(entry, holder.answer);
      } finally {
        pumpPermissionQueue();
      }
    }
  }

  /* The settling work itself: cooldown, the stored grant, the
   * covered part read again and the focus return, answering
   * the features the waiters may proceed with. The allowed
   * part is written into the caller's holder as soon as it
   * is known, so a failure after that point still answers
   * with it. */
  function settlePermissionAnswer(entry, decision, userDecided,
      grantedFeatures, holder) {
    /* A withdrawn prompt's focus return arrives after this
     * settle and names it; a decided one's arrived before its
     * decision. The previous withdrawn entry's captured element
     * is released either way. */
    if (permissionWithdrawn && permissionWithdrawn !== entry) {
      permissionWithdrawn.focusReturn = null;
    }
    permissionWithdrawn = userDecided ? null : entry;
    var current = permissionTabCurrent(entry);
    var allowed = (decision === 'allow' || decision === 'always')
      ? entry.features.filter(function (feature) {
        return grantedFeatures.indexOf(feature) !== -1;
      })
      : [];
    var refused = entry.features.filter(function (feature) {
      return allowed.indexOf(feature) === -1;
    });
    holder.answer = current
      ? entry.requested.filter(function (feature) {
        return allowed.indexOf(feature) !== -1;
      })
      : [];
    if (current && userDecided && decision !== 'dismiss' && refused.length) {
      noteBlockCooldown(entry.origin, refused, entry.detail);
    }
    if (current && decision === 'always' && allowed.length) {
      var saved = entry.origin.indexOf('https://') === 0
        ? saveAlwaysAllow(entry.origin, allowed, entry.detail)
        : null;
      if (saved !== 'granted') {
        toast({
          kind: 'warning',
          message: saved === 'granted-unsaved'
            ? 'Always allow stands in this window only: it ' +
              'could not be saved to storage, so this site ' +
              'will ask again when this window closes.'
            : entry.origin.indexOf('https://') === 0
              ? 'Always allow could not be saved, so this site will ask again next time.'
              : 'Always allow is not saved for http sites, so this site will ask again next time.',
          timeout: 10000,
          /* The origin stands in the key: the wording names
           * no site, so another origin's same wording is a
           * different showing, not a repetition. (The three
           * wordings differ in the message itself, which the
           * registry's identity carries.) */
          dedupeKey: 'permission-save\n' + entry.origin
        });
      }
    }
    /* The covered part is read again as the answer lands: a grant
     * revoked while the prompt was showing no longer covers its
     * feature, and one saved meanwhile covers a feature the prompt
     * did not name. A feature the prompt did name and the user
     * refused stays refused whatever was saved meanwhile. */
    var coveredNow = current
      ? coveredFeatures(alwaysAllowEntries(), entry.origin,
          entry.requested, entry.detail)
      : [];
    /* Focus returns before the page is answered and before the
     * next prompt is shown: the page's own continuation may move
     * it again, and the next prompt captures the place this one
     * returned it to. */
    if (entry.restoreFocus && current) restorePermissionFocus(entry);
    else if (userDecided) entry.focusReturn = null;
    /* A withdrawn entry keeps its captured element for the
     * focus return that follows the withdrawal. */
    return current
      ? entry.requested.filter(function (feature) {
        return allowed.indexOf(feature) !== -1 ||
          (entry.features.indexOf(feature) === -1 &&
            coveredNow.indexOf(feature) !== -1);
      })
      : [];
  }

  function cancelPermission(entry) {
    if (permissionActive !== entry) return;
    try {
      sendToUi({ type: 'ui:permissionCancel', id: entry.id });
    } catch (err) { /* interface gone */ }
    settlePermission(entry, 'block');
  }

  /* Withdraws the showing dialog, and drops queued requests, whose tab
   * has closed or navigated since asking. */
  function invalidateStalePermissions() {
    var queuedBefore = permissionQueue.length;
    permissionQueue = permissionQueue.filter(function (entry) {
      if (permissionTabCurrent(entry)) return true;
      if (entry.backgroundTimer !== null) {
        clearTimeout(entry.backgroundTimer);
        entry.backgroundTimer = null;
      }
      entry.backgroundSince = null;
      answerWaiters(entry, []);
      return false;
    });
    if (permissionQueue.length !== queuedBefore) syncPermissionBadges();
    if (permissionActive && !permissionTabCurrent(permissionActive)) {
      cancelPermission(permissionActive);
    }
  }

  /* The background budget runs only while the entry's tab is not
   * the active one. Coming forward pauses it with what remains;
   * going back resumes it. An entry whose budget runs out is
   * denied for the part no stored grant covers, as a queued
   * expiry always was. */
  function syncBackgroundWait(entry) {
    var queued = permissionQueue.indexOf(entry) !== -1;
    if (!queued || entry.tab === tabs.getActive()) {
      if (entry.backgroundTimer !== null) {
        clearTimeout(entry.backgroundTimer);
        entry.backgroundTimer = null;
      }
      if (entry.backgroundSince !== null) {
        entry.backgroundMsLeft = Math.max(0,
          entry.backgroundMsLeft -
            (performance.now() - entry.backgroundSince));
        entry.backgroundSince = null;
      }
      return;
    }
    if (entry.backgroundTimer !== null) return;
    entry.backgroundSince = performance.now();
    entry.backgroundTimer = setTimeout(function () {
      entry.backgroundTimer = null;
      entry.backgroundSince = null;
      entry.backgroundMsLeft = 0;
      if (entry.tab === tabs.getActive()) return;
      var at = permissionQueue.indexOf(entry);
      if (at === -1) return;
      permissionQueue.splice(at, 1);
      /* The asking document may have gone while the budget
       * ran: a covered grant is answered to it alone, never
       * to whatever document stands in the tab now, and no
       * expiry toast names a request nobody is waiting on. */
      if (!permissionTabCurrent(entry)) {
        syncPermissionBadges();
        answerWaiters(entry, []);
        return;
      }
      permissionExpiredToast(entry);
      syncPermissionBadges();
      answerWaiters(entry,
        coveredFeatures(alwaysAllowEntries(), entry.origin,
          entry.requested, entry.detail));
    }, entry.backgroundMsLeft);
  }

  function syncBackgroundWaits() {
    permissionQueue.slice().forEach(syncBackgroundWait);
  }

  function pumpPermissionQueue() {
    if (permissionActive || uiSwapped) return;
    for (var i = 0; i < permissionQueue.length; i++) {
      var entry = permissionQueue[i];
      /* Held until its tab is the active one (see the note above);
       * later requests for the active tab are not held behind it. */
      if (entry.tab !== tabs.getActive()) continue;
      if (entry.backgroundMsLeft <= 0) {
        /* The budget ran out while its timer was throttled (a
         * hidden shell): bringing the tab forward now does not
         * revive a request that waited too long behind it. */
        permissionQueue.splice(i, 1);
        i--;
        syncBackgroundWait(entry);
        if (!permissionTabCurrent(entry)) {
          answerWaiters(entry, []);
          continue;
        }
        permissionExpiredToast(entry);
        answerWaiters(entry,
          coveredFeatures(alwaysAllowEntries(), entry.origin,
            entry.requested, entry.detail));
        continue;
      }
      permissionQueue.splice(i, 1);
      i--;
      syncBackgroundWait(entry);
      if (!permissionTabCurrent(entry)) {
        answerWaiters(entry, []);
        continue;
      }
      /* Always-allow is re-read as the dialog would show: an entry saved
       * or revoked while this request queued decides it here. */
      var entries = alwaysAllowEntries();
      entry.features = entry.requested.filter(function (feature) {
        return coveredFeatures(entries, entry.origin,
          entry.requested, entry.detail).indexOf(feature) === -1;
      });
      if (!entry.features.length) {
        answerWaiters(entry, entry.requested);
        continue;
      }
      if (inBlockCooldown(entry.origin, entry.features, entry.detail)) {
        answerWaiters(entry,
          coveredFeatures(entries, entry.origin,
            entry.requested, entry.detail));
        continue;
      }
      permissionActive = entry;
      entry.suspended = false;
      entry.timer = setTimeout(function () {
        if (permissionTabCurrent(entry)) {
          permissionExpiredToast(entry);
        }
        cancelPermission(entry);
      }, PERMISSION_DIALOG_TIMEOUT_MS);
      sendPermissionRequest(entry);
      syncPermissionBadges();
      return;
    }
    syncPermissionBadges();
  }

  /* Shows the active entry's prompt in the interface, first time
   * or again after its tab came forward (syncPermissionPrompt). */
  function sendPermissionRequest(entry) {
    /* Before the prompt takes focus: the place it returns to. */
    capturePermissionFocus(entry);
    try {
      /* The prompt names the embedded origin and the top page's
       * origin when they differ. */
      sendToUi({
        type: 'ui:permissionRequest',
        id: entry.id,
        origin: entry.origin,
        topOrigin: entry.topOrigin,
        features: entry.features.slice(),
        detail: entry.detail
      });
    } catch (err) {
      /* No interface to ask: deny rather than leave the page
       * waiting. */
      settlePermission(entry, 'block');
    }
  }

  /* The shown prompt belongs to its tab: switching away hides
   * it (the tab carries the waiting badge, and the dialog
   * timeout keeps running), and bringing the tab forward shows
   * it again, grant guard and all, rather than leaving it over
   * an unrelated tab where an answer would grant the
   * background tab's origin. Hiding is the interface's cancel,
   * which answers nothing; the entry stays active here. */
  function syncPermissionPrompt() {
    var entry = permissionActive;
    if (!entry) return;
    if (entry.tab !== tabs.getActive() && !entry.suspended) {
      entry.suspended = true;
      try {
        sendToUi({ type: 'ui:permissionCancel', id: entry.id });
      } catch (err) { /* interface gone */ }
      syncPermissionBadges();
    } else if (entry.tab === tabs.getActive() && entry.suspended) {
      entry.suspended = false;
      /* The focus return the hiding sent named the place focus
       * had then; the reshown prompt captures its own. */
      entry.restoreFocus = false;
      sendPermissionRequest(entry);
      syncPermissionBadges();
    }
  }

  function onPermissionDecision(m) {
    if (!permissionActive || m.id !== permissionActive.id) return;
    if (m.decision !== 'allow' && m.decision !== 'always' &&
        m.decision !== 'block' && m.decision !== 'dismiss') return;
    /* The answer names the features allowed; anything else in
     * the list is ignored, and a list naming none of the requested
     * features is a refusal of all of them. */
    var grantedFeatures = permissionActive.features.filter(
      function (feature) {
        return m.features.indexOf(feature) !== -1;
      });
    settlePermission(permissionActive, m.decision, true, grantedFeatures);
  }

  /* The prompt closed with focus in it and no interface place
   * to return it to. Before a decision it marks the showing
   * prompt, and settlePermission returns the focus; after a
   * withdrawal it names the withdrawn prompt, and the focus
   * returns here - unless the next prompt is already showing,
   * whose own close returns it instead. */
  function onPermissionFocusReturn(m) {
    if (permissionActive && m.id === permissionActive.id) {
      permissionActive.restoreFocus = true;
      return;
    }
    if (!permissionActive && permissionWithdrawn &&
        m.id === permissionWithdrawn.id) {
      var entry = permissionWithdrawn;
      permissionWithdrawn = null;
      if (permissionTabCurrent(entry)) restorePermissionFocus(entry);
      else entry.focusReturn = null;
    }
  }

  function requestPermission(req) {
    return new Promise(function (resolve) {
      var tab = req && req.tab;
      var features = req && normalizePermissionFeatures(req.features);
      /* The bridge already validated the detail; it is read through
       * the one definition again here, so the queue, the prompt and
       * the stored grant all name the canonical form. */
      var detail = features
        ? Y.permissionDetail.normalize(
          req.detail === undefined ? null : req.detail, features)
        : undefined;
      if (!tab || typeof tab.id !== 'string' || tabs.find(tab.id) !== tab ||
          tab.closed || tab.kind !== 'web' ||
          !validPermissionOrigin(req.origin) || !features ||
          detail === undefined) {
        resolve(permissionResult(features || [], []));
        return;
      }
      var entries = alwaysAllowEntries();
      var covered = coveredFeatures(entries, req.origin, features, detail);
      var ask = features.filter(function (feature) {
        return covered.indexOf(feature) === -1;
      });
      if (!ask.length) {
        resolve(permissionResult(features, features));
        return;
      }
      if (inBlockCooldown(req.origin, ask, detail)) {
        resolve(permissionResult(features, covered));
        return;
      }
      var topDocument = null;
      var document = null;
      try {
        topDocument = tab.iframe.contentDocument;
        document = req.document || topDocument;
      } catch (err) { /* denied below */ }
      /* The document handed over must be the one on the origin asking,
       * inside this tab: the entry below is judged by its identity. */
      var probe = {
        tab: tab, origin: req.origin,
        topDocument: topDocument, document: document
      };
      if (!topDocument || !document || !permissionTabCurrent(probe)) {
        resolve(permissionResult(features, []));
        return;
      }
      var key = tab.id + '\n' + req.origin + '\n' + ask.join(',') + '\n' +
        Y.permissionDetail.key(detail);
      var sameRequest = function (e) {
        return e.key === key && e.document === document;
      };
      /* Joining the prompt on screen only when every feature
       * this request names is one the prompt presents: a feature
       * a stored grant covers now is not presented, and if that
       * grant is revoked while the prompt stands, a joined
       * request would be refused for it without the user ever
       * being asked. Such a request queues on its own instead;
       * when its turn comes the grants are re-read, so it is
       * answered from the grant if it still stands and asked
       * about if it does not. A queued entry may still be
       * joined either way: its features are recomputed from
       * every waiter's request before it is shown. */
      var presented = permissionActive && features.every(function (feature) {
        return permissionActive.features.indexOf(feature) !== -1;
      });
      var existing = permissionActive && presented &&
          sameRequest(permissionActive)
        ? permissionActive
        : permissionQueue.filter(sameRequest)[0];
      if (existing) {
        existing.waiters.push({ resolve: resolve, requested: features });
        /* The entry answers for the union of what its waiters
         * asked for, so a grant revoked while it queues is
         * re-asked about for every waiter. */
        features.forEach(function (feature) {
          if (existing.requested.indexOf(feature) === -1) {
            existing.requested.push(feature);
          }
        });
        return;
      }
      if (permissionQueue.length + (permissionActive ? 1 : 0) >=
          MAX_PERMISSION_QUEUE) {
        toast({
          kind: 'warning',
          message: 'Too many permission requests are already waiting, ' +
            'so the request from ' + Y.originDisplay.displayOrigin(req.origin) +
            ' was refused.',
          timeout: 10000,
          dedupeKey: 'permission-queue-full'
        });
        resolve(permissionResult(features, covered));
        return;
      }
      var entry = {
        id: 'perm-' + (++permissionSeq),
        key: key,
        tab: tab,
        topDocument: topDocument,
        document: document,
        origin: req.origin,
        /* The top page's origin, for the prompt: a request from an
         * embedded frame is attributed to both. It is display
         * only - no grant is keyed by it - so one past the
         * origin cap the wire carries is dropped to null
         * rather than refusing the whole request over the
         * attribution line: the prompt then names the asking
         * origin alone, as for a top-page request. */
        topOrigin: (function () {
          var top = documentOrigin(topDocument);
          return top && Y.permissionDetail.isOrigin(top) ? top : null;
        })(),
        requested: features.slice(),
        features: ask,
        detail: detail,
        waiters: [{ resolve: resolve, requested: features }],
        focusReturn: null,
        restoreFocus: false,
        timer: null,
        backgroundMsLeft: PERMISSION_BACKGROUND_TIMEOUT_MS,
        backgroundSince: null,
        backgroundTimer: null
      };
      permissionQueue.push(entry);
      syncBackgroundWait(entry);
      syncPermissionBadges();
      pumpPermissionQueue();
    });
  }

  /*
   * The state a permissions.query answer reflects for this origin:
   * 'granted' when a stored always-allow entry covers every
   * feature asked for in exactly the form `detail` names (never
   * for an http origin, whose grants are not stored), 'denied'
   * while a block cooldown for any of them runs, and 'prompt'
   * otherwise. Nothing is asked or stored here.
   */
  function permissionState(req) {
    var features = req && normalizePermissionFeatures(req.features);
    var detail = features
      ? Y.permissionDetail.normalize(
        req.detail === undefined ? null : req.detail, features)
      : undefined;
    if (!features || detail === undefined ||
        !validPermissionOrigin(req.origin)) return 'prompt';
    var covered = coveredFeatures(
      alwaysAllowEntries(), req.origin, features, detail);
    if (covered.length === features.length) return 'granted';
    var ask = features.filter(function (feature) {
      return covered.indexOf(feature) === -1;
    });
    if (inBlockCooldown(req.origin, ask, detail)) return 'denied';
    return 'prompt';
  }

  /*
   * A one-off action the user confirms in the shell: a trusted
   * click on a link whose scheme is not http(s) and not one of the
   * known external schemes (mailto:, tel:, sms:), which would hand
   * the address to another app. The confirmation is a toast naming
   * the site and the scheme, with an Open action; nothing is
   * stored, so the next such click asks again. An Open pressed
   * within the activation guard (common/config.js
   * ACTIVATION_GUARD_MS) of the toast appearing is dropped and
   * the toast shown again, so a click already on its way to
   * whatever the toast replaced cannot confirm an action the user
   * has not seen. Dismissing the toast, or letting it expire,
   * refuses. Only the scheme crosses the bridge; the address
   * itself stays in the page, which hands it to the browser once
   * confirmed - the click on the toast is a user activation in
   * this window, and transient activation reaches the tab's frame
   * with it.
   */
  var CONFIRM_TIMEOUT_MS = 30000;
  var MAX_CONFIRMS = 4;
  var confirmsPending = 0;
  /* The confirmations still waiting, by the tab that asked, the
   * top document standing in it, and the toast currently
   * asking: closing that tab, switching away from it, or the
   * document navigating withdraws its toast instead of leaving
   * it naming a site the user is no longer looking at
   * (pruneConfirms, on tab changes). */
  var pendingConfirms = [];

  /* Withdraws a waiting confirmation's toast: its dismissal
   * settles the confirmation as refused and forgets the action,
   * and the interface is told to take the toast down (while the
   * interface is replaced, sendToUi drops its held copy instead,
   * so it never goes out late). */
  function withdrawConfirm(entry) {
    var toastId = entry.toastId;
    if (!toastId) return;
    toasts.onDismiss(toastId);
    sendToUi({ type: 'ui:toastDismiss', id: toastId });
  }

  function pruneConfirms() {
    pendingConfirms.slice().forEach(function (entry) {
      var doc = null;
      try { doc = entry.tab.iframe.contentDocument; }
      catch (err) { /* judged by the tab alone below */ }
      if (!entry.tab.closed && tabs.find(entry.tab.id) === entry.tab &&
          tabs.getActive() === entry.tab &&
          (!entry.doc || !doc || doc === entry.doc)) {
        return;
      }
      withdrawConfirm(entry);
    });
  }

  function confirmAction(req) {
    return new Promise(function (resolve) {
      var tab = req && req.tab;
      var scheme = req && typeof req.scheme === 'string'
        ? req.scheme.toLowerCase() : '';
      if (!tab || tabs.find(tab.id) !== tab || tab.closed ||
          tab.kind !== 'web' || !validPermissionOrigin(req.origin) ||
          (req && req.kind) !== 'external-scheme' ||
          !/^[a-z][a-z0-9+.-]{0,63}:$/.test(scheme) ||
          scheme === 'http:' || scheme === 'https:' ||
          scheme === 'mailto:' || scheme === 'tel:' ||
          scheme === 'sms:' || scheme === 'javascript:' ||
          scheme === 'data:' || scheme === 'blob:' ||
          scheme === 'about:' || scheme === 'file:' ||
          confirmsPending >= MAX_CONFIRMS) {
        resolve(false);
        return;
      }
      confirmsPending++;
      var settled = false;
      var shownAt = 0;
      var deadline = performance.now() + CONFIRM_TIMEOUT_MS;
      var host = Y.url.hostOf(req.origin) || req.origin;
      var entry = { tab: tab, toastId: null, doc: null };
      try { entry.doc = tab.iframe.contentDocument; }
      catch (err) { /* the tab and active checks still stand */ }
      /* The deadline stands on its own, not on the toast: a
       * toast held for a replaced interface, pushed out of a
       * queue, or never answered settles as refused here
       * instead of leaving the confirmation (and its place
       * under MAX_CONFIRMS) waiting for a dismissal that may
       * never be reported. Queue drops also report their
       * dismissal (sendToUi, ui-channel.js), which settles
       * sooner; this is the bound either way. */
      var deadlineTimer = setTimeout(function () {
        /* Withdraw the toast with the refusal: one still held
         * must not be shown after the deadline with an action
         * that no longer answers. */
        withdrawConfirm(entry);
        settle(false);
      }, CONFIRM_TIMEOUT_MS);
      function settle(allowed) {
        if (settled) return;
        settled = true;
        clearTimeout(deadlineTimer);
        confirmsPending--;
        var at = pendingConfirms.indexOf(entry);
        if (at !== -1) pendingConfirms.splice(at, 1);
        resolve(allowed === true && !tab.closed &&
          tabs.find(tab.id) === tab && tabs.getActive() === tab);
      }
      function show() {
        shownAt = performance.now();
        entry.toastId = toast({
          message: host + ' wants to open a ' + scheme +
            ' link in another app.',
          actionLabel: 'Open',
          timeout: Math.max(1000, deadline - performance.now()),
          onAction: function () {
            if (performance.now() - shownAt < C.ACTIVATION_GUARD_MS) {
              if (performance.now() < deadline) show();
              else settle(false);
              return;
            }
            settle(true);
          },
          onDismiss: function () { settle(false); }
        });
        /* Not shown at all (dropped as a repetition): nothing
         * will answer, so refuse now rather than at the
         * deadline. */
        if (!entry.toastId) settle(false);
      }
      pendingConfirms.push(entry);
      show();
    });
  }

  /* ---- the channel ---- */

  var uiHandlers = {
    'ui:ready': function () {
      if (uiSwapped) {
        /* The restored interface: held toasts and cancels go out, then
         * the fresh layout and tab state below supersede anything the
         * replaced document was shown. */
        uiSwapped = false;
        var held = uiSendQueue;
        uiSendQueue = [];
        held.forEach(function (msg) {
          /* An action toast whose action is already gone
           * (dismissed, evicted, or cleared with the replaced
           * interface) must not be shown to the restored one:
           * its button would do nothing. A plain toast is
           * still its message, and goes out. */
          if (msg.type === 'ui:toast' && msg.actionLabel &&
              !toasts.isPending(msg.id)) return;
          try {
            channel.send(msg);
          } catch (err) {
            /* Stale id: dropped, and its dismissal runs so a
             * confirmation waiting on it settles. */
            if (msg.type === 'ui:toast') toasts.onDismiss(msg.id);
          }
        });
      }
      Y.tabView.resetFavicons(tabs.getTabs());
      /* A restored interface starts with no find bar open on any
       * tab, so no highlights or search state outlive it here. */
      find.closeAll();
      sendLayout();
      refreshBookmarks();
      sendTabs('ui:active');
      pumpPermissionQueue();
      maybePrewarmController();
    },
    'ui:geometry': function (m) {
      geometryReported = true;
      applyGeometry(m);
      maybePrewarmController();
    },
    'ui:new': newTab,
    'ui:activate': function (m) { if (tabs.find(m.id)) tabs.activate(m.id); },
    'ui:close': function (m) {
      var tab = tabs.find(m.id);
      /* A pinned tab has no close button and is not closed by
       * middle-click, Delete or Alt+W; only the tab menu's Close
       * tab (contextAction) closes it. */
      if (tab && !tab.pinned) closeWithUndo([tab], '1 tab closed.');
    },
    'ui:move': function (m) { if (tabs.find(m.id)) tabs.move(m.id, Math.min(m.index, tabs.getTabs().length - 1)); },
    'ui:context': function (m) { contextAction(m.id, m.action); },
    'ui:back': function () { withActive(tabs.back); },
    'ui:forward': function () { withActive(tabs.forward); },
    'ui:reload': function () { withActive(tabs.reload); },
    'ui:print': function () {
      /* The active tab's own document prints: a web page as itself,
       * an internal page with its print styles. The shell's own
       * document is never the one printed. */
      var tab = tabs.getActive();
      if (!tab || tab.closed) return;
      try {
        var win = tab.iframe.contentWindow;
        if (win) {
          win.focus();
          win.print();
        }
      } catch (err) { /* the frame went away */ }
    },
    'ui:stop': function () { withActive(tabs.stop); },
    'ui:home': function () { withActive(function (t) { tabs.navigate(t, { kind: 'internal', name: 'newtab' }); }); },
    'ui:internal': function (m) {
      openInternal(m.page, { section: m.section || undefined });
    },
    'ui:action': function (m) {
      var tab = tabs.find(m.id);
      if (tab) shellAction(m.action, tab);
    },
    'ui:reopenClosed': reopenClosed,
    'ui:zoom': function (m) {
      withActive(function (t) { tabs.setZoom(t, m.action); });
    },
    'ui:find': function (m) {
      withActive(function (t) {
        if (m.action === 'close') {
          find.close(t);
          focusContent(t);
          return;
        }
        if (m.action === 'open') {
          /* A selection in the page seeds the bar, as in a
           * browser; without one the bar's own query stands. */
          var seed = find.selectionText(t);
          var query = seed || m.query;
          sendFindResult(t, find.search(t, query, {
            scroll: true, seeded: !!seed && seed !== m.query
          }));
          return;
        }
        if (m.action === 'search') {
          sendFindResult(t, find.search(t, m.query, {
            preserve: m.preserve, scroll: !m.preserve
          }));
          return;
        }
        sendFindResult(t, find.step(t, m.query, m.action === 'prev' ? -1 : 1));
      });
    },
    'ui:historyMenu': function (m) {
      /* The entries name their tab: the interface drops an answer
       * that arrives after the active tab moved on, instead of
       * showing one tab's history over another. */
      sendToUi({
        type: 'ui:historyEntries', id: activeId(), direction: m.direction,
        entries: historyEntries(m.direction)
      });
    },
    'ui:historyGo': function (m) {
      withActive(function (t) {
        /* The entry is verified by place and address and the
         * step recomputed from where the tab stands now: it may
         * have moved while the list was open. */
        var snapshot = t.history.snapshot();
        if (Y.url.stripPassword(snapshot.urls[m.index] || '')
            .slice(0, C.MAX_HISTORY_MENU_LABEL) !== m.label) {
          toast({
            message: 'That history entry has moved; open the list again.',
            kind: 'warning'
          });
          return;
        }
        var delta = m.index - snapshot.index;
        if (delta) tabs.go(t, delta);
      });
    },
    'ui:submit': function (m) { withActive(function (t) { submitText(m.text, t, m.newTab); }); },
    'ui:bookmark': bookmarkBarAction,
    'ui:addressInput': function (m) {
      sendToUi({ type: 'ui:suggestions', text: m.text, items: suggestionsFor(m.text) });
    },
    'ui:toastAction': function (m) { toasts.onAction(m.id); },
    /* A toast is gone (closed, expired, acted on): drop its action. */
    'ui:toastDismiss': function (m) { toasts.onDismiss(m.id); },
    'ui:permissionDecision': onPermissionDecision,
    'ui:permissionFocusReturn': onPermissionFocusReturn
  };

  /*
   * Which document in the interface frame is the interface. The
   * channel cannot tell documents apart - a sandboxed frame keeps
   * its opaque origin and its window across documents - so the
   * announcement is what names it: loadUi puts a fresh token in the
   * query of the interface URL it loads (a query, so loading it
   * again is a document load, never a fragment change), and only a
   * 'ui:ready' naming that token, arriving while no interface is
   * currently accepted, is accepted. That ordering closes the
   * races around a replacement: a document swapped in before the interface ever
   * announced itself, or after it did but before the frame's load
   * event is seen here, either cannot name the token or announces
   * itself a second time, and both are treated as the replacement
   * they are (uiDocumentReplaced below: gate, withdraw, reload).
   * While a restore is already loading (uiSwapped), a wrong-token
   * announcement is only dropped: reloading again on each one would
   * let the replaced document keep the interface from ever loading.
   * Nothing else the frame sends is acted on before an announcement
   * is accepted, or while the document is replaced: geometry,
   * decisions and actions only ever follow an accepted 'ui:ready'
   * from the genuine interface, in that order.
   */
  function acceptUiReady(m) {
    if (!uiReady && uiToken && m.token === uiToken) {
      uiReady = true;
      return true;
    }
    if (!uiSwapped) uiDocumentReplaced();
    return false;
  }

  var channel = Y.uiChannel.createContainerEnd({
    frame: uiFrame,
    handlers: uiHandlers,
    acceptReady: acceptUiReady,
    /* The gate stands in the channel, before an answer's
     * outstanding id is consumed (ui-channel.js): a decision or
     * toast answer from a replaced document, or before the
     * genuine interface announced itself, is dropped without
     * spending the id the genuine answer still needs. */
    gate: function (m) {
      return m.type === 'ui:ready' || (uiReady && !uiSwapped);
    },
    /* A toast dropped from the channel's held queue was never
     * shown: run its dismissal, or a confirmation waiting on
     * it would wait for an answer that can no longer come.
     * A permission request dropped the same way was never
     * shown either: withdraw it now instead of leaving the
     * page waiting for the dialog timeout to refuse it.
     * cancelPermission settles it as a block the user did not
     * decide, so no block cooldown starts and no expired
     * toast is shown for a prompt nobody saw. */
    onQueuedDrop: function (msg) {
      if (msg.type === 'ui:toast') toasts.onDismiss(msg.id);
      if (msg.type === 'ui:permissionRequest' && permissionActive &&
          permissionActive.id === msg.id) {
        cancelPermission(permissionActive);
      }
    }
  });

  /*
   * Loading the interface, and noticing its document being replaced.
   * The frame has no name (container.html), so no page can navigate it
   * by name; if a load nevertheless arrives that this shell did not
   * start - the second load of the frame, or any later one that is not
   * a restore below - the document in the frame is not the interface:
   * the channel is gated (uiSwapped), the modal stacking and the toast
   * actions the old interface held are dropped, a showing permission
   * dialog is withdrawn, and the interface document is loaded again.
   * The restored interface announces itself with 'ui:ready' naming
   * the token loadUi gave it, which lifts the gate; an announcement
   * that cannot name it, or a second one from a document already
   * accepted, is a replacement too (acceptUiReady above). A load
   * this shell started is counted in
   * expectedUiLoads and is never a replacement, unless the frame's
   * address says otherwise: a document loaded from a srcdoc attribute
   * or from any src but the interface's own is a replacement even
   * while a restore is outstanding, because it superseded that
   * restore. Loading the interface therefore sets src first and then
   * removes any srcdoc attribute: srcdoc takes precedence over src,
   * so removing it is what navigates the frame back, to the src just
   * set.
   */
  var uiLoads = 0;
  var expectedUiLoads = 0;
  function newUiToken() {
    var bytes = new Uint8Array(16);
    try {
      global.crypto.getRandomValues(bytes);
    } catch (err) {
      for (var i = 0; i < bytes.length; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    return Array.prototype.map.call(bytes, function (b) {
      return (b < 16 ? '0' : '') + b.toString(16);
    }).join('');
  }
  function loadUi() {
    expectedUiLoads++;
    uiToken = newUiToken();
    uiFrame.src = Y.url.abs('/shell-ui.html') + '?' + uiToken;
    uiFrame.removeAttribute('srcdoc');
  }
  /* The document in the frame is not the interface: gate the
   * channel, drop what the old interface held, withdraw a showing
   * permission dialog, and load the interface again. */
  function uiDocumentReplaced() {
    uiSwapped = true;
    uiReady = false;
    /* The channel's ready latch, held queue and outstanding ids
     * were the replaced document's: the restored interface
     * announces itself into a fresh generation. */
    channel.reset();
    uiFrame.classList.remove('is-modal');
    toasts.clear();
    if (permissionActive) cancelPermission(permissionActive);
    /* Any restore this superseded will never arrive. */
    expectedUiLoads = 0;
    loadUi();
  }
  uiFrame.addEventListener('load', function () {
    uiLoads++;
    var foreignAddress = uiFrame.hasAttribute('srcdoc') ||
      (uiFrame.getAttribute('src') !== null &&
        uiFrame.getAttribute('src') !==
          Y.url.abs('/shell-ui.html') + '?' + uiToken);
    if (!foreignAddress && expectedUiLoads > 0) {
      expectedUiLoads--;
      return;
    }
    if (!foreignAddress && uiLoads < 2) return;
    uiDocumentReplaced();
  });

  /* Only now, with the listener in place (see container.html). */
  loadUi();

  /* ------------------------------------------------------------ settings */

  function sendLayout() {
    var settings = Y.settings.load();
    sendToUi({
      type: 'ui:layout',
      layout: settings.tabLayout,
      theme: ['light', 'dark'].indexOf(settings.theme) !== -1
        ? settings.theme : 'system'
    });
  }

  /* Settings changed (in a Settings tab, or another window): the
   * layout and the bookmark star follow. */
  var sessionRestoreWasOn = Y.settings.load().features.sessionRestore;
  /* The pending debounced session save (saveSessionSoon below) and
   * the saved session as this shell last saw it. A session change
   * this shell did not make - turning the feature off and undoing
   * it, importing a backup, editing the saved list in History,
   * another window's save - supersedes a save still pending from
   * before it: that timer would otherwise fire (or flush on
   * pagehide / hiding) and overwrite the restored or imported
   * session with the tabs as they stand, undoing the undo. Such a
   * change cancels the pending save; the next tab change after it
   * schedules a fresh one, so the session follows the tabs again
   * from there. Cancelling only on the off transition would leave
   * the import and History paths, which replace the session while
   * the feature stays on. Identity is the session's content, not
   * its saved-at time, which a save whose stored form
   * already stands does not move (store.js saveSession). */
  var sessionSaveTimer = null;
  var ownSessionSave = false;
  /* Saved-session tabs a restore could not open (the tab limit
   * was reached, at boot or from History's Restore all), and
   * restored tabs whose first load landed on the error page
   * (restoredSessionTabs below). They stay part of the saved
   * session: every save below writes them after the open web
   * tabs, so the save that follows a partial restore cannot
   * overwrite the saved session with only the tabs that opened
   * and lose the rest for good. They open at the next boot
   * that has room for them, or from History's Restore all once
   * room is made; deleting one in History (an external session
   * change) drops it here too. */
  var unopenedSessionTabs = [];
  function pruneUnopenedSessionTabs() {
    if (!unopenedSessionTabs.length) return;
    var session = null;
    try { session = Y.settings.getSession(); } catch (err) { /* none */ }
    if (!session) {
      unopenedSessionTabs = [];
      return;
    }
    /* What stands in the saved session beyond the open web
     * tabs, counted with multiplicity: an unopened tab is kept
     * only while such a standing entry still names it, so a
     * History deletion, an import or a feature-off undo that
     * replaced the session cannot be undone by the next save
     * writing the old remainder back. */
    var standing = session.tabs.slice();
    tabs.getTabs().forEach(function (tab) {
      var url = webUrlOf(tab);
      if (!url) return;
      var at = -1;
      standing.forEach(function (item, i) {
        if (at === -1 && item.url === url &&
            !!item.pinned === !!tab.pinned &&
            sameSandboxRestrictions(item.sandboxRestrictions,
              tab.sandboxRestrictions)) at = i;
      });
      if (at !== -1) standing.splice(at, 1);
    });
    unopenedSessionTabs = unopenedSessionTabs.filter(function (item) {
      var at = -1;
      standing.forEach(function (entry, i) {
        if (at === -1 && entry.url === item.url &&
            !!entry.pinned === !!item.pinned &&
            sameSandboxRestrictions(entry.sandboxRestrictions,
              item.sandboxRestrictions)) at = i;
      });
      if (at === -1) return false;
      standing.splice(at, 1);
      return true;
    });
  }
  /* A restored tab whose first load lands on the error page -
   * the address unreachable for now - has not opened, any more
   * than a tab the limit stopped: while it stands on that error
   * page its saved entry joins the unopened remainder above,
   * so the save that follows cannot overwrite the saved
   * session without it and lose the tab for good over a
   * temporary failure. The entry leaves the remainder while a
   * shell navigation from the error page is in flight (the tab
   * is saved by its destination meanwhile), and where that
   * navigation lands decides the watch: loaded, internal or
   * blank ends it, entry dropped, and a fresh error landing
   * keeps the entry - the retry after a redirect names the
   * redirect target, not the saved address, so the destination
   * alone cannot tell a retry from being taken elsewhere. The
   * watch also ends when the first load's page loads or the
   * tab closes (saveSessionNow sweeps closed tabs): from there it
   * is an ordinary tab, and an error page it reaches later is
   * not saved, as for any other tab. The entry is the saved
   * item itself, so the pruning above drops it like any other
   * remainder entry when the session is replaced from
   * elsewhere; standing on the error page does not put it
   * back - only a fresh landing there after a retry does. */
  var restoredSessionTabs = []; // { tab, item, onError, retrying }
  function watchRestoredSessionTab(tab, item) {
    restoredSessionTabs.push({
      tab: tab, item: item, onError: false, retrying: false
    });
  }
  function dropRestoredSessionTab(watch) {
    var at = restoredSessionTabs.indexOf(watch);
    if (at !== -1) restoredSessionTabs.splice(at, 1);
    var entryAt = unopenedSessionTabs.indexOf(watch.item);
    if (entryAt !== -1) unopenedSessionTabs.splice(entryAt, 1);
  }
  function noteRestoredSessionTab(tab) {
    for (var i = restoredSessionTabs.length - 1; i >= 0; i--) {
      var watch = restoredSessionTabs[i];
      if (watch.tab !== tab) continue;
      if (tab.internalName === 'error') {
        if (!watch.onError) {
          watch.onError = true;
          watch.retrying = false;
          unopenedSessionTabs.push(watch.item);
        }
      } else if (tab.pending) {
        /* A shell navigation is heading somewhere. From the
         * error page it is judged where it lands (above), not
         * by its destination: a retry after a redirect names
         * the redirect target, not the saved address. While it
         * is in flight the entry leaves the remainder, so the
         * tab is saved once, by its destination. Before any
         * error landing, a destination other than the restored
         * address is the tab being taken on, and the entry is
         * dropped; a redirect during the first load is not a
         * shell navigation - the pending address stays the
         * restored one - so it keeps the watch. */
        if (watch.onError) {
          watch.onError = false;
          watch.retrying = true;
          var entryAt = unopenedSessionTabs.indexOf(watch.item);
          if (entryAt !== -1) unopenedSessionTabs.splice(entryAt, 1);
        } else if (!watch.retrying &&
            tab.pending !== watch.item.url) {
          dropRestoredSessionTab(watch);
        }
      } else if (tab.kind === 'web' && tab.loadState === 'loaded') {
        dropRestoredSessionTab(watch);
      } else if (watch.onError || tab.kind !== 'web') {
        /* Left the error page without a shell navigation
         * pending (a traversal, say), or taken to an internal
         * or blank page before the first load landed. */
        dropRestoredSessionTab(watch);
      }
      /* Otherwise the first load is still in flight, stopped,
       * timed out, or failed onto the browser's error
       * document: the tab is still a web tab at its address
       * and is saved as one, so the watch simply stands. */
    }
  }
  function sessionKey() {
    var session = null;
    try { session = Y.settings.getSession(); } catch (err) { /* none */ }
    return session
      ? JSON.stringify([session.tabs, session.activeIndex]) : null;
  }
  var lastSessionKey = sessionKey();
  function watchExternalSessionChange() {
    var key = sessionKey();
    if (key === lastSessionKey) return;
    lastSessionKey = key;
    if (!ownSessionSave) {
      cancelSessionSave();
      pruneUnopenedSessionTabs();
    }
  }
  /* `exceptTab` is the internal tab that reported the change
   * and has already rendered it, or null for a change made
   * here or in another window. The other internal tabs are
   * told to re-read: a write that reached storage reaches them
   * as a storage event, but one that landed only in memory
   * (storage unavailable, or a full quota) fires none, and
   * without this their lists and theme would stand stale
   * until they happened to re-render. Re-reading the same
   * state is idempotent, so a tab that got both notices
   * renders the same thing again. */
  var divergenceWarned = false;
  function settingsChanged(exceptTab) {
    watchExternalSessionChange();
    if (!divergenceWarned && Y.settings.storageDiverged &&
        Y.settings.storageDiverged()) {
      divergenceWarned = true;
      toast({
        kind: 'warning',
        message: 'Another window saved newer settings or ' +
          'saved pages, and an unsaved change in this window ' +
          'was replaced by them. Changes that cannot be saved ' +
          'apply in this window only and are not seen by ' +
          'other windows.',
        dedupeKey: 'storage-diverged',
        timeout: 15000
      });
    }
    refreshBookmarks();
    sendLayout();
    if (uiReady) sendTabs('ui:tabs');
    tabs.getTabs().forEach(function (tab) {
      if (tab === exceptTab || tab.closed ||
          tab.kind !== 'internal' || !tab.internalName) return;
      try {
        tab.iframe.contentWindow.postMessage(
          { type: 'yoroxy:settingsReload' }, Y.url.appOrigin());
      } catch (err) { /* the page went away */ }
    });
    /* Turning session restore on saves the current session at once,
     * not at the next tab change: what is open now is the session
     * the user just asked to keep - unless a saved session already
     * stands, as one an undo just restored does (the restore writes
     * it before opening the gate), which the current tabs must not
     * overwrite. A manual turn-on clears any stale session before
     * opening the gate (setSessionRestore), so it still saves at once.
     * The was-on flag moves first: saving announces itself, and
     * the nested settingsChanged must not read the toggle as
     * newly on again. */
    var sessionRestoreOn = Y.settings.load().features.sessionRestore;
    var wasOn = sessionRestoreWasOn;
    sessionRestoreWasOn = sessionRestoreOn;
    if (sessionRestoreOn && !wasOn && !Y.settings.getSession()) {
      saveSessionNow();
    }
  }

  tryStep('settings subscription', function () {
    /* Storage events from other windows, and this shell's own
     * writes: no reporting tab to except. */
    Y.settings.onChange(function () { settingsChanged(null); });
  });

  /* ------------------------------------------------------------ tab events */

  /* The saved session (only while session restore is on): the web
   * tabs' addresses, which of them are pinned, and which one is
   * active, written as tabs change so a shell that goes away
   * leaves the last state behind. URLs with credentials are left
   * out by the store. The timer and the last-seen session stand
   * with settingsChanged above, which cancels a pending save a
   * session change from elsewhere has superseded. */
  function cancelSessionSave() {
    if (sessionSaveTimer === null) return;
    clearTimeout(sessionSaveTimer);
    sessionSaveTimer = null;
  }
  var sessionSaveWarned = false;
  var sessionTruncationWarned = false;
  function saveSessionNow() {
    var list = tabs.getTabs();
    /* A restored tab that closed takes its kept entry with it
     * (restoredSessionTabs above); one still open keeps its
     * entry's pin as the tab's pin now stands. */
    for (var i = restoredSessionTabs.length - 1; i >= 0; i--) {
      var watch = restoredSessionTabs[i];
      if (watch.tab.closed || list.indexOf(watch.tab) === -1) {
        dropRestoredSessionTab(watch);
      } else {
        watch.item.pinned = !!watch.tab.pinned;
      }
    }
    if (!Y.settings.load().features.sessionRestore) return;
    var webTabs = list.filter(function (tab) { return webUrlOf(tab); });
    var active = tabs.getActive();
    /* Whole addresses, and the active tab's place among the saved
     * ones - or -1 when the active tab is not saved (an internal
     * page, a capped pending destination), so restoring does not
     * bring a different tab forward as if it had been active. A
     * restored tab standing on its error page is saved by its
     * kept entry in the remainder, and its place is that
     * entry's. The store recomputes the place again over what
     * it keeps. */
    var activeIndex = webTabs.indexOf(active);
    if (activeIndex === -1 && active) {
      restoredSessionTabs.forEach(function (entry) {
        var at = entry.tab === active
          ? unopenedSessionTabs.indexOf(entry.item) : -1;
        if (at !== -1) activeIndex = webTabs.length + at;
      });
    }
    /* The unopened remainder of a partial restore rides after
     * the open tabs (see unopenedSessionTabs above): closing
     * every open web tab does not delete a saved session whose
     * rest never opened. */
    var entries = webTabs.map(function (tab) {
      var entry = { url: webUrlOf(tab), title: tab.title,
        pinned: !!tab.pinned };
      var restrictions = copySandboxRestrictions(
        tab.sandboxRestrictions);
      if (restrictions && restrictions.length) {
        entry.sandboxRestrictions = restrictions;
      }
      return entry;
    }).concat(unopenedSessionTabs);
    /* The save announces itself through settingsChanged; the flag
     * tells that nested notice the change is this shell's own, to
     * adopt rather than to cancel a pending save over. */
    ownSessionSave = true;
    try {
      var sessionSaved = Y.settings.saveSession(entries, activeIndex);
      /* Open tabs plus the unopened remainder past the saved
       * session's cap: the remainder's tail is dropped, once
       * warned of until a save fits again. */
      var dropped = Y.settings.sessionSaveDropped
        ? Y.settings.sessionSaveDropped() : 0;
      if (!dropped) {
        sessionTruncationWarned = false;
      } else if (!sessionTruncationWarned) {
        sessionTruncationWarned = true;
        toast({
          kind: 'warning',
          message: 'The saved session holds at most ' + C.MAX_TABS +
            ' tabs, so ' + dropped + ' saved tab(s) that had not ' +
            'opened yet were dropped from it and will not be ' +
            'restored.',
          dedupeKey: 'session-truncated',
          timeout: 10000
        });
      }
      if (sessionSaved) {
        sessionSaveWarned = false;
      } else if (entries.length && !sessionSaveWarned &&
          !Y.settings.isPersistent()) {
        /* Once until a save lands: the session is saved as
         * tabs change, and a toast per change would bury the
         * warning it carries. */
        sessionSaveWarned = true;
        toast({
          kind: 'warning',
          message: 'The saved session could not be saved to ' +
            'storage, so these tabs may not be restored when ' +
            'this window closes.',
          dedupeKey: 'session-save',
          timeout: 10000
        });
      }
    } finally {
      ownSessionSave = false;
    }
  }
  function saveSessionSoon() {
    if (!Y.settings.load().features.sessionRestore) return;
    if (sessionSaveTimer !== null) return;
    sessionSaveTimer = setTimeout(function () {
      sessionSaveTimer = null;
      saveSessionNow();
    }, 2000);
  }
  /* The shell going away, or being hidden, must not lose the last
   * changes to the debounce: flush a pending save at once. A save
   * with nothing pending is not forced - hiding the shell is not
   * a tab change. */
  function flushSessionSave() {
    if (sessionSaveTimer === null) return;
    cancelSessionSave();
    saveSessionNow();
  }
  global.addEventListener('pagehide', flushSessionSave);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) flushSessionSave();
  });

  /* The History page's open-tabs list is read from the shell
   * when the page loads and when settings change; neither
   * happens when its tab is brought forward after other tabs
   * have moved, when another tab lands while it stands, or
   * when a tab opens or closes under it, and hiding a frame
   * with visibility fires no visibilitychange or pageshow in
   * its document for the page to notice by. The shell tells
   * it, and it re-reads (throttled there, with the re-read
   * owed when the throttle window runs out). */
  function notifyHistoryReRead() {
    var active = tabs.getActive();
    if (!active || active.kind !== 'internal' ||
        active.internalName !== 'history') return;
    try {
      active.iframe.contentWindow.postMessage(
        { type: 'yoroxy:reRead' }, Y.url.appOrigin());
    } catch (err) { /* the page went away */ }
  }
  tabs.on('tabs', function () {
    invalidateStalePermissions();
    pruneConfirms();
    find.prune(tabs.getTabs());
    sendTabs('ui:tabs');
    saveSessionSoon();
    notifyHistoryReRead();
  });
  tabs.on('load', function (load) {
    if (load.tab !== tabs.getActive()) notifyHistoryReRead();
  });
  tabs.on('active', function () {
    var active = tabs.getActive();
    find.setActive(active);
    sendTabs('ui:active');
    saveSessionSoon();
    notifyHistoryReRead();
    /* A permission request held for the tab just brought forward can
     * show now; the ones left behind resume their background
     * budget, and the one brought forward stops spending it. A
     * prompt already showing follows its tab the same way. */
    syncBackgroundWaits();
    syncPermissionPrompt();
    pumpPermissionQueue();
    pruneConfirms();
  });
  /*
   * A web tab standing on the browser's own error document: the
   * load failed before any document of this origin stood - the
   * server stopped while the page was loading, so the proxied
   * request and the error page it would have been sent to both
   * went unanswered - and the browser left its error document in
   * the frame instead. That document is cross-origin to the
   * shell, so its address cannot be read; every document a tab
   * legitimately shows (a proxied page, an internal page) is on
   * this origin and readable, and a site failure the proxy could
   * answer lands on the readable error page. An unreadable frame
   * address on a web tab that is not loading is therefore the
   * browser error document, not a site failure. Left alone it is
   * a blank tab still titled "Loading..." and reported loaded,
   * with nothing saying why or what to do; reloading it reloads
   * the failed proxied address through the dead transport and
   * hangs. So the tab is marked failed, titled for its
   * destination, and told once per landing, with a retry that
   * navigates to the recorded address afresh - the load that
   * rebuilds the transport connection. The retry is offered
   * only when the recorded address is whole: at the display cap
   * it may be the capped form, and navigating to that would
   * open a truncated address. A new load clears the once-per-
   * landing mark, so a retry that fails the same way is told
   * again. Returns whether the tab stands on that document.
   */
  var browserErrorNotified = new WeakSet();
  function noteBrowserErrorDocument(tab) {
    if (tab.kind !== 'web' || !tab.iframe) {
      browserErrorNotified.delete(tab);
      return false;
    }
    try {
      void tab.iframe.contentWindow.location.href;
      browserErrorNotified.delete(tab);
      return false;
    } catch (err) { /* unreadable: the browser error document */ }
    if (tab.loadState === 'loading') {
      browserErrorNotified.delete(tab);
      return true;
    }
    tab.loadState = 'failed';
    if (tab.title === 'Loading…') {
      tab.title = Y.url.hostOf(tab.url) || 'Error';
      tab.iframe.title = tab.title;
    }
    if (!browserErrorNotified.has(tab)) {
      browserErrorNotified.add(tab);
      var retryUrl = tab.url && tab.url.length < C.MAX_BRIDGE_URL
        ? tab.url : null;
      var standing = captureTabStanding(tab);
      toast({
        kind: 'warning',
        message: 'This page could not be loaded. The connection ' +
          'to Yoroxy may have been lost; when it is back, ' +
          (retryUrl ? 'try again.' : 'open the address again.'),
        actionLabel: retryUrl ? 'Try again' : undefined,
        timeout: 20000,
        dedupeKey: 'browser-error\n' + tab.id + '\n' +
          standing.navToken + '/' + standing.loadStarted,
        onAction: retryUrl ? function () {
          if (!tabStillStands(standing)) return;
          /* The frame does not show the recorded address, so a
           * same-address navigation must load, not settle as a
           * fragment step in the document it assumes is showing
           * (tab-navigation.js): marking the tab loading first
           * is what makes the navigation a load. */
          tab.loadState = 'loading';
          tabs.navigate(tab, { kind: 'web', url: retryUrl, via: 'url' },
            { replace: true });
        } : undefined
      });
    }
    return true;
  }

  tabs.on('update', function (tab) {
    if (tab.closed) return;
    noteRestoredSessionTab(tab);
    invalidateStalePermissions();
    pruneConfirms();
    /* A navigation or reload under an open find bar re-searches
     * the new document (container/tab-find.js). */
    find.refresh(tab);
    noteBrowserErrorDocument(tab);
    sendToUi({ type: 'ui:update', tab: viewOf(tab), activeId: activeId() });
    saveSessionSoon();
  });
  tabs.on('limit', function () {
    if (suppressLimitToast) return;
    toast({
      kind: 'error',
      message: 'Tab limit reached (' + C.MAX_TABS +
        '). Close a tab to open a new one.'
    });
  });
  tabs.on('notice', function (notice) {
    var tab = notice.tab;
    var host = Y.url.hostOf(tab.url) || 'This site';
    toast({
      message: host + ' is now fullscreen. Press Esc to exit.',
      dedupeKey: 'notice\n' + tab.id + '\nfullscreen\n'
    });
  });
  tabs.on('truncated', function () {
    toast({
      kind: 'warning',
      message: 'That address is too long to reopen from history. ' +
        'The tab stays where it is.',
      timeout: 10000,
      dedupeKey: 'history-truncated'
    });
  });
  tabs.on('focusAddress', focusAddress);

  /* ------------------------------------------- suggestions and history */

  /*
   * Address suggestions for the address bar and the New Tab page,
   * from what is already on this device: bookmarks, closed
   * tabs and the open tabs'
   * history entries. Nothing is sent to a search engine or any
   * other service. Every word of the query must appear in the
   * title or the address, as the internal pages' list search
   * matches; credential-bearing addresses are never suggested,
   * not even with the credentials stripped - the stripped form
   * is a different address from the one that was visited.
   */
  function suggestionsFor(text) {
    var query = String(text || '').trim().toLowerCase();
    if (!query) return [];
    var terms = query.split(/\s+/);
    var seen = Object.create(null);
    var candidates = [];
    /* Ranked by how the match reads - a host or title starting
     * with the first word first, then a word in the title, then
     * any substring - with the source as a tiebreak. Each source
     * takes at most half the list in the first pass while
     * another source has matches, so a run of bookmarks cannot
     * crowd closed tabs out entirely; places the cap leaves
     * empty are then filled from any source, so a source can
     * pass half the list only when the others could not fill
     * their half. */
    function offer(url, title, source, sourceRank) {
      if (!url || url.length > C.MAX_SUGGESTION_URL) return;
      if (Y.url.hasCredentials(url)) return;
      var clean = Y.url.stripCredentials(url);
      if (!clean || seen[clean]) return;
      var shownTitle = String(title || Y.url.hostOf(clean));
      var host = (Y.url.hostOf(clean) || '').toLowerCase();
      var titleLower = shownTitle.toLowerCase();
      var haystack = (shownTitle + '\n' + clean).toLowerCase();
      var matched = terms.every(function (term) {
        return haystack.indexOf(term) !== -1;
      });
      if (!matched) return;
      var first = terms[0];
      var score = 3;
      if (host.indexOf(first) === 0 || titleLower.indexOf(first) === 0) score = 0;
      else if (titleLower.indexOf(' ' + first) !== -1) score = 1;
      else if (host.indexOf(first) !== -1) score = 2;
      seen[clean] = true;
      candidates.push({
        url: clean,
        title: Y.text.truncate(shownTitle, C.MAX_SUGGESTION_TITLE),
        source: source,
        score: score,
        sourceRank: sourceRank,
        order: candidates.length
      });
    }
    Y.settings.getBookmarks().forEach(function (b) {
      offer(b.url, b.title, 'Bookmark', 0);
    });
    tabs.getTabs().forEach(function (tab) {
      var snapshot = tab.history.snapshot();
      snapshot.urls.forEach(function (url, i) {
        offer(url,
          (snapshot.titles && snapshot.titles[i]) ||
            (i === snapshot.index ? tab.title : Y.url.hostOf(url)),
          'Open tab history', 1);
      });
    });
    Y.settings.getClosedTabs().forEach(function (t) {
      offer(t.url, t.title, 'Closed tab', 2);
    });
    candidates.sort(function (a, b) {
      return a.score - b.score || a.sourceRank - b.sourceRank ||
        a.order - b.order;
    });
    var out = [];
    var perSource = Object.create(null);
    var sourcesPresent = Object.create(null);
    candidates.forEach(function (c) { sourcesPresent[c.source] = true; });
    var cap = Object.keys(sourcesPresent).length > 1
      ? Math.floor(C.MAX_SUGGESTIONS / 2) : C.MAX_SUGGESTIONS;
    candidates.forEach(function (c) {
      if (out.length >= C.MAX_SUGGESTIONS) return;
      if ((perSource[c.source] || 0) >= cap) return;
      perSource[c.source] = (perSource[c.source] || 0) + 1;
      out.push(c);
    });
    if (out.length < C.MAX_SUGGESTIONS) {
      candidates.forEach(function (c) {
        if (out.length >= C.MAX_SUGGESTIONS ||
            out.indexOf(c) !== -1) return;
        out.push(c);
      });
      out.sort(function (a, b) {
        return a.score - b.score || a.sourceRank - b.sourceRank ||
          a.order - b.order;
      });
    }
    return out.map(function (c) {
      return { url: c.url, title: c.title, source: c.source };
    });
  }

  /* The open tabs and their history entries, for the History page. Addresses are shown without passwords and capped;
   * an entry past the cap is marked truncated and cannot be jumped
   * to from the list (the tab's own Back / Forward still can, when
   * the frame's history holds it). At most fifty entries per tab
   * cross. Without a query they are a window that always holds
   * the tab's current position - the most recent fifty, unless
   * the tab has stepped back past them, and then a window around
   * where it stands. With a query the whole history of every tab
   * is searched here, as the suggestions search it, and the
   * fifty most recent matches cross; a query that matches
   * nothing has then matched nothing in the full history, not
   * only in the window. Either way the counts left out on
   * either side cross too, so the page can say what it is not
   * showing instead of entries silently vanishing. Matching is
   * the page's own rule: every word of the query in the entry's
   * title or address, or in the tab's. */
  function historyListData(queryText) {
    var terms = String(queryText || '').trim().toLowerCase()
      .split(/\s+/).filter(Boolean);
    return tabs.getTabs().map(function (tab) {
      var snapshot = displayHistory(tab);
      var total = snapshot.urls.length;
      var tabTitle = Y.text.truncate(String(tab.title || ''),
        C.MAX_HISTORY_TITLE);
      var tabUrl = Y.url.stripPassword(tab.url || '')
        .slice(0, C.MAX_HISTORY_LIST_URL);
      function entryAt(i) {
        var shown = Y.url.stripPassword(snapshot.urls[i]);
        return {
          index: i,
          url: shown.slice(0, C.MAX_HISTORY_LIST_URL),
          title: Y.text.truncate(
            String((snapshot.titles && snapshot.titles[i]) || ''),
            C.MAX_HISTORY_TITLE),
          truncated: shown.length > C.MAX_HISTORY_LIST_URL ||
            !!snapshot.hashes[i],
          current: i === snapshot.index
        };
      }
      var entries;
      var omittedBefore;
      var omittedAfter;
      if (!terms.length) {
        var start = Math.max(0, Math.min(
          snapshot.index - Math.floor(C.MAX_HISTORY_LIST_ENTRIES / 2),
          total - C.MAX_HISTORY_LIST_ENTRIES));
        entries = snapshot.urls
          .slice(start, start + C.MAX_HISTORY_LIST_ENTRIES)
          .map(function (_url, offset) { return entryAt(start + offset); });
        omittedBefore = start;
        omittedAfter = total - start - entries.length;
      } else {
        var tabHaystack = (tabTitle + '\n' + tabUrl).toLowerCase();
        var matching = [];
        snapshot.urls.forEach(function (url, i) {
          var haystack = tabHaystack + '\n' +
            Y.text.truncate(
              String((snapshot.titles && snapshot.titles[i]) || ''),
              C.MAX_HISTORY_TITLE).toLowerCase() + '\n' +
            Y.url.stripPassword(url)
              .slice(0, C.MAX_HISTORY_LIST_URL).toLowerCase();
          if (terms.every(function (term) {
            return haystack.indexOf(term) !== -1;
          })) matching.push(i);
        });
        var shownIndexes = matching.slice(-C.MAX_HISTORY_LIST_ENTRIES);
        entries = shownIndexes.map(entryAt);
        omittedBefore = matching.length - shownIndexes.length;
        omittedAfter = 0;
      }
      return {
        id: tab.id,
        title: tabTitle,
        url: tabUrl,
        active: tabs.getActive() === tab,
        entries: entries,
        omittedBefore: omittedBefore,
        omittedAfter: omittedAfter
      };
    });
  }

  /* --------------------------------------------------------------- bridge */

  /* For proxied pages (called by the Scramjet patch): tab requests only.
   * Read-only, so a page cannot swap it. */
  tryStep('proxy bridge', function () {
    shellBridge = Y.createBridgeProxy({
      tabs: tabs, toast: toast, requestPermission: requestPermission,
      permissionState: permissionState, confirmAction: confirmAction,
      /* A shortcut pressed inside the active tab's page goes to the
       * interface, which performs it as it performs the same shortcut
       * pressed with focus in the interface itself. While the
       * interface document is replaced nothing is sent to it, and the
       * shortcut is not taken. */
      shortcut: function (action, index) {
        if (uiSwapped) return false;
        sendToUi({ type: 'ui:shortcut', action: action, index: index });
        return true;
      },
      openDownloads: function () { openInternal('downloads'); }
    });
    Object.defineProperty(global, '__yoroxyShell', {
      value: shellBridge,
      writable: false,
      configurable: false,
      enumerable: false
    });
  });

  /* For the New Tab / Error / Settings pages: validated postMessage requests. */
  tryStep('internal bridge', function () {
    /* One saved tab opened under its restrictions, as a whole
     * session restore and a single History row both open it:
     * { tab, entry }, the tab null when the limit or a creation
     * failure stopped it, or null whole when the address may
     * not be stored. The entry is the saved form, for the
     * restore's remainder and error watch. */
    function createSavedTab(item) {
      var clean = item && Y.url.stripCredentials(item.url);
      if (!clean || clean !== item.url) return null;
      var entry = { url: clean, title: item.title,
        pinned: !!item.pinned };
      var restrictions = copySandboxRestrictions(
        item.sandboxRestrictions);
      if (restrictions && restrictions.length) {
        entry.sandboxRestrictions = restrictions;
      }
      var created;
      try {
        created = tabs.createTab({
          target: { kind: 'web', url: clean, via: 'url' },
          active: false, origin: 'user', pinned: !!item.pinned,
          sandboxRestrictions: copySandboxRestrictions(
            item.sandboxRestrictions),
          /* The saved title, as the boot restore passes it:
           * the tab is named before its page loads. */
          title: item.title
        });
      } catch (err) { created = null; }
      return { tab: created, entry: entry };
    }
    Y.createBridgeInternal({
      tabs: tabs,
      submitText: function (text, tab, newTab) {
        submitText(text, tab, !!newTab);
      },
      /* One restricted History row, opened on its own: it is
       * not a session restore, so the unopened remainder of a
       * partial restore stands untouched and no error watch
       * joins the tab to the saved session. */
      openSaved: function (item) {
        var result = withoutLimitToast(function () {
          return createSavedTab(item);
        });
        if (result && result.tab) {
          tabs.activate(result.tab.id);
          focusContent(result.tab);
        } else {
          toast({
            kind: 'warning',
            message: '1 saved tab(s) could not be opened ' +
              '(tab limit reached, or an address that may not ' +
              'be stored).',
            timeout: 10000
          });
        }
      },
      restoreSession: function (savedTabs, activeIndex) {
        var opened = []; // { tab, index } - index in the saved list
        var skipped = 0;
        /* Tabs the tab limit stopped stay in the saved session
         * (unopenedSessionTabs), as at boot: the save following
         * this partial restore must not overwrite the session
         * with only what opened. A tab whose creation throws
         * is judged the same way, so the rest still open. An
         * address that may not be stored is not kept - the
         * store would drop it anyway. */
        var unopened = [];
        withoutLimitToast(function () {
          (savedTabs || []).forEach(function (item, index) {
            var result = createSavedTab(item);
            if (!result) { skipped++; return; }
            if (result.tab) {
              opened.push({ tab: result.tab, index: index });
              watchRestoredSessionTab(result.tab, result.entry);
            } else {
              skipped++;
              unopened.push(result.entry);
            }
          });
        });
        unopenedSessionTabs = unopened;
        /* The tab that was active when saved, by its saved place -
         * a skipped tab before it must not shift the front onto
         * its neighbour. -1: no saved tab was active, so none is
         * brought forward. A saved-active tab that could not open
         * leaves the front to the next restored tab after it. */
        if (opened.length && typeof activeIndex === 'number' &&
            activeIndex >= 0) {
          var focus = null;
          opened.forEach(function (entry) {
            if (!focus && entry.index >= activeIndex) focus = entry;
          });
          if (!focus) focus = opened[opened.length - 1];
          tabs.activate(focus.tab.id);
          focusContent(focus.tab);
        }
        if (skipped) {
          toast({
            kind: 'warning',
            message: skipped + ' saved tab(s) could not be opened ' +
              '(tab limit reached, or an address that may not be stored)' +
              (unopened.length
                ? '; the ones the limit stopped remain in the saved session.'
                : '.'),
            timeout: 10000
          });
        }
      },
      openAll: function (urls) {
        /* Bookmarks, opened in list order after the tabs already
         * open, as a session restore opens its tabs: one bulk
         * message, so no address is dropped by the per-page
         * message budget and none lands beside the Bookmarks tab
         * reversing the list. */
        openBookmarkUrls(urls,
          'tab limit reached, or an address that may not be stored');
      },
      newTab: newTab,
      settingsChanged: settingsChanged,
      suggestions: suggestionsFor,
      historyList: historyListData,
      deleteCookies: function (host) {
        /* The zoom and mute this shell remembers for the site
         * are site data too (tab-manager.js forgetSite), as are
         * its permission block cooldowns and, in the controller
         * host, its interacted origins. */
        tabs.forgetSite(host || null);
        forgetPermissionCooldowns(host || null);
        return scramjet.deleteCookies(host || null);
      },
      openHistory: function (tabId, index, url) {
        var tab = tabs.find(tabId);
        if (!tab) {
          toast({
            message: 'That tab is closed; open History again.',
            kind: 'warning'
          });
          return;
        }
        /* Verified by place and address, step recomputed from
         * where the tab stands now (see ui:historyGo). */
        var snapshot = tab.history.snapshot();
        if (Y.url.stripPassword(snapshot.urls[index] || '')
            .slice(0, C.MAX_HISTORY_LIST_URL) !== url) {
          toast({
            message: 'That history entry has moved; open History again.',
            kind: 'warning'
          });
          return;
        }
        tabs.activate(tab.id);
        var step = index - snapshot.index;
        if (step) tabs.go(tab, step);
        focusContent(tab);
      },
      /* A shortcut pressed inside an internal page, as one pressed
       * inside a proxied page: only the active tab can be focused,
       * so only its shortcuts run, and the interface performs them. */
      shortcut: function (tab, action, index) {
        if (uiSwapped || tabs.getActive() !== tab) return;
        sendToUi({ type: 'ui:shortcut', action: action, index: index });
      },
      back: function (tab) {
        if (tab.canGoBack) tabs.back(tab);
        else toast({ message: 'There is no previous page in this tab.', kind: 'warning' });
      }
    });
  });

  /* ------------------------------------------------------- leaving the shell */

  /*
   * The shell's tabs exist only in this window: reloading or closing it
   * discards every tab, on both routes (the injected about:blank shell
   * cannot even be reloaded back into existence). Ask first, but only
   * when something would actually be lost: a web page showing or
   * loading in any tab, or more than one tab that is not a fresh New
   * Tab page. A shell of New Tab pages, and a single internal page
   * (Settings saves as it goes), lose nothing by leaving and stay
   * silent. A proxied page's own beforeunload handler is not replaced by
   * this: the browser shows a single confirmation for the window either
   * way, and this only ensures there is one when the page has none.
   */
  global.addEventListener('beforeunload', function (event) {
    flushSessionSave();
    var list = tabs.getTabs();
    var wouldLose = list.some(function (tab) {
      return tab.kind === 'web' || tab.pendingKind === 'web';
    }) || list.filter(function (tab) {
      return !(tab.kind === 'internal' && tab.internalName === 'newtab' &&
        !tab.pending);
    }).length > 1;
    if (!wouldLose) return;
    event.preventDefault();
    event.returnValue = '';
  });

  /* ---------------------------------------------------------------- boot */

  /* Test hook: boot-seal.js removes the whole Yoroxy namespace (this included)
   * once the page has started, unless the page was served in test mode. */
  Y.shell = { tabs: tabs };

  /* Registration only; the controller itself is built by the prewarm above
   * or by the first web navigation. A synchronous failure is treated like
   * the asynchronous one: surfaced as an error page on first navigation.
   * Only the real container document registers here: the injected
   * about:blank shell has no service-worker client of its own, and
   * registering through a transient real document would load that whole
   * document just to register. On that route the launcher has already
   * registered from its own real document, the New Tab page registers
   * from the tab frame, and the controller host registers when the
   * prewarm or the first navigation builds it. */
  if (global.location.pathname === '/container.html') {
    Promise.resolve()
      .then(function () { return tabs.ensureSW(); })
      .catch(function () { /* surfaced as an error page on first navigation */ });
  }

  /* The first tab is created once the interface has said where the pages go,
   * so that it loads at its real size. */
  /*
   * A standalone internal page hands its destination over as
   * goto=<encoded address> (a proxied page only works while a shell
   * window owns it). Both the query (?goto=) and the fragment
   * (#goto=) spellings are read, so the handover works whichever of
   * them a given route to the shell document preserves: a shell
   * written into an about:blank window inherits the launcher's URL,
   * and browsers differ in which parts of that URL the written
   * document ends up with. The value is read only in the URL
   * codec's form, as every hand-off and share link writes it; a
   * plain address is not taken (the launcher refuses it the same
   * way), so a real address never rides in this window's query or
   * fragment as a destination.
   */
  /* Removes goto from this window's own URL once it has been read: the
   * address it carries may hold credentials, and neither they nor an
   * unusable value belong in the shell window's address bar or its
   * history entry for the life of the shell. Best effort: a written
   * about:blank document may refuse the rewrite. */
  function stripGotoParam() {
    try {
      var u = new URL(global.location.href);
      var changed = false;
      if (u.searchParams.has('goto')) {
        u.searchParams.delete('goto');
        changed = true;
      }
      if (u.hash.length > 1) {
        var hash = new URLSearchParams(u.hash.slice(1));
        if (hash.has('goto')) {
          hash.delete('goto');
          var rest = hash.toString();
          u.hash = rest ? '#' + rest : '';
          changed = true;
        }
      }
      if (changed) global.history.replaceState(null, '', u.href);
    } catch (err) { /* the parameter stays; nothing else depends on it */ }
  }

  function initialTarget() {
    var goto = null;
    try {
      goto = new URLSearchParams(global.location.search).get('goto');
      if (!goto && global.location.hash.length > 1) {
        goto = new URLSearchParams(global.location.hash.slice(1)).get('goto');
      }
    } catch (err) { /* no handover address */ }
    if (goto) stripGotoParam();
    /* Only the codec form is decoded (common/url-codec.js), so the
     * site name and path are not readable in the link. Only an
     * http(s) address within the address cap, or about:blank,
     * is handed over; anything else - a plain address, another
     * scheme, an over-long or unparseable value - starts on a
     * New Tab page instead of navigating. */
    /* A blank hand-off (gotoTarget writes about:blank as
     * written, a codec form may carry it too) opens a blank
     * tab: it names no site, so nothing about it needs the
     * codec's hiding. No other plain address is taken. */
    if (goto === 'about:blank') return { kind: 'blank' };
    try {
      var decoded = Y.urlCodec.isEncodedGoto(goto)
        ? Y.urlCodec.decode(goto) : null;
      if (decoded === 'about:blank') return { kind: 'blank' };
      if (decoded && decoded.length <= C.MAX_BRIDGE_URL &&
          /^https?:\/\//i.test(decoded)) {
        return { kind: 'web', url: new URL(decoded).href, via: 'url' };
      }
    } catch (err) { /* unparseable: New Tab below */ }
    return { kind: 'internal', name: 'newtab' };
  }

  /* If the interface never reports geometry (it failed to load), start with
   * the content area filling the window rather than staying blank; a later
   * real report still repositions everything. */
  var geometryTimer = setTimeout(function () {
    if (!firstGeometry) return;
    applyGeometry({
      content: { x: 0, y: 0, w: global.innerWidth || 0, h: global.innerHeight || 0 },
      modal: false
    });
    /* Start-up is over either way: do not leave the prewarm waiting on an
     * interface announcement or geometry report that never came. */
    maybePrewarmController(true);
  }, GEOMETRY_FALLBACK_MS);
  /* A stored settings value that could not be read: defaults are in
   * use and the stored value is untouched; saving a setting asks for
   * confirmation before replacing it. Say so once, with the way to
   * inspect it. */
  var settingsProblem = null;
  try { settingsProblem = Y.settings.loadError(); } catch (err) { /* defaults */ }
  if (settingsProblem) {
    toast({
      kind: 'error',
      message: settingsProblem === 'unreadable'
        ? 'Your saved settings cannot be read from storage, ' +
          'so defaults are in use and the saved value is kept ' +
          'untouched. Changing a setting will ask before ' +
          'replacing it.'
        : 'Your saved settings could not be read, so defaults ' +
          'are in use. Changing a setting will ask before replacing ' +
          'the unreadable value.',
      actionLabel: 'Open Settings',
      timeout: 15000,
      dedupeKey: 'settings-broken',
      onAction: function () { openInternal('settings'); }
    });
  } else if (!Y.settings.isPersistent()) {
    toast({
      kind: 'warning',
      message: 'Changes cannot be saved to storage right now ' +
        '(it may be full or unavailable). They apply in this ' +
        'window only, are not seen by other windows, and are ' +
        'lost when this window closes.',
      actionLabel: 'Open Settings',
      timeout: 15000,
      dedupeKey: 'storage-unavailable',
      onAction: function () { openInternal('settings'); }
    });
  }

  /* The transport connection can be dropped while the shell sits
   * idle (a network change, an idle timeout at the server): the
   * pages already open keep showing, but their requests go nowhere.
   * Going offline, and coming back to a shell that was hidden for a
   * long stretch, both offer a reconnect, which rebuilds the
   * controller and reloads the active tab onto it. */
  function offerReconnect(message) {
    if (!tabs.getTabs().some(function (tab) { return tab.kind === 'web'; })) return;
    toast({
      kind: 'warning',
      message: message,
      actionLabel: 'Reconnect',
      timeout: 20000,
      dedupeKey: 'reconnect',
      onAction: function () {
        scramjet.reconnect().then(function () {
          var active = tabs.getActive();
          if (active && !active.closed && active.kind === 'web') {
            tabs.reload(active);
          }
        }, function () {
          toast({
            kind: 'error',
            message: 'Reconnecting failed. Check your connection and ' +
              'reload the tab to try again.',
            timeout: 10000
          });
        });
      }
    });
  }
  global.addEventListener('offline', function () {
    offerReconnect('You appear to be offline. Pages already open ' +
      'may stop loading until the connection is back.');
  });
  global.addEventListener('online', function () {
    offerReconnect('Your connection is back. Reconnect to resume ' +
      'loading pages.');
  });
  var hiddenSince = null;
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hiddenSince = performance.now();
    } else if (hiddenSince !== null &&
        performance.now() - hiddenSince > 10 * 60 * 1000) {
      hiddenSince = null;
      offerReconnect('The connection may have been closed while ' +
        'this tab was in the background.');
    } else {
      hiddenSince = null;
    }
  });

  new Promise(function (resolve) { firstGeometry = resolve; }).then(function () {
    clearTimeout(geometryTimer);
    var target = initialTarget();
    if (target.kind === 'internal' && target.name === 'newtab') {
      /* No address was handed over: restore the saved session
       * when session restore is on and a session was saved. */
      var session = null;
      try { session = Y.settings.getSession(); } catch (err) { /* no session */ }
      if (session && session.tabs.length) {
        var limit = C.MAX_TABS;
        var restored = session.tabs.slice(0, limit);
        /* Past the tab limit, and any tab that could not be
         * created at all, stays in the saved session instead
         * of being overwritten by the first save of the tabs
         * that did open (see unopenedSessionTabs), in the
         * order the session saved them: one pass over the
         * saved list, so a creation failure keeps its place
         * ahead of the tabs past the limit. */
        unopenedSessionTabs = [];
        var openedCount = 0;
        session.tabs.forEach(function (item, i) {
          if (i >= limit) {
            unopenedSessionTabs.push(item);
            return;
          }
          var created;
          try {
            created = tabs.createTab({
              target: { kind: 'web', url: item.url, via: 'url' },
              active: i === Math.min(session.activeIndex,
                restored.length - 1),
              origin: 'user',
              title: item.title,
              pinned: !!item.pinned,
              sandboxRestrictions: copySandboxRestrictions(
                item.sandboxRestrictions)
            });
          } catch (err) { created = null; }
          if (created) {
            openedCount++;
            watchRestoredSessionTab(created, item);
          } else unopenedSessionTabs.push(item);
        });
        if (unopenedSessionTabs.length) {
          toast({
            kind: 'warning',
            message: 'Restored ' + openedCount + ' of ' +
              session.tabs.length + ' saved tab(s); ' +
              unopenedSessionTabs.length + ' could not be opened ' +
              '(the tab limit is ' + limit + ') and remain in the ' +
              'saved session. Close tabs, then restore them ' +
              'from History.',
            timeout: 15000
          });
        }
        if (tabs.getTabs().length) {
          /* No saved tab was active (activeIndex -1: the active tab
           * was not one of the saved ones, an internal page say):
           * the shell still needs a front tab, so the first
           * restored one takes it. A restore into a running
           * shell (History) keeps its own rule and brings none
           * forward. */
          if (!tabs.getActive()) tabs.activate(tabs.getTabs()[0].id);
          focusContent(tabs.getActive());
          return;
        }
      }
    }
    tabs.createTab({ target: target, active: true, origin: 'user' });
    if (target.kind === 'internal') focusAddress();
  });
})(window);
