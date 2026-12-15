/*
 * The browser interface (shell-ui.html): tab bar, toolbar, find bar,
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

  var tabsView = []; // last list of tab views from the container
  var findBar = null; // created with the toolbar, below
  var activeId = null;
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
    /* At most one referenced icon per open tab, so this cap only bites if
     * the view list itself ever exceeds MAX_TABS: evict oldest first. */
    var ids = Object.keys(faviconCache);
    for (var i = 0; ids.length - i > C.MAX_TABS; i++) delete faviconCache[ids[i]];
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
      'ui:focusAddress': function () { closeDrawer(); toolbar.focusAddress(); },
      'ui:suggestions': function (m) {
        toolbar.renderSuggestions(m.items || [], m.text);
      },
      'ui:historyEntries': showHistoryEntries,
      'ui:findResult': function (m) { if (findBar) findBar.result(m); },
      'ui:shortcut': runShortcut,
      'ui:permissionRequest': requestPermission,
      'ui:permissionCancel': function (m) { if (permissionPrompt) permissionPrompt.cancel(m.id); }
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
      /* A partial answer names the allowed features, and a
       * dismissed prompt answers 'dismiss' (no block cooldown). */
      var msg = { id: id, decision: decision };
      if (features) msg.features = features;
      send('ui:permissionDecision', msg);
    }
  }) : null;

  function requestPermission(m) {
    /* Without the prompt there is nobody to ask: block rather than leave
     * the request hanging. */
    if (!permissionPrompt) {
      send('ui:permissionDecision', { id: m.id, decision: 'block' });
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
      var truncated = data.tab.address.charAt(data.tab.address.length - 1) === '\u2026';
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
        data.tab.bookmarked ? 'Remove bookmark' : 'Bookmark',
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
    isDrawerOpen: function () {
      return root.hasAttribute('data-drawer-open');
    }
  });

  /* Text or a link dropped on the tab strip or the New Tab button:
   * on a tab it opens in that tab, elsewhere in a new one. The text
   * goes through the same submission rules as typed text. */
  function dropText(text, tabId) {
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
    draft: $('address-draft'),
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
      /* A second press on the same button closes its list. */
      if (Y.ui.contextMenuKey() === 'history-' + direction) {
        Y.ui.hideContextMenu();
        return;
      }
      send('ui:historyMenu', { direction: direction });
    },
    onAddressInput: function (text) {
      /* Suggestions come from the container (bookmarks, closed
       * tabs, open tabs' history). */
      if (!text.trim()) {
        toolbar.hideSuggestions();
        return;
      }
      send('ui:addressInput', { text: text.slice(0, 512) });
    },
    onSuggestion: function (item) {
      if (item && item.url) send('ui:submit', { text: item.url, newTab: false });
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

  $('new-tab-btn').addEventListener('click', function () { closeDrawer(); send('ui:new'); });
  $('new-tab-btn').addEventListener('contextmenu', function (ev) {
    ev.preventDefault();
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
    var types = ev.dataTransfer ? ev.dataTransfer.types : null;
    if (types && (types.indexOf('text/uri-list') !== -1 ||
        types.indexOf('text/plain') !== -1)) {
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'copy';
    }
  });
  $('new-tab-btn').addEventListener('drop', function (ev) {
    if (!ev.dataTransfer) return;
    var text = ev.dataTransfer.getData('text/uri-list') ||
      ev.dataTransfer.getData('text/plain');
    text = String(text || '').split(/\r?\n/).filter(function (line) {
      return line && line.charAt(0) !== '#';
    })[0] || '';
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
    bar.addEventListener('contextmenu', function (ev) {
      if (onEmpty(ev)) {
        ev.preventDefault();
        openStripMenu(ev.clientX, ev.clientY);
      }
    });
    bar.addEventListener('dragover', function (ev) {
      var types = ev.dataTransfer ? ev.dataTransfer.types : null;
      if (onEmpty(ev) && types &&
          (types.indexOf('text/uri-list') !== -1 ||
           types.indexOf('text/plain') !== -1)) {
        ev.preventDefault();
        ev.dataTransfer.dropEffect = 'copy';
      }
    });
    bar.addEventListener('drop', function (ev) {
      if (!onEmpty(ev) || !ev.dataTransfer) return;
      var text = ev.dataTransfer.getData('text/uri-list') ||
        ev.dataTransfer.getData('text/plain');
      text = String(text || '').split(/\r?\n/).filter(function (line) {
        return line && line.charAt(0) !== '#';
      })[0] || '';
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

  var shortcutActions = {
    newTab: function () { closeDrawer(); send('ui:new'); },
    /* Alt+W does not close a pinned tab; the tab menu's Close tab
     * is the explicit close that does. */
    closeActive: function () {
      var tab = activeTab();
      if (tab && !tab.pinned) send('ui:close', { id: tab.id });
    },
    focusAddress: function () { closeDrawer(); toolbar.focusAddress(); },
    closeDrawer: closeDrawer,
    stopLoading: function () {
      /* Escape dismisses the site panel before it stops the page,
       * as it dismisses a browser's site-information popup. */
      var panel = $('site-panel');
      if (panel && !panel.hidden) { hideSitePanel(); return; }
      var tab = activeTab();
      if (tab && tab.loading) send('ui:stop');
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
    zoomIn: function () { send('ui:zoom', { action: 'in' }); },
    zoomOut: function () { send('ui:zoom', { action: 'out' }); },
    zoomReset: function () { send('ui:zoom', { action: 'reset' }); },
    /* Find does not close the drawer by itself: the chords do
     * not run while a menu or the drawer owns the keyboard
     * (ui/shortcuts.js), and the menu's Find item closes the
     * menu as every menu item does. */
    find: function () { if (findBar) findBar.open(); },
    findNext: function () { if (findBar) findBar.step(1); },
    findPrev: function () { if (findBar) findBar.step(-1); },
    closeFind: function () { return !!(findBar && findBar.close()); }
  };

  Y.installShortcuts(shortcutActions);

  function runShortcut(m) {
    var menu = $('ctxmenu');
    var prompt = $('permission-backdrop');
    var zoom = m.action === 'zoomIn' || m.action === 'zoomOut' ||
      m.action === 'zoomReset';
    if (menu && !menu.hidden && !zoom) return;
    /* A permission prompt does not lock the tab bar: switching or
     * opening tabs while it is shown is allowed, and the prompt
     * stays attributed to the tab that asked. */
    if (prompt && !prompt.hidden && !zoom &&
        m.action !== 'activateAt' && m.action !== 'newTab' &&
        m.action !== 'closeActive' && m.action !== 'nextTab' &&
        m.action !== 'prevTab') return;
    if (m.action === 'activateAt') shortcutActions.activateAt(m.index);
    else if (shortcutActions[m.action]) shortcutActions[m.action]();
  }

  /* ------------------------------------------------------------ drawer */

  /* The drawer exists only in the narrow vertical layout, where the tab
   * bar overlays the page. While it is open it is modal: focus moves into
   * it, the rest of the interface is inert, Tab cycles inside it, and
   * closing returns focus to the control that opened it. */
  /* The narrow breakpoint; shell.css uses the same 639px in its media query. */
  var narrowQuery = global.matchMedia ? global.matchMedia('(max-width: 639px)') : null;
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
    var menu = $('ctxmenu');
    if (menu && !menu.hidden) return;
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
    var wasOpen = root.hasAttribute('data-drawer-open');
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
      bar.removeAttribute('role');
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
        var target = drawerReturnFocus && drawerReturnFocus !== document.body &&
          drawerReturnFocus.isConnected && !bar.contains(drawerReturnFocus)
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
   * layout and the tab list menu elsewhere; its controls target
   * and title say which. */
  function syncTabsButton() {
    var btn = $('tabs-btn');
    var drawer = drawerAvailable();
    btn.setAttribute('aria-controls', drawer ? 'tabbar' : 'ctxmenu');
    btn.title = drawer
      ? 'Show tabs (right-click a tab for its menu)'
      : 'List all tabs (right-click a tab for its menu)';
  }

  function toggleDrawer() {
    setDrawer(!root.hasAttribute('data-drawer-open'));
  }

  /* True when a drawer was open and is now closed, so Escape can
   * tell closing it apart from stopping the page. */
  function closeDrawer() {
    if (!root.hasAttribute('data-drawer-open')) return false;
    setDrawer(false);
    return true;
  }

  /* Leaving the narrow layout ends the drawer instead of leaving its
   * state behind for the next time the viewport narrows. */
  if (narrowQuery) {
    var onNarrowChange = function () { if (!drawerAvailable()) closeDrawer(); };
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
    root.setAttribute('data-theme', m.theme || 'system');
    $('tablist').setAttribute('aria-orientation', m.layout === 'vertical' ? 'vertical' : 'horizontal');
    tabBar.setLayout(m.layout);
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
    toolbar.setUrl(tab.address, force);
    toolbar.setNav(tab);
    /* A forced sync is a tab switch: re-label without announcing
     * the incoming tab's earlier load outcome. */
    toolbar.setLoading(tab.loading, tab.loadState, !!force);
    toolbar.setBookmarked(tab.bookmarked);
    toolbar.setZoom(tab.zoom);
    /* An open menu's zoom row shows the active tab's level, even
     * when the level moved by a chord or a tab switch. */
    var levels = C.ZOOM_LEVELS;
    Y.ui.updateContextZoom(tab.zoom, tab.zoom > levels[0],
      tab.zoom < levels[levels.length - 1]);
  }

  function activeTab() {
    for (var i = 0; i < tabsView.length; i++) if (tabsView[i].id === activeId) return tabsView[i];
    return null;
  }

  /* Keep the outgoing tab's address draft and show the incoming tab's:
   * typed text belongs to the tab it was typed on. Drafts of closed
   * tabs are dropped with the tab list that no longer holds them. */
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
    activeId = m.activeId;
    syncPanelLabel();
    if (findBar) {
      findBar.setActiveTab(activeId, tabsView.map(function (tab) { return tab.id; }));
    }
    if (contextId && !tabsView.some(function (tab) { return tab.id === contextId; })) {
      Y.ui.hideContextMenu();
    }
    tabBar.render(tabsView, activeId);
    toolbar.setTabCount(tabsView.length);
    syncSitePanel();
    var active = activeTab();
    if (active) {
      /* Also on a plain list update: the bookmark star and the
       * navigation state follow the active tab even when it did not
       * change. The address draft is only swapped on activation. */
      syncToolbar(active, activated);
      if (activated) toolbar.restoreDraft(addressDrafts[activeId] || null);
    }
  }

  function sameTab(a, b) {
    return a && b && a.url === b.url && a.title === b.title &&
      a.faviconId === b.faviconId && a.favicon === b.favicon &&
      a.loading === b.loading && a.loadState === b.loadState &&
      a.canGoBack === b.canGoBack && a.canGoForward === b.canGoForward &&
      a.address === b.address && a.bookmarked === b.bookmarked &&
      a.pinned === b.pinned && a.muted === b.muted &&
      a.audible === b.audible && a.zoom === b.zoom &&
      a.permissionWaiting === b.permissionWaiting;
  }

  function updateTab(m) {
    var tab = resolveFavicon(m.tab);
    var previous = null;
    for (var i = 0; i < tabsView.length; i++) {
      if (tabsView[i].id === tab.id) {
        previous = tabsView[i];
        tabsView[i] = tab;
      }
    }
    /* Also covers an update for a tab not in the list: its icon was just
     * cached by resolveFavicon and nothing references it. */
    pruneFaviconCache();
    var activeChanged = activeId !== m.activeId;
    if (activeChanged) swapDraft(m.activeId);
    activeId = m.activeId;
    if (activeChanged) syncPanelLabel();
    if (findBar) {
      findBar.setActiveTab(activeId, tabsView.map(function (tab) { return tab.id; }));
    }
    if (sameTab(previous, tab) && tab.id !== activeId && !activeChanged) return;
    /* An active-tab change touches two tabs' selected state (and the
     * tablist entry point when there is no active tab), so redraw the
     * list; a plain update touches only its own tab. */
    if (activeChanged) tabBar.render(tabsView, activeId);
    else tabBar.updateTab(tab, activeId);
    if (tab.id === activeId) {
      syncToolbar(tab, activeChanged);
      if (activeChanged) toolbar.restoreDraft(addressDrafts[activeId] || null);
    } else if (activeChanged) {
      var active = activeTab();
      if (active) {
        syncToolbar(active, true);
        toolbar.restoreDraft(addressDrafts[activeId] || null);
      }
    }
    syncSitePanel();
  }

  function showToast(m) {
    Y.ui.toast({
      message: m.message,
      kind: m.kind || 'info',
      actionLabel: m.actionLabel || undefined,
      timeout: m.timeout || undefined,
      onAction: m.actionLabel ? function () { send('ui:toastAction', { id: m.id }); } : undefined,
      /* however it went (closed, expired, acted on, pushed out): let the container forget it */
      onClose: function () { send('ui:toastDismiss', { id: m.id }); }
    });
  }

  /* ------------------------------------------------------ context menu */

  var contextId = null;

  function hostOf(address) {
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
      label: tab && tab.bookmarked ? 'Remove bookmark'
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
    var index = -1;
    for (var i = 0; i < tabsView.length; i++) if (tabsView[i].id === id) index = i;
    if (index === -1) return;
    var tab = tabsView[index];
    var isActive = id === activeId;
    var vertical = root.getAttribute('data-tab-layout') === 'vertical';
    function act(action) { return function () { send('ui:context', { id: id, action: action }); }; }
    function move(delta) {
      return function () { send('ui:move', { id: id, index: index + delta }); };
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
    contextId = id;
    Y.ui.showContextMenu(x, y, [
      tab.loading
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
        contextId = null;
        tabBar.setMenuOpen(null);
      }
    });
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
    button.setAttribute('aria-expanded', 'true');
    var showOpts = {
      key: key,
      anchorEl: button,
      align: alignRight ? 'right' : 'left',
      returnFocus: (opts && opts.returnFocus) || button,
      onClose: function () { button.setAttribute('aria-expanded', 'false'); }
    };
    if (opts && opts.focusChecked) showOpts.focusChecked = true;
    Y.ui.showContextMenu(alignRight ? r.right : r.left, r.bottom + 4,
      items, showOpts);
  }

  /* The Zoom row of the main menu and the address-bar zoom
   * popup: the active tab's level with minus / plus buttons
   * that step it without closing the menu. */
  function zoomItem() {
    var tab = activeTab();
    var percent = tab ? tab.zoom : 100;
    var levels = C.ZOOM_LEVELS;
    return {
      zoom: {
        percent: percent,
        canOut: percent > levels[0],
        canIn: percent < levels[levels.length - 1],
        onStep: function (direction) {
          send('ui:zoom', { action: direction > 0 ? 'in' : 'out' });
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
      { separator: true },
      {
        label: 'Reset zoom',
        hint: 'Ctrl+0',
        action: function () { send('ui:zoom', { action: 'reset' }); }
      }
    ], { returnFocus: $('address') });
  }

  function openMainMenu() {
    if (Y.ui.contextMenuKey() !== 'main') hideSitePanel();
    var tab = activeTab();
    var web = !!sitePanelDataFor(tab);
    anchoredMenu($('menu-btn'), 'main', [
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
      bookmarkItem(tab, 'Alt+Shift+B'),
      {
        label: 'Copy address',
        icon: 'copy',
        disabled: !web,
        action: function () {
          if (activeId) {
            send('ui:action', { id: activeId, action: 'copy' });
          }
        }
      },
      {
        label: 'Share link',
        icon: 'share',
        disabled: !web,
        action: function () {
          if (activeId) {
            send('ui:action', { id: activeId, action: 'share' });
          }
        }
      },
      {
        label: 'Site settings and data',
        icon: 'globe',
        disabled: !web,
        action: function () {
          if (activeId) {
            send('ui:action', { id: activeId, action: 'site' });
          }
        }
      },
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
        label: 'Find…', hint: 'Ctrl+F', icon: 'find',
        action: shortcutActions.find
      },
      zoomItem(),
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
      },
      { separator: true },
      {
        label: 'Tip: right-click a tab, Back, or the empty strip for more',
        disabled: true,
        action: function () {}
      }
    ]);
  }

  /* Every open tab by name, the current one checked, for reaching a
   * tab the strip has scrolled away. Typing a name jumps to it (the
   * menu's type-ahead); same-named tabs are told apart by the host
   * and address under the name. */
  function openTabList() {
    var items = tabsView.map(function (tab) {
      var title = tab.title && tab.title.trim() ? tab.title : 'Untitled';
      var detail = tab.address
        ? (hostOf(tab.address) || tab.address) +
          (tab.address.length > 60 ? ' - ' + tab.address : '')
        : 'New Tab page';
      if (tab.pinned) detail += ' (pinned)';
      if (tab.muted) detail += ' (muted)';
      else if (tab.audible) detail += ' (playing audio)';
      if (tab.loading) detail += ' (loading)';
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
    anchoredMenu($('tabs-btn'), 'tabs', items, { focusChecked: true });
  }

  /* The empty tab strip's menu. */
  function openStripMenu(x, y, returnFocus) {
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
      },
      { separator: true },
      {
        label: 'Tip: double-click or middle-click the empty strip for a new tab',
        disabled: true,
        action: function () {}
      },
      {
        label: 'Tip: drop text or a link on the strip to open it',
        disabled: true,
        action: function () {}
      }
    ], returnFocus ? { returnFocus: returnFocus } : undefined);
  }

  /* The Back / Forward list the container answered with: entries
   * nearest first, the current one checked, and the full history
   * below them. */
  function showHistoryEntries(m) {
    var button = $(m.direction === 'back' ? 'back-btn' : 'forward-btn');
    var items = (m.entries || []).map(function (entry) {
      var host = hostOf(entry.label);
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
        action: function () { send('ui:historyGo', { delta: entry.delta }); }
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
     * this answer arrives. */
    anchoredMenu(button, 'history-' + m.direction, items, { force: true });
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
      visible($('permission-backdrop'));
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
        mutation.target === $('permission-backdrop');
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

  root.style.setProperty('--vtab-w', C.VERTICAL_TAB_WIDTH + 'px');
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
