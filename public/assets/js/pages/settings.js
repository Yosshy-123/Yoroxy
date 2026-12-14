/*
 * Settings page (yoroxy://settings): wiring only - events, dialog, hash
 * scrolling. Engine rows are rendered by settings-engine-view.js.
 *
 * All changes are saved and applied immediately (through SettingsStore);
 * only adding / editing a custom search engine uses an explicit button.
 * A destructive action either asks first (bulk deletions, turning a
 * feature off, deleting site data, reset, import) or can be undone
 * from the undo bar; bulk actions do both where the data can be put
 * back. Undo entries stack: the bar shows the newest, and Ctrl+Z
 * takes them back newest first.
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

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function plural(count, one, many) {
    return count + ' ' + (count === 1 ? one : many);
  }

  function formatWhen(at) {
    if (!at) return '';
    var date = new Date(at);
    return isNaN(date.getTime()) ? '' : date.toLocaleString();
  }

  /* "in 12 days (3 Jan 2027)" / "today" for a grant's expiry. */
  function expiryText(expiresAt) {
    if (!expiresAt) return 'No expiry';
    var days = Math.ceil((expiresAt - Date.now()) / (24 * 60 * 60 * 1000));
    var date = new Date(expiresAt).toLocaleDateString();
    if (days <= 0) return 'Expires today (' + date + ')';
    if (days === 1) return 'Expires tomorrow (' + date + ')';
    return 'Expires in ' + days + ' days (' + date + ')';
  }

  /* Copies text; resolves false when the browser refuses, so the
   * caller can offer the text in a field to copy by hand. */
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(
        function () { return true; },
        function () { return false; });
    }
    var field = el('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.className = 'visually-hidden';
    document.body.appendChild(field);
    field.select();
    var copied = false;
    try { copied = document.execCommand('copy'); } catch (err) { /* below */ }
    field.remove();
    return Promise.resolve(copied);
  }

  function showStatus(node, message) {
    if (!node) return;
    node.textContent = message || '';
    node.hidden = !message;
  }

  /* ------------------------------------------------- confirmations, undo */

  var dialog = $('reset-dialog');
  var dialogTitle = $('reset-dialog-title');
  var dialogText = $('reset-text');
  var dialogConfirm = dialog.querySelector('button[value="reset"]');
  var confirmAction = null;
  var confirmReturnFocus = null;

  /*
   * One confirmation dialog for every destructive action that asks:
   * opts = { title, text, confirmLabel, value?, onConfirm }. Cancel
   * (or Escape) changes nothing and returns focus to the control
   * that asked.
   */
  function openConfirm(opts) {
    if (dialog.open) return;
    /* returnValue survives closing: clear it, or dismissing the
     * dialog (Escape) after an earlier confirmation would read as
     * another. */
    dialog.returnValue = '';
    confirmAction = opts.onConfirm;
    confirmReturnFocus = document.activeElement;
    dialogTitle.textContent = opts.title || 'Are you sure?';
    dialogText.textContent = opts.text;
    dialogConfirm.textContent = opts.confirmLabel;
    dialogConfirm.value = opts.value || 'confirm';
    dialog.showModal();
    /* The safe choice takes focus first. */
    dialog.querySelector('button[value="cancel"]').focus();
  }

  dialog.addEventListener('close', function () {
    var action = confirmAction;
    confirmAction = null;
    if (dialog.returnValue && dialog.returnValue !== 'cancel' && action) {
      action();
    } else if (confirmReturnFocus && confirmReturnFocus.focus &&
        document.contains(confirmReturnFocus)) {
      confirmReturnFocus.focus();
    }
    confirmReturnFocus = null;
  });

  var undoStack = [];

  function renderUndo() {
    var bar = $('undo-bar');
    var top = undoStack[undoStack.length - 1];
    bar.hidden = !top;
    if (!top) return;
    $('undo-text').textContent = top.message +
      (undoStack.length > 1
        ? ' (' + (undoStack.length - 1) + ' earlier undo' +
          (undoStack.length > 2 ? 's' : '') + ' waiting)'
        : '') + ' Press Ctrl+Z to undo.';
    $('undo-btn').textContent = 'Undo';
    $('undo-btn').setAttribute('aria-label', 'Undo: ' + top.message);
  }

  function showUndo(message, restore) {
    var entry = { message: message, restore: restore, timer: null };
    entry.timer = setTimeout(function () {
      var at = undoStack.indexOf(entry);
      if (at !== -1) undoStack.splice(at, 1);
      renderUndo();
    }, 30000);
    undoStack.push(entry);
    renderUndo();
  }

  function popUndo(restoreIt) {
    var entry = undoStack.pop();
    if (!entry) return false;
    clearTimeout(entry.timer);
    renderUndo();
    if (restoreIt && entry.restore) entry.restore();
    return true;
  }

  $('undo-btn').addEventListener('click', function () { popUndo(true); });
  $('undo-close').addEventListener('click', function () { popUndo(false); });
  document.addEventListener('keydown', function (ev) {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey) return;
    if (String(ev.key).toLowerCase() !== 'z') return;
    /* In a text field Ctrl+Z is the field's own undo. */
    var target = ev.target;
    if (target && (target.tagName === 'TEXTAREA' ||
        target.isContentEditable ||
        (target.tagName === 'INPUT' && !target.readOnly &&
          /^(text|search|url|email|password|number|tel|)$/.test(target.type || '')))) {
      return;
    }
    if (popUndo(true)) ev.preventDefault();
  });

  /* ------------------------------------------------------------ appearance */

  function renderAppearance(settings) {
    document.querySelectorAll('input[name="tab-layout"]').forEach(function (radio) {
      radio.checked = radio.value === settings.tabLayout;
    });
    document.querySelectorAll('input[name="theme"]').forEach(function (radio) {
      radio.checked = radio.value === settings.theme;
    });
    var maxTabs = $('max-tabs');
    if (document.activeElement !== maxTabs) maxTabs.value = settings.maxTabs;
  }

  document.querySelectorAll('input[name="tab-layout"]').forEach(function (radio) {
    radio.addEventListener('change', function () {
      if (radio.checked) S.setTabLayout(radio.value);
    });
  });
  document.querySelectorAll('input[name="theme"]').forEach(function (radio) {
    radio.addEventListener('change', function () {
      if (radio.checked) S.setTheme(radio.value);
    });
  });

  $('max-tabs').addEventListener('change', function (ev) {
    var raw = ev.target.value.trim();
    var value = Number(raw);
    var notice = $('max-tabs-notice');
    if (!raw || !isFinite(value)) {
      showStatus(notice, 'Enter a whole number between ' + C.MIN_MAX_TABS +
        ' and ' + C.MAX_TABS + '. The limit is unchanged.');
      render();
      return;
    }
    var applied = Math.max(C.MIN_MAX_TABS,
      Math.min(C.MAX_TABS, Math.floor(value)));
    S.setMaxTabs(value);
    showStatus(notice, applied !== value
      ? 'The limit must be between ' + C.MIN_MAX_TABS + ' and ' +
        C.MAX_TABS + ', so it was set to ' + applied + '.'
      : '');
    render();
  });

  /* --------------------------------------------------------------- engines */

  var noticeEl = $('engine-notice');
  function showNotice(message, actionLabel, action) {
    noticeEl.textContent = '';
    noticeEl.hidden = !message;
    if (!message) return;
    noticeEl.appendChild(document.createTextNode(message));
    if (actionLabel && action) {
      var btn = el('button', 'btn btn-small notice-action', actionLabel);
      btn.type = 'button';
      btn.addEventListener('click', action);
      noticeEl.appendChild(btn);
    }
  }

  function openAddress(url, newTab) {
    if (Y.shellClient && Y.shellClient.submit(url, !!newTab)) return true;
    if (Y.shellClient && Y.shellClient.inShell()) return false;
    var target = '/container.html#goto=' + encodeURIComponent(url);
    if (newTab) {
      var opened = global.open(target, '_blank', 'noopener');
      return !!opened;
    }
    global.location.href = target;
    return true;
  }

  var engineView = View.create({
    listEl: $('engine-list'),
    showNotice: showNotice,
    rerender: function () { render(); },
    onTest: function (engine) {
      var url = S.buildSearchUrl(engine, 'test');
      if (!openAddress(url, true)) {
        showNotice('The test search could not be opened from here.');
      }
    },
    onDeleted: function (engine, wasDefault) {
      showUndo('Search engine "' + engine.name + '" deleted.', function () {
        S.restoreEngine(engine, wasDefault);
      });
    }
  });

  var addForm = $('add-form');
  var addName = $('add-name');
  addName.maxLength = C.MAX_ENGINE_NAME; /* same limits the schema enforces */
  var addUrl = $('add-url');
  addUrl.maxLength = C.MAX_ENGINE_TEMPLATE;

  function refreshAddWarning() {
    var warning = S.templateWarning(addUrl.value);
    var node = $('add-url-warning');
    node.textContent = warning ? 'Warning: ' + warning : '';
    node.hidden = !warning;
  }
  addUrl.addEventListener('input', refreshAddWarning);

  $('add-clear').addEventListener('click', function () {
    addForm.reset();
    refreshAddWarning();
    showError($('add-name-error'), '');
    showError($('add-url-error'), '');
    showError($('add-general-error'), '');
    setInvalid(addName, false);
    setInvalid(addUrl, false);
    addName.focus();
  });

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
      var engine = res.engine;
      showNotice('Search engine "' + engine.name + '" added. ',
        'Make it the default', function () {
          S.setDefaultEngine(engine.id);
          showNotice('"' + engine.name + '" is now the default search engine.');
        });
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
   * grants it shows come from the store, not the page markup. It sits
   * with the other data sections, before Site settings and data.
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

  function grantLabel(grant) {
    return (FEATURE_LABELS[grant.feature] || grant.feature) +
      detailLabel(grant.detail);
  }

  function buildPermissionsSection() {
    var section = el('section', 'section');
    section.id = 'permissions';
    section.tabIndex = -1;
    section.setAttribute('aria-labelledby', 'permissions-title');
    var heading = el('h2', '', 'Site permissions');
    heading.id = 'permissions-title';
    section.appendChild(heading);
    var desc = el('ul', 'permission-desc-list');
    [
      'These are the sites you chose "Always allow" for. Each can use ' +
        'the listed feature without asking again, for 90 days from ' +
        'when the grant was saved.',
      'Removing a grant makes the site ask next time. It does not ' +
        'stop a camera, microphone or screen-share stream that is ' +
        'already running.',
      '"Always allow" is not saved for http sites, so they are never ' +
        'listed here.',
      'A screen wake lock, speaker selection, persistent storage ' +
        'itself, and protected media that needs no persistent ' +
        'identifier are allowed without asking, so they are never ' +
        'listed here either.'
    ].forEach(function (text) {
      desc.appendChild(el('li', '', text));
    });
    section.appendChild(desc);
    var cap = el('p', 'row-desc permission-cap');
    cap.id = 'permission-cap';
    cap.setAttribute('role', 'status');
    section.appendChild(cap);
    var status = el('p', 'notice');
    status.id = 'permission-status';
    status.setAttribute('role', 'status');
    status.hidden = true;
    section.appendChild(status);
    var filterRow = el('div', 'permission-tools');
    var filter = el('input');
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
    var clearFilter = el('button', 'btn btn-small', 'Clear filter');
    clearFilter.type = 'button';
    clearFilter.id = 'permission-filter-clear';
    clearFilter.hidden = true;
    clearFilter.addEventListener('click', function () {
      filter.value = '';
      permissionFilter = '';
      permissionsSignature = null;
      renderPermissions(S.load());
      filter.focus();
    });
    filterRow.appendChild(clearFilter);
    var prune = el('button', 'btn btn-small', 'Remove expired');
    prune.type = 'button';
    prune.id = 'permission-prune';
    prune.addEventListener('click', function () {
      var removedCount = S.pruneExpiredPermissions();
      showStatus(status, removedCount
        ? plural(removedCount, 'expired permission', 'expired permissions') +
          ' removed.'
        : 'No expired permissions.');
      permissionsSignature = null;
      render();
    });
    filterRow.appendChild(prune);
    section.appendChild(filterRow);
    var empty = el('p', 'row-desc');
    empty.id = 'permission-empty';
    section.appendChild(empty);
    var list = el('div', 'permission-list');
    list.id = 'permission-list';
    section.appendChild(list);
    var actions = el('div', 'actions actions-end permission-actions');
    var clear = el('button', 'btn btn-danger', 'Remove all');
    clear.type = 'button';
    clear.id = 'permission-clear-all';
    clear.addEventListener('click', function () {
      var total = S.getPermissions().length;
      if (!total) return;
      openConfirm({
        title: 'Remove all site permissions?',
        text: 'Remove all ' + plural(total, 'saved site permission',
          'saved site permissions') + '? This removes every grant, ' +
          'including any the filter above is hiding. Sites will ask ' +
          'again next time. You can undo this.',
        confirmLabel: 'Remove all',
        onConfirm: function () {
          var removed = S.getPermissions();
          S.clearPermissions();
          showUndo('All saved site permissions removed.', function () {
            S.restorePermissions(removed);
          });
          permissionsView.section.focus();
        }
      });
    });
    actions.appendChild(clear);
    section.appendChild(actions);
    var site = $('site');
    site.parentNode.insertBefore(section, site);
    return {
      section: section, list: list, empty: empty, clear: clear,
      cap: cap, status: status, prune: prune, clearFilter: clearFilter
    };
  }

  var permissionsView = buildPermissionsSection();
  var permissionsSignature = null;
  var permissionFilter = '';

  function renderPermissions(settings) {
    var all = settings.permissions || [];
    var grants = all.filter(function (grant) {
      if (!permissionFilter) return true;
      var haystack = (grant.origin + ' ' + S.displayOrigin(grant.origin) +
        ' ' + grant.feature + ' ' + grantLabel(grant)).toLowerCase();
      return haystack.indexOf(permissionFilter) !== -1;
    });
    var expired = S.countExpiredPermissions();
    var signature = JSON.stringify(grants) + '|' + all.length + '|' + expired;
    if (signature === permissionsSignature) return;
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
    permissionsView.empty.textContent = all.length === 0
      ? 'No site has permanent permission. When a site asks and you ' +
        'choose "Always allow", it appears here.'
      : 'No saved permission matches "' + permissionFilter + '". ' +
        'Clear the filter to see all ' + all.length + '.';
    permissionsView.list.hidden = grants.length === 0;
    /* Remove all acts on every grant, so its state follows the total,
     * never the filtered count. */
    permissionsView.clear.disabled = all.length === 0;
    permissionsView.clear.textContent = all.length
      ? 'Remove all (' + all.length + ')' : 'Remove all';
    permissionsView.prune.disabled = expired === 0;
    permissionsView.prune.textContent = expired
      ? 'Remove expired (' + expired + ')' : 'Remove expired';
    permissionsView.clearFilter.hidden = !permissionFilter;
    var max = Y.settingsSchema.MAX_PERMISSIONS;
    permissionsView.cap.textContent = all.length >= max
      ? 'The limit of ' + max + ' saved permissions is reached. ' +
        '"Always allow" will not be saved for new sites until one is removed.'
      : all.length + ' of ' + max + ' saved permissions used.' +
        (permissionFilter ? ' Showing ' + grants.length + ' matching.' : '');
    permissionsView.list.textContent = '';
    /* Grouped by site, in the order grants were saved. */
    var groups = [];
    var byOrigin = Object.create(null);
    grants.forEach(function (grant) {
      if (!byOrigin[grant.origin]) {
        byOrigin[grant.origin] = [];
        groups.push(grant.origin);
      }
      byOrigin[grant.origin].push(grant);
    });
    var flatIndex = 0;
    groups.forEach(function (origin) {
      var groupHeading = el('h3', 'permission-site',
        S.displayOrigin(origin));
      permissionsView.list.appendChild(groupHeading);
      byOrigin[origin].forEach(function (grant) {
        var index = flatIndex++;
        var row = el('div', 'permission-row');
        row.setAttribute('data-origin', grant.origin);
        row.setAttribute('data-feature', grant.feature);
        row.setAttribute('data-detail',
          Y.permissionDetail.key(grant.detail || null));
        var main = el('div', 'permission-main');
        main.appendChild(el('span', 'permission-feature', grantLabel(grant)));
        main.appendChild(el('span', 'permission-expiry',
          expiryText(grant.expiresAt)));
        row.appendChild(main);
        var remove = el('button', 'btn btn-small permission-remove', 'Remove');
        remove.type = 'button';
        remove.setAttribute('aria-label',
          'Remove ' + grantLabel(grant) + ' permission for ' +
          S.displayOrigin(grant.origin));
        remove.addEventListener('click', function () {
          S.revokePermission(grant.origin, grant.feature, grant.detail || null);
          showUndo('Permission removed for ' +
            S.displayOrigin(grant.origin) + '.', function () {
            S.restorePermissions([grant]);
          });
          var remaining = permissionsView.list
            .querySelectorAll('.permission-remove');
          var next = remaining[Math.min(index, remaining.length - 1)];
          if (next) next.focus();
          else permissionsView.section.focus();
        });
        row.appendChild(remove);
        permissionsView.list.appendChild(row);
      });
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
        var remaining = permissionsView.list
          .querySelectorAll('.permission-remove');
        target = remaining[Math.min(focusIndex, remaining.length - 1)] || null;
      }
      if (target) target.focus();
      else permissionsView.section.focus();
    }
  }

  /* ------------------------------------------- features and saved lists */

  var FEATURE_INPUTS = {
    bookmarks: 'feature-bookmarks',
    closedTabs: 'feature-closed-tabs',
    sessionRestore: 'feature-session-restore'
  };
  var FEATURE_NAMES = {
    bookmarks: 'Bookmarks',
    closedTabs: 'Restore closed tabs',
    sessionRestore: 'Session restore'
  };
  var FEATURE_SECTIONS = {
    bookmarks: 'bookmarks',
    closedTabs: 'closed-tabs',
    sessionRestore: 'session'
  };

  function featureDataText(feature, count) {
    if (feature === 'sessionRestore') {
      return count
        ? plural(count, 'tab', 'tabs') + ' in the saved session'
        : 'no saved session';
    }
    return plural(count, 'saved page', 'saved pages');
  }

  Object.keys(FEATURE_INPUTS).forEach(function (feature) {
    $(FEATURE_INPUTS[feature]).addEventListener('change', function (ev) {
      var input = ev.target;
      if (input.checked) {
        S.setFeature(feature, true);
        showStatus($('feature-status'), FEATURE_NAMES[feature] + ' is on. ' +
          (feature === 'sessionRestore'
            ? 'The open web tabs are saved now and as they change.'
            : 'Pages are saved from now on; nothing from before is kept.'));
        return;
      }
      var count = S.featureCount(feature);
      if (!count) {
        S.setFeature(feature, false);
        showStatus($('feature-status'), FEATURE_NAMES[feature] + ' is off.');
        return;
      }
      /* Turning off deletes the stored data: ask, naming how much,
       * and keep an undo that turns it back on with the data. */
      input.checked = true;
      var snapshot = S.snapshotData();
      openConfirm({
        title: 'Turn off ' + FEATURE_NAMES[feature] + '?',
        text: 'Turning this off deletes ' +
          featureDataText(feature, count) + '. Nothing more is stored ' +
          'while it is off. You can undo this.',
        confirmLabel: 'Turn off and delete',
        onConfirm: function () {
          S.setFeature(feature, false);
          showStatus($('feature-status'),
            FEATURE_NAMES[feature] + ' is off and its saved data is deleted.');
          showUndo(FEATURE_NAMES[feature] + ' turned off; ' +
            featureDataText(feature, count) + ' deleted.', function () {
            S.restoreData(snapshot);
          });
          $(FEATURE_INPUTS[feature]).focus();
        }
      });
    });
  });

  function renderFeatures(settings) {
    Object.keys(FEATURE_INPUTS).forEach(function (feature) {
      $(FEATURE_INPUTS[feature]).checked = !!settings.features[feature];
      var state = $(FEATURE_INPUTS[feature] + '-state');
      if (state) {
        state.textContent = settings.features[feature]
          ? 'On · ' + featureDataText(feature, S.featureCount(feature))
          : 'Off · nothing stored';
      }
    });
    $('settings-broken').hidden = !S.loadError();
    var saveStatus = $('save-status');
    saveStatus.textContent = S.isPersistent()
      ? 'Changes apply and are saved immediately in this browser.'
      : 'Changes apply now but cannot be saved in this browser session.';
    saveStatus.classList.toggle('is-warning', !S.isPersistent());
  }

  /* One saved page: a real link (its address is the href, so it can
   * be copied or inspected; opening is routed through the shell so
   * the page opens proxied, in this tab or a new one with a modifier
   * click), its saved date, and Copy / Delete beside it. */
  function savedRow(item, opts) {
    var row = el('div', 'saved-row');
    var main = el('div', 'saved-main');
    var link = el('a', 'saved-title', item.title || item.url);
    link.href = item.url;
    link.title = (item.title || item.url) + '\n' + item.url;
    link.setAttribute('aria-label', 'Open ' + (item.title || item.url));
    link.addEventListener('click', function (ev) {
      ev.preventDefault();
      var newTab = ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.button === 1;
      if (!openAddress(item.url, newTab) && opts.onOpenFailed) {
        opts.onOpenFailed();
      }
    });
    link.addEventListener('auxclick', function (ev) {
      if (ev.button !== 1) return;
      ev.preventDefault();
      if (!openAddress(item.url, true) && opts.onOpenFailed) {
        opts.onOpenFailed();
      }
    });
    main.appendChild(link);
    main.appendChild(el('span', 'saved-url', item.url));
    var meta = [];
    if (opts.meta) meta.push(opts.meta);
    if (item.at) meta.push('Saved ' + formatWhen(item.at));
    if (meta.length) main.appendChild(el('span', 'saved-meta', meta.join(' · ')));
    row.appendChild(main);
    var actions = el('span', 'saved-actions');
    function actionButton(label, ariaLabel, danger, run) {
      var btn = el('button',
        'btn btn-small' + (danger ? ' btn-danger' : ''), label);
      btn.type = 'button';
      btn.setAttribute('aria-label', ariaLabel);
      btn.addEventListener('click', run);
      actions.appendChild(btn);
      return btn;
    }
    actionButton('Open in new tab',
      'Open ' + (item.title || item.url) + ' in a new tab', false,
      function () {
        if (!openAddress(item.url, true) && opts.onOpenFailed) {
          opts.onOpenFailed();
        }
      });
    actionButton('Copy', 'Copy address of ' + (item.title || item.url),
      false, function () {
        copyText(item.url).then(function (copied) {
          if (opts.onStatus) {
            opts.onStatus(copied
              ? 'Address copied.'
              : 'Copying was refused. The address is shown in the row.');
          }
        });
      });
    if (opts.onDelete) {
      actionButton('Delete', 'Delete ' + (item.title || item.url), true,
        opts.onDelete);
    }
    row.appendChild(actions);
    return row;
  }

  /* After a row is deleted, focus lands on the row that took its
   * place (its Delete button), or the section when none is left. */
  function focusAfterDelete(listEl, index, sectionId) {
    var buttons = listEl.querySelectorAll('.saved-actions .btn-danger');
    var next = buttons[Math.min(index, buttons.length - 1)];
    if (next) { next.focus(); return; }
    var links = listEl.querySelectorAll('.saved-title');
    if (links.length) { links[links.length - 1].focus(); return; }
    $(sectionId).focus();
  }

  function renderSavedList(listId, items, opts) {
    var listEl = $(listId);
    listEl.textContent = '';
    if (!items.length) {
      var empty = el('div', 'saved-empty');
      empty.appendChild(el('p', 'row-desc', opts.emptyText));
      if (opts.turnOnFeature) {
        var turnOn = el('button', 'btn btn-small',
          'Turn on ' + FEATURE_NAMES[opts.turnOnFeature]);
        turnOn.type = 'button';
        turnOn.addEventListener('click', function () {
          S.setFeature(opts.turnOnFeature, true);
          showStatus($('feature-status'),
            FEATURE_NAMES[opts.turnOnFeature] + ' is on.');
          $(FEATURE_SECTIONS[opts.turnOnFeature]).focus();
        });
        empty.appendChild(turnOn);
      }
      listEl.appendChild(empty);
      return;
    }
    items.forEach(function (item, index) {
      listEl.appendChild(savedRow(item, {
        meta: opts.meta ? opts.meta(item, index) : '',
        onStatus: opts.onStatus,
        onOpenFailed: opts.onOpenFailed,
        onDelete: opts.onDelete
          ? function () { opts.onDelete(item, index); } : null
      }));
    });
  }

  function savedStatus(sectionId) {
    return function (message) {
      var node = $(sectionId + '-status');
      if (!node) {
        node = el('p', 'notice');
        node.id = sectionId + '-status';
        node.setAttribute('role', 'status');
        var section = $(sectionId);
        section.insertBefore(node, section.querySelector('.saved-list'));
      }
      showStatus(node, message);
    };
  }

  function renderSaved() {
    var features = S.getFeatures();
    var bookmarks = features.bookmarks ? S.getBookmarks() : [];
    $('bookmark-count').textContent = features.bookmarks
      ? plural(bookmarks.length, 'bookmark', 'bookmarks') + ' of ' +
        S.limits.bookmarks + ' saved.'
      : 'Bookmarks are off; nothing is stored.';
    renderSavedList('bookmark-list', bookmarks, {
      emptyText: features.bookmarks
        ? 'No bookmarks yet. Use the star in the toolbar (or Alt+Shift+B) to save a page.'
        : 'Bookmarks are off. Turn them on to save pages with the star in the toolbar.',
      turnOnFeature: features.bookmarks ? null : 'bookmarks',
      onStatus: savedStatus('bookmarks'),
      onDelete: function (item, index) {
        S.removeBookmark(item.url);
        showUndo('Bookmark "' + (item.title || item.url) + '" deleted.',
          function () { S.restoreBookmark(item, index); });
        focusAfterDelete($('bookmark-list'), index, 'bookmarks');
      }
    });

    var closed = features.closedTabs ? S.getClosedTabs() : [];
    $('closed-count').textContent = features.closedTabs
      ? plural(closed.length, 'closed tab', 'closed tabs') + ' of ' +
        S.limits.closedTabs + ' kept, newest first.'
      : 'Restoring closed tabs is off; nothing is stored.';
    renderSavedList('closed-list', closed, {
      emptyText: features.closedTabs
        ? 'No closed tabs recorded. Tabs you close from now on appear here.'
        : 'Restoring closed tabs is off. Turn it on to keep the last ' +
          S.limits.closedTabs + ' tabs you close.',
      turnOnFeature: features.closedTabs ? null : 'closedTabs',
      onStatus: savedStatus('closed-tabs'),
      onDelete: function (item, index) {
        var snapshot = S.snapshotData();
        var kept = S.getClosedTabs().filter(function (t, i) {
          return i !== index;
        });
        S.restoreData({
          settings: snapshot.settings,
          bookmarks: snapshot.bookmarks,
          closedTabs: kept,
          session: snapshot.session
        });
        showUndo('Closed tab "' + (item.title || item.url) + '" deleted.',
          function () { S.restoreData(snapshot); });
        focusAfterDelete($('closed-list'), index, 'closed-tabs');
      }
    });

    var session = features.sessionRestore ? S.getSession() : null;
    $('session-count').textContent = !features.sessionRestore
      ? 'Session restore is off; no session is stored.'
      : session
        ? plural(session.tabs.length, 'tab', 'tabs') + ' saved' +
          (session.at ? ' on ' + formatWhen(session.at) : '') +
          '. Restoring opens them in new tabs; this Settings tab stays.'
        : 'No saved session yet. Open web tabs are saved as they change.';
    renderSavedList('session-list', session ? session.tabs : [], {
      emptyText: features.sessionRestore
        ? 'No saved session. It is written as web tabs open, close and navigate.'
        : 'Session restore is off. Turn it on to save the open web tabs.',
      turnOnFeature: features.sessionRestore ? null : 'sessionRestore',
      meta: function (item, index) {
        return session && index === session.activeIndex
          ? 'Active when saved' : '';
      },
      onStatus: savedStatus('session'),
      onDelete: function (item, index) {
        var current = S.getSession();
        if (!current) return;
        var snapshot = S.snapshotData();
        var kept = current.tabs.filter(function (t, i) { return i !== index; });
        var activeIndex = current.activeIndex;
        if (index < activeIndex) activeIndex--;
        if (activeIndex >= kept.length) activeIndex = kept.length - 1;
        S.restoreData({
          settings: snapshot.settings,
          bookmarks: snapshot.bookmarks,
          closedTabs: snapshot.closedTabs,
          session: kept.length
            ? { tabs: kept, activeIndex: Math.max(0, activeIndex),
                at: current.at }
            : null
        });
        showUndo('Removed "' + (item.title || item.url) +
          '" from the saved session.', function () {
          S.restoreData(snapshot);
        });
        focusAfterDelete($('session-list'), index, 'session');
      }
    });
    $('bookmark-clear').disabled = !bookmarks.length;
    $('bookmark-clear').textContent = bookmarks.length
      ? 'Delete all bookmarks (' + bookmarks.length + ')'
      : 'Delete all bookmarks';
    $('closed-clear').disabled = !closed.length;
    $('closed-clear').textContent = closed.length
      ? 'Delete all closed tabs (' + closed.length + ')'
      : 'Delete all closed tabs';
    $('session-clear').disabled = !session;
    var restoreBtn = $('session-restore');
    restoreBtn.disabled = !session;
    restoreBtn.textContent = session
      ? 'Restore all ' + plural(session.tabs.length, 'tab', 'tabs')
      : 'Restore session';
  }

  function confirmClearAll(opts) {
    openConfirm({
      title: opts.title,
      text: opts.text + ' You can undo this.',
      confirmLabel: opts.confirmLabel,
      onConfirm: function () {
        var snapshot = S.snapshotData();
        opts.clear();
        showUndo(opts.doneText, function () { S.restoreData(snapshot); });
        $(opts.sectionId).focus();
      }
    });
  }

  $('bookmark-clear').addEventListener('click', function () {
    var count = S.getBookmarks().length;
    if (!count) return;
    confirmClearAll({
      title: 'Delete all bookmarks?',
      text: 'Delete all ' + plural(count, 'bookmark', 'bookmarks') + '?',
      confirmLabel: 'Delete all',
      doneText: 'All bookmarks deleted.',
      sectionId: 'bookmarks',
      clear: function () { S.clearBookmarks(); }
    });
  });
  $('closed-clear').addEventListener('click', function () {
    var count = S.getClosedTabs().length;
    if (!count) return;
    confirmClearAll({
      title: 'Delete all closed tabs?',
      text: 'Delete the list of ' + plural(count, 'closed tab',
        'closed tabs') + '? Open tabs are not affected.',
      confirmLabel: 'Delete all',
      doneText: 'Closed-tab list deleted.',
      sectionId: 'closed-tabs',
      clear: function () { S.clearClosedTabs(); }
    });
  });
  $('session-clear').addEventListener('click', function () {
    var session = S.getSession();
    if (!session) return;
    confirmClearAll({
      title: 'Delete the saved session?',
      text: 'Delete the saved session of ' +
        plural(session.tabs.length, 'tab', 'tabs') +
        '? Open tabs are not affected, and the session is saved again ' +
        'as tabs change while session restore is on.',
      confirmLabel: 'Delete saved session',
      doneText: 'Saved session deleted.',
      sectionId: 'session',
      clear: function () { S.clearSession(); }
    });
  });
  $('session-restore').addEventListener('click', function () {
    var session = S.getSession();
    if (!session) return;
    if (Y.shellClient && Y.shellClient.restoreSession(
        session.tabs, session.activeIndex)) {
      showStatus($('session-status'),
        'Restoring ' + plural(session.tabs.length, 'tab', 'tabs') +
        ' in new tabs.');
      return;
    }
    showStatus($('session-status'),
      'Restoring needs the shell. Open Yoroxy from its start page, ' +
      'then restore the session from Settings there.');
  });

  /* ----------------------------------------------------------- history */

  var historyFetchAt = 0;
  var historyLoaded = false;
  function renderHistory(force) {
    var now = performance.now();
    if (!force && now - historyFetchAt < 1000) return;
    historyFetchAt = now;
    var list = $('history-list');
    var status = $('history-status');
    if (!Y.shellClient || !Y.shellClient.historyList ||
        !Y.shellClient.inShell()) {
      list.textContent = '';
      showStatus(status,
        'History is available inside the shell, where the open tabs are.');
      return;
    }
    if (force || !historyLoaded) showStatus(status, 'Loading history…');
    Y.shellClient.historyList().then(function (tabs) {
      historyLoaded = true;
      list.textContent = '';
      if (!Array.isArray(tabs)) {
        showStatus(status,
          'History could not be read from the shell. Refresh to try again.');
        return;
      }
      if (!tabs.length) {
        showStatus(status, 'No open tabs.');
        return;
      }
      var total = tabs.reduce(function (n, tab) {
        return n + tab.entries.length;
      }, 0);
      showStatus(status, plural(tabs.length, 'open tab', 'open tabs') +
        ', ' + plural(total, 'history entry', 'history entries') +
        ' shown (most recent 50 per tab).');
      tabs.forEach(function (tab) {
        var heading = el('h3', 'history-tab-title',
          (tab.title || tab.url) + (tab.active ? ' (active tab)' : ''));
        list.appendChild(heading);
        if (!tab.entries.length) {
          list.appendChild(el('p', 'row-desc', 'No history entries.'));
        }
        tab.entries.slice().reverse().forEach(function (entry) {
          var row = el('div', 'saved-row');
          var main = el('div', 'saved-main');
          main.appendChild(el('span', 'saved-title',
            entry.current ? 'Current page' : entry.url));
          main.appendChild(el('span', 'saved-url', entry.url));
          if (entry.truncated && !entry.current) {
            main.appendChild(el('span', 'saved-meta',
              'Address too long to jump to from here; use Back / ' +
              'Forward in that tab.'));
          }
          row.appendChild(main);
          var actions = el('span', 'saved-actions');
          if (!entry.current && !entry.truncated) {
            var go = el('button', 'btn btn-small', 'Go');
            go.type = 'button';
            go.setAttribute('aria-label', 'Go to ' + entry.url +
              ' in the tab "' + (tab.title || tab.url) + '"');
            go.addEventListener('click', function () {
              Y.shellClient.openHistory(tab.id, entry.delta);
            });
            actions.appendChild(go);
          }
          var copy = el('button', 'btn btn-small', 'Copy');
          copy.type = 'button';
          copy.setAttribute('aria-label', 'Copy address ' + entry.url);
          copy.addEventListener('click', function () {
            copyText(entry.url).then(function (copied) {
              showStatus(status, copied
                ? 'Address copied.'
                : 'Copying was refused. The address is shown in the row.');
            });
          });
          actions.appendChild(copy);
          row.appendChild(actions);
          list.appendChild(row);
        });
      });
    });
  }
  $('history-refresh').addEventListener('click', function () {
    renderHistory(true);
  });

  /* ------------------------------------------------- site and share */

  function hashParams() {
    var hash = global.location.hash.replace(/^#/, '');
    var eq = hash.indexOf('=');
    if (eq === -1) return { name: hash, value: '' };
    var value = hash.slice(eq + 1);
    try { value = decodeURIComponent(value); } catch (err) { /* as written */ }
    return { name: hash.slice(0, eq), value: value };
  }

  /* The result of deleting site data (or removing grants) stays in
   * #site-status, outside the re-rendered detail, until the site in
   * the address changes. */
  var siteStatusFor = null;
  var siteStatusText = '';

  function renderSite() {
    var params = hashParams();
    var section = $('site');
    var toc = $('toc-site');
    if (params.name !== 'site' || !params.value) {
      section.hidden = true;
      section.removeAttribute('data-available');
      if (toc) toc.hidden = true;
      return;
    }
    var origin = params.value;
    try {
      var parsed = new URL(origin);
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
          parsed.origin !== origin) throw new Error('not an origin');
    } catch (err) {
      section.hidden = true;
      section.removeAttribute('data-available');
      if (toc) toc.hidden = true;
      return;
    }
    section.hidden = false;
    section.setAttribute('data-available', 'true');
    if (toc) toc.hidden = false;
    if (siteStatusFor !== origin) {
      siteStatusFor = origin;
      siteStatusText = '';
    }
    showStatus($('site-status'), siteStatusText);
    var detail = $('site-detail');
    var focusedGrant = null;
    if (detail.contains(document.activeElement)) {
      focusedGrant = document.activeElement.getAttribute('data-grant');
    }
    detail.textContent = '';
    detail.appendChild(el('p', 'site-origin', S.displayOrigin(origin)));
    if (origin.indexOf('http://') === 0) {
      detail.appendChild(el('p', 'field-warning',
        'Warning: this site uses http://, so its connection is not encrypted.'));
    }
    var grants = S.getPermissions().filter(function (g) {
      return g.origin === origin;
    });
    detail.appendChild(el('p', 'row-desc', grants.length
      ? plural(grants.length, 'saved permission', 'saved permissions') +
        ' for this site. Each can be removed on its own, or all ' +
        'together below; the full list is under Site permissions.'
      : 'No saved permissions for this site.'));
    if (grants.length) {
      var grantList = el('div', 'permission-list');
      grants.forEach(function (grant, index) {
        var row = el('div', 'permission-row');
        var main = el('div', 'permission-main');
        main.appendChild(el('span', 'permission-feature', grantLabel(grant)));
        main.appendChild(el('span', 'permission-expiry',
          expiryText(grant.expiresAt)));
        row.appendChild(main);
        var remove = el('button', 'btn btn-small permission-remove', 'Remove');
        remove.type = 'button';
        remove.setAttribute('data-grant', String(index));
        remove.setAttribute('aria-label', 'Remove ' + grantLabel(grant) +
          ' permission for ' + S.displayOrigin(origin));
        remove.addEventListener('click', function () {
          S.revokePermission(grant.origin, grant.feature, grant.detail || null);
          siteStatusText = 'Removed the ' + grantLabel(grant) +
            ' permission for ' + S.displayOrigin(origin) +
            '. The site will ask again next time.';
          showUndo('Permission removed for ' +
            S.displayOrigin(origin) + '.', function () {
            S.restorePermissions([grant]);
          });
        });
        row.appendChild(remove);
        grantList.appendChild(row);
      });
      detail.appendChild(grantList);
    }
    var actions = el('div', 'actions');
    if (grants.length) {
      var revoke = el('button', 'btn',
        'Remove all ' + plural(grants.length, 'saved permission',
          'saved permissions'));
      revoke.type = 'button';
      revoke.addEventListener('click', function () {
        var removed = grants.slice();
        removed.forEach(function (g) {
          S.revokePermission(g.origin, g.feature, g.detail || null);
        });
        siteStatusText = 'Removed ' +
          plural(removed.length, 'saved permission', 'saved permissions') +
          ' for ' + S.displayOrigin(origin) + '.';
        showUndo('Saved permissions removed for ' +
          S.displayOrigin(origin) + '.', function () {
          S.restorePermissions(removed);
        });
        section.focus();
      });
      actions.appendChild(revoke);
    }
    var permLink = el('a', 'btn', 'All site permissions');
    permLink.href = '#permissions';
    actions.appendChild(permLink);
    var clearData = el('button', 'btn btn-danger', 'Delete site data');
    clearData.type = 'button';
    clearData.addEventListener('click', function () {
      openConfirm({
        title: 'Delete site data?',
        text: 'Delete stored data for ' + S.displayOrigin(origin) +
          '? This removes its entries in local storage, session ' +
          'storage, IndexedDB and Cache Storage that name this host, ' +
          'and its ' + plural(grants.length, 'saved permission',
            'saved permissions') + '. It cannot be undone. Cookies ' +
          'held by the proxy controller are not deleted here; they ' +
          'are cleared when the shell window closes. Other sites ' +
          'are not touched.',
        confirmLabel: 'Delete site data',
        onConfirm: function () {
          deleteSiteData(origin).then(function (result) {
            siteStatusText = 'Deleted ' +
              plural(result.items, 'stored item', 'stored items') +
              ' and ' + plural(result.permissions, 'saved permission',
                'saved permissions') + ' for ' +
              S.displayOrigin(origin) + '. Cookies held by the proxy ' +
              'controller remain until the shell window closes.';
            render();
            section.focus();
          });
        }
      });
    });
    actions.appendChild(clearData);
    detail.appendChild(actions);
    if (focusedGrant !== null) {
      var buttons = detail.querySelectorAll('.permission-remove');
      var next = buttons[Math.min(Number(focusedGrant), buttons.length - 1)];
      if (next) next.focus();
    }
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
    var items = 0;
    var permissions = 0;
    [global.localStorage, global.sessionStorage].forEach(function (storage) {
      if (!storage) return;
      try {
        var keys = [];
        for (var i = 0; i < storage.length; i++) keys.push(storage.key(i));
        keys.forEach(function (key) {
          if (!key || key.indexOf('yoroxy:') === 0) return;
          if (namesHost(key, host)) {
            storage.removeItem(key);
            items++;
          }
        });
      } catch (err) { /* storage unavailable */ }
    });
    S.getPermissions().filter(function (g) { return g.origin === origin; })
      .forEach(function (g) {
        if (S.revokePermission(g.origin, g.feature, g.detail || null)) {
          permissions++;
        }
      });
    var jobs = [];
    try {
      if (global.indexedDB && global.indexedDB.databases) {
        jobs.push(global.indexedDB.databases().then(function (dbs) {
          (dbs || []).forEach(function (db) {
            if (db.name && namesHost(db.name, host)) {
              global.indexedDB.deleteDatabase(db.name);
              items++;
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
            items++;
            return global.caches.delete(name);
          }));
        }).catch(function () {}));
      }
    } catch (err) { /* no Cache Storage */ }
    return Promise.all(jobs).then(function () {
      return { items: items, permissions: permissions };
    });
  }

  var shareShownFor = null;
  function renderShare() {
    var params = hashParams();
    var section = $('share');
    var toc = $('toc-share');
    if (params.name !== 'share' || !params.value) {
      section.hidden = true;
      section.removeAttribute('data-available');
      if (toc) toc.hidden = true;
      shareShownFor = null;
      return;
    }
    /* Only a link this app would generate is shown. */
    var expected = global.location.origin + '/#goto=';
    if (params.value.indexOf(expected) !== 0) {
      section.hidden = true;
      section.removeAttribute('data-available');
      if (toc) toc.hidden = true;
      shareShownFor = null;
      return;
    }
    section.hidden = false;
    section.setAttribute('data-available', 'true');
    if (toc) toc.hidden = false;
    if (shareShownFor !== params.value) {
      shareShownFor = params.value;
      showStatus($('share-status'), '');
      $('share-fallback').hidden = true;
      $('share-link').value = params.value;
      /* Name the destination: the link's encoded address, decoded
       * with the same codec that wrote it, shown without a password. */
      var destination = '';
      try {
        var goto = new URLSearchParams(
          new URL(params.value).hash.slice(1)).get('goto');
        var decoded = goto && Y.urlCodec ? Y.urlCodec.decode(goto) : '';
        var parsed = new URL(decoded);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          parsed.password = '';
          destination = parsed.href;
        }
      } catch (err) { /* named below as unreadable */ }
      $('share-destination').textContent = destination
        ? 'This link opens ' + destination + ' (host: ' +
          new URL(destination).hostname + ').'
        : 'The destination inside this link could not be read.';
    }
  }

  $('share-copy').addEventListener('click', function () {
    var input = $('share-link');
    copyText(input.value).then(function (copied) {
      if (copied) {
        showStatus($('share-status'), 'Link copied.');
        $('share-fallback').hidden = true;
        return;
      }
      var fallback = $('share-fallback-text');
      fallback.value = input.value;
      $('share-fallback').hidden = false;
      fallback.focus();
      fallback.select();
      showStatus($('share-status'),
        'Copying was refused. The link is selected below; press ' +
        'Ctrl+C (or Cmd+C) to copy it.');
    });
  });

  /* ------------------------------------- broken settings, export, reset */

  $('broken-copy').addEventListener('click', function () {
    var raw = S.unreadableSettings();
    if (raw == null) {
      showStatus($('broken-status'), 'There is no unreadable value now.');
      return;
    }
    copyText(raw).then(function (copied) {
      if (copied) {
        showStatus($('broken-status'), 'Unreadable value copied.');
        $('broken-fallback').hidden = true;
        return;
      }
      var field = $('broken-text');
      field.value = raw;
      $('broken-fallback').hidden = false;
      field.focus();
      field.select();
      showStatus($('broken-status'),
        'Copying was refused. The value is selected below; press ' +
        'Ctrl+C (or Cmd+C) to copy it.');
    });
  });
  $('broken-discard').addEventListener('click', function () {
    openConfirm({
      title: 'Discard the unreadable value?',
      text: 'Discard the saved settings that could not be read? ' +
        'The defaults shown here stay in use, and the unreadable ' +
        'value is gone. Copy it first if you want to keep it.',
      confirmLabel: 'Discard',
      onConfirm: function () {
        S.discardUnreadable();
        showStatus($('broken-status'), '');
        render();
        $('appearance').focus();
      }
    });
  });

  $('export-btn').addEventListener('click', function () {
    var data = S.exportData();
    var excluded = data.excludedEngines;
    delete data.excludedEngines;
    var blob = new Blob([JSON.stringify(data, null, 2)],
      { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var link = el('a');
    link.href = url;
    link.download = 'yoroxy-export.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
    showStatus($('export-status'),
      'Exported settings, ' +
      plural(data.bookmarks.length, 'bookmark', 'bookmarks') + ', ' +
      plural(data.closedTabs.length, 'closed tab', 'closed tabs') +
      (data.session
        ? ', and a saved session of ' +
          plural(data.session.tabs.length, 'tab', 'tabs')
        : '') + '.' +
      (excluded
        ? ' ' + plural(excluded, 'search engine', 'search engines') +
          ' with credentials in the URL ' +
          (excluded === 1 ? 'was' : 'were') + ' left out.'
        : ''));
  });

  $('import-file').addEventListener('change', function (ev) {
    var file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      showStatus($('export-status'),
        'That file is too large to be a Yoroxy export.');
      return;
    }
    file.text().then(function (text) {
      var data;
      try {
        data = JSON.parse(text);
      } catch (err) {
        showStatus($('export-status'), 'That file is not valid JSON.');
        return;
      }
      var checked = S.validateImport(data);
      if (!checked.ok) {
        showStatus($('export-status'),
          'Import refused: ' + checked.errors.join(' '));
        return;
      }
      var counts = checked.counts;
      openConfirm({
        title: 'Import this file?',
        text: 'Replace the current settings and saved pages with ' +
          'this file? It holds ' +
          plural(counts.customEngines, 'custom search engine',
            'custom search engines') + ', ' +
          plural(counts.permissions, 'site permission',
            'site permissions') + ', ' +
          plural(counts.bookmarks, 'bookmark', 'bookmarks') + ', ' +
          plural(counts.closedTabs, 'closed tab', 'closed tabs') +
          ' and ' + plural(counts.sessionTabs, 'saved session tab',
            'saved session tabs') + '.' +
          (checked.excludedEngines
            ? ' ' + plural(checked.excludedEngines, 'search engine',
                'search engines') + ' with credentials in the URL ' +
              'will be left out.'
            : '') +
          (checked.excludedPermissions
            ? ' ' + plural(checked.excludedPermissions,
                'site permission', 'site permissions') +
              ' that cannot be stored will be left out.'
            : '') +
          ' You can undo this.',
        confirmLabel: 'Import and replace',
        onConfirm: function () {
          var snapshot = S.snapshotData();
          S.restoreData(checked.data);
          showStatus($('export-status'), 'Import complete.');
          showUndo('Settings and saved pages imported.', function () {
            S.restoreData(snapshot);
          });
          render();
        }
      });
    }, function () {
      showStatus($('export-status'), 'That file could not be read.');
    });
  });

  function resetSummaryText() {
    var settings = S.load();
    var parts = [
      plural(settings.search.customEngines.length,
        'custom search engine', 'custom search engines'),
      plural(settings.permissions.length,
        'saved site permission', 'saved site permissions'),
      plural(S.getBookmarks().length, 'bookmark', 'bookmarks'),
      plural(S.getClosedTabs().length, 'closed tab', 'closed tabs')
    ];
    var session = S.getSession();
    parts.push(session
      ? 'a saved session of ' + plural(session.tabs.length, 'tab', 'tabs')
      : 'no saved session');
    return 'Resetting restores every setting to its default (theme, ' +
      'tab layout, tab limit, default search engine and the ' +
      'saved-pages switches) and deletes ' + parts.join(', ') +
      '. Open tabs are not closed. You can undo this.';
  }

  $('reset-btn').addEventListener('click', function () {
    openConfirm({
      title: 'Reset to defaults?',
      text: resetSummaryText(),
      confirmLabel: 'Reset',
      value: 'reset',
      onConfirm: function () {
        var snapshot = S.snapshotData();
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
        showUndo('Settings reset to defaults.', function () {
          S.restoreData(snapshot);
        });
        render();
        $('reset').focus();
      }
    });
  });

  /* -------------------------------------------------------------- render */

  function render() {
    var settings = S.load();
    renderAppearance(settings);
    renderFeatures(settings);
    renderSaved();
    renderHistory(false);
    renderSite();
    renderShare();
    engineView.render(settings);
    renderPermissions(settings);
    $('storage-warning').hidden = S.isPersistent();
    var customCount = settings.search.customEngines.length;
    var atCap = customCount >= C.MAX_CUSTOM_ENGINES;
    var capNotice = $('engine-cap-notice');
    capNotice.hidden = false;
    capNotice.textContent = atCap
      ? 'The limit of ' + C.MAX_CUSTOM_ENGINES + ' custom search engines ' +
        'is reached. Delete one before adding another.'
      : customCount + ' of ' + C.MAX_CUSTOM_ENGINES +
        ' custom search engines used; ' +
        plural(C.MAX_CUSTOM_ENGINES - customCount, 'more can',
          'more can') + ' be added.';
    addName.disabled = atCap;
    addUrl.disabled = atCap;
    addForm.querySelector('button[type="submit"]').disabled = atCap;
    $('add-clear').disabled = atCap;
    var info = S.storageInfo();
    $('storage-info').textContent = info.persistent
      ? 'Settings are saved in this browser, on this site.'
      : 'Settings are kept in memory for this session only and will ' +
        'be lost when the shell closes. The browser would not let ' +
        'this site save them.';
    $('about-version').textContent = 'Yoroxy ' + C.APP_VERSION;
    $('reset-summary').textContent = resetSummaryText();
    applySettingsSearch();
  }

  function scrollToHash() {
    var id = hashParams().name;
    var known = ['appearance', 'search', 'permissions', 'about', 'features',
      'bookmarks', 'closed-tabs', 'session', 'history', 'site', 'share',
      'shortcuts', 'reset'];
    if (known.indexOf(id) === -1) return;
    /* Following a link to a section is not a search: a filter left
     * over from searching must not hide the section asked for. */
    clearSettingsSearch();
    renderSite();
    renderShare();
    var target = document.getElementById(id);
    if (!target || target.hidden) return;
    target.scrollIntoView({ block: 'start' });
    target.focus({ preventScroll: true });
  }

  /* Search settings: sections whose text (or a synonym for it) does
   * not match are hidden until the search is cleared. Site and Share
   * take part while they are available for their own addresses. */
  var SECTION_KEYWORDS = {
    appearance: 'theme dark light system color colour layout vertical horizontal tabs limit maximum',
    search: 'engine google duckduckgo bing startpage brave yahoo query default',
    features: 'opt-in save stored bookmarks closed session restore privacy',
    bookmarks: 'star saved favorites favourites',
    'closed-tabs': 'reopen restore closed recently',
    session: 'restore previous tabs startup reopen',
    history: 'visited pages back forward entries',
    permissions: 'camera microphone location allow always grant site feature expiry',
    site: 'data delete cookies storage origin permissions',
    share: 'link copy send invite goto',
    shortcuts: 'keyboard keys alt hotkeys',
    about: 'version storage export import backup discord community help',
    reset: 'defaults erase clear delete restore factory'
  };
  var SYNONYMS = {
    dark: ['theme'], light: ['theme'], colour: ['theme', 'color'],
    color: ['theme'], favourites: ['bookmarks'], favorites: ['bookmarks'],
    backup: ['export'], restore: ['session', 'closed'],
    erase: ['reset', 'delete'], wipe: ['reset', 'delete'],
    privacy: ['permissions', 'saved'], cookies: ['site', 'data'],
    keys: ['shortcuts', 'keyboard'], hotkeys: ['shortcuts']
  };
  var searchInput = $('settings-search');

  function sectionMatches(section, query) {
    if (!query) return true;
    var haystack = (section.textContent + ' ' +
      (SECTION_KEYWORDS[section.id] || '')).toLowerCase();
    return query.split(/\s+/).every(function (term) {
      if (haystack.indexOf(term) !== -1) return true;
      var synonyms = SYNONYMS[term] || [];
      return synonyms.some(function (synonym) {
        return haystack.indexOf(synonym) !== -1;
      });
    });
  }

  function applySettingsSearch() {
    var query = searchInput.value.trim().toLowerCase();
    var shown = 0;
    document.querySelectorAll('.sections > .section').forEach(function (section) {
      if ((section.id === 'site' || section.id === 'share') &&
          !section.hasAttribute('data-available')) {
        section.hidden = true;
        return;
      }
      var match = sectionMatches(section, query);
      section.hidden = !match;
      if (match) shown++;
    });
    $('settings-no-results').hidden = shown !== 0;
    $('settings-search-clear').hidden = !searchInput.value;
  }

  function clearSettingsSearch() {
    if (!searchInput.value) return;
    searchInput.value = '';
    applySettingsSearch();
  }

  searchInput.addEventListener('input', applySettingsSearch);
  searchInput.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && searchInput.value) {
      ev.preventDefault();
      ev.stopPropagation();
      clearSettingsSearch();
    }
  });
  $('settings-search-clear').addEventListener('click', function () {
    clearSettingsSearch();
    searchInput.focus();
  });
  $('settings-no-results-clear').addEventListener('click', function () {
    clearSettingsSearch();
    searchInput.focus();
  });

  Y.pages.initDiscordLink($('discord-link'));
  S.onChange(render);
  global.addEventListener('hashchange', scrollToHash);
  render();
  scrollToHash();
})(window);
