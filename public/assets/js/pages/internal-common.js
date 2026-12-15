/*
 * Shared wiring for the internal pages (History, Bookmarks,
 * Downloads, Settings, Version): the page navigation, the
 * confirmation dialog, the undo bar, saved-page rows, and the
 * small helpers every page uses. Each page's own script holds
 * only its sections.
 *
 * A destructive action either asks first (bulk deletions, turning
 * a feature off, deleting site data, reset, import) or can be
 * undone from the undo bar; bulk actions do both where the data
 * can be put back. Undo entries stack: the bar shows the newest,
 * and Ctrl+Z takes them back newest first.
 */
(function (global) {
  'use strict';

  var Y = global.Yoroxy;
  var S = Y.settings;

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

  /* Opens an address through the shell, so a web page opens
   * proxied and an internal page opens as itself. Standalone (no
   * shell around this page), a web address goes through the
   * container's goto hand-off and an internal address is the
   * page's own path. */
  function openAddress(url, newTab) {
    if (Y.shellClient && Y.shellClient.submit(url, !!newTab)) return true;
    if (Y.shellClient && Y.shellClient.inShell()) return false;
    var target;
    var internal = /^yoroxy:\/\/([a-z]+)(\/[a-z]+)?([?#].*)?$/.exec(url);
    if (internal) {
      target = '/internal/' + internal[1] + '.html' +
        (internal[2] ? '?section=' + internal[2].slice(1) : '') +
        (internal[3] && internal[3].charAt(0) === '#'
          ? internal[3] : '');
    } else {
      target = '/container.html#goto=' + encodeURIComponent(url);
    }
    if (newTab) {
      var opened = global.open(target, '_blank', 'noopener');
      return !!opened;
    }
    global.location.href = target;
    return true;
  }

  function openInternal(name, section, newTab) {
    return openAddress(
      'yoroxy://' + name + (section ? '/' + section : ''), newTab);
  }

  /* The navigation every internal page carries, filled into the
   * page's [data-internal-nav] element. Links are real links to
   * the pages' own paths; in the shell they submit the internal
   * address instead, so the tab's address names the page. */
  var NAV_PAGES = [
    ['history', 'History'],
    ['bookmarks', 'Bookmarks'],
    ['downloads', 'Downloads'],
    ['settings', 'Settings'],
    ['version', 'Version']
  ];

  function initNav(current) {
    var host = document.querySelector('[data-internal-nav]');
    if (!host) return;
    host.textContent = '';
    NAV_PAGES.forEach(function (pair) {
      var link = el('a', 'internal-nav-link', pair[1]);
      link.href = '/internal/' + pair[0] + '.html';
      if (pair[0] === current) link.setAttribute('aria-current', 'page');
      link.addEventListener('click', function (ev) {
        ev.preventDefault();
        openInternal(pair[0], null,
          ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.button === 1);
      });
      host.appendChild(link);
    });
  }

  /* ------------------------------------------------- confirmations, undo */

  var dialog = null;
  var dialogTitle = null;
  var dialogText = null;
  var dialogConfirm = null;
  var confirmAction = null;
  var confirmReturnFocus = null;

  function ensureDialog() {
    if (dialog) return true;
    dialog = $('confirm-dialog');
    if (!dialog) return false;
    dialogTitle = $('confirm-dialog-title');
    dialogText = $('confirm-text');
    dialogConfirm = dialog.querySelector('button[value="confirm"]') ||
      dialog.querySelector('.btn-danger-solid');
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
    return true;
  }

  /*
   * One confirmation dialog for every destructive action that asks:
   * opts = { title, text, confirmLabel, value?, onConfirm }. Cancel
   * (or Escape) changes nothing and returns focus to the control
   * that asked.
   */
  function openConfirm(opts) {
    if (!ensureDialog() || dialog.open) return;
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

  var undoStack = [];

  function renderUndo() {
    var bar = $('undo-bar');
    if (!bar) return;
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

  function initUndo() {
    var btn = $('undo-btn');
    var close = $('undo-close');
    if (btn) btn.addEventListener('click', function () { popUndo(true); });
    if (close) {
      close.addEventListener('click', function () { popUndo(false); });
    }
    document.addEventListener('keydown', function (ev) {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey) return;
      if (String(ev.key).toLowerCase() !== 'z') return;
      /* In a text field Ctrl+Z is the field's own undo. */
      var target = ev.target;
      if (target && (target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          (target.tagName === 'INPUT' && !target.readOnly &&
            /^(text|search|url|email|password|number|tel|)$/
              .test(target.type || '')))) {
        return;
      }
      if (popUndo(true)) ev.preventDefault();
    });
  }

  /* -------------------------------------------------------- saved rows */

  var FEATURE_NAMES = {
    bookmarks: 'Bookmarks',
    closedTabs: 'Restore closed tabs',
    sessionRestore: 'Session restore',
    downloads: 'Download list'
  };

  /* One saved page: a real link (its address is the href, so it can
   * be copied or inspected; opening is routed through the shell so
   * the page opens proxied, in this tab or a new one with a modifier
   * click), its saved date, and its actions beside it. */
  function savedRow(item, opts) {
    opts = opts || {};
    var row = el('div', 'saved-row');
    var main = el('div', 'saved-main');
    var link = el('a', 'saved-title', item.title || item.url);
    link.href = item.url;
    link.title = (item.title || item.url) + '\n' + item.url;
    link.setAttribute('aria-label', 'Open ' + (item.title || item.url));
    link.addEventListener('click', function (ev) {
      ev.preventDefault();
      var newTab = ev.ctrlKey || ev.metaKey || ev.shiftKey ||
        ev.button === 1;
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
    if (meta.length) {
      main.appendChild(el('span', 'saved-meta', meta.join(' · ')));
    }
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
    (opts.extraActions || []).forEach(function (extra) {
      actionButton(extra.label, extra.ariaLabel || extra.label,
        !!extra.danger, extra.run);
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
    var section = $(sectionId);
    if (section) section.focus();
  }

  function renderSavedList(listId, items, opts) {
    var listEl = $(listId);
    if (!listEl) return;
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
          if (opts.onStatus) {
            opts.onStatus(FEATURE_NAMES[opts.turnOnFeature] + ' is on.');
          }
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
        extraActions: opts.extraActions
          ? opts.extraActions(item, index) : null,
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
        if (!section) return;
        section.insertBefore(node, section.querySelector('.saved-list'));
      }
      showStatus(node, message);
    };
  }

  /* Bulk deletion: asks first, and the whole snapshot can be put
   * back from the undo bar. */
  function confirmClearAll(opts) {
    openConfirm({
      title: opts.title,
      text: opts.text + ' You can undo this.',
      confirmLabel: opts.confirmLabel,
      onConfirm: function () {
        var snapshot = S.snapshotData();
        opts.clear();
        showUndo(opts.doneText, function () { S.restoreData(snapshot); });
        var section = $(opts.sectionId);
        if (section) section.focus();
      }
    });
  }

  /* A list page's search box: typing filters, Escape clears, and
   * the clear button follows the text. `apply(query)` re-renders. */
  function initListSearch(inputId, clearId, apply) {
    var input = $(inputId);
    var clear = $(clearId);
    if (!input) return function () { return ''; };
    function run() {
      if (clear) clear.hidden = !input.value;
      apply(input.value.trim().toLowerCase());
    }
    input.addEventListener('input', run);
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && input.value) {
        ev.preventDefault();
        ev.stopPropagation();
        input.value = '';
        run();
      }
    });
    if (clear) {
      clear.addEventListener('click', function () {
        input.value = '';
        run();
        input.focus();
      });
    }
    return function () { return input.value.trim().toLowerCase(); };
  }

  function matchesQuery(query, parts) {
    if (!query) return true;
    var haystack = parts.filter(Boolean).join('\n').toLowerCase();
    return query.split(/\s+/).every(function (term) {
      return haystack.indexOf(term) !== -1;
    });
  }

  Y.internalPage = {
    $: $,
    el: el,
    plural: plural,
    formatWhen: formatWhen,
    copyText: copyText,
    showStatus: showStatus,
    openAddress: openAddress,
    openInternal: openInternal,
    initNav: initNav,
    openConfirm: openConfirm,
    showUndo: showUndo,
    popUndo: popUndo,
    initUndo: initUndo,
    FEATURE_NAMES: FEATURE_NAMES,
    savedRow: savedRow,
    focusAfterDelete: focusAfterDelete,
    renderSavedList: renderSavedList,
    savedStatus: savedStatus,
    confirmClearAll: confirmClearAll,
    initListSearch: initListSearch,
    matchesQuery: matchesQuery
  };
})(window);
