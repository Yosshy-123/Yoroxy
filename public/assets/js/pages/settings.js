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

  var engineView = View.create({ listEl: listEl, showNotice: showNotice, rerender: function () { render(); } });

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
  /* Labels for the 26 permission features defined in common/config.js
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
    'persistent-storage': 'Persistent storage'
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
      'listed feature without asking again. Removing a grant makes the site ' +
      'ask next time; it does not stop a camera, microphone or screen-share ' +
      'stream that is already running. Resetting to defaults removes them all.';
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

  function renderPermissions(settings) {
    var grants = settings.permissions || [];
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
    permissionsView.cap.textContent = grants.length >= max
      ? 'The limit of ' + max + ' saved permissions is reached. ' +
        '"Always allow" will not be saved for new sites until one is removed.'
      : grants.length + ' of ' + max + ' saved permissions used.';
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
      if (grant.origin.indexOf('http://') === 0) {
        var insecure = document.createElement('span');
        insecure.className = 'permission-warning';
        insecure.textContent = 'Warning: this site uses http://, so its ' +
          'connection is not encrypted.';
        main.appendChild(insecure);
      }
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
      S.clearPermissions();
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
    var id = global.location.hash.replace(/^#/, '');
    if (id !== 'appearance' && id !== 'search' && id !== 'permissions' && id !== 'about') return;
    var target = document.getElementById(id);
    if (!target) return;
    target.scrollIntoView({ block: 'start' });
    /* Keyboard and assistive-technology focus follows the jump. */
    target.focus({ preventScroll: true });
  }

  Y.pages.initDiscordLink($('discord-link'));
  S.onChange(render);
  global.addEventListener('hashchange', scrollToHash);
  render();
  scrollToHash();
})(window);
