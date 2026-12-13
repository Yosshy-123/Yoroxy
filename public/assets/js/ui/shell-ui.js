/*
 * The browser interface (shell-ui.html): tab bar, toolbar, context menu,
 * toasts, keyboard shortcuts. It runs in a sandboxed iframe with an opaque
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
        toolbar.renderSuggestions(m.items || []);
      },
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
   * site-data deletion live in Settings (yoroxy://site), which can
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

  function hideSitePanel() {
    var panel = $('site-panel');
    if (panel) {
      panel.hidden = true;
      panel.textContent = '';
    }
    var btn = $('site-btn');
    if (btn) btn.setAttribute('aria-expanded', 'false');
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
    panel.textContent = '';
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
        send('ui:submit', { text: 'yoroxy://copy?tab=' + data.tab.id, newTab: false });
        hideSitePanel();
      }));
      actions.appendChild(panelButton('Bookmark', function () {
        send('ui:submit', { text: 'yoroxy://bookmark?tab=' + data.tab.id, newTab: false });
        hideSitePanel();
      }));
      actions.appendChild(panelButton('Share link', function () {
        send('ui:submit', { text: 'yoroxy://share?tab=' + data.tab.id, newTab: false });
        hideSitePanel();
      }));
      actions.appendChild(panelButton('Site settings and data', function () {
        send('ui:submit', { text: 'yoroxy://site?tab=' + data.tab.id, newTab: false });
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
    onMove: function (id, index) { send('ui:move', { id: id, index: index }); },
    onContext: function (id, x, y) { openContextMenu(id, x, y); }
  });

  var toolbar = Y.createToolbar({
    back: $('back-btn'),
    forward: $('forward-btn'),
    reload: $('reload-btn'),
    home: $('home-btn'),
    settings: $('settings-btn'),
    tabs: $('tabs-btn'),
    tabCount: $('tab-count'),
    form: $('address-form'),
    input: $('address'),
    main: $('main'),
    site: $('site-btn'),
    bookmark: $('bookmark-btn'),
    suggestions: $('suggestions')
  }, {
    onBack: function () { send('ui:back'); },
    onForward: function () { send('ui:forward'); },
    onReload: function () { send('ui:reload'); },
    onStop: function () { send('ui:stop'); },
    onHome: function () { send('ui:home'); },
    onSettings: function () { closeDrawer(); send('ui:settings'); },
    onTabsToggle: function () { toggleDrawer(); },
    onSite: function () { toggleSitePanel(); },
    onBookmark: function () {
      if (activeId) send('ui:submit', { text: 'yoroxy://bookmark?tab=' + activeId, newTab: false });
    },
    onHistory: function () {
      send('ui:submit', { text: 'yoroxy://settings#history', newTab: true });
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
        Y.ui.toast({ message: 'That address is too long to open.' });
        return false; // keep the typed text so it can be shortened
      }
      send('ui:submit', { text: trimmed, newTab: !!(opts && opts.newTab) });
    }
  });

  $('new-tab-btn').addEventListener('click', function () { closeDrawer(); send('ui:new'); });
  $('drawer-backdrop').addEventListener('click', closeDrawer);

  /*
   * One set of shortcut actions for both entrances: keys pressed with
   * focus in this document (ui/shortcuts.js) and 'ui:shortcut' messages
   * for keys pressed inside a tab's page. A permission prompt or the
   * context menu owns the interface while it is open, so a forwarded
   * shortcut does not run then either.
   */
  var shortcutActions = {
    newTab: function () { closeDrawer(); send('ui:new'); },
    closeActive: function () { if (activeId) send('ui:close', { id: activeId }); },
    focusAddress: function () { closeDrawer(); toolbar.focusAddress(); },
    closeDrawer: closeDrawer,
    activateAt: function (n) {
      var target = n === 9 ? tabsView[tabsView.length - 1] : tabsView[n - 1];
      if (target) {
        send('ui:activate', { id: target.id });
        closeDrawer();
      }
    },
    back: function () { closeDrawer(); send('ui:back'); },
    forward: function () { closeDrawer(); send('ui:forward'); }
  };

  Y.installShortcuts(shortcutActions);

  function runShortcut(m) {
    var menu = $('ctxmenu');
    var prompt = $('permission-backdrop');
    if (menu && !menu.hidden) return;
    /* A permission prompt does not lock the tab bar: switching or
     * opening tabs while it is shown is allowed, and the prompt
     * stays attributed to the tab that asked. */
    if (prompt && !prompt.hidden &&
        m.action !== 'activateAt' && m.action !== 'newTab' &&
        m.action !== 'closeActive') return;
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
    var active = bar.querySelector('.tab.is-active .tab-hit');
    var first = bar.querySelector('.tab .tab-hit');
    if (active || first) items.push(active || first);
    items.push($('new-tab-btn'));
    return items;
  }

  function onDrawerKey(ev) {
    if (ev.key !== 'Tab') return;
    var items = drawerFocusables();
    if (!items.length) return;
    ev.preventDefault();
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
  }

  function toggleDrawer() {
    setDrawer(!root.hasAttribute('data-drawer-open'));
  }

  function closeDrawer() {
    if (root.hasAttribute('data-drawer-open')) setDrawer(false);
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
    $('tablist').setAttribute('aria-orientation', m.layout === 'vertical' ? 'vertical' : 'horizontal');
    tabBar.setLayout(m.layout);
    if (!drawerAvailable()) closeDrawer();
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
    toolbar.setLoading(tab.loading);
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

  function setTabs(m, activated) {
    if (activated) {
      swapDraft(m.activeId);
      hideSitePanel();
    }
    tabsView = m.tabs.map(resolveFavicon);
    pruneFaviconCache();
    pruneDrafts();
    activeId = m.activeId;
    syncPanelLabel();
    if (contextId && !tabsView.some(function (tab) { return tab.id === contextId; })) {
      Y.ui.hideContextMenu();
    }
    tabBar.render(tabsView, activeId);
    toolbar.setTabCount(tabsView.length);
    var active = activeTab();
    if (activated && active) {
      syncToolbar(active, true);
      toolbar.restoreDraft(addressDrafts[activeId] || null);
    }
  }

  function sameTab(a, b) {
    return a && b && a.url === b.url && a.title === b.title &&
      a.faviconId === b.faviconId && a.favicon === b.favicon &&
      a.loading === b.loading &&
      a.canGoBack === b.canGoBack && a.canGoForward === b.canGoForward &&
      a.address === b.address;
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
  }

  function showToast(m) {
    Y.ui.toast({
      message: m.message,
      actionLabel: m.actionLabel || undefined,
      timeout: m.timeout || undefined,
      onAction: m.actionLabel ? function () { send('ui:toastAction', { id: m.id }); } : undefined,
      /* however it went (closed, expired, acted on, pushed out): let the container forget it */
      onClose: function () { send('ui:toastDismiss', { id: m.id }); }
    });
  }

  /* ------------------------------------------------------ context menu */

  var contextId = null;

  function openContextMenu(id, x, y) {
    var index = -1;
    for (var i = 0; i < tabsView.length; i++) if (tabsView[i].id === id) index = i;
    if (index === -1) return;
    var vertical = root.getAttribute('data-tab-layout') === 'vertical';
    function act(action) { return function () { send('ui:context', { id: id, action: action }); }; }
    function move(delta) {
      return function () { send('ui:move', { id: id, index: index + delta }); };
    }
    contextId = id;
    Y.ui.showContextMenu(x, y, [
      { label: 'Reload', action: act('reload') },
      { label: 'Duplicate', action: act('duplicate') },
      {
        label: 'Bookmark tab',
        action: function () {
          send('ui:submit', { text: 'yoroxy://bookmark?tab=' + id, newTab: false });
        }
      },
      {
        label: 'Copy share link',
        action: function () {
          send('ui:submit', { text: 'yoroxy://share?tab=' + id, newTab: false });
        }
      },
      {
        label: 'History',
        action: function () {
          send('ui:submit', { text: 'yoroxy://settings#history', newTab: true });
        }
      },
      {
        label: vertical ? 'Move tab up' : 'Move tab left',
        disabled: index === 0,
        action: move(-1)
      },
      {
        label: vertical ? 'Move tab down' : 'Move tab right',
        disabled: index === tabsView.length - 1,
        action: move(1)
      },
      { label: 'Close tab', action: act('close') },
      { label: 'Close other tabs', disabled: tabsView.length < 2, action: act('closeOthers') },
      {
        label: vertical ? 'Close tabs below' : 'Close tabs to the right',
        disabled: index === tabsView.length - 1,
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
})(window);
