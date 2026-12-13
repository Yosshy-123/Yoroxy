/*
 * Settings page (yoroxy://settings): wiring only - events, dialog, hash
 * scrolling. Engine rows are rendered by settings-engine-view.js.
 *
 * All changes are saved and applied immediately (through SettingsStore);
 * only adding / editing a custom search engine uses an explicit button.
 */
(function (global) {
  'use strict';

  var Y = global.Yoroxy;
  var C = Y.config;
  var S = Y.settings;
  var View = Y.settingsEngineView;
  var showError = View.showError;
  var setInvalid = View.setInvalid;

  function $(id) {
    return document.getElementById(id);
  }

  var listEl = $('engine-list');
  var noticeEl = $('engine-notice');

  /* ------------------------------------------------------------ utilities */

  function showNotice(message) {
    noticeEl.textContent = message || '';
    noticeEl.hidden = !message;
  }

  /* ------------------------------------------------------------ appearance */

  function renderLayout(settings) {
    var radios = document.querySelectorAll('input[name="tab-layout"]');
    for (var i = 0; i < radios.length; i++) radios[i].checked = radios[i].value === settings.tabLayout;
  }

  document.querySelectorAll('input[name="tab-layout"]').forEach(function (radio) {
    radio.addEventListener('change', function () {
      if (radio.checked) S.setTabLayout(radio.value);
    });
  });

  /* --------------------------------------------------------------- engines */

  var engineView = View.create({
    listEl: listEl,
    showNotice: showNotice,
    rerender: function () { render(); },
    onDeleted: function (engine, wasDefault) {
      showUndo('Search engine "' + engine.name + '" deleted.', function () {
        S.restoreEngine(engine, wasDefault);
      });
    }
  });

  /* ---------------------------------------------------------- add engine */

  var addForm = $('add-form');
  var addName = $('add-name');
  addName.maxLength = C.MAX_ENGINE_NAME; /* same limits the schema enforces */
  var addUrl = $('add-url');
  addUrl.maxLength = C.MAX_ENGINE_TEMPLATE;

  /* http / credential-bearing templates are allowed, but flagged as typed. */
  function refreshAddWarning() {
    var warning = S.templateWarning(addUrl.value);
    var node = $('add-url-warning');
    node.textContent = warning ? 'Warning: ' + warning : '';
    node.hidden = !warning;
  }
  addUrl.addEventListener('input', refreshAddWarning);

  addForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var res = S.addEngine({ name: addName.value, template: addUrl.value });
    showError($('add-name-error'), res.errors && res.errors.name);
    showError($('add-url-error'), res.errors && res.errors.template);
    showError($('add-general-error'), res.errors && res.errors.general);
    setInvalid(addName, !!(res.errors && res.errors.name));
    setInvalid(addUrl, !!(res.errors && res.errors.template));
    if (res.ok) {
      addForm.reset();
      refreshAddWarning();
      showNotice('');
      addName.focus();
    } else if (res.errors.name) {
      addName.focus();
    } else if (res.errors.template) {
      addUrl.focus();
    } else if (res.errors.general) {
      $('add-general-error').focus();
    }
  });

  /* -------------------------------------------------- site permissions */

  /*
   * The permanent grants ("Always allow") live in the settings, so they
   * are listed and removed here. The section is built by script: the
   * grants it shows come from the store, not the page markup.
   */
  /* Labels for the 30 permission features defined in common/config.js
   * (PERMISSION_FEATURES); ui/permission-dialog.js phrases the same
   * names for the prompt. */
  var FEATURE_LABELS = {
    'camera': 'Camera',
    'microphone': 'Microphone',
    'display-capture': 'Screen sharing',
    'geolocation': 'Location',
    'clipboard-read': 'Clipboard read',
    'payment': 'Payments',
    'notifications': 'Notifications',
    'publickey-credentials-get': 'Passkey sign-in',
    'publickey-credentials-create': 'Passkey creation',
    'credential-management': 'Saved credentials',
    'midi': 'MIDI devices',
    'usb': 'USB devices',
    'serial': 'Serial devices',
    'hid': 'HID devices',
    'bluetooth': 'Bluetooth devices',
    'idle-detection': 'Idle detection',
    'device-motion': 'Device motion',
    'device-orientation': 'Device orientation',
    'window-management': 'Window management',
    'local-fonts': 'Local fonts',
    'storage-access': 'Storage access',
    'screen-wake-lock': 'Screen wake lock',
    'xr-spatial-tracking': 'XR tracking',
    'encrypted-media': 'Protected media (DRM)',
    'speaker-selection': 'Speaker selection',
    'persistent-storage': 'Persistent storage',
    'gamepad': 'Gamepads',
    'otp-credentials': 'One-time codes',
    'identity-credentials-get': 'Federated sign-in',
    'device-enumeration': 'Media device list'
  };

  /* The form of the feature a grant covers, when it names one
   * (config.js Y.permissionDetail): two grants for one feature are
   * different grants, and the list says which is which. */
  function detailLabel(detail) {
    if (!detail) return '';
    var parts = [];
    if ('sysex' in detail) parts.push(detail.sysex ? 'with sysex' : 'without sysex');
    if ('xrMode' in detail) {
      var list = function (items) {
        return items && items.length ? items.join(', ') : 'none';
      };
      parts.push(detail.xrMode +
        ', required: ' + list(detail.xrRequiredFeatures) +
        ', optional: ' + list(detail.xrOptionalFeatures));
    }
    if ('storageAccessFor' in detail) {
      parts.push(detail.storageAccessFor
        ? 'for ' + S.displayOrigin(detail.storageAccessFor)
        : 'for an unnamed site');
    }
    if ('all' in detail) parts.push(detail.all ? 'all sites' : 'this site only');
    if ('keyboardLock' in detail) parts.push('keyboard lock');
    if ('fileSystemAccess' in detail) {
      parts.push(detail.fileSystemAccess === 'readwrite'
        ? 'file system read and write' : 'file system read only');
    }
    if ('applePay' in detail) parts.push('Apple Pay');
    return parts.length ? ' (' + parts.join('; ') + ')' : '';
  }

  function buildPermissionsSection() {
    var section = document.createElement('section');
    section.id = 'permissions';
    section.className = 'section';
    section.tabIndex = -1;
    section.setAttribute('aria-labelledby', 'permissions-title');
    var heading = document.createElement('h2');
    heading.id = 'permissions-title';
    heading.textContent = 'Site permissions';
    section.appendChild(heading);
    var desc = document.createElement('p');
    desc.className = 'row-desc permission-desc';
    desc.textContent = 'Sites you chose "Always allow" for. They can use the ' +
      'listed feature without asking again, for 90 days from when the grant ' +
      'was saved. Removing a grant makes the site ask next time; it does not ' +
      'stop a camera, microphone or screen-share stream that is already ' +
      'running. Resetting to defaults removes them all. "Always allow" is ' +
      'not saved for http sites. A screen wake lock, speaker selection, ' +
      'persistent storage itself, and protected media that needs no ' +
      'persistent identifier are allowed without asking, so they are never ' +
      'listed here.';
    section.appendChild(desc);
    var cap = document.createElement('p');
    cap.id = 'permission-cap';
    cap.className = 'row-desc permission-cap';
    cap.setAttribute('role', 'status');
    section.appendChild(cap);
    var empty = document.createElement('p');
    empty.id = 'permission-empty';
    empty.className = 'row-desc';
    empty.textContent = 'No site has permanent permission.';
    section.appendChild(empty);
    var filterRow = document.createElement('div');
    filterRow.className = 'permission-tools';
    var filter = document.createElement('input');
    filter.type = 'search';
    filter.id = 'permission-filter';
    filter.placeholder = 'Filter by site or feature';
    filter.setAttribute('aria-label', 'Filter saved permissions');
    filter.addEventListener('input', function () {
      permissionFilter = filter.value.trim().toLowerCase();
      permissionsSignature = null;
      renderPermissions(S.load());
    });
    filterRow.appendChild(filter);
    var prune = document.createElement('button');
    prune.type = 'button';
    prune.className = 'btn btn-small';
    prune.textContent = 'Remove expired';
    prune.addEventListener('click', function () {
      var removedCount = S.pruneExpiredPermissions();
      showNotice(removedCount
        ? removedCount + ' expired permission(s) removed.'
        : 'No expired permissions.');
      permissionsSignature = null;
      render();
    });
    filterRow.appendChild(prune);
    section.appendChild(filterRow);
    var list = document.createElement('div');
    list.id = 'permission-list';
    list.className = 'permission-list';
    section.appendChild(list);
    var actions = document.createElement('div');
    actions.className = 'actions actions-end permission-actions';
    var clear = document.createElement('button');
    clear.type = 'button';
    clear.id = 'permission-clear-all';
    clear.className = 'btn btn-danger';
    clear.textContent = 'Remove all';
    clear.addEventListener('click', function () {
      requestClearPermissions();
    });
    actions.appendChild(clear);
    section.appendChild(actions);
    var about = $('about');
    about.parentNode.insertBefore(section, about);
    return { section: section, list: list, empty: empty, clear: clear, cap: cap };
  }

  var permissionsView = buildPermissionsSection();
  var permissionsSignature = null;
  var permissionFilter = '';

  function renderPermissions(settings) {
    var grants = (settings.permissions || []).filter(function (grant) {
      if (!permissionFilter) return true;
      return (grant.origin + ' ' + grant.feature).toLowerCase()
        .indexOf(permissionFilter) !== -1;
    });
    var signature = JSON.stringify(grants);
    if (signature === permissionsSignature) return;
    /* The list is rebuilt below; remember which grant's Remove button
     * (or Remove all) had focus, so a change from another tab does not
     * drop focus to the page body. */
    var focused = document.activeElement;
    var focusKey = null;
    var focusIndex = -1;
    if (focused && permissionsView.list.contains(focused)) {
      var rowEl = focused.closest ? focused.closest('.permission-row') : null;
      if (rowEl) {
        focusKey = rowEl.getAttribute('data-origin') + '\n' +
          rowEl.getAttribute('data-feature') + '\n' +
          rowEl.getAttribute('data-detail');
        var buttons = permissionsView.list.querySelectorAll('.permission-remove');
        focusIndex = Array.prototype.indexOf.call(buttons, focused);
      }
    } else if (focused === permissionsView.clear) {
      focusKey = 'clear-all';
    }
    permissionsSignature = signature;
    permissionsView.empty.hidden = grants.length > 0;
    permissionsView.list.hidden = grants.length === 0;
    permissionsView.clear.disabled = grants.length === 0;
    var max = Y.settingsSchema.MAX_PERMISSIONS;
    var total = (settings.permissions || []).length;
    permissionsView.cap.textContent = total >= max
      ? 'The limit of ' + max + ' saved permissions is reached. ' +
        '"Always allow" will not be saved for new sites until one is removed.'
      : total + ' of ' + max + ' saved permissions used.' +
        (permissionFilter ? ' Showing ' + grants.length + ' matching.' : '');
    permissionsView.list.textContent = '';
    grants.forEach(function (grant, index) {
      var row = document.createElement('div');
      row.className = 'permission-row';
      row.setAttribute('data-origin', grant.origin);
      row.setAttribute('data-feature', grant.feature);
      row.setAttribute('data-detail',
        Y.permissionDetail.key(grant.detail || null));
      var main = document.createElement('div');
      main.className = 'permission-main';
      var origin = document.createElement('span');
      origin.className = 'permission-origin';
      origin.textContent = S.displayOrigin(grant.origin);
      var feature = document.createElement('span');
      feature.className = 'permission-feature';
      feature.textContent = (FEATURE_LABELS[grant.feature] || grant.feature) +
        detailLabel(grant.detail);
      main.appendChild(origin);
      main.appendChild(feature);
      var expiry = document.createElement('span');
      expiry.className = 'permission-expiry';
      expiry.textContent = grant.expiresAt
        ? 'Expires ' + new Date(grant.expiresAt).toLocaleDateString()
        : 'No expiry';
      main.appendChild(expiry);
      row.appendChild(main);
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn-small permission-remove';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label',
        'Remove ' + feature.textContent + ' permission for ' +
        S.displayOrigin(grant.origin));
      remove.addEventListener('click', function () {
        S.revokePermission(grant.origin, grant.feature, grant.detail || null);
        showUndo('Permission removed for ' + S.displayOrigin(grant.origin) + '.',
          function () { S.restorePermissions([grant]); });
        /* The list has been rebuilt by the change notification; put focus
         * on the grant that took this one's place, or the section. */
        var buttons = permissionsView.list.querySelectorAll('.permission-remove');
        var next = buttons[Math.min(index, buttons.length - 1)];
        if (next) next.focus();
        else permissionsView.section.focus();
      });
      row.appendChild(remove);
      permissionsView.list.appendChild(row);
    });
    if (focusKey === 'clear-all') {
      if (!permissionsView.clear.disabled) permissionsView.clear.focus();
      else permissionsView.section.focus();
    } else if (focusKey !== null) {
      var rows = permissionsView.list.querySelectorAll('.permission-row');
      var target = null;
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].getAttribute('data-origin') + '\n' +
            rows[i].getAttribute('data-feature') + '\n' +
            rows[i].getAttribute('data-detail') === focusKey) {
          target = rows[i].querySelector('.permission-remove');
          break;
        }
      }
      if (!target) {
        var remaining = permissionsView.list.querySelectorAll('.permission-remove');
        target = remaining[Math.min(focusIndex, remaining.length - 1)] || null;
      }
      if (target) target.focus();
      else permissionsView.section.focus();
    }
  }

  /* ------------------------------------------------- confirmations */

  /* One confirmation dialog serves both destructive actions on this
   * page - resetting every setting and removing every saved site
   * permission - with its text and confirming button naming the
   * action being confirmed. Cancel (or Escape) changes nothing. */
  var dialog = $('reset-dialog');
  var dialogText = $('reset-text');
  var dialogConfirm = dialog.querySelector('button[value="reset"]');
  var RESET_TEXT = dialogText.textContent;

  function openConfirm(kind) {
    if (dialog.open) return;
    /* returnValue survives closing: clear it, or dismissing the dialog
     * (Escape) after an earlier confirmation would read as another. */
    dialog.returnValue = '';
    if (kind === 'remove-all') {
      dialogText.textContent =
        'Remove all saved site permissions? Sites will ask again next time.';
      dialogConfirm.textContent = 'Remove all';
      dialogConfirm.value = 'remove-all';
    } else {
      dialogText.textContent = RESET_TEXT;
      dialogConfirm.textContent = 'Reset';
      dialogConfirm.value = 'reset';
    }
    dialog.showModal();
  }

  function requestClearPermissions() {
    openConfirm('remove-all');
  }

  $('reset-btn').addEventListener('click', function () {
    openConfirm('reset');
  });

  dialog.addEventListener('close', function () {
    if (dialog.returnValue === 'reset') doReset();
    else if (dialog.returnValue === 'remove-all') {
      var removed = S.getPermissions();
      S.clearPermissions();
      showUndo('All saved site permissions removed.', function () {
        S.restorePermissions(removed);
      });
      permissionsView.section.focus();
    }
  });

  function doReset() {
    engineView.stopEditing();
    showNotice('');
    addForm.reset();
    refreshAddWarning();
    showError($('add-name-error'), '');
    showError($('add-url-error'), '');
    showError($('add-general-error'), '');
    setInvalid(addName, false);
    setInvalid(addUrl, false);
    S.reset();
  }

  /* ------------------------------------------------------------ undo */

  var undoTimer = null;
  var undoRestore = null;

  function hideUndo() {
    if (undoTimer !== null) clearTimeout(undoTimer);
    undoTimer = null;
    undoRestore = null;
    $('undo-bar').hidden = true;
  }

  /* A destructive action that can be taken back for a few seconds:
   * closing tabs has the shell's toast; deletions here use this bar. */
  function showUndo(message, restore) {
    $('undo-text').textContent = message;
    $('undo-bar').hidden = false;
    undoRestore = restore;
    if (undoTimer !== null) clearTimeout(undoTimer);
    undoTimer = setTimeout(hideUndo, 10000);
  }

  $('undo-btn').addEventListener('click', function () {
    var restore = undoRestore;
    hideUndo();
    if (restore) restore();
  });
  $('undo-close').addEventListener('click', hideUndo);

  /* ------------------------------------------- features and tab limit */

  var FEATURE_INPUTS = {
    bookmarks: 'feature-bookmarks',
    closedTabs: 'feature-closed-tabs',
    sessionRestore: 'feature-session-restore'
  };
  Object.keys(FEATURE_INPUTS).forEach(function (feature) {
    $(FEATURE_INPUTS[feature]).addEventListener('change', function (ev) {
      S.setFeature(feature, ev.target.checked);
    });
  });

  $('max-tabs').addEventListener('change', function (ev) {
    var value = Number(ev.target.value);
    if (isFinite(value)) S.setMaxTabs(value);
    render();
  });

  function renderFeatures(settings) {
    Object.keys(FEATURE_INPUTS).forEach(function (feature) {
      $(FEATURE_INPUTS[feature]).checked = !!settings.features[feature];
    });
    var maxTabs = $('max-tabs');
    if (document.activeElement !== maxTabs) maxTabs.value = settings.maxTabs;
    $('settings-broken').hidden = !S.loadError();
  }

  /* ------------------------------------------------------ saved lists */

  function savedRow(item, actions) {
    var row = document.createElement('div');
    row.className = 'saved-row';
    var main = document.createElement('div');
    main.className = 'saved-main';
    var title = document.createElement('span');
    title.className = 'saved-title';
    title.textContent = item.title || item.url;
    var url = document.createElement('span');
    url.className = 'saved-url';
    url.textContent = item.url;
    main.appendChild(title);
    main.appendChild(url);
    row.appendChild(main);
    actions.forEach(function (action) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-small' + (action.danger ? ' btn-danger' : '');
      btn.textContent = action.label;
      btn.addEventListener('click', action.run);
      row.appendChild(btn);
    });
    return row;
  }

  function openSaved(url) {
    /* Inside the shell, submitting navigates this tab; the saved
     * lists are also a way back to a page, so that is the intent. */
    if (Y.shellClient && Y.shellClient.submit(url)) return;
    global.location.href = '/container.html#goto=' + encodeURIComponent(url);
  }

  function renderSavedList(el, items, emptyText, onDelete) {
    el.textContent = '';
    if (!items.length) {
      var empty = document.createElement('p');
      empty.className = 'row-desc';
      empty.textContent = emptyText;
      el.appendChild(empty);
      return;
    }
    items.forEach(function (item) {
      el.appendChild(savedRow(item, [
        { label: 'Open', run: function () { openSaved(item.url); } },
        {
          label: 'Delete', danger: true,
          run: function () { onDelete(item); }
        }
      ]));
    });
  }

  function renderSaved() {
    var features = S.getFeatures();
    renderSavedList($('bookmark-list'),
      features.bookmarks ? S.getBookmarks() : [],
      features.bookmarks
        ? 'No bookmarks yet. Use the star in the toolbar to save a page.'
        : 'Bookmarks are off.',
      function (item) {
        S.removeBookmark(item.url);
        showUndo('Bookmark deleted.', function () {
          if (!S.isBookmarked(item.url)) S.toggleBookmark(item.url, item.title);
        });
      });
    renderSavedList($('closed-list'),
      features.closedTabs ? S.getClosedTabs() : [],
      features.closedTabs
        ? 'No closed tabs recorded.'
        : 'Restoring closed tabs is off.',
      function (item) {
        S.removeClosedTab(item.url);
        showUndo('Closed tab deleted.', function () {
          S.recordClosedTab(item.url, item.title);
        });
      });
    var session = features.sessionRestore ? S.getSession() : null;
    renderSavedList($('session-list'),
      session ? session.tabs : [],
      features.sessionRestore
        ? 'No saved session.'
        : 'Session restore is off.',
      function (item) {
        var current = S.getSession();
        if (!current) return;
        var kept = current.tabs.filter(function (t) { return t.url !== item.url; });
        S.saveSession(kept, current.activeIndex);
        render();
        showUndo('Removed from the saved session.', function () {
          S.saveSession(current.tabs, current.activeIndex);
          render();
        });
      });
    $('bookmark-clear').disabled = !features.bookmarks || !S.getBookmarks().length;
    $('closed-clear').disabled = !features.closedTabs || !S.getClosedTabs().length;
    $('session-clear').disabled = !session;
  }

  $('bookmark-clear').addEventListener('click', function () {
    var removed = S.getBookmarks();
    S.clearBookmarks();
    showUndo('All bookmarks deleted.', function () {
      removed.slice().reverse().forEach(function (item) {
        if (!S.isBookmarked(item.url)) S.toggleBookmark(item.url, item.title);
      });
    });
  });
  $('closed-clear').addEventListener('click', function () {
    var removed = S.getClosedTabs();
    S.clearClosedTabs();
    showUndo('Closed-tab list deleted.', function () {
      removed.slice().reverse().forEach(function (item) {
        S.recordClosedTab(item.url, item.title);
      });
    });
  });
  $('session-clear').addEventListener('click', function () {
    var removed = S.getSession();
    S.clearSession();
    if (removed) {
      showUndo('Saved session deleted.', function () {
        S.saveSession(removed.tabs, removed.activeIndex);
        render();
      });
    }
  });

  /* ----------------------------------------------------------- history */

  var historyFetchAt = 0;
  function renderHistory() {
    var now = performance.now();
    if (now - historyFetchAt < 1000) return;
    historyFetchAt = now;
    if (!Y.shellClient || !Y.shellClient.historyList) return;
    Y.shellClient.historyList().then(function (tabs) {
      var list = $('history-list');
      list.textContent = '';
      if (!Array.isArray(tabs) || !tabs.length) {
        var empty = document.createElement('p');
        empty.className = 'row-desc';
        empty.textContent = 'History is available inside the shell.';
        list.appendChild(empty);
        return;
      }
      tabs.forEach(function (tab) {
        var heading = document.createElement('p');
        heading.className = 'history-tab-title';
        heading.textContent = (tab.title || tab.url) +
          (tab.active ? ' (active tab)' : '');
        list.appendChild(heading);
        tab.entries.slice().reverse().forEach(function (entry) {
          var row = savedRow(
            { title: entry.current ? 'Current page' : entry.url, url: entry.url },
            entry.current || entry.truncated ? [] : [{
              label: 'Go',
              run: function () {
                Y.shellClient.openHistory(tab.id, entry.delta);
              }
            }]);
          if (entry.truncated && !entry.current) {
            var note = document.createElement('span');
            note.className = 'saved-url';
            note.textContent = 'Address too long to jump to from here; ' +
              'use Back / Forward in that tab.';
            row.appendChild(note);
          }
          list.appendChild(row);
        });
      });
    });
  }

  /* ------------------------------------------------- site and share */

  function hashParams() {
    var hash = global.location.hash.replace(/^#/, '');
    var eq = hash.indexOf('=');
    if (eq === -1) return { name: hash, value: '' };
    var value = hash.slice(eq + 1);
    try { value = decodeURIComponent(value); } catch (err) { /* as written */ }
    return { name: hash.slice(0, eq), value: value };
  }

  function renderSite() {
    var params = hashParams();
    var section = $('site');
    if (params.name !== 'site' || !params.value) {
      section.hidden = true;
      return;
    }
    var origin = params.value;
    try {
      var parsed = new URL(origin);
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
          parsed.origin !== origin) throw new Error('not an origin');
    } catch (err) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    var detail = $('site-detail');
    detail.textContent = '';
    var heading = document.createElement('p');
    heading.className = 'site-origin';
    heading.textContent = S.displayOrigin(origin);
    detail.appendChild(heading);
    if (origin.indexOf('http://') === 0) {
      var warn = document.createElement('p');
      warn.className = 'field-warning';
      warn.textContent = 'Warning: this site uses http://, so its ' +
        'connection is not encrypted.';
      detail.appendChild(warn);
    }
    var grants = S.getPermissions().filter(function (g) {
      return g.origin === origin;
    });
    var grantText = document.createElement('p');
    grantText.className = 'row-desc';
    grantText.textContent = grants.length
      ? 'Always allowed: ' + grants.map(function (g) {
        return (FEATURE_LABELS[g.feature] || g.feature) +
          (g.expiresAt
            ? ' (expires ' + new Date(g.expiresAt).toLocaleDateString() + ')'
            : '');
      }).join(', ') + '.'
      : 'No saved permissions for this site.';
    detail.appendChild(grantText);
    var status = document.createElement('p');
    status.className = 'notice';
    status.setAttribute('role', 'status');
    status.hidden = true;
    var actions = document.createElement('div');
    actions.className = 'actions';
    if (grants.length) {
      var revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.className = 'btn';
      revoke.textContent = 'Remove saved permissions';
      revoke.addEventListener('click', function () {
        grants.forEach(function (g) {
          S.revokePermission(g.origin, g.feature, g.detail || null);
        });
        showUndo('Saved permissions removed for ' + S.displayOrigin(origin) + '.',
          function () { S.restorePermissions(grants); });
      });
      actions.appendChild(revoke);
    }
    var clearData = document.createElement('button');
    clearData.type = 'button';
    clearData.className = 'btn btn-danger';
    clearData.textContent = 'Delete site data';
    clearData.addEventListener('click', function () {
      deleteSiteData(origin).then(function (removed) {
        status.textContent = 'Deleted ' + removed + ' stored item(s) for ' +
          S.displayOrigin(origin) + ', and its saved permissions. ' +
          'Cookies held by the proxy controller are cleared when the ' +
          'shell window closes.';
        status.hidden = false;
        render();
      });
    });
    actions.appendChild(clearData);
    detail.appendChild(actions);
    detail.appendChild(status);
  }

  /*
   * Deletes what this origin's storage holds for one site: keys and
   * database / cache names that name the site's host, in
   * localStorage, sessionStorage, IndexedDB and Cache Storage.
   * Yoroxy's own keys are never touched. The proxy namespaces
   * per-site storage by host, so naming the host is how its entries
   * are found; a key that merely contains the host as part of a
   * longer name is left alone.
   */
  function namesHost(name, host) {
    var at = name.indexOf(host);
    while (at !== -1) {
      var before = at === 0 ? '' : name.charAt(at - 1);
      var after = name.charAt(at + host.length);
      if (!/[a-z0-9.-]/i.test(before) && !/[a-z0-9.-]/i.test(after)) {
        return true;
      }
      at = name.indexOf(host, at + 1);
    }
    return false;
  }

  function deleteSiteData(origin) {
    var host = new URL(origin).hostname;
    var removed = 0;
    [global.localStorage, global.sessionStorage].forEach(function (storage) {
      if (!storage) return;
      try {
        var keys = [];
        for (var i = 0; i < storage.length; i++) keys.push(storage.key(i));
        keys.forEach(function (key) {
          if (!key || key.indexOf('yoroxy:') === 0) return;
          if (namesHost(key, host)) {
            storage.removeItem(key);
            removed++;
          }
        });
      } catch (err) { /* storage unavailable */ }
    });
    S.getPermissions().filter(function (g) { return g.origin === origin; })
      .forEach(function (g) {
        if (S.revokePermission(g.origin, g.feature, g.detail || null)) removed++;
      });
    var jobs = [];
    try {
      if (global.indexedDB && global.indexedDB.databases) {
        jobs.push(global.indexedDB.databases().then(function (dbs) {
          (dbs || []).forEach(function (db) {
            if (db.name && namesHost(db.name, host)) {
              global.indexedDB.deleteDatabase(db.name);
              removed++;
            }
          });
        }).catch(function () {}));
      }
    } catch (err) { /* no IndexedDB listing */ }
    try {
      if (global.caches && global.caches.keys) {
        jobs.push(global.caches.keys().then(function (names) {
          return Promise.all(names.filter(function (name) {
            return namesHost(name, host);
          }).map(function (name) {
            removed++;
            return global.caches.delete(name);
          }));
        }).catch(function () {}));
      }
    } catch (err) { /* no Cache Storage */ }
    return Promise.all(jobs).then(function () { return removed; });
  }

  function renderShare() {
    var params = hashParams();
    var section = $('share');
    if (params.name !== 'share' || !params.value) {
      section.hidden = true;
      return;
    }
    /* Only a link this app would generate is shown. */
    var expected = global.location.origin + '/#goto=';
    if (params.value.indexOf(expected) !== 0) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    $('share-link').value = params.value;
  }

  $('share-copy').addEventListener('click', function () {
    var input = $('share-link');
    input.focus();
    input.select();
    var status = $('share-status');
    var done = function (message) {
      status.textContent = message;
      status.hidden = false;
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(input.value).then(function () {
        done('Link copied.');
      }, function () {
        done('The link is selected. Press Ctrl+C (or Cmd+C) to copy it.');
      });
    } else {
      var copied = false;
      try { copied = document.execCommand('copy'); } catch (err) { /* below */ }
      done(copied
        ? 'Link copied.'
        : 'The link is selected. Press Ctrl+C (or Cmd+C) to copy it.');
    }
  });

  /* -------------------------------------------------------------- render */

  /*
   * Only the engine list is rebuilt (it preserves focus and edit drafts
   * itself); the layout radios are updated in place and the add form is
   * left alone, so a re-render never loses focus or typed input elsewhere
   * on the page either.
   */
  function render() {
    var settings = S.load();
    renderLayout(settings);
    renderFeatures(settings);
    renderSaved();
    renderHistory();
    renderSite();
    renderShare();
    engineView.render(settings);
    renderPermissions(settings);
    $('storage-warning').hidden = S.isPersistent();
    var customCount = settings.search.customEngines.length;
    var capNotice = $('engine-cap-notice');
    if (capNotice) {
      var atCap = customCount >= C.MAX_CUSTOM_ENGINES;
      capNotice.hidden = !atCap;
      capNotice.textContent = atCap
        ? 'The limit of ' + C.MAX_CUSTOM_ENGINES + ' custom search engines ' +
          'is reached. Delete one before adding another.'
        : '';
    }
    var info = S.storageInfo();
    var storageInfo = $('storage-info');
    if (storageInfo) {
      storageInfo.textContent = info.persistent
        ? 'Settings are saved in this browser.'
        : 'Settings are kept in memory for this session only ' +
          '(fallback format version ' + info.memoryVersion + ', ' +
          info.memoryWrites + (info.memoryWrites === 1 ? ' write' : ' writes') +
          ' so far) and will be lost when the tab closes.';
    }
  }

  function scrollToHash() {
    var id = hashParams().name;
    var known = ['appearance', 'search', 'permissions', 'about', 'features',
      'bookmarks', 'closed-tabs', 'session', 'history', 'site', 'share',
      'shortcuts'];
    if (known.indexOf(id) === -1) return;
    renderSite();
    renderShare();
    var target = document.getElementById(id);
    if (!target) return;
    target.scrollIntoView({ block: 'start' });
    /* Keyboard and assistive-technology focus follows the jump. */
    target.focus({ preventScroll: true });
  }

  /* Search settings: sections whose text does not match are hidden
   * until the search is cleared. The site and share sections show
   * only for their own addresses and never take part. */
  var searchInput = $('settings-search');
  if (searchInput) {
    searchInput.addEventListener('input', function () {
      var query = searchInput.value.trim().toLowerCase();
      var sections = document.querySelectorAll(
        '.sections > .section:not(#site):not(#share)');
      var shown = 0;
      sections.forEach(function (section) {
        var match = !query ||
          section.textContent.toLowerCase().indexOf(query) !== -1;
        section.hidden = !match;
        if (match) shown++;
      });
      $('settings-no-results').hidden = shown !== 0;
    });
    searchInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && searchInput.value) {
        ev.preventDefault();
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input'));
      }
    });
  }

  Y.pages.initDiscordLink($('discord-link'));
  S.onChange(render);
  global.addEventListener('hashchange', scrollToHash);
  render();
  scrollToHash();
})(window);
