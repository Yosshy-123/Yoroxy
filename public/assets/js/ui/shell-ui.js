/*
 * The browser interface (shell-ui.html): tab bar, toolbar,
 * bookmarks bar, find bar,
 * context menu, toasts, keyboard shortcuts. It runs in a sandboxed iframe with an opaque
 * origin and holds no tabs and no logic about them: it shows the state the
 * container sends (ui-channel.js) and reports what the user does.
 *
 * It also reports where it is on screen. The container puts the tab pages
 * above this document, exactly over the empty #content slot, so it sends
 *   content  the rectangle of the #content slot (where the pages go)
 *   modal    whether this document must cover the pages right now (a context
 *            menu, the drawer backdrop or a permission prompt is shown over
 *            the slot)
 * whenever they change. Toasts are not overlays: they are a bar in the layout
 * (above the slot), so the slot simply gets smaller while one is shown.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var root = document.documentElement;

  function $(id) {
    return document.getElementById(id);
  }

  /* Whether the drawer is open is read in ui/overlay-state.js;
   * this document owns writing that state (setDrawer below). */
  var drawerOpen = Y.ui.drawerOpen;

  var tabsView = []; // last list of tab views from the container
  var findBar = null; // created with the toolbar, below
  var bookmarkBar = null; // created with the toolbar, below
  var activeId = null;
  /* The Back / Forward list asked for and not yet answered:
   * { direction, id } naming the press that sent
   * 'ui:historyMenu' and the tab it was for. Only the answer
   * matching it opens, and only once (showHistoryEntries);
   * pressing the same direction again while it stands cancels
   * it instead of asking again (onHistory below), and the
   * active tab moving on clears it, so a press on the new tab
   * asks afresh instead of cancelling the old tab's ask. */
  var pendingHistory = null;
  /* Null-prototype maps: favicon ids are arbitrary strings, and a plain {}
   * would answer lookups like "constructor" with inherited values. */
  var faviconCache = Object.create(null); // faviconId -> data URL, for icons already sent

  /* Icons are shown at 16px; image data past the 64 KiB cap
   * (config.js MAX_FAVICON_BYTES, in its data: URL form) is not
   * displayed or cached here, whatever arrives. */
  var MAX_FAVICON_DATA_URL = C.MAX_FAVICON_DATA_URL;
  var addressDrafts = Object.create(null); // tab id -> unsaved address text

  /* The container sends an icon's data URL only when it changed; views carry
   * its id every time. Resolve to the data URL here, and drop cached icons
   * no open tab references. Pruning runs on every path that can add an icon
   * (full lists and single-tab updates alike): an update that swaps a tab's
   * icon orphans the old one, and updates alone can cycle through unbounded
   * icons, each a data URL of up to MAX_FAVICON_DATA_URL characters. */
  function resolveFavicon(tab) {
    if (tab.favicon && tab.favicon.length > MAX_FAVICON_DATA_URL) {
      tab.favicon = null;
      tab.faviconId = null;
    }
    if (tab.favicon && tab.faviconId) faviconCache[tab.faviconId] = tab.favicon;
    tab.favicon = tab.faviconId ? (faviconCache[tab.faviconId] || null) : null;
    return tab;
  }

  function pruneFaviconCache() {
    var used = Object.create(null);
    tabsView.forEach(function (tab) { if (tab.faviconId) used[tab.faviconId] = true; });
    Object.keys(faviconCache).forEach(function (id) {
      if (!used[id]) delete faviconCache[id];
    });
  }
  var layoutKnown = false;

  /* ------------------------------------------------------ the channel */

  var channel = Y.uiChannel.createUiEnd({
    handlers: {
      'ui:layout': applyLayout,
      'ui:tabs': function (m) { setTabs(m, false); },
      'ui:active': function (m) { setTabs(m, true); },
      'ui:update': updateTab,
      'ui:toast': showToast,
      'ui:toastDismiss': dismissToast,
      'ui:focusAddress': function (m) {
        /* The delayed last-tab replacement (tab-manager.js) may
         * take focus only when it is nowhere: a drawer, a menu, a
         * prompt or any focused control is the user's place, and
         * the replacement arriving late must not close the drawer
         * or pull focus out of it. */
        if (m.onlyIfFocusDropped) {
          var focus = document.activeElement;
          if (drawerOpen() || Y.ui.permissionPromptOpen() ||
              Y.ui.contextMenuOpen() ||
              (focus && focus !== document.body)) return;
          toolbar.focusAddress();
          return;
        }
        closeDrawer();
        toolbar.focusAddress();
      },
      'ui:suggestions': function (m) {
        toolbar.renderSuggestions(m.items || [], m.text);
      },
      'ui:historyEntries': showHistoryEntries,
      'ui:findResult': function (m) { if (findBar) findBar.result(m); },
      'ui:shortcut': runShortcut,
      'ui:permissionRequest': requestPermission,
      'ui:permissionCancel': function (m) { if (permissionPrompt) permissionPrompt.cancel(m.id); },
      'ui:bookmarks': function (m) {
        if (bookmarkBar) bookmarkBar.setBookmarks(m.items, m.blocked);
      },
      /* The answer to the bookmarks bar's locked edit form
       * (ui/bookmark-bar.js editResult). */
      'ui:bookmarkEditResult': function (m) {
        bookmarkBar.editResult(m);
      },
      'ui:bookmarkPopup': function (m) {
        if (bookmarkBar) bookmarkBar.openPopup(m.url, m.added);
      }
    }
  });

  function send(type, fields) {
    var msg = fields || {};
    msg.type = type;
    channel.send(msg);
  }

  /* ------------------------------------------------- permission prompt */

  var permissionPrompt = Y.ui.createPermissionDialog ? Y.ui.createPermissionDialog({
    onDecision: function (id, decision, features) {
      /* `features` always crosses: the allowed subset of an
       * allowing answer, empty for block / dismiss. */
      send('ui:permissionDecision',
        { id: id, decision: decision, features: features });
    },
    /* Focus was in the prompt and its place before it was the
     * page, which this document cannot name: the container
     * returns it to the element the page had focused. Sent
     * before the decision, as the dialog calls it. */
    onFocusReturn: function (id) {
      send('ui:permissionFocusReturn', { id: id });
    }
  }) : null;

  /* While a permission prompt is shown the menu element is inert
   * under it (permission-dialog.js setInert), so no menu opens
   * then: a menu shown there could be seen but never used. The
   * tab bar itself stays usable for switching tabs. Whether one
   * is shown, and whether a menu is, is read in
   * ui/overlay-state.js. */

  function requestPermission(m) {
    /* Without the prompt there is nobody to ask: block rather than leave
     * the request hanging. */
    if (!permissionPrompt) {
      send('ui:permissionDecision',
        { id: m.id, decision: 'block', features: [] });
      return;
    }
    closeDrawer();
    Y.ui.hideContextMenu();
    permissionPrompt.request(m);
  }

  /* ------------------------------------------------------ site panel */

  /*
   * Site information for the active tab: its origin, whether the
   * connection is plain http, and the actions that belong to the
   * site (copy the address, bookmark, share link, site settings
   * and data). The panel is part of the layout, like the toasts:
   * the page slot shrinks while it is shown. Saved permissions and
   * site-data deletion live in Settings (yoroxy://settings/content), which can
   * read the stored grants; this document cannot.
   */
  function sitePanelData() {
    var tab = activeTab();
    if (!tab || !tab.address) return null;
    try {
      var u = new URL(tab.address);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return { tab: tab, url: u };
    } catch (err) {
      return null;
    }
  }

  var sitePanelTabId = null;
  var sitePanelAddress = null;

  /* The site panel and the notifications bar scroll past their
   * height caps (shell.css), at a high interface zoom in
   * particular. While either overflows it is a Tab stop, so a
   * keyboard user can land on it and scroll it with the arrow
   * keys, as the warning and error bars are (toolbar.js);
   * when everything fits it is no stop at all. Both are named
   * in the markup. The judgement is remade when the bar's
   * size changes (a window resize, an interface zoom step, a
   * toast arriving), which is when the overflow can start or
   * end. */
  function reflectScrollFocusable(el) {
    if (el) {
      el.tabIndex = el.scrollHeight > el.clientHeight ? 0 : -1;
    }
  }
  function reflectBarsFocusable() {
    reflectScrollFocusable($('site-panel'));
    reflectScrollFocusable($('toasts'));
  }
  if (global.ResizeObserver) {
    var barObserver = new global.ResizeObserver(reflectBarsFocusable);
    barObserver.observe($('site-panel'));
    barObserver.observe($('toasts'));
  }

  function hideSitePanel() {
    var panel = $('site-panel');
    var focusInside = panel && panel.contains(document.activeElement);
    if (panel) {
      panel.hidden = true;
      panel.textContent = '';
    }
    sitePanelTabId = null;
    sitePanelAddress = null;
    var btn = $('site-btn');
    if (btn) btn.setAttribute('aria-expanded', 'false');
    /* Closing the panel never drops focus on the document body:
     * it returns to the button that opened the panel. */
    if (focusInside && btn) {
      try { btn.focus(); } catch (err) { /* ignore */ }
    }
  }

  /* The panel names one tab's site; when the active tab or its
   * address moves on, the panel closes instead of describing a
   * site the actions no longer belong to. */
  function syncSitePanel() {
    var panel = $('site-panel');
    if (!panel || panel.hidden) return;
    var tab = activeTab();
    if (!tab || tab.id !== sitePanelTabId ||
        tab.address !== sitePanelAddress) {
      hideSitePanel();
    }
  }

  function panelButton(label, action) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'site-panel-btn';
    btn.textContent = label;
    btn.addEventListener('click', action);
    return btn;
  }

  function toggleSitePanel() {
    var panel = $('site-panel');
    if (!panel.hidden) {
      hideSitePanel();
      return;
    }
    var data = sitePanelData();
    sitePanelTabId = activeId;
    sitePanelAddress = data ? data.tab.address : null;
    panel.textContent = '';
    var header = document.createElement('div');
    header.className = 'site-panel-header';
    var headerTitle = document.createElement('span');
    headerTitle.className = 'site-panel-title';
    headerTitle.textContent = 'Site information';
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'site-panel-close';
    closeBtn.setAttribute('aria-label', 'Close site information');
    closeBtn.title = 'Close (Escape)';
    closeBtn.innerHTML = Y.icons.svg('close');
    closeBtn.addEventListener('click', hideSitePanel);
    header.appendChild(headerTitle);
    header.appendChild(closeBtn);
    panel.appendChild(header);
    var heading = document.createElement('p');
    heading.className = 'site-panel-origin';
    if (!data) {
      heading.textContent = 'This is an internal page. It has no site.';
      panel.appendChild(heading);
    } else {
      var origin = Y.originDisplay
        ? Y.originDisplay.displayOrigin(data.url.origin)
        : data.url.origin;
      heading.textContent = origin;
      panel.appendChild(heading);
      var note = document.createElement('p');
      note.className = 'site-panel-note';
      note.textContent = data.url.protocol === 'http:'
        ? 'Not secure: this site uses http://, so what you send and ' +
          'receive is not encrypted on its way through the proxy.'
        : 'Secure connection (https://) to this site.';
      if (data.url.protocol === 'http:') note.classList.add('is-warning');
      panel.appendChild(note);
      if (data.url.hash && data.url.hash !== '#') {
        var fragmentNote = document.createElement('p');
        fragmentNote.className = 'site-panel-note is-warning';
        fragmentNote.textContent = 'The part of this address after # ' +
          'is readable in the proxied address, in history, and in a ' +
          'copied link. A secret placed there is not hidden.';
        panel.appendChild(fragmentNote);
      }
      var actions = document.createElement('div');
      actions.className = 'site-panel-actions';
      var truncated = !!data.tab.truncated;
      if (truncated) {
        var truncNote = document.createElement('p');
        truncNote.className = 'site-panel-note';
        truncNote.textContent = 'This address is too long to show in ' +
          'full here. Copy address copies the whole address.';
        panel.appendChild(truncNote);
      }
      actions.appendChild(panelButton('Copy address', function () {
        /* The container holds the whole address; this document may
         * only hold a truncated form of it. */
        send('ui:action', { id: data.tab.id, action: 'copy' });
        hideSitePanel();
      }));
      actions.appendChild(panelButton(
        data.tab.bookmarked ? 'Edit bookmark' : 'Bookmark',
        function () {
          send('ui:action', { id: data.tab.id, action: 'bookmark' });
          hideSitePanel();
        }));
      actions.appendChild(panelButton('Share link', function () {
        send('ui:action', { id: data.tab.id, action: 'share' });
        hideSitePanel();
      }));
      actions.appendChild(panelButton('Site settings and data', function () {
        send('ui:action', { id: data.tab.id, action: 'site' });
        hideSitePanel();
      }));
      panel.appendChild(actions);
    }
    panel.hidden = false;
    $('site-btn').setAttribute('aria-expanded', 'true');
    /* Focus moves into the panel it opened: the panel sits at
     * the end of the toolbar's Tab order in the document, so
     * tabbing to it from the site button would walk the rest
     * of the toolbar first. Closing returns focus to the site
     * button (hideSitePanel). */
    try { closeBtn.focus(); } catch (err) { /* ignore */ }
    scheduleReport();
  }

  /* ----------------------------------------------------------- wiring */

  var tabBar = Y.ui.createTabBar($('tablist'), {
    onActivate: function (id) {
      send('ui:activate', { id: id });
      closeDrawer();
    },
    onClose: function (id) { send('ui:close', { id: id }); },
    onToggleMute: function (id, muted) {
      send('ui:context', { id: id, action: muted ? 'mute' : 'unmute' });
    },
    onMove: function (id, index) { send('ui:move', { id: id, index: index }); },
    onContext: function (id, x, y) { openContextMenu(id, x, y); },
    onNewTab: function () { closeDrawer(); send('ui:new'); },
    onEmptyContext: function (x, y) { openStripMenu(x, y); },
    onDropText: dropText,
    isDrawerOpen: drawerOpen
  });

  /* Text or a link dropped on the tab strip or the New Tab button:
   * on a tab it opens in that tab, elsewhere in a new one. The text
   * goes through the same submission rules as typed text. */
  function dropText(text, tabId) {
    /* Dropped text does not navigate while a permission prompt
     * is shown, whichever entrance it came through (a tab, the
     * New Tab button, the empty strip): switching tabs is the
     * tab bar's use then, not sending a tab somewhere else. */
    if (Y.ui.permissionPromptOpen()) return;
    var trimmed = String(text || '').trim();
    if (!trimmed) return;
    if (trimmed.length > C.MAX_BRIDGE_URL) {
      Y.ui.toast({ message: 'That address is too long to open.', kind: 'error' });
      return;
    }
    closeDrawer();
    if (tabId) {
      send('ui:activate', { id: tabId });
      send('ui:submit', { text: trimmed, newTab: false });
    } else {
      send('ui:submit', { text: trimmed, newTab: true });
    }
  }

  /* A file dropped on the shell itself opens nothing: the text
   * a file drag also carries (a file: address) must not be
   * submitted as an address, and the browser's own drop
   * navigation must not replace the shell. The capture phase
   * runs before the tab strip, the New Tab button and the
   * address bar read the drop as text. A drop inside a tab's
   * page is the page's (an upload zone's) and never reaches
   * this document. */
  function fileDrag(ev) {
    var types = ev.dataTransfer ? ev.dataTransfer.types : null;
    return !!types && types.indexOf('Files') !== -1;
  }
  document.addEventListener('dragover', function (ev) {
    if (!fileDrag(ev)) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
  }, true);
  document.addEventListener('drop', function (ev) {
    if (!fileDrag(ev)) return;
    ev.preventDefault();
    ev.stopPropagation();
    Y.ui.toast({
      message: 'Files can\'t be opened in Yoroxy. The dropped ' +
        'file was not opened.',
      kind: 'warning'
    });
  }, true);

  var toolbar = Y.createToolbar({
    back: $('back-btn'),
    forward: $('forward-btn'),
    reload: $('reload-btn'),
    home: $('home-btn'),
    settings: $('settings-btn'),
    menu: $('menu-btn'),
    tabs: $('tabs-btn'),
    tabCount: $('tab-count'),
    form: $('address-form'),
    input: $('address'),
    main: $('main'),
    site: $('site-btn'),
    bookmark: $('bookmark-btn'),
    suggestions: $('suggestions'),
    clear: $('address-clear'),
    zoom: $('zoom-btn'),
    error: $('address-error'),
    warning: $('site-warning'),
    toolbar: $('toolbar')
  }, {
    onBack: function () { send('ui:back'); },
    onForward: function () { send('ui:forward'); },
    onReload: function () { send('ui:reload'); },
    onStop: function () { send('ui:stop'); },
    onHome: function () { send('ui:home'); },
    onSettings: function () {
      closeDrawer();
      send('ui:internal', { page: 'settings', section: null });
    },
    onMenu: function () { openMainMenu(); },
    onTabsToggle: function () {
      if (drawerAvailable()) toggleDrawer();
      else openTabList();
    },
    onSite: function () { toggleSitePanel(); },
    onBookmark: function () {
      if (activeId) send('ui:action', { id: activeId, action: 'bookmark' });
    },
    onZoom: function () { openZoomPopup(); },
    onHistory: function (direction) {
      /* A second press on the same button closes its list, or
       * cancels the ask whose answer has not arrived yet: the
       * answer to a cancelled ask is dropped when it lands
       * (showHistoryEntries), not shown for a press the user
       * already took back. */
      if (Y.ui.contextMenuKey() === 'history-' + direction) {
        if (pendingHistory && pendingHistory.direction === direction) {
          pendingHistory = null;
        }
        Y.ui.hideContextMenu();
        return;
      }
      if (pendingHistory && pendingHistory.direction === direction) {
        pendingHistory = null;
        return;
      }
      pendingHistory = { direction: direction, id: activeId };
      send('ui:historyMenu', { direction: direction });
    },
    onAddressInput: function (text) {
      /* Suggestions come from the container (bookmarks, closed
       * tabs, open tabs' history). */
      if (!text.trim()) {
        toolbar.hideSuggestions();
        return;
      }
      send('ui:addressInput',
        { text: text.slice(0, C.MAX_SUGGESTION_QUERY) });
    },
    onSuggestion: function (item, newTab) {
      if (item && item.url) {
        send('ui:submit', { text: item.url, newTab: !!newTab });
      }
    },
    maxLength: C.MAX_BRIDGE_URL,
    onSubmit: function (text, opts) {
      /* The limit, and the message that carries the text, apply to the
       * trimmed address: surrounding whitespace is not part of it. */
      var trimmed = text.trim();
      if (trimmed.length > C.MAX_BRIDGE_URL) {
        Y.ui.toast({ message: 'That address is too long to open.', kind: 'error' });
        return false; // keep the typed text so it can be shortened
      }
      send('ui:submit', { text: trimmed, newTab: !!(opts && opts.newTab) });
    }
  });

  /* The find bar (ui/find-bar.js) holds the per-tab bar state;
   * the container searches. Closing sends the close that clears
   * the highlights and returns focus to the page. */
  bookmarkBar = Y.ui.createBookmarkBar({
    send: function (action, item, fields) {
      fields = fields || {};
      send('ui:bookmark', {
        action: action,
        url: item.url || '',
        title: fields.title || '',
        address: fields.address || '',
        id: item.id || '',
        parent: fields.parent !== undefined ? fields.parent
          : (action === 'edit' ? ':keep' : ''),
        index: typeof fields.index === 'number' ? fields.index : -1
      });
    },
    openManager: function () {
      send('ui:internal', { page: 'bookmarks', section: null });
    }
  });

  findBar = Y.createFindBar({
    bar: $('find-bar'),
    input: $('find-input'),
    count: $('find-count'),
    prev: $('find-prev'),
    next: $('find-next'),
    close: $('find-close')
  }, {
    onOpen: function (query) {
      send('ui:find', { action: 'open', query: query, preserve: false });
    },
    onSearch: function (query, preserve) {
      send('ui:find', { action: 'search', query: query, preserve: !!preserve });
    },
    onStep: function (delta, query) {
      send('ui:find', {
        action: delta < 0 ? 'prev' : 'next', query: query, preserve: false
      });
    },
    onClose: function () {
      send('ui:find', { action: 'close', query: '', preserve: false });
    }
  });

  /* A touch or pen long press on the New Tab button opens the
   * strip menu, as a long press on a tab opens the tab menu
   * (ui/tab-bar.js): the contextmenu event alone is not fired
   * by every touch browser. The release must not also open a
   * tab, a contextmenu arriving after the timer must not open
   * the menu twice, and a contextmenu arriving first cancels
   * the timer and arms the same release suppression. The
   * suppression clears after the pressing pointer's release
   * anywhere, as a tab's does, and a suppression left
   * standing by a release in another document is discarded
   * at the next press on the button. */
  var newTabPressTimer = null;
  var newTabPressId = null;
  var newTabPressX = 0;
  var newTabPressY = 0;
  var newTabLongPressedId = null;
  function cancelNewTabPress() {
    if (newTabPressTimer !== null) {
      clearTimeout(newTabPressTimer);
      newTabPressTimer = null;
    }
    newTabPressId = null;
  }
  ['pointerup', 'pointercancel'].forEach(function (type) {
    document.addEventListener(type, function (ev) {
      if (ev.pointerId !== newTabLongPressedId) return;
      var ownerId = ev.pointerId;
      setTimeout(function () {
        if (newTabLongPressedId === ownerId) {
          newTabLongPressedId = null;
        }
      }, 0);
    });
  });
  $('new-tab-btn').addEventListener('click', function (ev) {
    if (newTabLongPressedId !== null) {
      if (ev.pointerId === newTabLongPressedId) {
        newTabLongPressedId = null;
      }
      return;
    }
    closeDrawer();
    send('ui:new');
  });
  $('new-tab-btn').addEventListener('pointerdown', function (ev) {
    if (newTabLongPressedId !== null &&
        newTabPressId !== newTabLongPressedId) {
      newTabLongPressedId = null;
    } else if (newTabLongPressedId !== null &&
        ev.pointerId === newTabLongPressedId) {
      newTabLongPressedId = null;
      cancelNewTabPress();
    }
    if (ev.pointerType === 'mouse' || ev.button !== 0) return;
    if (newTabPressId !== null) return;
    newTabPressId = ev.pointerId;
    newTabPressX = ev.clientX;
    newTabPressY = ev.clientY;
    newTabPressTimer = setTimeout(function () {
      newTabPressTimer = null;
      newTabLongPressedId = newTabPressId;
      openStripMenu(newTabPressX, newTabPressY, $('new-tab-btn'));
    }, 500);
  });
  $('new-tab-btn').addEventListener('pointermove', function (ev) {
    if (newTabPressTimer !== null &&
        ev.pointerId === newTabPressId &&
        (Math.abs(ev.clientX - newTabPressX) > 10 ||
         Math.abs(ev.clientY - newTabPressY) > 10)) {
      cancelNewTabPress();
    }
  });
  $('new-tab-btn').addEventListener('pointerleave', function (ev) {
    if (ev.pointerId === newTabPressId) cancelNewTabPress();
  });
  ['pointerup', 'pointercancel'].forEach(function (type) {
    $('new-tab-btn').addEventListener(type, function (ev) {
      if (ev.pointerId === newTabPressId) cancelNewTabPress();
    });
  });
  $('new-tab-btn').addEventListener('contextmenu', function (ev) {
    ev.preventDefault();
    /* The long-press timer already opened this menu. */
    if (newTabLongPressedId !== null) return;
    /* A touch or pen press standing behind this event
     * releases onto the button, as the timer's does; a mouse
     * right-click has no press standing and its release
     * produces no click to suppress. */
    if (newTabPressId !== null) {
      newTabLongPressedId = newTabPressId;
    }
    cancelNewTabPress();
    /* Keyboard invocation reports no pointer position; anchor the
     * menu to the button and return focus to it. */
    if (ev.clientX || ev.clientY) {
      openStripMenu(ev.clientX, ev.clientY, $('new-tab-btn'));
    } else {
      var r = $('new-tab-btn').getBoundingClientRect();
      openStripMenu(r.left, r.bottom, $('new-tab-btn'));
    }
  });
  $('new-tab-btn').addEventListener('dragover', function (ev) {
    if (Y.ui.hasDroppedText(ev)) {
      /* No drop while a permission prompt is shown, as in
       * dropText and the tab strip's own dragover. */
      if (Y.ui.permissionPromptOpen()) {
        ev.dataTransfer.dropEffect = 'none';
        return;
      }
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'copy';
    }
  });
  $('new-tab-btn').addEventListener('drop', function (ev) {
    if (!ev.dataTransfer) return;
    var text = Y.ui.droppedText(ev);
    if (!text.trim()) return;
    ev.preventDefault();
    dropText(text, null);
  });
  $('drawer-backdrop').addEventListener('click', closeDrawer);

  /* The empty strip beyond the tabs and the New Tab button (the
   * tab list itself sizes to its tabs): the same gestures as on the
   * list's own empty area, which tab-bar.js handles. */
  (function () {
    var bar = $('tabbar');
    function onEmpty(ev) {
      return !(ev.target.closest &&
        (ev.target.closest('#tablist') ||
         ev.target.closest('#new-tab-btn')));
    }
    bar.addEventListener('dblclick', function (ev) {
      if (onEmpty(ev)) { closeDrawer(); send('ui:new'); }
    });
    bar.addEventListener('auxclick', function (ev) {
      if (ev.button === 1 && onEmpty(ev)) {
        ev.preventDefault();
        closeDrawer();
        send('ui:new');
      }
    });
    /* A touch or pen long press on the empty strip opens its
     * menu, as on the list's own empty area (ui/tab-bar.js):
     * the release click there runs nothing, so the flag only
     * keeps a contextmenu arriving after the timer from
     * opening the menu twice, and a contextmenu arriving
     * first cancels the timer. */
    var stripPressTimer = null;
    var stripPressId = null;
    var stripPressX = 0;
    var stripPressY = 0;
    var stripLongPressedId = null;
    function cancelStripPress() {
      if (stripPressTimer !== null) {
        clearTimeout(stripPressTimer);
        stripPressTimer = null;
      }
      stripPressId = null;
    }
    bar.addEventListener('pointerdown', function (ev) {
      if (!onEmpty(ev) || ev.pointerType === 'mouse' ||
          ev.button !== 0) return;
      if (stripPressId !== null) return;
      stripLongPressedId = null;
      stripPressId = ev.pointerId;
      stripPressX = ev.clientX;
      stripPressY = ev.clientY;
      stripPressTimer = setTimeout(function () {
        stripPressTimer = null;
        stripLongPressedId = stripPressId;
        openStripMenu(stripPressX, stripPressY);
      }, 500);
    });
    bar.addEventListener('pointermove', function (ev) {
      if (stripPressTimer !== null &&
          ev.pointerId === stripPressId &&
          (Math.abs(ev.clientX - stripPressX) > 10 ||
           Math.abs(ev.clientY - stripPressY) > 10)) {
        cancelStripPress();
      }
    });
    bar.addEventListener('pointerleave', function (ev) {
      if (ev.pointerId === stripPressId) cancelStripPress();
    });
    ['pointerup', 'pointercancel'].forEach(function (type) {
      bar.addEventListener(type, function (ev) {
        if (ev.pointerId !== stripPressId) return;
        var ownerId = stripPressId;
        cancelStripPress();
        if (stripLongPressedId === ownerId) {
          setTimeout(function () {
            if (stripLongPressedId === ownerId) {
              stripLongPressedId = null;
            }
          }, 0);
        }
      });
    });
    bar.addEventListener('contextmenu', function (ev) {
      if (onEmpty(ev)) {
        ev.preventDefault();
        if (stripLongPressedId !== null) return;
        cancelStripPress();
        openStripMenu(ev.clientX, ev.clientY);
      }
    });
    bar.addEventListener('dragover', function (ev) {
      if (onEmpty(ev) && Y.ui.hasDroppedText(ev)) {
        if (Y.ui.permissionPromptOpen()) {
          ev.dataTransfer.dropEffect = 'none';
          return;
        }
        ev.preventDefault();
        ev.dataTransfer.dropEffect = 'copy';
      }
    });
    bar.addEventListener('drop', function (ev) {
      if (!onEmpty(ev) || !ev.dataTransfer) return;
      var text = Y.ui.droppedText(ev);
      if (!text.trim()) return;
      ev.preventDefault();
      dropText(text, null);
    });
  })();

  /*
   * One set of shortcut actions for both entrances: keys pressed with
   * focus in this document (ui/shortcuts.js) and 'ui:shortcut' messages
   * for keys pressed inside a tab's page. A permission prompt or the
   * context menu owns the interface while it is open, so a forwarded
   * shortcut does not run then either.
   */
  function activateRelative(delta) {
    if (!tabsView.length) return;
    var at = -1;
    for (var i = 0; i < tabsView.length; i++) {
      if (tabsView[i].id === activeId) at = i;
    }
    var next = tabsView[(at + delta + tabsView.length) % tabsView.length];
    if (next) {
      send('ui:activate', { id: next.id });
      closeDrawer();
    }
  }

  /* A zoom the user asked for (a chord, the menu row, Reset)
   * whose new level has not been announced yet: the level the
   * active tab stood at when it was asked, so the sync that
   * moves it announces the level it lands on. A tab switch or
   * a navigation changing the level by itself announces
   * nothing. */
  var zoomAnnounceFrom = null;
  function sendZoom(action) {
    var tab = activeTab();
    var levels = C.ZOOM_LEVELS;
    /* An ask that cannot move the level (already at the end it
     * steps toward, already at 100% for a reset, a blank tab
     * with nothing to zoom) leaves nothing to announce. */
    var moves = !!tab && tab.url !== 'about:blank' &&
      (action === 'in' ? tab.zoom < levels[levels.length - 1]
        : action === 'out' ? tab.zoom > levels[0]
        : tab.zoom !== 100);
    zoomAnnounceFrom = moves ? tab.zoom : null;
    send('ui:zoom', { action: action });
  }

  /* This interface's own zoom (Alt+Plus / Alt+Minus / Alt+0):
   * the Ctrl chords zoom the page and leave the tab bar, menus
   * and prompts at their usual size, so the interface carries a
   * level of its own, stepped through the same levels. The
   * shell's sizes are in rem, so the root font size scales the
   * whole interface; the geometry reporting below follows the
   * resized slot, and the narrow-layout breakpoint is in rem
   * too, so a large level takes the drawer layout instead of
   * squeezing the tab bar. The level lives in this document
   * only: it is not stored, and reloading the interface returns
   * it to 100%. */
  var interfaceZoom = 100;
  function setInterfaceZoom(action) {
    var levels = C.ZOOM_LEVELS;
    var at = levels.indexOf(interfaceZoom);
    var next = action === 'reset' ? 100
      : levels[Math.max(0, Math.min(levels.length - 1,
          at + (action === 'in' ? 1 : -1)))];
    if (next === interfaceZoom) return;
    interfaceZoom = next;
    root.style.fontSize = interfaceZoom + '%';
    if (Y.ui.placeContextMenu) Y.ui.placeContextMenu();
    var announcer = $('zoom-status');
    var text = 'Interface zoom ' + interfaceZoom + '%';
    if (announcer && announcer.textContent !== text) {
      announcer.textContent = text;
    }
    scheduleReport();
  }

  var shortcutActions = {
    newTab: function () { closeDrawer(); send('ui:new'); },
    /* Alt+W does not close a pinned tab; the tab menu's Close tab
     * is the explicit close that does. */
    closeActive: function () {
      var tab = activeTab();
      if (tab && !tab.pinned) send('ui:close', { id: tab.id });
    },
    focusAddress: function () { closeDrawer(); toolbar.focusAddress(); },
    stopLoading: function () {
      /* Escape dismisses the site panel before it stops the page,
       * as it dismisses a browser's site-information popup. */
      var panel = $('site-panel');
      if (panel && !panel.hidden) { hideSitePanel(); return; }
      var tab = activeTab();
      if (tab && tab.loadState === 'loading') send('ui:stop');
    },
    activateAt: function (n) {
      var target = n === 9 ? tabsView[tabsView.length - 1] : tabsView[n - 1];
      if (target) {
        send('ui:activate', { id: target.id });
        closeDrawer();
      }
    },
    back: function () { closeDrawer(); send('ui:back'); },
    forward: function () { closeDrawer(); send('ui:forward'); },
    reload: function () { send('ui:reload'); },
    home: function () { closeDrawer(); send('ui:home'); },
    bookmarkPage: function () {
      if (activeId) {
        send('ui:action', { id: activeId, action: 'bookmark' });
      }
    },
    openHistory: function () {
      closeDrawer();
      send('ui:internal', { page: 'history', section: null });
    },
    openBookmarks: function () {
      closeDrawer();
      send('ui:internal', { page: 'bookmarks', section: null });
    },
    openDownloads: function () {
      closeDrawer();
      send('ui:internal', { page: 'downloads', section: null });
    },
    reopenClosed: function () { closeDrawer(); send('ui:reopenClosed'); },
    nextTab: function () { activateRelative(1); },
    prevTab: function () { activateRelative(-1); },
    /* Zoom does not close the drawer or a menu: it acts on the
     * page behind them and their zoom row follows. */
    zoomIn: function () { sendZoom('in'); },
    zoomOut: function () { sendZoom('out'); },
    zoomReset: function () { sendZoom('reset'); },
    interfaceZoomIn: function () { setInterfaceZoom('in'); },
    interfaceZoomOut: function () { setInterfaceZoom('out'); },
    interfaceZoomReset: function () { setInterfaceZoom('reset'); },
    /* Find does not close the drawer by itself: the chords do
     * not run while a menu or the drawer owns the keyboard
     * (ui/shortcuts.js), and the menu's Find item closes the
     * menu as every menu item does. */
    find: function () { if (findBar) findBar.open(); },
    findNext: function () { if (findBar) findBar.step(1); },
    findPrev: function () { if (findBar) findBar.step(-1); },
    print: function () { send('ui:print'); },
    /* Alt+Z forwarded from a tab's page: the newest toast action,
     * as the interface's own Alt+Z (ui/toast.js) runs it. */
    toastAction: function () {
      if (Y.ui.useNewestToastAction) Y.ui.useNewestToastAction();
    },
    /* Escape's layers, frontmost first: the modal drawer, then
     * the site panel while it holds the focus (the layer the
     * user is in closes first, not the one behind it), then
     * the find bar, then the bookmarks bar's popup, folder
     * panel or edit form, then the site panel or stopping
     * the load. The edit form stands behind the find bar in
     * this order: closing it throws its draft away, so
     * a find bar standing with it closes first; with focus in
     * the form itself its own Escape closes it before this
     * handler runs. Escape forwarded from a tab's page, which
     * did not claim it, runs the same layers; focus is in the
     * page then, so neither bar holds it and the find bar
     * closes before the panel, as before. */
    escape: function () {
      if (closeDrawer()) return;
      var panel = $('site-panel');
      var focus = document.activeElement;
      if (panel && !panel.hidden && focus && panel.contains(focus)) {
        hideSitePanel();
        /* The find bar standing behind the panel is the layer
         * that remains, so the keyboard goes to it, not back to
         * the site button with the bar still open behind it:
         * the next Escape then closes the bar the user is in. */
        var find = $('find-bar');
        if (find && !find.hidden) {
          try { $('find-input').focus(); } catch (err) { /* ignore */ }
        }
        return;
      }
      if (findBar && findBar.close()) return;
      if (bookmarkBar && bookmarkBar.closeEdit()) return;
      shortcutActions.stopLoading();
    }
  };

  Y.installShortcuts(shortcutActions);

  function runShortcut(m) {
    /* Both zooms run while a menu or a prompt owns the
     * keyboard, as their chords do in this document. */
    var zoom = m.action === 'zoomIn' || m.action === 'zoomOut' ||
      m.action === 'zoomReset' || m.action === 'interfaceZoomIn' ||
      m.action === 'interfaceZoomOut' ||
      m.action === 'interfaceZoomReset';
    if (Y.ui.contextMenuOpen() && !zoom) return;
    /* A permission prompt does not lock the tab bar: switching or
     * opening tabs while it is shown is allowed, and the prompt
     * hides until its tab comes forward again. */
    if (Y.ui.permissionPromptOpen() && !zoom &&
        m.action !== 'activateAt' && m.action !== 'newTab' &&
        m.action !== 'closeActive' && m.action !== 'nextTab' &&
        m.action !== 'prevTab') return;
    /* The drawer is modal and the find bar and toasts bar are
     * inert under it, as in the interface's own chords
     * (ui/shortcuts.js, ui/toast.js): a forwarded find, print
     * or Alt+Z does not run then. The other actions keep their
     * rules - several close the drawer as they run. */
    if (drawerOpen() &&
        (m.action === 'find' || m.action === 'findNext' ||
         m.action === 'findPrev' || m.action === 'print' ||
         m.action === 'toastAction')) return;
    if (m.action === 'activateAt') shortcutActions.activateAt(m.index);
    else if (shortcutActions[m.action]) shortcutActions[m.action]();
  }

  /* ------------------------------------------------------------ drawer */

  /* The drawer exists only in the narrow vertical layout, where the tab
   * bar overlays the page. While it is open it is modal: focus moves into
   * it, the rest of the interface is inert, Tab cycles inside it, and
   * closing returns focus to the control that opened it. */
  /* The narrow breakpoint; shell.css uses the same 39.9375rem
   * in its media query, so both follow the root font size. */
  var narrowQuery = global.matchMedia ? global.matchMedia('(max-width: 39.9375rem)') : null;
  var drawerReturnFocus = null;
  var drawerReturnSelection = null;

  function drawerAvailable() {
    return root.getAttribute('data-tab-layout') === 'vertical' &&
      (!narrowQuery || narrowQuery.matches);
  }

  function drawerFocusables() {
    var bar = $('tabbar');
    var items = [];
    /* The tab focus is on (arrows move it without activating), or
     * the active tab as the entry point. */
    var focused = document.activeElement;
    var current = focused && bar.contains(focused) &&
      focused.classList && focused.classList.contains('tab-hit')
      ? focused
      : bar.querySelector('.tab.is-active .tab-hit') ||
        bar.querySelector('.tab .tab-hit');
    if (current) items.push(current);
    items.push($('new-tab-btn'));
    return items;
  }

  function onDrawerKey(ev) {
    if (ev.key !== 'Tab') return;
    /* A menu over the drawer owns Tab while it is open. */
    if (Y.ui.contextMenuOpen()) return;
    var items = drawerFocusables();
    if (!items.length) return;
    ev.preventDefault();
    ev.stopPropagation();
    var at = items.indexOf(document.activeElement);
    var step = ev.shiftKey ? -1 : 1;
    var next = at === -1
      ? (ev.shiftKey ? items.length - 1 : 0)
      : (at + step + items.length) % items.length;
    items[next].focus();
  }

  function setDrawer(open) {
    var wasOpen = drawerOpen();
    if (open === wasOpen) return;
    var bar = $('tabbar');
    var main = $('main');
    if (open) {
      if (!drawerAvailable()) return;
      drawerReturnFocus = document.activeElement;
      /* The address bar selects all on focus; keep the selection the user
       * had so closing the drawer restores it instead. */
      drawerReturnSelection = null;
      try {
        if (drawerReturnFocus && typeof drawerReturnFocus.selectionStart === 'number') {
          drawerReturnSelection = [drawerReturnFocus.selectionStart,
            drawerReturnFocus.selectionEnd, drawerReturnFocus.selectionDirection];
        }
      } catch (err) { /* not a text field */ }
      root.setAttribute('data-drawer-open', '');
      bar.setAttribute('role', 'dialog');
      bar.setAttribute('aria-modal', 'true');
      var items = drawerFocusables();
      if (items[0]) items[0].focus();
      main.inert = true;
      main.setAttribute('inert', '');
      document.addEventListener('keydown', onDrawerKey, true);
    } else {
      root.removeAttribute('data-drawer-open');
      /* The drawer's roving tab stop hands back to the active
       * tab (tab-bar.js render outside the drawer). */
      tabBar.render(tabsView, activeId);
      /* Back to the navigation landmark the markup declares; the
       * element is a div so the dialog role above is allowed. */
      bar.setAttribute('role', 'navigation');
      bar.removeAttribute('aria-modal');
      document.removeEventListener('keydown', onDrawerKey, true);
      main.inert = false;
      main.removeAttribute('inert');
      /* Restore focus only when it is inside the closing drawer (or was
       * dropped); a control elsewhere keeps the focus it already has. When
       * the drawer closed because the layout left the narrow vertical form,
       * the tab bar stays on screen as the ordinary sidebar, so focus
       * inside it is left where it is. */
      var focus = document.activeElement;
      if ((!focus || focus === document.body || bar.contains(focus)) &&
          (drawerAvailable() || !bar.contains(focus))) {
        /* A return target since disabled, or hidden by a [hidden]
         * on itself or an ancestor, cannot take focus back and
         * falls back to the tabs button, as a disconnected one
         * does. (Hiding by CSS alone, with no [hidden], is not
         * seen here.) */
        var target = drawerReturnFocus && drawerReturnFocus !== document.body &&
          drawerReturnFocus.isConnected && !bar.contains(drawerReturnFocus) &&
          !drawerReturnFocus.disabled &&
          !(drawerReturnFocus.closest &&
            drawerReturnFocus.closest('[hidden]'))
          ? drawerReturnFocus : $('tabs-btn');
        try {
          target.focus();
          if (target === drawerReturnFocus && drawerReturnSelection) {
            target.setSelectionRange(drawerReturnSelection[0],
              drawerReturnSelection[1], drawerReturnSelection[2]);
          }
        } catch (err) { /* ignore */ }
      }
      drawerReturnFocus = null;
      drawerReturnSelection = null;
    }
    $('tabs-btn').setAttribute('aria-expanded', open ? 'true' : 'false');
    syncTabsButton();
  }

  /* The tabs button opens the drawer in the narrow vertical
   * layout and the tab list menu elsewhere; its popup kind,
   * controls target and title say which. The drawer is a modal
   * dialog (setDrawer), the list a menu. */
  function syncTabsButton() {
    var btn = $('tabs-btn');
    var drawer = drawerAvailable();
    btn.setAttribute('aria-haspopup', drawer ? 'dialog' : 'menu');
    btn.setAttribute('aria-controls', drawer ? 'tabbar' : 'ctxmenu');
    btn.title = drawer
      ? 'Show tabs (right-click a tab for its menu)'
      : 'List all tabs (right-click a tab for its menu)';
  }

  function toggleDrawer() {
    setDrawer(!drawerOpen());
  }

  /* True when a drawer was open and is now closed, so Escape can
   * tell closing it apart from stopping the page. */
  function closeDrawer() {
    if (!drawerOpen()) return false;
    setDrawer(false);
    return true;
  }

  /* Leaving the narrow layout ends the drawer instead of leaving its
   * state behind for the next time the viewport narrows; entering it
   * ends the tab list menu, which the tabs button no longer opens.
   * Either way the button's controls target and title follow. */
  if (narrowQuery) {
    var onNarrowChange = function () {
      if (drawerAvailable()) {
        if (Y.ui.contextMenuKey() === 'tabs') Y.ui.hideContextMenu();
      } else {
        closeDrawer();
      }
      syncTabsButton();
    };
    if (narrowQuery.addEventListener) narrowQuery.addEventListener('change', onNarrowChange);
    else if (narrowQuery.addListener) narrowQuery.addListener(onNarrowChange);
  }

  /* ---------------------------------------------------- state from the container */

  function applyLayout(m) {
    /* A layout change redraws the interface around whatever is being
     * edited: keep the focus, and the address bar's text and selection,
     * exactly as they are. */
    var focus = document.activeElement;
    var address = $('address');
    var selection = focus === address
      ? [address.selectionStart, address.selectionEnd] : null;
    root.setAttribute('data-tab-layout', m.layout);
    /* The theme choice ('system' | 'light' | 'dark') arrives with
     * the layout; tokens.css keys the palette off this attribute. */
    root.setAttribute('data-theme', m.theme);
    $('tablist').setAttribute('aria-orientation', m.layout === 'vertical' ? 'vertical' : 'horizontal');
    tabBar.setLayout(m.layout);
    closeStaleMenu();
    if (!drawerAvailable()) closeDrawer();
    syncTabsButton();
    if (focus && focus.isConnected && document.activeElement !== focus &&
        !$('main').inert) {
      try { focus.focus(); } catch (err) { /* ignore */ }
      if (selection && document.activeElement === address) {
        try { address.setSelectionRange(selection[0], selection[1]); } catch (err) { /* ignore */ }
      }
    }
    layoutKnown = true;
    scheduleReport();
  }

  function syncToolbar(tab, force) {
    toolbar.setUrl(tab.address, force, tab.truncated);
    toolbar.setNav(tab);
    /* A forced sync is a tab switch: re-label without announcing
     * the incoming tab's earlier load outcome. */
    toolbar.setLoading(tab.loadState, !!force);
    toolbar.setBookmarked(tab.bookmarked);
    toolbar.setZoom(tab.zoom);
    /* An open menu's zoom row shows the active tab's level, even
     * when the level moved by a chord or a tab switch; a blank tab
     * has no level to step (tab-manager.js), so its row is off. */
    var levels = C.ZOOM_LEVELS;
    var zoomable = tab.url !== 'about:blank';
    Y.ui.updateContextZoom(tab.zoom, zoomable && tab.zoom > levels[0],
      zoomable && tab.zoom < levels[levels.length - 1]);
    /* The level a zoom the user asked for landed on is spoken
     * in the status region, menu open or not; this is the one
     * announcement of it (the menu's zoom row only follows the
     * level visually). A forced sync
     * is a tab switch: it spends the ask without speaking the
     * incoming tab's level. */
    if (zoomAnnounceFrom !== null) {
      if (force) zoomAnnounceFrom = null;
      else if (tab.zoom !== zoomAnnounceFrom) {
        zoomAnnounceFrom = null;
        var announcer = $('zoom-status');
        var text = 'Zoom ' + tab.zoom + '%';
        if (announcer && announcer.textContent !== text) {
          announcer.textContent = text;
        }
      }
    }
  }

  function activeTab() {
    for (var i = 0; i < tabsView.length; i++) if (tabsView[i].id === activeId) return tabsView[i];
    return null;
  }

  /* Keep the outgoing tab's address draft and show the incoming tab's:
   * typed text belongs to the tab it was typed on. Drafts of closed
   * tabs are dropped with the tab list that no longer holds them. */
  /* A saved draft may be the empty string - the address bar
   * cleared on purpose - which is not the same as no draft. */
  function draftOf(id) {
    return Object.prototype.hasOwnProperty.call(addressDrafts, id)
      ? addressDrafts[id] : null;
  }

  function swapDraft(nextActiveId) {
    if (activeId && activeId !== nextActiveId) {
      var draft = toolbar.draft();
      if (draft === null) delete addressDrafts[activeId];
      else addressDrafts[activeId] = draft;
    }
  }

  function pruneDrafts() {
    var open = Object.create(null);
    tabsView.forEach(function (tab) { open[tab.id] = true; });
    Object.keys(addressDrafts).forEach(function (id) {
      if (!open[id]) delete addressDrafts[id];
    });
  }

  function syncPanelLabel() {
    var content = $('content');
    if (activeId) content.setAttribute('aria-labelledby', activeId + '-hit');
    else content.removeAttribute('aria-labelledby');
  }

  var reopenCount = 0;

  function setTabs(m, activated) {
    if (activated) swapDraft(m.activeId);
    if (typeof m.reopenCount === 'number') reopenCount = m.reopenCount;
    tabsView = m.tabs.map(resolveFavicon);
    pruneFaviconCache();
    pruneDrafts();
    if (activeId !== m.activeId) pendingHistory = null;
    activeId = m.activeId;
    syncPanelLabel();
    if (findBar) {
      findBar.setActiveTab(activeId, tabsView.map(function (tab) { return tab.id; }));
    }
    closeStaleMenu();
    tabBar.render(tabsView, activeId);
    toolbar.setTabCount(tabsView.length);
    syncSitePanel();
    var active = activeTab();
    if (active) {
      /* Also on a plain list update: the bookmark star and the
       * navigation state follow the active tab even when it did not
       * change. The address draft is only swapped on activation. */
      syncToolbar(active, activated);
      if (activated) toolbar.restoreDraft(draftOf(activeId));
    }
  }

  function sameTab(a, b) {
    return a && b && a.url === b.url && a.title === b.title &&
      a.faviconId === b.faviconId && a.favicon === b.favicon &&
      a.loadState === b.loadState &&
      a.canGoBack === b.canGoBack && a.canGoForward === b.canGoForward &&
      a.address === b.address && a.bookmarked === b.bookmarked &&
      a.pinned === b.pinned && a.muted === b.muted &&
      a.audible === b.audible && a.audibleUnknown === b.audibleUnknown &&
      a.zoom === b.zoom && a.truncated === b.truncated &&
      a.permissionWaiting === b.permissionWaiting;
  }

  function updateTab(m) {
    /* The update must belong to the list this document holds:
     * its tab in the list, and the active tab it names (when
     * it names one) in the list too. Anything else is state
     * from a list that has moved on - a closed tab's late
     * update, an active id the current list never held - and
     * applying it would move activeId, the address draft and
     * the panel labelling onto a tab that is not there, or
     * redraw a tab the strip does not show. It is dropped
     * whole, before its icon is cached; the next full list
     * (ui:tabs / ui:active) is what brings a tab this
     * document does not hold yet. */
    var tabKnown = false;
    var activeKnown = m.activeId === null;
    for (var i = 0; i < tabsView.length; i++) {
      if (tabsView[i].id === m.tab.id) tabKnown = true;
      if (tabsView[i].id === m.activeId) activeKnown = true;
    }
    if (!tabKnown || !activeKnown) return;
    var tab = resolveFavicon(m.tab);
    var previous = null;
    for (i = 0; i < tabsView.length; i++) {
      if (tabsView[i].id === tab.id) {
        previous = tabsView[i];
        tabsView[i] = tab;
      }
    }
    pruneFaviconCache();
    var activeChanged = activeId !== m.activeId;
    if (activeChanged) {
      pendingHistory = null;
      swapDraft(m.activeId);
    }
    activeId = m.activeId;
    if (activeChanged) syncPanelLabel();
    if (findBar) {
      findBar.setActiveTab(activeId, tabsView.map(function (tab) { return tab.id; }));
    }
    closeStaleMenu();
    if (sameTab(previous, tab) && tab.id !== activeId && !activeChanged) return;
    /* An active-tab change touches two tabs' selected state (and the
     * tablist entry point when there is no active tab), so redraw the
     * list; a plain update touches only its own tab. */
    if (activeChanged) tabBar.render(tabsView, activeId);
    else tabBar.updateTab(tab, activeId);
    if (tab.id === activeId) {
      syncToolbar(tab, activeChanged);
      if (activeChanged) toolbar.restoreDraft(draftOf(activeId));
    } else if (activeChanged) {
      var active = activeTab();
      if (active) {
        syncToolbar(active, true);
        toolbar.restoreDraft(draftOf(activeId));
      }
    }
    syncSitePanel();
  }

  /* The toasts on screen, by id, so the container can take one
   * down itself (ui:toastDismiss: the tab a confirmation named
   * was closed). An entry leaves with its toast, however it
   * went. */
  var shownToasts = Object.create(null);

  function showToast(m) {
    var handle = Y.ui.toast({
      message: m.message,
      kind: m.kind,
      actionLabel: m.actionLabel,
      timeout: m.timeout,
      onAction: m.actionLabel ? function () { send('ui:toastAction', { id: m.id }); } : undefined,
      /* however it went (closed, expired, acted on, pushed out): let the container forget it */
      onClose: function () {
        delete shownToasts[m.id];
        send('ui:toastDismiss', { id: m.id });
      }
    });
    /* Null when the toast was dropped over plainer ones'
     * betters: its onClose already ran above. A plain
     * repetition folded into a standing toast returns that
     * toast's handle, so this id names the same showing and
     * a dismissal of either id takes it down, reporting both. */
    if (handle) shownToasts[m.id] = handle;
  }

  function dismissToast(m) {
    var handle = shownToasts[m.id];
    if (handle) handle.dismiss();
  }

  /* ------------------------------------------------------ context menu */

  var contextId = null;
  /* The open menu's snapshot as it was built: a menu's items name
   * state at open time (a tab's, the active tab's, the reopen
   * count), so a change to anything they name closes the menu
   * instead of leaving it offering yesterday's actions. Each
   * opener hands over a signature function reading exactly what
   * its items name; trackMenuSignature keeps it and its value
   * while that menu is open, and the menu's onClose clears it
   * (only its own: a newer menu may already have taken the
   * place). A value the menu follows live - the zoom row,
   * updateContextZoom - is not in any signature. */
  var menuSigFn = null;
  var menuSig = null;

  function trackMenuSignature(fn) {
    menuSigFn = fn || null;
    menuSig = fn ? fn() : null;
  }

  function clearMenuSignature(fn) {
    if (menuSigFn !== fn) return;
    menuSigFn = null;
    menuSig = null;
  }

  function closeStaleMenu() {
    if (menuSigFn && menuSigFn() !== menuSig) {
      Y.ui.hideContextMenu();
    }
  }

  function tabMenuSignature(id) {
    var index = -1;
    for (var i = 0; i < tabsView.length; i++) {
      if (tabsView[i].id === id) index = i;
    }
    if (index === -1) return null;
    var tab = tabsView[index];
    var others = tabsView.filter(function (t) {
      return t.id !== id && !t.pinned;
    }).length;
    var after = tabsView.slice(index + 1).filter(function (t) {
      return !t.pinned;
    }).length;
    var pins = 0;
    while (pins < tabsView.length && tabsView[pins].pinned) pins++;
    return JSON.stringify([
      index, id === activeId, tab.loadState === 'loading', !!tab.muted, !!tab.pinned,
      !!tab.bookmarked, tab.address || '', others, after, pins,
      tabsView.length, root.getAttribute('data-tab-layout')
    ]);
  }

  function hostWithPort(address) {
    try {
      return new URL(address).host;
    } catch (err) {
      return '';
    }
  }

  function reopenItem() {
    return {
      label: reopenCount
        ? 'Reopen closed tab (' + reopenCount + ' available)'
        : 'Reopen closed tab',
      hint: 'Alt+Shift+T',
      icon: 'clock',
      disabled: !reopenCount,
      action: shortcutActions.reopenClosed
    };
  }

  function bookmarkItem(tab, hint) {
    return {
      label: tab && tab.bookmarked ? 'Edit bookmark'
        : (tab && tab.id === activeId ? 'Bookmark this page' : 'Bookmark tab'),
      hint: hint || undefined,
      icon: 'star',
      disabled: !tab || !sitePanelDataFor(tab),
      action: function () {
        send('ui:action', { id: tab.id, action: 'bookmark' });
      }
    };
  }

  function sitePanelDataFor(tab) {
    if (!tab || !tab.address) return null;
    try {
      var u = new URL(tab.address);
      return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
    } catch (err) {
      return null;
    }
  }

  function openContextMenu(id, x, y) {
    if (Y.ui.permissionPromptOpen()) return;
    var index = -1;
    for (var i = 0; i < tabsView.length; i++) if (tabsView[i].id === id) index = i;
    if (index === -1) return;
    var tab = tabsView[index];
    var isActive = id === activeId;
    var vertical = root.getAttribute('data-tab-layout') === 'vertical';
    function act(action) { return function () { send('ui:context', { id: id, action: action }); }; }
    function move(delta) {
      /* Relative to where the tab stands when the item is
       * chosen, not where it stood when the menu was built. */
      return function () {
        var at = -1;
        for (var i = 0; i < tabsView.length; i++) {
          if (tabsView[i].id === id) at = i;
        }
        if (at !== -1) send('ui:move', { id: id, index: at + delta });
      };
    }
    /* The bulk closes spare pinned tabs, so their counts do too. */
    var others = tabsView.filter(function (t) {
      return t.id !== id && !t.pinned;
    }).length;
    var after = tabsView.slice(index + 1).filter(function (t) {
      return !t.pinned;
    }).length;
    var pins = 0;
    while (pins < tabsView.length && tabsView[pins].pinned) pins++;
    var moveLo = tab.pinned ? 0 : pins;
    var moveHi = tab.pinned ? pins - 1 : tabsView.length - 1;
    var signature = function () { return tabMenuSignature(id); };
    Y.ui.showContextMenu(x, y, [
      tab.loadState === 'loading'
        ? { label: 'Stop loading', hint: isActive ? 'Escape' : undefined, icon: 'close', action: act('stop') }
        : { label: 'Reload', hint: isActive ? 'Alt+R' : undefined, icon: 'reload', action: act('reload') },
      { label: 'Duplicate', icon: 'duplicate', action: act('duplicate') },
      {
        label: tab.muted ? 'Unmute site' : 'Mute site',
        icon: tab.muted ? 'volume' : 'volume-muted',
        /* Muting needs a site; unmuting is always offered. */
        disabled: !tab.muted && !sitePanelDataFor(tab),
        action: act(tab.muted ? 'unmute' : 'mute')
      },
      {
        label: tab.pinned ? 'Unpin tab' : 'Pin tab',
        icon: 'pin',
        action: act(tab.pinned ? 'unpin' : 'pin')
      },
      bookmarkItem(tab, isActive ? 'Alt+Shift+B' : null),
      {
        label: 'Copy address',
        icon: 'copy',
        disabled: !sitePanelDataFor(tab),
        action: function () {
          send('ui:action', { id: id, action: 'copy' });
        }
      },
      {
        label: 'Share link',
        icon: 'share',
        disabled: !sitePanelDataFor(tab),
        action: function () {
          send('ui:action', { id: id, action: 'share' });
        }
      },
      {
        label: 'Site settings and data',
        icon: 'globe',
        disabled: !sitePanelDataFor(tab),
        action: function () {
          send('ui:action', { id: id, action: 'site' });
        }
      },
      {
        label: 'History',
        hint: 'Alt+H',
        icon: 'clock',
        action: shortcutActions.openHistory
      },
      {
        label: vertical ? 'Move tab up' : 'Move tab left',
        hint: vertical ? 'Alt+Up' : 'Alt+Left',
        disabled: index <= moveLo,
        action: move(-1)
      },
      {
        label: vertical ? 'Move tab down' : 'Move tab right',
        hint: vertical ? 'Alt+Down' : 'Alt+Right',
        disabled: index >= moveHi,
        action: move(1)
      },
      { separator: true },
      {
        label: 'Close tab',
        /* Alt+W and Delete do not close a pinned tab, so they are
         * not named as its shortcut. */
        hint: tab.pinned ? undefined : isActive ? 'Alt+W' : 'Delete',
        icon: 'close',
        action: act('close')
      },
      {
        label: 'Close other tabs (' + others + ')',
        disabled: others < 1,
        action: act('closeOthers')
      },
      {
        label: (vertical ? 'Close tabs below' : 'Close tabs to the right') +
          ' (' + after + ')',
        disabled: after < 1,
        action: act('closeAfter')
      }
    ], {
      returnFocus: tabBar.hitElement(id),
      onClose: function () {
        clearMenuSignature(signature);
        /* Only the menu still current clears the mark: a newer
         * tab menu may already have taken it. */
        if (contextId !== id) return;
        contextId = null;
        tabBar.setMenuOpen(null);
      }
    });
    contextId = id;
    trackMenuSignature(signature);
    tabBar.setMenuOpen(id);
  }


  /* ------------------------------------------------------ shell menus */

  /* A menu anchored to a toolbar button: it opens below the button,
   * aligned to the edge the button sits at, and the button reports
   * itself expanded while the menu is open. Pressing the button
   * again closes the menu. */
  function anchoredMenu(button, key, items, opts) {
    if (!(opts && opts.force) && Y.ui.contextMenuKey() === key) {
      Y.ui.hideContextMenu();
      return;
    }
    var r = button.getBoundingClientRect();
    var alignRight = r.left + r.width / 2 > global.innerWidth / 2;
    var signature = opts && opts.signature ? opts.signature : null;
    var showOpts = {
      key: key,
      anchorEl: button,
      align: alignRight ? 'right' : 'left',
      returnFocus: (opts && opts.returnFocus) || button,
      onClose: function () {
        button.setAttribute('aria-expanded', 'false');
        clearMenuSignature(signature);
      }
    };
    if (opts && opts.focusChecked) showOpts.focusChecked = true;
    Y.ui.showContextMenu(alignRight ? r.right : r.left, r.bottom + 4,
      items, showOpts);
    /* After the show, as with the expanded mark below: closing
     * the previous menu clears its signature, not this one's. */
    trackMenuSignature(signature);
    /* After the show: closing the previous menu runs its onClose,
     * which would otherwise clear this menu's expanded mark. */
    button.setAttribute('aria-expanded', 'true');
  }

  /* The Zoom row of the main menu and the address-bar zoom
   * popup: the active tab's level with minus / plus buttons
   * that step it without closing the menu. A blank tab (or no
   * tab) has nothing to zoom, so both buttons are off rather
   * than offering a step the container would drop. */
  function zoomItem() {
    var tab = activeTab();
    var percent = tab ? tab.zoom : 100;
    var levels = C.ZOOM_LEVELS;
    var zoomable = !!tab && tab.url !== 'about:blank';
    return {
      zoom: {
        percent: percent,
        canOut: zoomable && percent > levels[0],
        canIn: zoomable && percent < levels[levels.length - 1],
        onStep: function (direction) {
          sendZoom(direction > 0 ? 'in' : 'out');
        }
      }
    };
  }

  /* The popup behind the address-bar zoom button: the level, the
   * step buttons, and the way back to 100%. Focus returns to the
   * address bar, not the button: at 100% the button is gone. */
  function openZoomPopup() {
    if (Y.ui.contextMenuKey() !== 'zoom') hideSitePanel();
    anchoredMenu($('zoom-btn'), 'zoom', [
      zoomItem(),
      {
        label: 'Print…', hint: 'Ctrl+P',
        action: shortcutActions.print
      },
      { separator: true },
      {
        label: 'Reset zoom',
        hint: 'Ctrl+0',
        action: function () { sendZoom('reset'); }
      }
    ], { returnFocus: $('address') });
  }

  function openMainMenu() {
    if (Y.ui.contextMenuKey() !== 'main') hideSitePanel();
    var tab = activeTab();
    var web = !!sitePanelDataFor(tab);
    var items = [
      { label: 'Home', hint: 'Alt+Home', icon: 'home', action: shortcutActions.home },
      { label: 'New tab', hint: 'Alt+T', icon: 'plus', action: shortcutActions.newTab },
      reopenItem(),
      { separator: true },
      {
        label: 'Duplicate tab',
        icon: 'duplicate',
        disabled: !tab,
        action: function () {
          if (activeId) send('ui:context', { id: activeId, action: 'duplicate' });
        }
      },
      {
        label: 'Close tab',
        hint: tab && tab.pinned ? undefined : 'Alt+W',
        icon: 'close',
        disabled: !tab,
        /* The menu's Close tab is explicit and closes a pinned tab
         * too, unlike Alt+W. */
        action: function () {
          if (activeId) send('ui:context', { id: activeId, action: 'close' });
        }
      },
      { separator: true },
      ...(web ? [
        bookmarkItem(tab, 'Alt+Shift+B'),
        {
          label: 'Copy address',
          icon: 'copy',
          action: function () {
            if (activeId) {
              send('ui:action', { id: activeId, action: 'copy' });
            }
          }
        },
        {
          label: 'Share link',
          icon: 'share',
          action: function () {
            if (activeId) {
              send('ui:action', { id: activeId, action: 'share' });
            }
          }
        },
        {
          label: 'Site settings and data',
          icon: 'globe',
          action: function () {
            if (activeId) {
              send('ui:action', { id: activeId, action: 'site' });
            }
          }
        },
        { separator: true }
      ] : []),
      { label: 'History', hint: 'Alt+H', icon: 'clock', action: shortcutActions.openHistory },
      {
        label: 'Bookmarks', hint: 'Alt+B', icon: 'star',
        action: shortcutActions.openBookmarks
      },
      {
        label: 'Downloads', hint: 'Alt+J', icon: 'download',
        action: shortcutActions.openDownloads
      },
      { separator: true },
      {
        label: 'Find…', hint: 'Ctrl+F', icon: 'find',
        action: shortcutActions.find
      },
      zoomItem(),
      {
        label: 'Print…', hint: 'Ctrl+P',
        action: shortcutActions.print
      },
      { separator: true },
      {
        label: 'Keyboard shortcuts',
        icon: 'keyboard',
        action: function () {
          closeDrawer();
          send('ui:internal', { page: 'settings', section: 'shortcuts' });
        }
      },
      {
        label: 'Settings',
        icon: 'settings',
        action: function () {
          closeDrawer();
          send('ui:internal', { page: 'settings', section: null });
        }
      }
    ];
    /* What the items name: the active tab (its bookmark state,
     * pin and web-ness decide the bookmark row, the Close hint
     * and the web section) and the reopen count. The zoom row
     * follows the level live, so it is not named here. */
    anchoredMenu($('menu-btn'), 'main', items, {
      signature: function () {
        var current = activeTab();
        return JSON.stringify([
          activeId, !!current, !!(current && current.pinned),
          !!(current && current.bookmarked),
          !!sitePanelDataFor(current), reopenCount
        ]);
      }
    });
  }

  /* Every open tab by name, the current one checked, for reaching a
   * tab the strip has scrolled away. Typing a name jumps to it (the
   * menu's type-ahead); same-named tabs are told apart by the host
   * and address under the name. */
  /* One menu, not a tab list with actions bolted on: the tabs
   * are its radio items and New tab / Reopen are items of the
   * same menu, so the arrow keys walk the tabs and then the
   * actions in one order, as they walk every menu
   * (ui/context-menu.js). */
  function openTabList() {
    var items = tabsView.map(function (tab) {
      var title = tab.title && tab.title.trim() ? tab.title : 'Untitled';
      var detail = tab.address
        ? (hostWithPort(tab.address) || tab.address) +
          (tab.address.length > 60 ? ' - ' + tab.address : '')
        : 'New Tab page';
      if (tab.pinned) detail += ' (pinned)';
      if (tab.muted) detail += ' (muted)';
      else if (tab.audible) detail += ' (playing audio)';
      else if (tab.audibleUnknown) detail += ' (audio state unknown)';
      if (tab.loadState === 'loading') detail += ' (loading)';
      return {
        label: title,
        detail: detail,
        icon: tab.favicon || 'globe',
        checked: tab.id === activeId,
        radio: true,
        ariaLabel: title + ', ' + detail +
          (tab.id === activeId ? ', current tab' : ''),
        action: function () { send('ui:activate', { id: tab.id }); }
      };
    });
    items.push({ separator: true });
    items.push({
      label: 'New tab', hint: 'Alt+T', icon: 'plus',
      action: shortcutActions.newTab
    });
    items.push(reopenItem());
    /* What the items name: each tab in order (checked, title,
     * address, pin, mute, loading, icon) and the reopen count.
     * Audible / audio-unknown are left out: they flip on their
     * own while a page plays, name nothing an item does, and
     * closing the list under the user for a detail word would
     * cost more than the stale word. */
    anchoredMenu($('tabs-btn'), 'tabs', items, {
      focusChecked: true,
      signature: function () {
        return JSON.stringify([activeId, reopenCount,
          tabsView.map(function (tab) {
            return [tab.id, tab.title || '', tab.address || '',
              !!tab.pinned, !!tab.muted, tab.loadState === 'loading',
              tab.faviconId || ''];
          })]);
      }
    });
  }

  /* The empty tab strip's menu. The tab bar stays usable under
   * a permission prompt, but this menu does not open there: it
   * would be inert under the prompt (permissionPromptOpen). */
  function openStripMenu(x, y, returnFocus) {
    if (Y.ui.permissionPromptOpen()) return;
    /* The only state its items name is the reopen count. */
    var signature = function () { return String(reopenCount); };
    Y.ui.showContextMenu(x, y, [
      { label: 'New tab', hint: 'Alt+T', icon: 'plus', action: shortcutActions.newTab },
      reopenItem(),
      { separator: true },
      { label: 'History', hint: 'Alt+H', icon: 'clock', action: shortcutActions.openHistory },
      {
        label: 'Bookmarks', hint: 'Alt+B', icon: 'star',
        action: shortcutActions.openBookmarks
      },
      {
        label: 'Downloads', hint: 'Alt+J', icon: 'download',
        action: shortcutActions.openDownloads
      },
      { separator: true },
      {
        label: 'Settings',
        icon: 'settings',
        action: function () {
          closeDrawer();
          send('ui:internal', { page: 'settings', section: null });
        }
      }
    ], {
      returnFocus: returnFocus || undefined,
      onClose: function () { clearMenuSignature(signature); }
    });
    trackMenuSignature(signature);
  }

  /* The Back / Forward list the container answered with: entries
   * nearest first, the current one checked, and the full history
   * below them. */
  function showHistoryEntries(m) {
    /* Only the answer to the ask still standing opens: the
     * direction and the tab must match pendingHistory, and
     * matching consumes it, so a second answer to the same
     * press - or one to a press cancelled by pressing again,
     * or superseded by asking the other direction - opens
     * nothing. An answer that does not match leaves the
     * standing ask alone: a stale Back answer must not spend
     * a Forward ask still waiting for its own. A matching
     * answer is consumed even when a guard below drops it,
     * so it cannot open later for a press whose moment has
     * passed.
     * The entries belong to the tab named in the answer; if the
     * active tab moved on while it was in flight, showing them
     * would name another tab's history (and a choice would step
     * the wrong tab). An answer arriving while a permission
     * prompt is shown is dropped for the same reason the strip
     * menu does not open then: the list would be inert. One
     * arriving while another context menu or the drawer is open
     * is dropped too: it must not replace the menu the user is
     * in, or open over the modal drawer, for a press whose
     * moment has passed. */
    if (!pendingHistory || pendingHistory.direction !== m.direction ||
        pendingHistory.id !== m.id) return;
    pendingHistory = null;
    if (m.id !== activeId || Y.ui.permissionPromptOpen() ||
        Y.ui.contextMenuOpen() || drawerOpen()) return;
    var button = $(m.direction === 'back' ? 'back-btn' : 'forward-btn');
    var items = (m.entries || []).map(function (entry) {
      var host = hostWithPort(entry.label);
      var title = entry.title && entry.title.trim()
        ? entry.title : (host || entry.label);
      return {
        label: title,
        detail: entry.label,
        icon: 'globe',
        checked: !!entry.current,
        radio: true,
        disabled: !!entry.current,
        ariaLabel: title + ', ' + entry.label +
          (entry.current ? ', current page' : ''),
        action: function () {
          send('ui:historyGo', {
            index: entry.index, label: entry.label
          });
        }
      };
    });
    if (!items.length) {
      items.push({ label: 'No history in this direction', disabled: true, action: function () {} });
    }
    items.push({ separator: true });
    items.push({
      label: 'Show full history', hint: 'Alt+H', icon: 'clock',
      action: shortcutActions.openHistory
    });
    /* The toggle is decided when the button is pressed, not when
     * this answer arrives. The list names the tab's position as
     * it stands: a step or a pushState while it is open closes
     * it instead of leaving a stale current mark. */
    var signature = function () {
      var tab = activeTab();
      return tab ? JSON.stringify([tab.id, tab.url, tab.title,
        tab.canGoBack, tab.canGoForward]) : null;
    };
    anchoredMenu(button, 'history-' + m.direction, items,
      { force: true, signature: signature });
  }

  /* --------------------------------------------- where we are on screen */

  var lastReport = '';
  var frameRequested = false;

  function rectOf(el) {
    var r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left * 100) / 100,
      y: Math.round(r.top * 100) / 100,
      w: Math.round(r.width * 100) / 100,
      h: Math.round(r.height * 100) / 100
    };
  }

  function visible(el) {
    return !!el && !el.hidden && global.getComputedStyle(el).display !== 'none';
  }

  function report() {
    frameRequested = false;
    if (!layoutKnown) return;
    var modal = visible($('ctxmenu')) || visible($('drawer-backdrop')) ||
      visible($('permission-backdrop')) ||
      visible($('bookmark-popup')) ||
      !!($('bookmark-panels') && $('bookmark-panels').children.length);
    var content = rectOf($('content'));
    var key = JSON.stringify([content, modal]);
    if (key === lastReport) return;
    lastReport = key;
    send('ui:geometry', { content: content, modal: modal });
  }

  function scheduleReport() {
    if (frameRequested) return;
    frameRequested = true;
    global.requestAnimationFrame(report);
  }

  /* Geometry can only change with the slot's size, the layout / drawer state
   * on the root, or the menu / a backdrop showing. Observe exactly those;
   * toasts resize the slot, which the ResizeObserver already covers.
   * A modal change - the menu, a backdrop or the drawer showing or
   * hiding - is reported synchronously, not on the next frame: the
   * container stacks this document over the pages on that report, and
   * a frame's delay leaves the pages reachable over a prompt that is
   * already on screen (or a hidden prompt still covering them). */
  function onGeometryMutation(mutations) {
    var modalChange = mutations.some(function (mutation) {
      return mutation.attributeName === 'data-drawer-open' ||
        mutation.target === $('ctxmenu') ||
        mutation.target === $('drawer-backdrop') ||
        mutation.target === $('permission-backdrop') ||
        mutation.target === $('bookmark-popup') ||
        mutation.target === $('bookmark-panels');
    });
    if (modalChange) report();
    else scheduleReport();
  }
  if (global.ResizeObserver) {
    var resizeObserver = new global.ResizeObserver(scheduleReport);
    resizeObserver.observe($('content'));
    resizeObserver.observe(root);
  }
  var geometryObserver = new global.MutationObserver(onGeometryMutation);
  geometryObserver.observe(root, {
    attributes: true,
    attributeFilter: ['data-drawer-open', 'data-tab-layout', 'style']
  });
  geometryObserver.observe($('ctxmenu'), { attributes: true, attributeFilter: ['hidden'] });
  geometryObserver.observe($('bookmark-popup'), { attributes: true, attributeFilter: ['hidden'] });
  geometryObserver.observe($('bookmark-panels'), { childList: true });
  if ($('permission-backdrop')) {
    geometryObserver.observe($('permission-backdrop'), { attributes: true, attributeFilter: ['hidden'] });
  }
  geometryObserver.observe($('drawer-backdrop'), { attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
  global.addEventListener('resize', scheduleReport);
  if (global.visualViewport && global.visualViewport.addEventListener) {
    global.visualViewport.addEventListener('resize', scheduleReport);
    global.visualViewport.addEventListener('scroll', scheduleReport);
  }

  /* ---------------------------------------------------------------- boot */

  Y.icons.hydrate(document);
  /* Announce this document with the token the container put in its
   * URL query when it loaded the interface (container.js). */
  var readyToken = '';
  try {
    var query = global.location.search.replace(/^\?/, '');
    if (/^[0-9a-f]{32}$/.test(query)) readyToken = query;
  } catch (err) { /* no token: the container will not accept this */ }
  send('ui:ready', { token: readyToken });
  /* The interface is up: the boot fallback (shown by CSS alone when this
   * bundle never runs) is not needed. */
  var bootFallback = $('boot-fallback');
  if (bootFallback) bootFallback.hidden = true;
  var bootSpinner = $('boot-spinner');
  if (bootSpinner) bootSpinner.hidden = true;
  syncTabsButton();
})(window);
