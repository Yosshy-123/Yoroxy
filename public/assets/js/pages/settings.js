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
      'ask next time; resetting to defaults removes them all.';
    section.appendChild(desc);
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
      S.clearPermissions();
      section.focus();
    });
    actions.appendChild(clear);
    section.appendChild(actions);
    var about = $('about');
    about.parentNode.insertBefore(section, about);
    return { section: section, list: list, empty: empty, clear: clear };
  }

  var permissionsView = buildPermissionsSection();
  var permissionsSignature = null;

  function renderPermissions(settings) {
    var grants = settings.permissions || [];
    var signature = JSON.stringify(grants);
    if (signature === permissionsSignature) return;
    permissionsSignature = signature;
    permissionsView.empty.hidden = grants.length > 0;
    permissionsView.list.hidden = grants.length === 0;
    permissionsView.clear.disabled = grants.length === 0;
    permissionsView.list.textContent = '';
    grants.forEach(function (grant, index) {
      var row = document.createElement('div');
      row.className = 'permission-row';
      row.setAttribute('data-origin', grant.origin);
      row.setAttribute('data-feature', grant.feature);
      var main = document.createElement('div');
      main.className = 'permission-main';
      var origin = document.createElement('span');
      origin.className = 'permission-origin';
      origin.textContent = grant.origin;
      var feature = document.createElement('span');
      feature.className = 'permission-feature';
      feature.textContent = FEATURE_LABELS[grant.feature] || grant.feature;
      main.appendChild(origin);
      main.appendChild(feature);
      row.appendChild(main);
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn-small permission-remove';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label',
        'Remove ' + feature.textContent + ' permission for ' + grant.origin);
      remove.addEventListener('click', function () {
        S.revokePermission(grant.origin, grant.feature);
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
  }

  /* --------------------------------------------------------------- reset */

  var dialog = $('reset-dialog');

  $('reset-btn').addEventListener('click', function () {
    if (dialog.open) return;
    /* returnValue survives closing: clear it, or dismissing the dialog
     * (Escape) after an earlier reset would read as another reset. */
    dialog.returnValue = '';
    dialog.showModal();
  });

  dialog.addEventListener('close', function () {
    if (dialog.returnValue === 'reset') doReset();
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
