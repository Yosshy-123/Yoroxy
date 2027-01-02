/*
 * Settings page (yoroxy://settings, with sub-pages
 * yoroxy://settings/appearance, /search, /content, /shortcuts
 * and /reset naming the section to open at): appearance, search
 * engines, the session-restore switch, site permissions and site
 * data, share links, keyboard shortcuts, export and import, and
 * reset. History, bookmarks, downloads and version information
 * are their own pages. Engine rows are rendered by
 * settings-engine-view.js; shared page wiring is in
 * internal-common.js.
 *
 * All changes are saved and applied immediately (through
 * SettingsStore); only adding / editing a custom search engine
 * uses an explicit button.
 */
(function (global) {
  'use strict';

  var Y = global.Yoroxy;
  var C = Y.config;
  var S = Y.settings;
  var P = Y.internalPage;
  var View = Y.settingsEngineView;
  var showError = View.showError;
  var setInvalid = View.setInvalid;
  var $ = P.$;
  var el = P.el;
  var plural = P.plural;
  var copyText = P.copyText;
  var showStatus = P.showStatus;
  var openConfirm = P.openConfirm;
  var showUndo = P.showUndo;

  P.initNav('settings');
  P.initUndo();

  /* "Expires in 12 days (3 Jan 2027)" / "Expires today" for a
   * grant's expiry, counted in calendar days so the count and
   * the date beside it name the same day: an expiry tomorrow
   * evening is tomorrow, however many hours stand before it. */
  function expiryText(expiresAt) {
    if (!expiresAt) return 'No expiry';
    var startOfDay = function (time) {
      var day = new Date(time);
      day.setHours(0, 0, 0, 0);
      return day.getTime();
    };
    var days = Math.round(
      (startOfDay(expiresAt) - startOfDay(Date.now())) /
        (24 * 60 * 60 * 1000));
    var date = new Date(expiresAt).toLocaleDateString();
    if (days <= 0) return 'Expires today (' + date + ')';
    if (days === 1) return 'Expires tomorrow (' + date + ')';
    return 'Expires in ' + days + ' days (' + date + ')';
  }

  /* What a site-data deletion left behind, in the words every
   * deletion entry reports it in: databases still in use (with
   * who releases them, where the entry names that) and items
   * that could not be deleted. `releases` is the releasing
   * subject and verb ('the site releases'), or null where the
   * report does not name one. */
  function deletionRemainder(result, releases) {
    return (result.blocked
      ? ' ' + plural(result.blocked, 'database', 'databases') +
        ' could not be deleted yet (still in use)' +
        (releases
          ? '; deletion finishes when ' + releases + ' ' +
            (result.blocked === 1 ? 'it.' : 'them.')
          : '.')
      : '') +
      (result.failures
        ? ' ' + plural(result.failures, 'item', 'items') +
          ' could not be deleted (refused, or could not ' +
          'be listed).'
        : '');
  }

  /* The deletion report for a scope ('every site', a host, an
   * origin as displayed), remainder included. */
  function deletedSiteDataText(result, scope, releases) {
    return 'Deleted ' +
      plural(result.items, 'stored item', 'stored items') +
      ', ' + plural(result.cookies, 'cookie', 'cookies') +
      ' in this window and ' +
      plural(result.permissions, 'saved permission',
        'saved permissions') + ' for ' + scope + '.' +
      deletionRemainder(result, releases);
  }

  /* The undo of a permission removal. Restoring can fail in part
   * - a grant expired while the undo was offered, or other grants
   * filled the cap - and then the section the removal was made
   * from names how much could not be put back instead of the
   * undo silently doing less than it said. Grants already back
   * are restored, not failures. */
  function undoPermissions(grants, fromSiteSection) {
    var result = S.restorePermissions(grants);
    if (!result.missing && result.persisted) return;
    if (!result.missing) {
      var unsaved = 'Undo restored the permissions in this ' +
        'window only: the change could not be saved to storage.';
      if (fromSiteSection) {
        var unsavedOrigin = grants[0].origin;
        if (currentSiteOrigin() === unsavedOrigin) {
          siteStatusFor = unsavedOrigin;
          siteStatusText = unsaved;
          siteStatusFailed = true;
          showStatus($('site-status'), unsaved, true);
        } else {
          pendingSiteStatus = { origin: unsavedOrigin,
            text: unsaved, failed: true };
        }
      } else {
        showStatus(permissionsView.status, unsaved, true);
      }
      return;
    }
    var message = result.restored
      ? 'Undo restored ' + result.restored + ' of ' +
        (result.restored + result.missing) + ' permissions; ' +
        plural(result.missing, 'permission', 'permissions') +
        ' could not be restored.'
      : 'The removed ' +
        (grants.length === 1 ? 'permission' : 'permissions') +
        ' could not be restored.';
    if (fromSiteSection) {
      /* The undo can be pressed after the address has moved to
       * another site (or away): the report belongs to the site
       * the grants were removed from, so it is shown there -
       * now if that site is the one in the address, as an
       * unread result when it is shown again otherwise - and
       * never under whichever site stands there instead. */
      var origin = grants[0].origin;
      if (currentSiteOrigin() === origin) {
        siteStatusFor = origin;
        siteStatusText = message;
        siteStatusFailed = true;
        showStatus($('site-status'), message, true);
      } else {
        pendingSiteStatus = { origin: origin, text: message,
          failed: true };
      }
    } else {
      showStatus(permissionsView.status, message, true);
    }
  }

  /* ------------------------------------- unreadable saved settings */

  /* The standing saved data, named with its readable counts, for
   * every confirmation that replaces an unreadable settings
   * value: the session gate is unknown while it stands, so a
   * readable list is live data to name and keep, not an empty
   * list under a shut gate. Empty when nothing stands. */
  function standingDataParts() {
    var parts = [];
    LISTS.forEach(function (feature) {
      /* Folders alone are standing data too. */
      var count = feature === 'bookmarks'
        ? S.getBookmarkNodes().length
        : S.featureCount(feature);
      var unreadable = S.unreadableList(feature) !== null;
      var access = S.listAccessUnreadable(feature);
      if (!count && !unreadable && !access) return;
      parts.push((count ? featureDataText(feature,
          S.featureCount(feature)) : '') +
        (count && (unreadable || access) ? ' and ' : '') +
        (unreadable
          ? 'an unreadable saved value for ' + FEATURE_NAMES[feature]
          : access
            ? 'saved data for ' + FEATURE_NAMES[feature] +
              ' that cannot be read from storage'
            : ''));
    });
    return parts;
  }

  function unreadableReplaceText() {
    var parts = standingDataParts();
    return 'Saved settings could not be read. This discards the ' +
      'unreadable value and saves the defaults shown here ' +
      'instead. ' +
      (parts.length
        ? 'Saved data that can still be read is kept (' +
          parts.join(', ') + '), and session restore is on in ' +
          'the defaults so a standing session is not deleted ' +
          'as stale. '
        : '') +
      'This cannot be undone.' +
      (S.unreadableSettings() !== null
        ? ' Copy the unreadable value from the warning banner ' +
          'first if you want to keep it.'
        : ' The saved value cannot be read from storage, so ' +
          'there is nothing to copy out first.');
  }

  /* A setting change while the saved settings cannot be read:
   * the store refuses to save over the unreadable value, so the
   * change is asked first, naming the standing data it keeps,
   * and only then applied over the defaults. Cancelling leaves
   * the unreadable value and every list exactly as they stand;
   * the control is rendered back to the defaults in use while
   * the confirmation waits. */
  function applySettingChange(apply) {
    if (!S.loadError()) {
      apply();
      return;
    }
    openConfirm({
      danger: true,
      title: 'Replace the unreadable settings?',
      text: unreadableReplaceText,
      confirmLabel: 'Discard and apply',
      onConfirm: function () {
        if (S.loadError()) S.discardUnreadable();
        apply();
        render();
      }
    });
    render();
  }

  /* ------------------------------------------------------------ appearance */

  function renderAppearance(settings) {
    document.querySelectorAll('input[name="tab-layout"]').forEach(function (radio) {
      radio.checked = radio.value === settings.tabLayout;
    });
    document.querySelectorAll('input[name="theme"]').forEach(function (radio) {
      radio.checked = radio.value === settings.theme;
    });
  }

  document.querySelectorAll('input[name="tab-layout"]').forEach(function (radio) {
    radio.addEventListener('change', function () {
      if (radio.checked) {
        applySettingChange(function () { S.setTabLayout(radio.value); });
      }
    });
  });
  document.querySelectorAll('input[name="theme"]').forEach(function (radio) {
    radio.addEventListener('change', function () {
      if (radio.checked) {
        applySettingChange(function () { S.setTheme(radio.value); });
      }
    });
  });

  /* --------------------------------------------------------------- engines */

  var noticeEl = $('engine-notice');
  function showNotice(message, actionLabel, action, failed) {
    /* Replacing the notice removes its action button: if that
     * button held the focus (Make it the default, just pressed),
     * hand focus to the new action, or to the section when the
     * new notice has none, instead of dropping it to the body. */
    var hadFocus = noticeEl.contains(document.activeElement);
    noticeEl.textContent = '';
    noticeEl.hidden = !message;
    noticeEl.classList.toggle('is-error', !!failed && !!message);
    noticeEl.setAttribute('role',
      failed && message ? 'alert' : 'status');
    var btn = null;
    if (message) {
      noticeEl.appendChild(document.createTextNode(message));
      if (actionLabel && action) {
        btn = el('button', 'btn btn-small notice-action', actionLabel);
        btn.type = 'button';
        btn.addEventListener('click', action);
        noticeEl.appendChild(btn);
      }
    }
    if (hadFocus) {
      if (btn) btn.focus();
      else $('search').focus();
    }
  }

  var engineView = View.create({
    listEl: $('engine-list'),
    showNotice: showNotice,
    applyChange: applySettingChange,
    rerender: function () { render(); },
    onDeleted: function (engine, wasDefault, index) {
      showUndo('Search engine "' + engine.name + '" deleted.', function () {
        /* Restoring can fail - the name was taken again, or the
         * list filled meanwhile - or land in this window only,
         * and then the notice says which instead of the undo
         * silently doing nothing or claiming a save. */
        var restored = S.restoreEngine(engine, wasDefault, index);
        if (restored !== 'restored') {
          showNotice(restored === 'restored-unsaved'
            ? 'Search engine "' + engine.name +
              '" restored in this window only: the change ' +
              'could not be saved to storage.'
            : 'Search engine "' + engine.name +
              '" could not be restored.', null, null, true);
        }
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
  /* Any field's change takes the refusal down, as in the
   * edit form and the bookmark editors. */
  [addName, addUrl].forEach(function (field) {
    field.addEventListener('input', function () {
      showError($('add-name-error'), '');
      showError($('add-url-error'), '');
      showError($('add-general-error'), '');
      setInvalid(addName, false);
      setInvalid(addUrl, false);
    });
  });

  addForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    applySettingChange(submitAddEngine);
  });

  function submitAddEngine() {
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
      showNotice('Search engine "' + engine.name + '" added. ' +
        (res.persisted === false
          ? 'It could not be saved to storage, so it stands ' +
            'in this window only. '
          : ''),
        'Make it the default', function () {
          /* Through applySettingChange, as every other
           * setting change here: while the saved settings
           * cannot be read the store refuses the save, and
           * claiming the engine is now the default over
           * that refusal would name a change that never
           * landed. The notice then says what stands: the
           * engine is the default (saved, or in this window
           * only), or it could not be made the default at
           * all (deleted meanwhile, say). */
          applySettingChange(function () {
            var madeDefault = S.setDefaultEngine(engine.id);
            var isDefault =
              S.load().search.defaultEngineId === engine.id;
            showNotice(isDefault
              ? '"' + engine.name + '" is now the ' +
                'default search engine.' + (madeDefault ? '' :
                  ' The change could not be saved to storage.')
              : '"' + engine.name + '" could not be made ' +
                'the default search engine.',
              null, null, !madeDefault || !isDefault);
          });
        }, res.persisted === false);
      /* Adding the engine that reaches the cap disables the add
       * form in the render the addition caused: focus goes to
       * the notice's action instead of the disabled field. */
      var noticeAction = noticeEl.querySelector('.notice-action');
      if (!addName.disabled) addName.focus();
      else if (noticeAction) noticeAction.focus();
      else $('search').focus();
    } else if (res.errors.name) {
      addName.focus();
    } else if (res.errors.template) {
      addUrl.focus();
    } else if (res.errors.general) {
      $('add-general-error').focus();
    }
  }

  /* -------------------------------------------------- site permissions */

  /*
   * The permanent grants ("Always allow") live in the settings, so they
   * are listed and removed here. The section is built by script: the
   * grants it shows come from the store, not the page markup. It
   * sits before Site settings and data, under
   * yoroxy://settings/content.
   */
  /* Labels for the 31 permission features defined in common/config.js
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
    'file-system-access': 'File picker access',
    'gamepad': 'Gamepads',
    'otp-credentials': 'One-time codes',
    'identity-credentials-get': 'Federated sign-in',
    'device-enumeration': 'Media device list'
  };

  /* The form of the feature a grant covers, when it names one
   * (common/permission-detail.js): two grants for one feature are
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
        ? 'for ' + Y.originDisplay.displayOrigin(detail.storageAccessFor)
        : 'for an unnamed site');
    }
    if ('all' in detail) parts.push(detail.all ? 'all sites' : 'this site only');
    if ('keyboardLock' in detail) parts.push('keyboard lock');
    if ('fileSystemAccess' in detail) {
      parts.push(detail.fileSystemAccess === 'readwrite'
        ? 'file system read and write' : 'file system read only');
    }
    if ('filePickerAccess' in detail) {
      parts.push(detail.filePickerAccess === 'readwrite'
        ? 'file picker read and write' : 'file picker read only');
    }
    if ('applePay' in detail) parts.push('Apple Pay');
    if ('paymentMethods' in detail) {
      parts.push('payment methods hosted by ' +
        detail.paymentMethods.map(function (origin) {
          return Y.originDisplay.displayOrigin(origin);
        }).join(', '));
    }
    if ('identityProviders' in detail) {
      parts.push(detail.identityProviders.length
        ? 'identity provider ' +
          detail.identityProviders.map(function (origin) {
            return Y.originDisplay.displayOrigin(origin);
          }).join(', ')
        : 'no valid identity provider named');
    }
    return parts.length ? ' (' + parts.join('; ') + ')' : '';
  }

  /* Whether the grant a Remove button names still stands: it
   * may have been removed in another window since the list was
   * drawn, and removing it again must not offer an Undo that
   * would put back a grant this press never removed. */
  function grantStanding(grant) {
    return !!Y.permissionDetail.findGrant(S.getPermissions(),
      grant.origin, grant.feature, grant.detail || null);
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
    filter.autocomplete = 'off';
    filter.spellcheck = false;
    filter.placeholder = 'Search by site or feature';
    filter.setAttribute('aria-label', 'Search saved permissions');
    filter.addEventListener('input', function () {
      permissionFilter = filter.value.trim().toLowerCase();
      permissionFilterText = filter.value.trim();
      permissionsSignature = null;
      renderPermissions(S.load());
    });
    filter.addEventListener('keydown', function (ev) {
      if (ev.isComposing || ev.keyCode === 229) return;
      /* Plain Escape only: a modified Escape is not this field's. */
      if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey && !ev.shiftKey && filter.value) {
        ev.preventDefault();
        ev.stopPropagation();
        filter.value = '';
        permissionFilter = '';
        permissionFilterText = '';
        permissionsSignature = null;
        renderPermissions(S.load());
      }
    });
    filterRow.appendChild(filter);
    var clearFilter = el('button', 'btn btn-small', 'Clear search');
    clearFilter.type = 'button';
    clearFilter.id = 'permission-filter-clear';
    clearFilter.hidden = true;
    clearFilter.addEventListener('click', function () {
      filter.value = '';
      permissionFilter = '';
      permissionFilterText = '';
      permissionsSignature = null;
      renderPermissions(S.load());
      filter.focus();
    });
    filterRow.appendChild(clearFilter);
    var prune = el('button', 'btn btn-small btn-danger', 'Remove expired');
    prune.type = 'button';
    prune.id = 'permission-prune';
    prune.addEventListener('click', function () {
      if (!S.countExpiredPermissions()) return;
      openConfirm({
        danger: true,
        title: 'Remove expired permissions?',
        text: function () {
          return 'Remove ' +
            plural(S.countExpiredPermissions(),
              'expired permission', 'expired permissions') +
            ' from storage? They no longer apply, and this ' +
            'cannot be undone.';
        },
        confirmLabel: 'Remove expired',
        onConfirm: function () {
          var removedCount = S.pruneExpiredPermissions();
          showStatus(status, removedCount
            ? plural(removedCount, 'expired permission',
                'expired permissions') + ' removed.' +
              (S.isPersistent() ? '' :
                ' The change could not be saved to storage.')
            : S.countExpiredPermissions()
              ? 'The expired permissions could not be removed: ' +
                'the saved settings could not be read, so ' +
                'nothing was changed.'
              : 'No expired permissions.',
            (!!removedCount && !S.isPersistent()) ||
              (!removedCount && !!S.countExpiredPermissions()));
          permissionsSignature = null;
          render();
        }
      });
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
        danger: true,
        title: 'Remove all site permissions?',
        text: function () {
          return 'Remove all ' +
            plural(S.getPermissions().length, 'saved site permission',
              'saved site permissions') +
            '? This removes every grant, including any the search ' +
            'above is hiding. Sites will ask again next time. ' +
            'You can undo this.';
        },
        confirmLabel: 'Remove all',
        onConfirm: function () {
          var removed = S.getPermissions();
          if (!removed.length) {
            /* Removed elsewhere while the confirmation
             * stood: this press removed nothing, so no Undo
             * stands for it. */
            showStatus(status,
              'All saved site permissions were already removed.',
              false);
            permissionsSignature = null;
            render();
            permissionsView.section.focus();
            return;
          }
          var cleared = S.clearPermissions();
          showUndo('All saved site permissions removed.' +
            (cleared ? '' :
              ' The removal could not be saved to storage, ' +
              'so the grants may return when this window closes.'),
            function () {
            undoPermissions(removed, false);
          });
          permissionsView.section.focus();
        }
      });
    });
    actions.appendChild(clear);
    section.appendChild(actions);
    /* Storage a sandboxed or origin-less document saved belongs
     * to no site, so no site's detail page can be its way in:
     * this entry stands whether or not any permission is saved,
     * and deleting through it touches no site's own data,
     * cookies or permissions (deleteSiteData with no host) -
     * but the cookie database, storage buckets and legacy
     * file-system entries an earlier version saved were never
     * separated by site, so they are deleted whole, for every
     * site, and the description says so before the confirmation
     * is reached. */
    var opaqueDesc = el('p', 'row-desc',
      'Storage saved by sandboxed or origin-less documents ' +
      'belongs to no site. Delete it here; a cookie database, ' +
      'storage buckets and legacy file-system entries an ' +
      'earlier version saved are deleted whole for every site ' +
      'too, as none was separated by site. No site\'s own ' +
      'data, cookies or saved permissions are touched.');
    opaqueDesc.id = 'opaque-delete-desc';
    section.appendChild(opaqueDesc);
    var opaqueActions = el('div', 'actions');
    var opaqueDelete = el('button', 'btn btn-danger',
      'Delete sandboxed site data');
    opaqueDelete.type = 'button';
    opaqueDelete.id = 'opaque-delete';
    opaqueDelete.setAttribute('aria-describedby', 'opaque-delete-desc');
    opaqueDelete.setAttribute('data-action', 'delete-opaque-data');
    opaqueDelete.addEventListener('click', function () {
      openConfirm({
        danger: true,
        title: 'Delete sandboxed site data?',
        text: 'Delete stored data saved by sandboxed or ' +
          'origin-less documents? This removes their entries ' +
          'in local storage, session storage, IndexedDB and ' +
          'Cache Storage and their origin-private file system ' +
          'directories and files. A sandboxed frame still ' +
          'open in any Yoroxy window loses that storage. ' +
          'A cookie ' +
          'database, storage buckets and legacy file-system ' +
          'entries an earlier version saved are deleted ' +
          'whole, for every site: ' +
          'none of them was separated by site, so none can be ' +
          'attributed to one site alone. No site\'s own data, ' +
          'cookies or saved permissions are touched. Session ' +
          'storage in another Yoroxy window is not touched. ' +
          'It cannot be undone.',
        confirmLabel: 'Delete sandboxed site data',
        onConfirm: function () {
          deleteSiteData(null).then(function (result) {
            showStatus(status, 'Deleted ' +
              plural(result.items, 'stored item', 'stored items') +
              ' saved by sandboxed or origin-less documents.' +
              deletionRemainder(result, 'the document releases'),
              !!(result.failures || result.blocked));
          });
        }
      });
    });
    opaqueActions.appendChild(opaqueDelete);
    section.appendChild(opaqueActions);
    /* Every site with data this page can name, and deleting all
     * of it: a forgotten host's storage was reachable only from
     * that site's own detail page, and nothing freed the quota
     * it held. The list is derived from the storage namespaces,
     * the origin-private directories and the saved permissions
     * (sitesWithData); a site holding only cookies is not in
     * it, as the cookie jar cannot be listed, but deleting all
     * site data deletes its cookies too. */
    var sitesHeading = el('h3', 'permission-site', 'Sites with data');
    section.appendChild(sitesHeading);
    var sitesList = el('div', 'permission-list');
    sitesList.id = 'sites-with-data';
    section.appendChild(sitesList);
    var sitesActions = el('div', 'actions');
    var deleteAll = el('button', 'btn btn-danger',
      'Delete all site data');
    deleteAll.type = 'button';
    deleteAll.id = 'delete-all-site-data';
    deleteAll.addEventListener('click', function () {
      openConfirm({
        danger: true,
        title: 'Delete all site data?',
        text: function () {
          return 'Delete stored data for every site? This ' +
            'removes every site\'s entries in local storage, ' +
            'session storage, IndexedDB and Cache Storage, ' +
            'every origin-private file system entry, all ' +
            'cookies held by the proxy controller (in other ' +
            'Yoroxy windows too) and all ' +
            plural(S.getPermissions().length, 'saved permission',
              'saved permissions') +
            '. Storage saved by sandboxed or origin-less ' +
            'documents, and a cookie database, storage buckets ' +
            'and legacy file-system entries an earlier version ' +
            'saved, are deleted whole too. This window\'s zoom ' +
            'levels and site mutes are cleared; another ' +
            'window\'s are not, and session storage in another ' +
            'Yoroxy window is not touched. Settings, bookmarks, ' +
            'closed tabs, the saved session and downloads are ' +
            'not deleted. It cannot be undone.';
        },
        confirmLabel: 'Delete all site data',
        onConfirm: function () {
          deleteSiteData(null, true).then(function (result) {
            showStatus(status,
              deletedSiteDataText(result, 'every site',
                'the sites release'),
              !!(result.failures || result.blocked));
            refreshSites(true);
            render();
          });
        }
      });
    });
    sitesActions.appendChild(deleteAll);
    section.appendChild(sitesActions);
    var site = $('site');
    site.parentNode.insertBefore(section, site);
    return {
      section: section, list: list, empty: empty, clear: clear,
      cap: cap, status: status, prune: prune, clearFilter: clearFilter,
      filter: filter, tools: filterRow, actions: actions,
      sitesList: sitesList
    };
  }

  var permissionsView = buildPermissionsSection();
  var permissionsSignature = null;
  var permissionFilter = '';
  var permissionFilterText = '';

  function renderPermissions(settings) {
    var all = settings.permissions || [];
    var grants = all.filter(function (grant) {
      if (!permissionFilter) return true;
      var haystack = (grant.origin + ' ' + Y.originDisplay.displayOrigin(grant.origin) +
        ' ' + grant.feature + ' ' + grantLabel(grant)).toLowerCase();
      /* Every word must match, as in the other searches: a
       * site word and a feature word together narrow to both. */
      return permissionFilter.split(/\s+/).every(function (term) {
        return haystack.indexOf(term) !== -1;
      });
    });
    var expired = S.countExpiredPermissions();
    /* The day stands in the signature: an expiry counted in
     * calendar days reads differently after midnight, and a
     * render that day must not be skipped as unchanged. */
    var signature = JSON.stringify(grants) + '|' + all.length + '|' +
      expired + '|' + permissionFilterText + '|' +
      new Date().toDateString();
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
    } else if (focused === permissionsView.prune ||
        focused === permissionsView.filter ||
        focused === permissionsView.clearFilter) {
      /* The tools row hides when no grant is left, and Remove
       * expired hides and disables itself once none are expired
       * (its own press included): either would drop the focus
       * standing on it to the page body. */
      focusKey = 'tools';
    }
    permissionsSignature = signature;
    permissionsView.empty.hidden = grants.length > 0;
    permissionsView.empty.textContent = all.length === 0
      ? 'No saved permissions.'
      : 'No saved permission matches "' + permissionFilterText + '". ' +
        'Clear the search to see all ' + all.length + '.';
    permissionsView.list.hidden = grants.length === 0;
    /* Remove all acts on every grant, so its state follows the total,
     * never the filtered count. */
    /* The tools stand while expired grants remain stored, even
     * with no live grant to list: Remove expired is their way
     * out. The filter itself has nothing to filter then. */
    permissionsView.tools.hidden = all.length === 0 && expired === 0;
    permissionsView.filter.hidden = all.length === 0;
    permissionsView.actions.hidden = all.length === 0;
    permissionsView.clear.disabled = all.length === 0;
    permissionsView.clear.textContent = all.length
      ? 'Remove all (' + all.length + ')' : 'Remove all';
    permissionsView.prune.hidden = expired === 0;
    permissionsView.prune.disabled = expired === 0;
    permissionsView.prune.textContent = expired
      ? 'Remove expired (' + expired + ')' : 'Remove expired';
    permissionsView.clearFilter.hidden =
      !permissionFilter || all.length === 0;
    var max = Y.settingsSchema.MAX_PERMISSIONS;
    permissionsView.cap.hidden = all.length < max;
    permissionsView.cap.textContent = all.length >= max
      ? 'The limit of ' + max + ' saved permissions is reached. ' +
        '"Always allow" will not be saved for new sites until one is removed.'
      : '';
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
        Y.originDisplay.displayOrigin(origin));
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
        var remove = el('button', 'btn btn-small btn-danger permission-remove', 'Remove');
        remove.type = 'button';
        remove.setAttribute('aria-label',
          'Remove ' + grantLabel(grant) + ' permission for ' +
          Y.originDisplay.displayOrigin(grant.origin));
        remove.addEventListener('click', function () {
          if (!grantStanding(grant)) {
            showStatus(permissionsView.status,
              'That permission was already removed for ' +
              Y.originDisplay.displayOrigin(grant.origin) + '.',
              false);
            permissionsSignature = null;
            renderPermissions(S.load());
          } else {
            var revoked = S.revokePermission(
              grant.origin, grant.feature, grant.detail || null);
            showUndo('Permission removed for ' +
              Y.originDisplay.displayOrigin(grant.origin) + '.' +
              (revoked ? '' :
                ' The removal could not be saved to storage, ' +
                'so the grant may return when this window closes.'),
              function () {
                undoPermissions([grant], false);
              });
          }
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
      if (!permissionsView.clear.disabled &&
          !permissionsView.actions.hidden) permissionsView.clear.focus();
      else permissionsView.section.focus();
    } else if (focusKey === 'tools') {
      if (permissionsView.tools.hidden) {
        permissionsView.section.focus();
      } else if (focused === permissionsView.prune &&
          (permissionsView.prune.hidden ||
            permissionsView.prune.disabled)) {
        /* The filter beside it is the nearest surviving control. */
        if (!permissionsView.filter.hidden) permissionsView.filter.focus();
        else permissionsView.section.focus();
      } else if ((focused === permissionsView.clearFilter &&
            permissionsView.clearFilter.hidden) ||
          (focused === permissionsView.filter &&
            permissionsView.filter.hidden)) {
        /* No live grant is left to filter; Remove expired, while
         * it stands, is the surviving control in the row. */
        if (!permissionsView.filter.hidden) permissionsView.filter.focus();
        else if (!permissionsView.prune.hidden &&
            !permissionsView.prune.disabled) permissionsView.prune.focus();
        else permissionsView.section.focus();
      }
      /* Otherwise the control standing focused is still shown:
       * the render did not rebuild it, so focus never left it. */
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

  /* The hosts with data this page can name: the namespace
   * prefix of a local/session storage key, an IndexedDB or
   * Cache Storage name, an origin-private directory, or a
   * saved permission. A site holding only cookies cannot be
   * named (the jar has no listing), and neither can a legacy
   * origin-private directory whose name replaced the host's
   * dots with hyphens, so neither stands in the list; deleting
   * all site data reaches both. */
  function hostOfNamespace(name) {
    var scheme = /^https?:\/\/(\[[0-9a-f:]+\]|[^@/:]+)(?::\d+)?@/i
      .exec(name);
    if (scheme) return scheme[1].toLowerCase();
    /* The older host-only form, a single-label host included:
     * per-host deletion already reaches it for every host, so
     * the list and deleting all reach the same hosts. A bare
     * "null@" namespace is a sandboxed or origin-less
     * document's, naming no host. */
    var bare = /^([a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:]+\])(?::\d+)?@/i
      .exec(name);
    if (!bare) return null;
    var host = bare[1].toLowerCase();
    return host === 'null' ? null : host;
  }

  function sitesWithData() {
    var hosts = Object.create(null);
    function add(host) { if (host) hosts[host] = true; }
    ['localStorage', 'sessionStorage'].forEach(function (name) {
      try {
        var storage = global[name];
        for (var i = 0; i < storage.length; i++) {
          var key = storage.key(i);
          if (key && key.indexOf('yoroxy:') !== 0) {
            add(hostOfNamespace(key));
          }
        }
      } catch (err) { /* unlistable here; the list says less */ }
    });
    S.getPermissions().forEach(function (grant) {
      try { add(new URL(grant.origin).hostname); }
      catch (err) { /* not an origin; no host to name */ }
    });
    var jobs = [];
    try {
      if (global.indexedDB && global.indexedDB.databases) {
        jobs.push(global.indexedDB.databases().then(function (dbs) {
          (dbs || []).forEach(function (db) {
            if (db.name) add(hostOfNamespace(db.name));
          });
        }, function () {}));
      }
    } catch (err) { /* as above */ }
    try {
      if (global.caches && global.caches.keys) {
        jobs.push(global.caches.keys().then(function (names) {
          names.forEach(function (name) { add(hostOfNamespace(name)); });
        }, function () {}));
      }
    } catch (err) { /* as above */ }
    try {
      if (global.navigator && global.navigator.storage &&
          global.navigator.storage.getDirectory) {
        jobs.push(global.navigator.storage.getDirectory()
          .then(function (root) {
            if (!root || typeof root.values !== 'function') return null;
            var iterator = root.values();
            function step() {
              return iterator.next().then(function (entry) {
                if (entry.done) return null;
                try {
                  var origin = new URL(
                    decodeURIComponent(entry.value.name));
                  if (origin.protocol === 'http:' ||
                      origin.protocol === 'https:') {
                    add(origin.hostname);
                  }
                } catch (err) { /* not a site directory name */ }
                return step();
              });
            }
            return step();
          }, function () {}));
      }
    } catch (err) { /* as above */ }
    return Promise.all(jobs).then(function () {
      return Object.keys(hosts).sort();
    });
  }

  var sitesSignature = null;
  var sitesRefreshing = false;
  /* The latest refresh asked for: a forced refresh starts
   * while an earlier one is still reading storage, and the
   * earlier answer, landing after the later one, must not
   * draw its older list over it (or clear the refreshing
   * flag the later read still stands under). Only the
   * latest generation draws. */
  var sitesGeneration = 0;
  function refreshSites(force) {
    if (sitesRefreshing && !force) return;
    sitesRefreshing = true;
    var generation = ++sitesGeneration;
    sitesWithData().then(function (hosts) {
      if (generation !== sitesGeneration) return;
      sitesRefreshing = false;
      var signature = hosts.join('\n');
      if (signature === sitesSignature) return;
      sitesSignature = signature;
      var list = permissionsView.sitesList;
      var focused = document.activeElement;
      var focusHost = focused && list.contains(focused)
        ? focused.getAttribute('data-host') : null;
      list.textContent = '';
      if (!hosts.length) {
        list.appendChild(el('p', 'row-desc',
          'No stored site data or saved permissions found.'));
      }
      hosts.forEach(function (host) {
        var row = el('div', 'permission-row');
        var main = el('div', 'permission-main');
        main.appendChild(el('span', 'permission-feature',
          Y.originDisplay.displayHost(host)));
        row.appendChild(main);
        var remove = el('button', 'btn btn-small btn-danger', 'Delete');
        remove.type = 'button';
        remove.setAttribute('data-host', host);
        remove.setAttribute('aria-label',
          'Delete site data for the host ' +
          Y.originDisplay.displayHost(host));
        remove.addEventListener('click', function () {
          confirmDeleteSiteData(host, function (result) {
            showStatus(permissionsView.status,
              deletedSiteDataText(result,
                'the host ' + Y.originDisplay.displayHost(host),
                null),
              !!(result.failures || result.blocked));
            refreshSites(true);
            render();
          });
        });
        row.appendChild(remove);
        list.appendChild(row);
      });
      if (focusHost) {
        var next = list.querySelector(
          '[data-host="' + focusHost + '"]');
        if (next) next.focus();
        else permissionsView.section.focus();
      }
    }, function () {
      if (generation === sitesGeneration) sitesRefreshing = false;
    });
  }

  /* ------------------------------------- session restore and saved lists */

  /* The saved lists, by the name the store's list operations
   * take, read from the store as FEATURE_NAMES is; only
   * session restore has a switch. */
  var LISTS = S.lists;
  var FEATURE_NAMES = P.FEATURE_NAMES;

  function featureDataText(feature, count) {
    if (feature === 'downloads') {
      return plural(count, 'download', 'downloads') + ' in the list';
    }
    if (feature === 'sessionRestore') {
      return count
        ? plural(count, 'tab', 'tabs') + ' in the saved session'
        : 'no saved session';
    }
    if (feature === 'closedTabs') {
      return plural(count, 'closed tab', 'closed tabs');
    }
    return plural(count, 'bookmark', 'bookmarks') + ' in ' +
      plural(S.getBookmarkNodes().filter(function (n) {
        return n.folder;
      }).length, 'folder', 'folders');
  }

  $('feature-session-restore').addEventListener('change', function (ev) {
    var feature = 'sessionRestore';
    var input = ev.target;
    if (input.checked) {
      applySettingChange(function () {
        /* Standing data kept through a replacement of the
         * unreadable settings value is named as kept: the
         * usual turn-on text says nothing from before is kept,
         * which would hide exactly what was preserved. */
        var kept = S.featureCount(feature);
        var keptUnreadable = S.unreadableList(feature) !== null ||
          S.listAccessUnreadable(feature);
        var turnedOn = S.setSessionRestore(true);
        var isOn = S.load().features.sessionRestore;
        showStatus($('feature-status'), !isOn
          ? FEATURE_NAMES[feature] + ' could not be turned on: ' +
            'the change could not be saved to storage, so ' +
            'nothing was changed.'
          : (kept || keptUnreadable
            ? FEATURE_NAMES[feature] + ' is on; ' +
              (kept ? featureDataText(feature, kept) + ' kept' : '') +
              (kept && keptUnreadable ? ', and ' : '') +
              (keptUnreadable
                ? 'its unreadable saved value is kept, and ' +
                  'nothing new is recorded until it is discarded'
                : '') + '.'
            : P.sessionRestoreOnText()) +
            (turnedOn ? '' :
              ' The change could not be saved to storage, so ' +
              'it stands in this window only.'),
          !turnedOn);
      });
      return;
    }
    var count = S.featureCount(feature);
    /* An unreadable stored value is not an empty list: turning
     * the feature off deletes it too, so it is confirmed and
     * named like the readable entries, never deleted silently
     * behind a count of zero. */
    var unreadable = S.unreadableList(feature) !== null ||
      S.listAccessUnreadable(feature);
    if (!count && !unreadable) {
      var turnedOff = S.setSessionRestore(false);
      showStatus($('feature-status'), turnedOff
        ? FEATURE_NAMES[feature] + ' is off.'
        : S.load().features.sessionRestore
          ? FEATURE_NAMES[feature] + ' could not be turned ' +
            'off: the change could not be saved to storage, ' +
            'so nothing was changed.'
          : FEATURE_NAMES[feature] + ' is off in this window ' +
            'only: the change could not be saved to storage.',
        !turnedOff);
      render();
      return;
    }
    /* Turning off deletes the stored data: ask, naming how much,
     * and keep an undo that turns it back on with the data. */
    input.checked = true;
    openConfirm({
      danger: true,
      title: 'Turn off ' + FEATURE_NAMES[feature] + '?',
      text: function () {
        var unreadableNow = S.unreadableList(feature) !== null ||
          S.listAccessUnreadable(feature);
        return 'Turning this off deletes ' +
          featureDataText(feature, S.featureCount(feature)) +
          (unreadableNow
            ? ' and an unreadable saved value that could not be read'
            : '') +
          '. Nothing more is stored while it is off. ' +
          (unreadableNow
            ? 'You can undo this, but undo restores the readable ' +
              'entries only; the unreadable value cannot be restored.'
            : 'You can undo this.');
      },
      confirmLabel: 'Turn off and delete',
      onConfirm: function () {
        /* Snapshot and count as they stand now: data saved
         * while the dialog waited is deleted too, and the undo
         * must be able to bring that data back, not only the
         * data that existed when the switch was flipped. */
        if (!S.load().features.sessionRestore) {
          render();
          $('feature-session-restore').focus();
          return;
        }
        count = S.featureCount(feature);
        var unreadableDeleted = S.unreadableList(feature) !== null ||
          S.listAccessUnreadable(feature);
        var snapshot = S.snapshotFeature(feature);
        var turnedOff = S.setSessionRestore(false);
        if (S.load().features.sessionRestore) {
          /* Rolled back whole: the feature and its data stand
           * as they did, and no undo is offered for a deletion
           * that did not happen. */
          showStatus($('feature-status'),
            FEATURE_NAMES[feature] + ' could not be turned ' +
            'off: the change could not be saved to storage, ' +
            'so nothing was changed.', true);
          render();
          $('feature-session-restore').focus();
          return;
        }
        showStatus($('feature-status'),
          FEATURE_NAMES[feature] + ' is off and its saved ' +
          'data is deleted.' + (turnedOff ? '' :
            ' The change could not be saved to storage, so ' +
            'it stands in this window only.'), !turnedOff);
        showUndo(FEATURE_NAMES[feature] + ' turned off; ' +
          featureDataText(feature, count) + ' deleted' +
          (unreadableDeleted
            ? ', and an unreadable saved value that undo cannot restore'
            : '') + '.', function () {
          /* Only this feature comes back, with its data: other
           * settings and lists changed since stay changed.
           * The undo is spent either way, so entries that
           * could not be put back (the list filled meanwhile)
           * are named instead of silently staying deleted;
           * entries already back are not failures. */
          var result = S.restoreFeature(snapshot, true);
          if (result && !result.missing && !result.persisted) {
            showStatus($('feature-status'),
              FEATURE_NAMES[feature] + ' is on again in this ' +
              'window only: the undo could not be saved to ' +
              'storage.', true);
          } else if (!result || result.missing) {
            showStatus($('feature-status'), result && result.restored
              ? FEATURE_NAMES[feature] + ' is on again; undo restored ' +
                result.restored + ' of ' +
                (result.restored + result.missing) + ' entries, and ' +
                plural(result.missing, 'entry', 'entries') +
                ' could not be restored.'
              : 'The deleted ' + FEATURE_NAMES[feature] +
                ' data could not be restored.', true);
          }
        });
        $('feature-session-restore').focus();
      }
    });
  });

  /* One banner per unreadable stored list, the same copy /
   * discard choice the settings value itself gets below. The
   * banners are rebuilt only when the set of unreadable values
   * changes, so a copy report or its fallback field standing in
   * one is not wiped by an unrelated render. */
  var brokenListsSignature = null;
  function renderBrokenLists() {
    var broken = LISTS.filter(function (feature) {
      return S.unreadableList(feature) !== null ||
        S.listAccessUnreadable(feature);
    });
    var signature = broken.map(function (feature) {
      return feature + '\n' + S.unreadableList(feature) + '\n' +
        S.listAccessUnreadable(feature);
    }).join('\n');
    if (signature === brokenListsSignature) return;
    brokenListsSignature = signature;
    var host = $('lists-broken');
    /* The rebuild replaces every banner, including one whose
     * value did not change: focus standing in one lands back
     * on the same control of the same list's banner, or on
     * the section when that banner went, not the page body. */
    var active = document.activeElement;
    var focusFeature = null;
    var focusAction = null;
    if (active && host.contains(active)) {
      var standingBanner = active.closest
        ? active.closest('[data-broken-feature]') : null;
      if (standingBanner) {
        focusFeature =
          standingBanner.getAttribute('data-broken-feature');
        focusAction = active.getAttribute('data-broken-action');
      }
    }
    host.textContent = '';
    broken.forEach(function (feature) {
      var banner = el('div', 'banner');
      banner.setAttribute('role', 'alert');
      banner.setAttribute('data-broken-feature', feature);
      var accessOnly = S.unreadableList(feature) === null;
      banner.appendChild(el('p', '',
        'Saved data for ' + FEATURE_NAMES[feature] +
        (accessOnly
          ? ' cannot be read from storage, so what is saved ' +
            'is unknown. It is kept as it stands, and nothing ' +
            'new is recorded for it until storage can be read ' +
            'again or the saved value is discarded.'
          : ' could not be read whole. The unreadable value ' +
            'is kept as it is, and nothing new is recorded ' +
            'for it until the unreadable value is discarded.')));
      var actions = el('div', 'actions');
      var copy = el('button', 'btn btn-small', 'Copy unreadable value');
      copy.type = 'button';
      copy.setAttribute('data-broken-action', 'copy');
      var discard = el('button', 'btn btn-small btn-danger',
        'Discard unreadable value');
      discard.type = 'button';
      discard.setAttribute('data-broken-action', 'discard');
      if (!accessOnly) actions.appendChild(copy);
      actions.appendChild(discard);
      banner.appendChild(actions);
      var status = el('p', 'notice');
      status.setAttribute('role', 'status');
      status.hidden = true;
      banner.appendChild(status);
      var fallback = el('div', 'field');
      fallback.hidden = true;
      var label = el('label', '', 'Unreadable value');
      var field = el('textarea');
      field.readOnly = true;
      field.rows = 4;
      field.id = 'broken-list-text-' + feature;
      field.setAttribute('data-broken-action', 'text');
      label.setAttribute('for', field.id);
      fallback.appendChild(label);
      fallback.appendChild(field);
      banner.appendChild(fallback);
      copy.addEventListener('click', function () {
        var raw = S.unreadableList(feature);
        if (raw === null) {
          showStatus(status, 'There is no unreadable value now.', true);
          return;
        }
        /* As the settings copy below: the report is only for
         * the unreadable value still standing when it finishes. */
        copyText(raw).then(function (copied) {
          if (S.unreadableList(feature) !== raw) return;
          /* The banner may have been rebuilt under the copy
           * (another list's value changed): the report lands
           * in the banner standing now, not the detached one. */
          if (!status.isConnected) {
            var current = host.querySelector(
              '[data-broken-feature="' + feature + '"]');
            if (!current) return;
            status = current.querySelector('.notice');
            fallback = current.querySelector('.field');
            field = current.querySelector('textarea');
          }
          if (copied) {
            showStatus(status, 'Unreadable value copied.');
            fallback.hidden = true;
            return;
          }
          field.value = raw;
          fallback.hidden = false;
          field.focus();
          field.select();
          showStatus(status,
            'Copying was refused. The value is selected below; ' +
            'press Ctrl+C (or Cmd+C) to copy it.', true);
        });
      });
      discard.addEventListener('click', function () {
        openConfirm({
          danger: true,
          title: 'Discard the unreadable value?',
          text: function () {
            return 'Discard the saved data for ' +
              FEATURE_NAMES[feature] +
              ' that could not be read? The unreadable value ' +
              'is gone, and recording for it resumes' +
              (S.loadError()
                ? ' once the unreadable settings value is also ' +
                  'discarded'
                : '') +
              '. This cannot be undone.' +
              (S.unreadableList(feature) !== null
                ? ' Copy it first if you want to keep it.'
                : ' It cannot be read from storage, so there ' +
                  'is nothing to copy out first.');
          },
          confirmLabel: 'Discard',
          onConfirm: function () {
            var discarded = S.discardUnreadableList(feature);
            render();
            if (!discarded) {
              showStatus($('feature-status'),
                'The unreadable value could not be deleted ' +
                'from storage, so it may return when this ' +
                'window closes.', true);
            }
            $('features').focus();
          }
        });
      });
      host.appendChild(banner);
    });
    if (focusFeature) {
      var bannerNow = host.querySelector(
        '[data-broken-feature="' + focusFeature + '"]');
      var controlNow = bannerNow && focusAction
        ? bannerNow.querySelector(
            '[data-broken-action="' + focusAction + '"]') : null;
      /* The fallback field stands hidden in a rebuilt banner,
       * so it cannot take focus back; its Copy button can. */
      if (controlNow && controlNow.closest('[hidden]')) {
        controlNow = bannerNow.querySelector(
          '[data-broken-action="copy"]');
      }
      if (controlNow) controlNow.focus();
      else $('features').focus();
    }
  }

  function renderFeatures(settings) {
    $('feature-session-restore').checked =
      !!settings.features.sessionRestore;
    $('settings-broken').hidden = !S.loadError();
    if (S.loadError()) {
      var standing = standingDataParts();
      $('broken-copy').hidden = S.unreadableSettings() === null;
      $('settings-broken-text').textContent =
        (S.loadError() === 'unreadable'
          ? 'Saved settings cannot be read from storage, so ' +
            'what is saved is unknown. Defaults are in use, ' +
            'and the saved value is kept untouched until it ' +
            'is discarded. Changing a setting asks first, ' +
            'naming what is kept.'
          : 'Saved settings could not be read. Defaults are ' +
            'in use, and the unreadable value is kept until ' +
            'it is copied or discarded. Changing a setting ' +
            'asks first, naming what is kept.') +
        (standing.length
          ? ' Saved data that can still be read stands: ' +
            standing.join(', ') + '. Discarding the unreadable ' +
            'value keeps it; session restore is on in the ' +
            'defaults, so a standing session is kept too.'
          : '');
    }
    renderBrokenLists();
    var saveStatus = $('save-status');
    saveStatus.textContent = P.storageWarningText();
    saveStatus.classList.toggle('is-warning',
      !!saveStatus.textContent);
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

  /* The result of deleting site data (or removing grants) stays in
   * #site-status, outside the re-rendered detail, until the site in
   * the address changes. A result that finishes while another
   * site (or no site) is in the address is kept unread for its
   * own site and shown when that site is shown again, instead of
   * landing under the site that happens to stand there. Only the
   * newest unread result is kept. */
  var siteStatusFor = null;
  var siteStatusText = '';
  var siteStatusFailed = false;
  var pendingSiteStatus = null; // { origin, text, failed } not yet shown

  /* The site origin the address names, or null. */
  function currentSiteOrigin() {
    var params = hashParams();
    if (params.name !== 'site' || !params.value) return null;
    /* The origin arrives encoded (container.js); a plain one is
     * read as written, for an address typed by hand. */
    if (params.value.charAt(0) === '~') {
      try { return Y.urlCodec.decode(params.value); }
      catch (err) { return null; }
    }
    return params.value;
  }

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
    var origin = currentSiteOrigin();
    if (!origin) {
      section.hidden = true;
      section.removeAttribute('data-available');
      if (toc) toc.hidden = true;
      return;
    }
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
    if (pendingSiteStatus && pendingSiteStatus.origin === origin) {
      siteStatusFor = origin;
      siteStatusText = pendingSiteStatus.text;
      siteStatusFailed = !!pendingSiteStatus.failed;
      pendingSiteStatus = null;
    } else if (siteStatusFor !== origin) {
      siteStatusFor = origin;
      siteStatusText = '';
      siteStatusFailed = false;
    }
    showStatus($('site-status'), siteStatusText, siteStatusFailed);
    var detail = $('site-detail');
    /* Focus is restored to the same grant, named by its feature
     * and detail, not to whichever grant now stands at its old
     * index: a grant removed or restored elsewhere in the list
     * must not move the focus onto a different permission. The
     * index is kept only as the nearest place to land when that
     * grant itself is gone. */
    var focusedGrant = null;
    var focusedGrantIndex = -1;
    /* The non-grant actions (Remove all, Delete site data) are
     * named by data-action, so a rebuild puts focus back on the
     * same action instead of dropping it to the section while
     * that action still stands. */
    var focusedAction = null;
    var focusInDetail = detail.contains(document.activeElement);
    if (focusInDetail) {
      focusedGrant = document.activeElement.getAttribute('data-grant');
      focusedAction = document.activeElement.getAttribute('data-action');
      focusedGrantIndex = Array.prototype.indexOf.call(
        detail.querySelectorAll('.permission-remove'),
        document.activeElement);
    }
    detail.textContent = '';
    detail.appendChild(el('p', 'site-origin', Y.originDisplay.displayOrigin(origin)));
    if (origin.indexOf('http://') === 0) {
      detail.appendChild(el('p', 'field-warning',
        'Warning: this site uses http://, so its connection is not encrypted.'));
    }
    var grants = S.getPermissions().filter(function (g) {
      return g.origin === origin;
    });
    if (!grants.length) {
      detail.appendChild(el('p', 'row-desc',
        'No saved permissions for this site.'));
    }
    if (grants.length) {
      var grantList = el('div', 'permission-list');
      grants.forEach(function (grant) {
        var row = el('div', 'permission-row');
        var main = el('div', 'permission-main');
        main.appendChild(el('span', 'permission-feature', grantLabel(grant)));
        main.appendChild(el('span', 'permission-expiry',
          expiryText(grant.expiresAt)));
        row.appendChild(main);
        var remove = el('button', 'btn btn-small btn-danger permission-remove', 'Remove');
        remove.type = 'button';
        remove.setAttribute('data-grant', grant.feature + '\n' +
          Y.permissionDetail.key(grant.detail || null));
        remove.setAttribute('aria-label', 'Remove ' + grantLabel(grant) +
          ' permission for ' + Y.originDisplay.displayOrigin(origin));
        remove.addEventListener('click', function () {
          if (!grantStanding(grant)) {
            siteStatusText = 'That permission was already ' +
              'removed for ' +
              Y.originDisplay.displayOrigin(origin) + '.';
            siteStatusFailed = false;
            render();
            return;
          }
          var revoked = S.revokePermission(
            grant.origin, grant.feature, grant.detail || null);
          siteStatusText = 'Removed the ' + grantLabel(grant) +
            ' permission for ' + Y.originDisplay.displayOrigin(origin) +
            '. The site will ask again next time.' +
            (revoked ? '' :
              ' The removal could not be saved to storage, ' +
              'so the grant may return when this window closes.');
          siteStatusFailed = !revoked;
          /* The revoke's own change notice re-rendered the
           * section before this text stood, so it is shown
           * explicitly rather than left for the next render. */
          showStatus($('site-status'), siteStatusText,
            siteStatusFailed);
          showUndo('Permission removed for ' +
            Y.originDisplay.displayOrigin(origin) + '.', function () {
            undoPermissions([grant], true);
          });
        });
        row.appendChild(remove);
        grantList.appendChild(row);
      });
      detail.appendChild(grantList);
    }
    var actions = el('div', 'actions');
    if (grants.length) {
      var revoke = el('button', 'btn btn-danger',
        'Remove all ' + plural(grants.length, 'saved permission',
          'saved permissions'));
      revoke.type = 'button';
      revoke.setAttribute('data-action', 'remove-all-permissions');
      revoke.addEventListener('click', function () {
        openConfirm({
          danger: true,
          title: 'Remove all saved permissions for this site?',
          text: function () {
            var count = S.getPermissions().filter(function (g) {
              return g.origin === origin;
            }).length;
            return 'Remove all ' +
              plural(count, 'saved permission', 'saved permissions') +
              ' for ' + Y.originDisplay.displayOrigin(origin) +
              '? The site will ask again next time. ' +
              'You can undo this.';
          },
          confirmLabel: 'Remove all',
          onConfirm: function () {
            /* The grants as they stand at confirmation, not as
             * they stood when the dialog was asked for. */
            var removed = S.getPermissions().filter(function (g) {
              return g.origin === origin;
            });
            if (!removed.length) {
              siteStatusText = 'The saved permissions for ' +
                Y.originDisplay.displayOrigin(origin) +
                ' were already removed.';
              siteStatusFailed = false;
              showStatus($('site-status'), siteStatusText, false);
              render();
              section.focus();
              return;
            }
            var allRevoked = true;
            removed.forEach(function (g) {
              if (!S.revokePermission(g.origin, g.feature,
                  g.detail || null)) allRevoked = false;
            });
            siteStatusText = 'Removed ' +
              plural(removed.length, 'saved permission',
                'saved permissions') +
              ' for ' + Y.originDisplay.displayOrigin(origin) + '.' +
              (allRevoked ? '' :
                ' The removal could not be saved to storage, ' +
                'so the grants may return when this window closes.');
            siteStatusFailed = !allRevoked;
            showStatus($('site-status'), siteStatusText,
              siteStatusFailed);
            showUndo('Saved permissions removed for ' +
              Y.originDisplay.displayOrigin(origin) + '.', function () {
              undoPermissions(removed, true);
            });
            section.focus();
          }
        });
      });
      actions.appendChild(revoke);
    }
    var clearData = el('button', 'btn btn-danger', 'Delete site data');
    clearData.type = 'button';
    clearData.setAttribute('data-action', 'delete-site-data');
    clearData.addEventListener('click', function () {
      confirmDeleteSiteData(new URL(origin).hostname,
        function (result) {
        var text = deletedSiteDataText(result,
          'the host ' + Y.originDisplay.displayHost(
            new URL(origin).hostname),
          'the site releases');
        /* The deletion finishes whenever it finishes: the
         * report is shown only while this site is the one
         * in the address, and focus is taken only from
         * inside the section or from nowhere (the body).
         * Moved away, the result waits unread for this site
         * instead of appearing under another. */
        var failed = !!(result.failures || result.blocked);
        if (currentSiteOrigin() === origin) {
          siteStatusFor = origin;
          siteStatusText = text;
          siteStatusFailed = failed;
          render();
          var focus = document.activeElement;
          if (!focus || focus === document.body ||
              section.contains(focus)) {
            section.focus();
          }
        } else {
          pendingSiteStatus = { origin: origin, text: text,
            failed: failed };
          render();
        }
        refreshSites(true);
      });
    });
    actions.appendChild(clearData);
    detail.appendChild(actions);
    if (focusedGrant !== null) {
      var buttons = detail.querySelectorAll('.permission-remove');
      var next = null;
      for (var i = 0; i < buttons.length; i++) {
        if (buttons[i].getAttribute('data-grant') === focusedGrant) {
          next = buttons[i];
          break;
        }
      }
      if (!next) {
        next = buttons[Math.min(focusedGrantIndex, buttons.length - 1)] ||
          null;
      }
      if (next) next.focus();
      /* No grant button is left (the last one was removed):
       * the section takes focus, not the page body. */
      else section.focus();
    } else if (focusedAction !== null) {
      /* Focus stood on Remove all or Delete site data: the same
       * action takes it back, and only when that action is gone
       * (Remove all with no grants left) does the section. */
      var actionButtons = detail.querySelectorAll('[data-action]');
      var action = null;
      for (var j = 0; j < actionButtons.length; j++) {
        if (actionButtons[j].getAttribute('data-action') === focusedAction) {
          action = actionButtons[j];
          break;
        }
      }
      if (action) action.focus();
      else section.focus();
    } else if (focusInDetail) {
      section.focus();
    }
  }

  /* The host deletion's confirmation, shared by the site
   * detail and the sites-with-data list: the same scope,
   * named the same way, whichever entry asked. */
  function confirmDeleteSiteData(host, onResult) {
    openConfirm({
      danger: true,
      title: 'Delete site data?',
      /* Read when the dialog is shown, not when it is asked
       * for: a request that waited in the queue must name the
       * permissions as they then stand. */
      text: function () {
        var count = hostPermissions(host).length;
        return 'Delete stored data for the host ' +
          Y.originDisplay.displayHost(host) +
          '? This removes, for every scheme and port on the ' +
          'host, its entries in local ' +
          'storage, session storage, IndexedDB and Cache ' +
          'Storage, its origin-private file system directory, ' +
          'and its ' +
          plural(count, 'saved permission', 'saved permissions') +
          '. It also removes the cookies held by the proxy ' +
          'controller for the host and for its parent domains: ' +
          'a parent-domain cookie is shared with the host\'s ' +
          'subdomains, so those lose it too, while a cookie ' +
          'set only for a subdomain stands. Those cookies ' +
          'are deleted in other Yoroxy windows too. It cannot ' +
          'be undone. Session storage ' +
          'in another Yoroxy window is not touched. This ' +
          'window\'s zoom level and mute for the host are ' +
          'cleared; another window\'s are not. Cookies, storage ' +
          'buckets and legacy file-system entries an earlier ' +
          'version saved are deleted whole, for every site, ' +
          'apart from origin-private file system directories, ' +
          'which the host deletion above already covers: none ' +
          'of them was separated by site, so none can be ' +
          'attributed to this host alone. An origin-private ' +
          'file system directory an earlier version saved ' +
          'under a name formed from the host with dots ' +
          'replaced by hyphens is deleted whole; a host whose ' +
          'name differs only in dots against hyphens (a.b-c ' +
          'against a-b.c) may have shared that directory, so ' +
          'its files there are deleted too. Storage a ' +
          'sandboxed or origin-less document saved stands ' +
          'under a random namespace no host can be named ' +
          'for, so it is deleted whole for every site too: ' +
          'a sandboxed frame still open in any Yoroxy ' +
          'window loses that storage. Other sites are ' +
          'otherwise not touched.';
      },
      confirmLabel: 'Delete site data',
      onConfirm: function () {
        deleteSiteData(host).then(onResult);
      }
    });
  }

  /*
   * Deletes what one host's storage holds. The
   * proxy namespaces per-site storage by the site's origin -
   * "https://example.com@<name>" in local/session storage keys,
   * IndexedDB and Cache Storage names, the percent-encoded origin
   * as the origin-private file system directory - so an entry is
   * this host's exactly when its namespace prefix names an origin
   * on this host (every scheme and port), never by containing the
   * host somewhere in a longer name another site chose. Two older
   * namespace forms are matched as well so their entries can still
   * be deleted: local/session keys under "example.com@<key>" (host
   * only, no scheme) and file-system directories under
   * "https---example-com". The older directory form could be
   * shared by two hosts whose names differ only in '.' against
   * '-' ("a.b-c" and "a-b.c"); deleting it removes that shared
   * directory whole. Yoroxy's own keys are never touched. Saved
   * permissions are removed for the whole host, as the storage
   * is. Cookies are held by the proxy controller, so they are
   * deleted through the shell - the host's and its parent
   * domains', which are the cookies sent to the host; a cookie
   * set only for a subdomain is not sent to the host and
   * stands. Those cookies are deleted in other Yoroxy
   * windows too, as the confirmation says; the count
   * reported is this window's. Session storage is this
   * window's alone: another Yoroxy window's session entries
   * are not touched. The
   * database an earlier version saved every site's cookies in,
   * and the storage buckets and legacy file-system entries an
   * earlier version saved - none of them separated by site, so
   * none attributable to this host - are deleted whole. So is
   * every "null@" namespace: a sandboxed frame's random
   * namespace and an origin-less document's tab-scoped one
   * name no host, so no host deletion could ever reach them
   * and they would accumulate against the quota for good;
   * the sweep takes a still-open sandboxed frame's storage
   * in any window with it, as the confirmation says. With
   * no host, only that unattributable part is deleted -
   * the "null@" namespaces and the earlier version's whole
   * entries - and no site's data, cookies or permissions
   * are touched: that is the entry in Site permissions,
   * for accumulation no site detail page can be reached
   * from. With allSites, the same deletion runs for every
   * site at once - every namespace, every origin-private
   * entry, every cookie and every saved permission - which
   * is also the way to free the quota a forgotten host
   * holds. A sandboxed document holds no cookies (its
   * document.cookie reads empty and nothing it is served
   * is stored), so there is no opaque cookie to delete in
   * either form; a host's cookies are the site's own.
   */
  function hostPermissions(host) {
    return S.getPermissions().filter(function (g) {
      try { return new URL(g.origin).hostname === host; }
      catch (err) { return false; }
    });
  }
  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function namespacePattern(host) {
    var h = escapeRegExp(host);
    return new RegExp('^(?:https?://' + h + '(?::\\d+)?@|' +
      h + '(?::\\d+)?@)');
  }

  function opfsDirectoryNamesHost(name, host) {
    if (!host) return false;
    try {
      var origin = new URL(decodeURIComponent(name));
      if ((origin.protocol === 'http:' || origin.protocol === 'https:') &&
          origin.hostname === host) return true;
    } catch (err) { /* not a percent-encoded origin */ }
    var legacy = new RegExp('^https?---' +
      escapeRegExp(host.replace(/\./g, '-')) + '(?::\\d+)?$');
    return legacy.test(name);
  }

  /* Deletions run one at a time, in the order confirmed: two
   * overlapping scopes confirmed back to back (a host, then
   * every site) would otherwise race their asynchronous
   * sweeps, count each other's removals, and report in
   * whichever order they happened to finish. */
  var siteDataDeletion = Promise.resolve();
  function deleteSiteData(host, allSites) {
    var run = siteDataDeletion.then(function () {
      return deleteSiteDataNow(host, allSites);
    });
    siteDataDeletion = run.then(
      function () {}, function () {});
    return run;
  }

  function deleteSiteDataNow(host, allSites) {
    /* No host and not all sites: a pattern that matches
     * nothing, so only the "null@" namespaces and the
     * whole-entry sweeps below delete anything. All sites:
     * any site namespace, in either form. */
    var pattern = host ? namespacePattern(host)
      : allSites
        ? /^(?:https?:\/\/(?:\[[0-9a-f:]+\]|[^@/:]+)(?::\d+)?@|[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d+)?@|\[[0-9a-f:]+\](?::\d+)?@)/i
        : /(?!)/;
    var items = 0;
    var cookies = 0;
    var permissions = 0;
    var failures = 0;
    var blocked = 0; // deletions asked for, still in use
    ['localStorage', 'sessionStorage'].forEach(function (name) {
      var storage;
      try {
        storage = global[name];
      } catch (err) { failures++; return; }
      if (!storage) { failures++; return; }
      var keys = [];
      try {
        for (var i = 0; i < storage.length; i++) keys.push(storage.key(i));
      } catch (err) { failures++; return; }
      keys.forEach(function (key) {
        if (!key || key.indexOf('yoroxy:') === 0) return;
        if (!pattern.test(key) && key.indexOf('null@') !== 0) return;
        try {
          storage.removeItem(key);
          items++;
        } catch (err) {
          failures++;
        }
      });
    });
    (allSites ? S.getPermissions() : hostPermissions(host))
      .forEach(function (g) {
      if (S.revokePermission(g.origin, g.feature, g.detail || null)) {
        permissions++;
      } else {
        failures++;
      }
    });
    var jobs = [];
    /* A database or cache counts as deleted only when its
     * deletion actually completes: a deleteDatabase request can
     * be blocked by an open connection or fail, and caches.delete
     * answers whether anything was there to delete. Counting at
     * request time would report deletions that never happened. */
    function deleteDatabase(name, countAsItem) {
      return new Promise(function (resolve) {
        var request;
        var settled = false;
        function settle(count) {
          if (settled) return;
          settled = true;
          count();
          resolve();
        }
        try {
          request = global.indexedDB.deleteDatabase(name);
        } catch (err) {
          settle(function () { failures++; });
          return;
        }
        request.onsuccess = function () {
          settle(function () { if (countAsItem) items++; });
        };
        request.onerror = function () {
          settle(function () { failures++; });
        };
        /* Blocked is not deleted and not refused: the deletion
         * stands and finishes when the open connections close, so
         * it is reported as unfinished, apart from failures. */
        request.onblocked = function () {
          settle(function () { blocked++; });
        };
      });
    }
    try {
      if (global.indexedDB && global.indexedDB.databases) {
        jobs.push(global.indexedDB.databases().then(function (dbs) {
          var names = (dbs || []).map(function (db) { return db.name; })
            .filter(Boolean);
          var work = names.filter(function (name) {
            return pattern.test(name) || name.indexOf('null@') === 0;
          }).map(function (name) { return deleteDatabase(name, true); });
          if (names.indexOf('__scramjet_controller') !== -1) {
            work.push(deleteDatabase('__scramjet_controller', false));
          }
          return Promise.all(work);
        }).catch(function () { failures++; }));
      } else {
        /* Databases cannot even be listed here, so none can be
         * claimed deleted: that is a failure, not a clean sweep. */
        failures++;
      }
    } catch (err) { failures++; }
    try {
      if (global.caches && global.caches.keys) {
        jobs.push(global.caches.keys().then(function (names) {
          return Promise.all(names.filter(function (name) {
            return pattern.test(name) || name.indexOf('null@') === 0;
          }).map(function (name) {
            return global.caches.delete(name).then(function (deleted) {
              if (deleted) items++;
              else failures++;
            }, function () { failures++; });
          }));
        }).catch(function () { failures++; }));
      } else {
        /* As with IndexedDB above: caches that cannot even be
         * listed are a failure to report, not a clean sweep. */
        failures++;
      }
    } catch (err) { failures++; }
    /* The origin-private file system: one directory per site
     * origin under the root. A directory counts as one stored
     * item, as a database or a cache does. A site directory -
     * named as an origin, percent-encoded or in the legacy
     * hyphen form - stands or falls by the host being deleted:
     * another site's directory is left standing by a per-host
     * or an opaque deletion alike, and a "null@" namespace is
     * deleted with either. Every other root entry - a root
     * file, a directory named as no site - belongs to no site
     * namespace and cannot be attributed to a host, so it is
     * deleted whole, as the storage buckets below are; a
     * browser with no legacy file system holds such entries
     * only here, and leaving them to that sweep would leave
     * them for good. */
    try {
      if (global.navigator && global.navigator.storage &&
          global.navigator.storage.getDirectory) {
        jobs.push(global.navigator.storage.getDirectory()
          .then(function (root) {
            if (!root || typeof root.values !== 'function') {
              failures++;
              return null;
            }
            var names = [];
            var iterator = root.values();
            function step() {
              return iterator.next().then(function (entry) {
                if (entry.done) return null;
                if (entry.value) {
                  var siteDirectory =
                    entry.value.kind === 'directory' &&
                    /^(?:https?|wss?)(?:%3A%2F%2F|---)/i
                      .test(entry.value.name);
                  if (allSites || !siteDirectory ||
                      opfsDirectoryNamesHost(entry.value.name, host) ||
                      entry.value.name.indexOf('null%40') === 0) {
                    names.push(entry.value.name);
                  }
                }
                return step();
              });
            }
            return step().then(function () {
              return Promise.all(names.map(function (name) {
                return root.removeEntry(name, { recursive: true })
                  .then(function () { items++; },
                    function () { failures++; });
              }));
            });
          }).catch(function () { failures++; }));
      } else {
        failures++;
      }
    } catch (err) { failures++; }
    /* Storage buckets and the legacy file system were never
     * separated by site, and proxied pages no longer reach
     * them: what an earlier version saved there cannot be
     * attributed to this host, so it is deleted whole, as the
     * legacy cookie database is. Only the legacy persistent
     * root (type 1) is this sweep's: the temporary root is the
     * origin-private file system root itself, which the sweep
     * above already empties by the rules there, site
     * directories and unattributable entries alike, and
     * sweeping it here too would delete and count the same
     * entries twice. A browser without the API holds nothing
     * through it, which is not a failure; a listing or
     * deletion that refuses is. */
    if (navigator.storageBuckets) {
      jobs.push(navigator.storageBuckets.keys().then(function (names) {
        return Promise.all(names.map(function (name) {
          return navigator.storageBuckets.delete(name).then(
            function () { items++; },
            function () { failures++; });
        }));
      }, function () { failures++; }));
    }
    if (typeof window.webkitRequestFileSystem === 'function') {
      jobs.push(new Promise(function (resolve) {
        window.webkitRequestFileSystem(1, 0, function (fs) {
          var reader = fs.root.createReader();
          var entries = [];
          var step = function () {
            reader.readEntries(function (batch) {
              if (batch.length) {
                entries = entries.concat(
                  Array.prototype.slice.call(batch));
                step();
                return;
              }
              Promise.all(entries.map(function (entry) {
                return new Promise(function (done) {
                  var remove = entry.isDirectory
                    ? 'removeRecursively' : 'remove';
                  entry[remove](function () {
                    items++;
                    done();
                  }, function () {
                    failures++;
                    done();
                  });
                });
              })).then(resolve);
            }, function () {
              failures++;
              resolve();
            });
          };
          step();
        }, function () {
          failures++;
          resolve();
        });
      }));
    }
    /* Cookies live in the proxy controller's memory; the shell
     * deletes this host's (or every site's) and answers how
     * many this window held. No shell answering (a standalone
     * Settings page) is a failure to report, not zero cookies.
     * With no host and not all sites there are no cookies to
     * delete, and none are asked for. */
    if (host || allSites) {
      jobs.push(Y.shellClient.deleteCookies(host)
        .then(function (count) {
          if (typeof count === 'number') cookies = count;
          else failures++;
        }, function () { failures++; }));
    }
    return Promise.all(jobs).then(function () {
      return { items: items, cookies: cookies,
        permissions: permissions, failures: failures, blocked: blocked };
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
    /* Only a link this app would generate is shown: this origin's
     * share link with the destination in the URL codec's form. A
     * plain address after #goto= is not a generated link and is
     * not shown for copying. */
    var expected = global.location.origin + '/#goto=';
    var goto = null;
    try {
      goto = new URLSearchParams(
        new URL(params.value).hash.slice(1)).get('goto');
    } catch (err) { /* not a generated link, below */ }
    if (params.value.indexOf(expected) !== 0 ||
        !Y.urlCodec.isEncodedGoto(goto)) {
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
        var decoded = Y.urlCodec.decode(goto);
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
    /* The value as pressed: the copy finishes whenever it
     * finishes, and its report (status, fallback, focus) is
     * only for the link still shown then. A different link in
     * the field by then discards the report whole. */
    var value = input.value;
    copyText(value).then(function (copied) {
      if (input.value !== value) return;
      if (copied) {
        showStatus($('share-status'), 'Link copied.');
        $('share-fallback').hidden = true;
        return;
      }
      var fallback = $('share-fallback-text');
      fallback.value = value;
      $('share-fallback').hidden = false;
      fallback.focus();
      fallback.select();
      showStatus($('share-status'),
        'Copying was refused. The link is selected below; press ' +
        'Ctrl+C (or Cmd+C) to copy it.', true);
    });
  });

  /* ------------------------------------- broken settings, export, reset */

  $('broken-copy').addEventListener('click', function () {
    var raw = S.unreadableSettings();
    if (raw == null) {
      showStatus($('broken-status'),
        'There is no unreadable value now.', true);
      return;
    }
    /* As the share copy above: the report is only for the
     * unreadable value still standing when the copy finishes. */
    copyText(raw).then(function (copied) {
      if (S.unreadableSettings() !== raw) return;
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
        'Ctrl+C (or Cmd+C) to copy it.', true);
    });
  });
  $('broken-discard').addEventListener('click', function () {
    openConfirm({
      danger: true,
      title: 'Discard the unreadable value?',
      text: function () {
        var standing = standingDataParts();
        return 'Discard the saved settings that could not be ' +
          'read? The defaults shown here stay in use, and the ' +
          'unreadable value is gone. ' +
          (standing.length
            ? 'Saved data that can still be read is kept (' +
              standing.join(', ') + '), and session restore ' +
              'is on in the defaults so a standing session is ' +
              'not deleted as stale. '
            : '') +
          'This cannot be undone. Copy it first if you want ' +
          'to keep it.';
      },
      confirmLabel: 'Discard',
      onConfirm: function () {
        var discarded = S.discardUnreadable();
        showStatus($('broken-status'), discarded ? '' :
          'The replacement could not be saved to storage, so ' +
          'the unreadable value may return when this window ' +
          'closes.', !discarded);
        render();
        $('appearance').focus();
      }
    });
  });

  $('export-btn').addEventListener('click', function () {
    var data = S.exportData();
    var excluded = data.excludedEngines;
    delete data.excludedEngines;
    var unreadableLists = data.unreadableLists || [];
    delete data.unreadableLists;
    var settingsUnreadable = !!data.settingsUnreadable;
    delete data.settingsUnreadable;
    delete data.unreadableSettings;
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
    /* The export is Yoroxy's own file, not a download a site
     * started: it is not recorded in the download list, so the
     * list the export carries never gains the export itself. */
    showStatus($('export-status'),
      'Exported settings, ' +
      plural(data.bookmarks.filter(function (b) { return !b.folder; }).length, 'bookmark', 'bookmarks') +
      ' in ' + plural(data.bookmarks.filter(function (b) {
        return !!b.folder;
      }).length, 'folder', 'folders') + ', ' +
      plural(data.closedTabs.length, 'closed tab', 'closed tabs') +
      ', ' + plural(data.downloads.length, 'download', 'downloads') +
      (data.session
        ? ', and a saved session of ' +
          plural(data.session.tabs.length, 'tab', 'tabs')
        : '') + '.' +
      (excluded
        ? ' ' + plural(excluded, 'search engine', 'search engines') +
          ' with credentials in the URL ' +
          (excluded === 1 ? 'was' : 'were') + ' left out.'
        : '') +
      (unreadableLists.length
        ? ' Saved data for ' +
          unreadableLists.map(function (feature) {
            return FEATURE_NAMES[feature];
          }).join(', ') +
          ' could not be read whole: the readable entries ' +
          'above are in the file, the rest was left out, and ' +
          'the stored value stays until it is discarded above.'
        : '') +
      (settingsUnreadable
        ? ' Saved settings could not be read, so the file holds ' +
          'the defaults in use, not the unreadable value; the ' +
          'readable saved pages above are included.'
        : ''),
      !!(excluded || unreadableLists.length ||
        settingsUnreadable));
  });

  /* The import adjustments validateImport counted, phrased for
   * the confirmation: what the file states that will not be
   * stored as stated. The default-engine fallback is phrased
   * separately below, naming the engine it falls back to. */
  function importAdjustmentText(adjustments) {
    var phrases = {
      unknownFields: ['unknown field', 'unknown fields',
        'will be dropped'],
      trimmedEngineValues: ['search-engine name or URL',
        'search-engine names or URLs', 'will be trimmed'],
      normalizedAddresses: ['address', 'addresses',
        'will be normalised'],
      duplicateEntries: ['duplicate entry', 'duplicate entries',
        'will be merged into one'],
      adjustedTitles: ['title', 'titles',
        'will be trimmed, shortened or replaced by the host'],
      adjustedTimes: ['saved time', 'saved times',
        'will be adjusted'],
      droppedDownloadAddresses: ['download address',
        'download addresses',
        'will be dropped (the entries are kept)'],
      adjustedDownloadNames: ['download file name',
        'download file names', 'will be cleaned or shortened'],
      adjustedDownloadSources: ['download source',
        'download sources', 'will be cleaned or shortened'],
      reissuedDownloadIds: ['download id', 'download ids',
        'will be reissued'],
      coercedPins: ['pinned flag', 'pinned flags',
        'will be read as true or false'],
      adjustedActiveIndex: ['saved-session active place',
        'saved-session active places', 'will be adjusted'],
      droppedSessions: ['empty saved session',
        'empty saved sessions', 'will be dropped'],
      droppedOffFeatureEntries: ['entry for a feature the file ' +
        'leaves off', 'entries for features the file leaves off',
        'will be dropped'],
      clampedExpiries: ['permission expiry more than 90 days ' +
        'out', 'permission expiries more than 90 days out',
        'will be shortened to 90 days'],
      givenExpiries: ['permission with no expiry',
        'permissions with no expiry',
        'will be given a 90-day expiry'],
      adjustedExpiries: ['permission expiry',
        'permission expiries',
        'will be rounded down to a whole millisecond'],
      emptyPermissionDetails: ['empty permission detail',
        'empty permission details',
        'will be dropped, so the grant covers the form of ' +
        'the feature with no detail'],
      adjustedPermissionDetails: ['permission detail list',
        'permission detail lists',
        'will be sorted, deduplicated or filled in'],
      defaultedSettings: ['setting the file does not state',
        'settings the file does not state',
        'will take their defaults']
    };
    var parts = Object.keys(phrases).filter(function (kind) {
      return adjustments[kind];
    }).map(function (kind) {
      var phrase = phrases[kind];
      return plural(adjustments[kind], phrase[0], phrase[1]) +
        ' ' + phrase[2];
    });
    return parts.length
      ? ' As it is imported, ' + parts.join(', ') + '.'
      : '';
  }

  /* Each chosen file is a generation: reading is asynchronous,
   * and a file chosen second must not be overtaken by the first
   * file's read finishing after it, or by its confirmation
   * waiting in the queue. */
  var importGeneration = 0;
  $('import-file').addEventListener('change', function (ev) {
    var generation = ++importGeneration;
    var file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    /* A full export holds at most 525 stored entries (200 bookmarks,
     * 200 downloads, 25 closed tabs, 100 session tabs), each with an
     * 8192-character URL and bounded other fields, plus the settings
     * value: under 6 MiB even pretty-printed and escaped. 8 MiB
     * refuses files that cannot be an export without refusing one. */
    if (file.size > 8 * 1024 * 1024) {
      showStatus($('export-status'),
        'That file is too large to be a Yoroxy export.', true);
      return;
    }
    file.text().then(function (text) {
      if (generation !== importGeneration) return;
      var data;
      try {
        data = JSON.parse(text);
      } catch (err) {
        showStatus($('export-status'),
          'That file is not valid JSON.', true);
        return;
      }
      var checked = S.validateImport(data);
      if (!checked.ok) {
        showStatus($('export-status'),
          'Import refused: ' + checked.errors.join(' '), true);
        return;
      }
      var counts = checked.counts;
      openConfirm({
        danger: true,
        key: 'import',
        title: 'Import this file?',
        /* Read when the dialog is shown: what stands now, the
         * unreadable settings value and its readable lists
         * included, is named with its actual counts. */
        text: function () {
          var standing = S.loadError() ? standingDataParts() : [];
          var unreadableLists = LISTS
            .some(function (feature) {
              return S.unreadableList(feature) !== null ||
                S.listAccessUnreadable(feature);
            });
          var unknownKeys = S.unknownStoredKeyCount();
          return 'Replace the current settings and saved pages ' +
            'with this file? It holds ' +
            plural(counts.customEngines, 'custom search engine',
              'custom search engines') + ', ' +
            plural(counts.permissions, 'site permission',
              'site permissions') + ', ' +
            plural(counts.bookmarks, 'bookmark', 'bookmarks') +
            ' in ' + plural(counts.bookmarkFolders || 0,
              'folder', 'folders') +
            ', ' + plural(counts.closedTabs, 'closed tab',
              'closed tabs') + ', ' +
            plural(counts.downloads, 'download', 'downloads') +
            ' and ' + plural(counts.sessionTabs,
              'saved session tab', 'saved session tabs') + '.' +
            (S.loadError()
              ? ' The saved settings now stored could not be ' +
                'read; the unreadable value' +
                (standing.length
                  ? ' and the saved data that can still be read ' +
                    '(' + standing.join(', ') + ')'
                  : '') +
                ' will be replaced. Undo restores the ' +
                'unreadable value and the readable entries' +
                (unreadableLists
                  ? ', but not an unreadable saved list value.'
                  : '.')
              : unreadableLists
                ? ' Unreadable saved data now stored will be ' +
                  'replaced and cannot be restored by undo.'
                : '') +
            (unknownKeys === null
              ? ' Saved values this version does not know may ' +
                'stand in storage and will be deleted; undo ' +
                'cannot restore them.'
              : unknownKeys
                ? ' ' + plural(unknownKeys, 'saved value',
                    'saved values') +
                  ' this version does not know will be ' +
                  'deleted; undo cannot restore ' +
                  (unknownKeys === 1 ? 'it.' : 'them.')
                : '') +
            (checked.excludedEngines
              ? ' ' + plural(checked.excludedEngines,
                  'search engine', 'search engines') +
                ' with credentials in the URL will be left out.'
              : '') +
            (checked.adjustments &&
                checked.adjustments.defaultEngineFallback
              ? ' The file makes an excluded search engine the ' +
                'default, so the default will fall back to ' +
                'Startpage.'
              : '') +
            importAdjustmentText(checked.adjustments || {}) +
            (checked.excludedPermissions
              ? ' ' + plural(checked.excludedPermissions,
                  'site permission entry',
                  'site permission entries') +
                ' will not remain as separate entries: ' +
                'duplicates merge into one grant, and expired ' +
                'or unstorable entries are left out.'
              : '') +
            ' You can undo this.';
        },
        confirmLabel: 'Import and replace',
        onConfirm: function () {
          if (generation !== importGeneration) {
            showStatus($('export-status'),
              'That import was superseded by a newer file.', true);
            return;
          }
          var snapshot = S.snapshotData();
          var result = S.restoreData(checked.data);
          if (!result.applied) {
            showStatus($('export-status'),
              'Import could not be saved to storage, so ' +
              'nothing was changed.', true);
            render();
            return;
          }
          showStatus($('export-status'), result.persisted
            ? 'Import complete.'
            : result.partial
              ? 'Import only partly saved: some of it could ' +
                'not be written to storage and may roll back ' +
                'when this window closes.'
              : 'Import applied in this window only: it could ' +
                'not be saved to storage.', !result.persisted);
          /* The edit form named an engine as it stood
           * before the import: it does not stand over the
           * imported list, where its save would write the
           * pre-import values back. */
          engineView.stopEditing();
          showUndo('Settings and saved pages imported.', function () {
            var undo = S.restoreData(snapshot);
            if (undo.applied) {
              engineView.stopEditing();
              render();
            }
            if (!undo.persisted) {
              showStatus($('export-status'), undo.applied
                ? 'Undo applied in this window only: it could ' +
                  'not be saved to storage.'
                : 'Undo could not be saved to storage, so ' +
                  'nothing was changed.', true);
            }
          });
          render();
        }
      });
    }, function () {
      if (generation !== importGeneration) return;
      showStatus($('export-status'),
        'That file could not be read.', true);
    });
  });

  function resetSummaryText() {
    var settings = S.load();
    var settingsUnreadable = !!S.loadError();
    /* featureCount names the readable entries standing even
     * while the settings value is unreadable and the session
     * gate is unknown, so the deletion is confirmed with its actual
     * counts, never zeroes over live lists. */
    var parts = [
      plural(settings.search.customEngines.length,
        'custom search engine', 'custom search engines'),
      plural(settings.permissions.length,
        'saved site permission', 'saved site permissions'),
      featureDataText('bookmarks', S.featureCount('bookmarks')),
      plural(S.featureCount('closedTabs'), 'closed tab',
        'closed tabs'),
      plural(S.featureCount('downloads'), 'download',
        'downloads') + ' in the download list'
    ];
    var sessionTabs = S.featureCount('sessionRestore');
    parts.push(sessionTabs
      ? 'a saved session of ' + plural(sessionTabs, 'tab', 'tabs')
      : 'no saved session');
    var unreadableLists = LISTS
      .filter(function (feature) {
        return S.unreadableList(feature) !== null ||
          S.listAccessUnreadable(feature);
      });
    var unknownKeys = S.unknownStoredKeyCount();
    return 'Resetting restores every setting to its default (theme, ' +
      'tab layout, default search engine and the session-restore ' +
      'switch) and deletes ' + parts.join(', ') +
      (unreadableLists.length
        ? ', and unreadable saved data for ' +
          unreadableLists.map(function (feature) {
            return FEATURE_NAMES[feature];
          }).join(', ') + ' that could not be read'
        : '') +
      (settingsUnreadable
        ? ', and the unreadable saved settings value itself, ' +
          'whose settings, search engines and permissions ' +
          'cannot be read or counted'
        : '') +
      (unknownKeys === null
        ? ', and any saved values this version does not know'
        : unknownKeys
          ? ', and ' + plural(unknownKeys, 'saved value',
              'saved values') + ' this version does not know'
          : '') +
      '. Open tabs are not closed, and site data and cookies ' +
      'are not deleted (delete those under Site permissions). ' +
      (unknownKeys === null || unknownKeys
        ? 'Saved values this version does not know cannot be ' +
          'restored by undo. '
        : '') +
      (unreadableLists.length
        ? 'You can undo this, but undo restores the readable ' +
          'entries' +
          (settingsUnreadable
            ? ' and the unreadable settings value' : '') +
          ' only; the unreadable saved list values cannot be ' +
          'restored.'
        : settingsUnreadable
          ? 'You can undo this, including restoring the ' +
            'unreadable settings value and the readable entries.'
          : 'You can undo this.');
  }

  $('reset-btn').addEventListener('click', function () {
    openConfirm({
      danger: true,
      title: 'Reset to defaults?',
      text: resetSummaryText,
      confirmLabel: 'Reset',
      onConfirm: function () {
        var snapshot = S.snapshotData();
        var result = S.reset();
        if (!result.applied) {
          showStatus($('export-status'),
            'Reset could not be saved to storage, so nothing ' +
            'was changed.', true);
          render();
          $('reset').focus();
          return;
        }
        /* Only once the reset landed: a reset that could
         * not be applied changed nothing, and the drafts
         * standing in the engine forms are not its to
         * throw away. */
        engineView.stopEditing();
        showNotice('');
        addForm.reset();
        refreshAddWarning();
        showError($('add-name-error'), '');
        showError($('add-url-error'), '');
        showError($('add-general-error'), '');
        setInvalid(addName, false);
        setInvalid(addUrl, false);
        if (!result.persisted) {
          showStatus($('export-status'), result.partial
            ? 'Reset only partly saved: some of it could not ' +
              'be written to storage and may roll back when ' +
              'this window closes.'
            : 'Reset applied in this window only: it could ' +
              'not be saved to storage.', true);
        }
        showUndo('Settings reset to defaults.', function () {
          var undo = S.restoreData(snapshot);
          if (undo.applied) {
            engineView.stopEditing();
            render();
          }
          if (!undo.persisted) {
            showStatus($('export-status'), undo.applied
              ? 'Undo applied in this window only: it could ' +
                'not be saved to storage.'
              : 'Undo could not be saved to storage, so ' +
                'nothing was changed.', true);
          }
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
    renderSite();
    renderShare();
    engineView.render(settings);
    renderPermissions(settings);
    refreshSites(false);
    var customCount = settings.search.customEngines.length;
    var atCap = customCount >= C.MAX_CUSTOM_ENGINES;
    var capNotice = $('engine-cap-notice');
    capNotice.hidden = !atCap;
    capNotice.textContent = atCap
      ? 'The limit of ' + C.MAX_CUSTOM_ENGINES + ' custom search engines ' +
        'is reached. Delete one before adding another.'
      : '';
    /* Reaching the cap disables the add form: a control it
     * disables under the focus hands focus to the section,
     * where the cap notice stands, instead of the page body.
     * Focus elsewhere is never taken. */
    var addSubmit = addForm.querySelector('button[type="submit"]');
    var addHadFocus = atCap &&
      (document.activeElement === addName ||
        document.activeElement === addUrl ||
        document.activeElement === addSubmit);
    addName.disabled = atCap;
    addUrl.disabled = atCap;
    addSubmit.disabled = atCap;
    applySettingsSearch();
    if (addHadFocus) {
      /* The settings search may be hiding the section itself:
       * then the search field is where focus can stand. */
      if ($('search').hidden) searchInput.focus();
      else $('search').focus();
    }
  }

  /* The section a sub-page address names (?section=content, from
   * yoroxy://settings/content), or a fragment naming a section. */
  var SECTION_TARGETS = {
    appearance: 'appearance',
    search: 'search',
    content: 'permissions',
    shortcuts: 'shortcuts',
    reset: 'reset'
  };

  function scrollToSection(id) {
    /* Following a link to a section is not a search: a filter left
     * over from searching must not hide the section asked for. */
    clearSettingsSearch();
    renderSite();
    renderShare();
    var target = document.getElementById(id);
    if (!target || target.hidden) return false;
    target.scrollIntoView({ block: 'start' });
    target.focus({ preventScroll: true });
    return true;
  }

  function scrollToHash() {
    var id = hashParams().name;
    var known = ['appearance', 'search', 'permissions', 'features',
      'site', 'share', 'shortcuts', 'export', 'reset'];
    if (known.indexOf(id) === -1) return;
    scrollToSection(id);
  }

  function openAtSection() {
    var section = new URLSearchParams(global.location.search)
      .get('section');
    if (section && SECTION_TARGETS[section]) {
      scrollToSection(SECTION_TARGETS[section]);
      return;
    }
    scrollToHash();
  }

  /* The contents links for sub-pages submit the sub-page address,
   * so the tab's address names the section, as typing
   * yoroxy://settings/content does. A link that could not be
   * opened says so beside the contents instead of silently
   * doing nothing. */
  function tocGo(opened) {
    showStatus($('toc-status'), opened
      ? '' : 'That section could not be opened from here.', !opened);
  }
  document.querySelectorAll('[data-settings-section]')
    .forEach(function (link) {
      link.addEventListener('click', function (ev) {
        ev.preventDefault();
        tocGo(P.openInternal('settings',
          link.getAttribute('data-settings-section'),
          ev.ctrlKey || ev.metaKey || ev.shiftKey));
      });
      /* A middle click fires auxclick, never click: without
       * this it would follow the raw fragment out of the shell
       * instead of opening the section in a new tab through it,
       * as the page navigation links guard against. */
      link.addEventListener('auxclick', function (ev) {
        if (ev.button !== 1) return;
        ev.preventDefault();
        tocGo(P.openInternal('settings',
          link.getAttribute('data-settings-section'), true));
      });
    });

  /* The other contents links name sections of this page itself
   * (Saved pages, Site, Share link, Export and import): a plain
   * click scrolls to the section, and a modifier click submits
   * the section's address through the shell for a new tab, as
   * the sub-page links do. Following the bare fragment instead
   * would replace #site=<origin> / #share=<link> with #site /
   * #share, and the section - which exists only for that
   * address - would vanish under the click. */
  ['features', 'site', 'share', 'export'].forEach(function (id) {
    var link = document.querySelector('.toc a[href="#' + id + '"]');
    if (!link) return;
    link.addEventListener('click', function (ev) {
      ev.preventDefault();
      if (ev.ctrlKey || ev.metaKey || ev.shiftKey) {
        var hash = hashParams().name === id
          ? global.location.hash : '#' + id;
        tocGo(P.openAddress('yoroxy://settings' + hash, true));
        return;
      }
      tocGo(scrollToSection(id));
    });
    link.addEventListener('auxclick', function (ev) {
      if (ev.button !== 1) return;
      ev.preventDefault();
      var hash = hashParams().name === id
        ? global.location.hash : '#' + id;
      tocGo(P.openAddress('yoroxy://settings' + hash, true));
    });
  });

  /* Search settings: sections whose text (or a synonym for it) does
   * not match are hidden until the search is cleared. Site and Share
   * take part while they are available for their own addresses. */
  var SECTION_KEYWORDS = {
    appearance: 'theme dark light system color colour layout vertical horizontal tabs',
    search: 'engine google duckduckgo bing startpage brave yahoo query default',
    features: 'save stored session restore privacy',
    permissions: 'camera microphone location allow always grant site feature expiry content data delete cookies storage sites erase wipe',
    site: 'data delete cookies storage origin permissions content',
    share: 'link copy send invite goto',
    shortcuts: 'keyboard keys alt hotkeys',
    export: 'export import backup file download upload',
    reset: 'defaults clear delete restore'
  };
  var SYNONYMS = {
    dark: ['theme'], light: ['theme'], colour: ['theme', 'color'],
    color: ['theme'], favourites: ['bookmarks'], favorites: ['bookmarks'],
    backup: ['export'], restore: ['session', 'closed'],
    erase: ['delete'], wipe: ['delete'],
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
    var total = 0;
    /* A render under a standing search can hide the section
     * focus stands in (its text matched through a name that
     * just went): focus lands on the search field that hid
     * it, not the page body. Typing in that field never
     * stands in a section, so it is never taken. */
    var focusHidden = false;
    document.querySelectorAll('.sections > .section').forEach(function (section) {
      if ((section.id === 'site' || section.id === 'share') &&
          !section.hasAttribute('data-available')) {
        if (section.contains(document.activeElement)) {
          focusHidden = true;
        }
        section.hidden = true;
        return;
      }
      total++;
      var match = sectionMatches(section, query);
      if (!match && section.contains(document.activeElement)) {
        focusHidden = true;
      }
      section.hidden = !match;
      if (match) shown++;
    });
    if (focusHidden) searchInput.focus();
    var noResults = $('settings-no-results');
    noResults.hidden = shown !== 0;
    if (!shown) {
      /* The permission list's form, quoting the search as
       * typed rather than lower-cased for matching. */
      noResults.textContent = 'No setting matches "' +
        searchInput.value.trim() + '". Clear the search to see ' +
        'all ' + total + '.';
    }
    $('settings-search-clear').hidden = !searchInput.value;
  }

  function clearSettingsSearch() {
    if (!searchInput.value) return;
    searchInput.value = '';
    applySettingsSearch();
  }

  searchInput.addEventListener('input', applySettingsSearch);
  searchInput.addEventListener('keydown', function (ev) {
    if (ev.isComposing || ev.keyCode === 229) return;
    /* Plain Escape only: a modified Escape is not this field's. */
    if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey &&
        !ev.metaKey && !ev.shiftKey && searchInput.value) {
      ev.preventDefault();
      ev.stopPropagation();
      clearSettingsSearch();
    }
  });
  $('settings-search-clear').addEventListener('click', function () {
    clearSettingsSearch();
    searchInput.focus();
  });

  S.onChange(render);
  global.addEventListener('hashchange', scrollToHash);
  render();
  openAtSection();
})(window);
