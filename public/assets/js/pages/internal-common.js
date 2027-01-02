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

  /* When a saved row was saved, as a browser's history
   * dates its rows: the time alone today, "Yesterday" with
   * the time yesterday, the date and time before that. */
  function formatWhen(at) {
    if (!at || at < 0) return '';
    var date = new Date(at);
    if (isNaN(date.getTime())) return '';
    var time = date.toLocaleTimeString([],
      { hour: 'numeric', minute: '2-digit' });
    var startOfDay = function (d) {
      return new Date(d.getFullYear(), d.getMonth(), d.getDate());
    };
    var days = Math.round(
      (startOfDay(new Date()) - startOfDay(date)) / 86400000);
    if (days === 0) return time;
    if (days === 1) return 'Yesterday, ' + time;
    return date.toLocaleDateString() + ', ' + time;
  }

  /* Copies text; resolves false when the browser refuses, so the
   * caller can offer the text in a field to copy by hand. */
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(
        function () { return true; },
        function () { return false; });
    }
    var active = document.activeElement;
    var field = el('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.className = 'visually-hidden';
    document.body.appendChild(field);
    field.select();
    var copied = false;
    try { copied = document.execCommand('copy'); } catch (err) { /* below */ }
    field.remove();
    /* Selecting took focus; hand it back where it stood. */
    if (active && active.focus && document.contains(active) &&
        document.activeElement !== active) active.focus();
    return Promise.resolve(copied);
  }

  /* A failure is marked and announced as an alert; a success or
   * plain information stays a polite status. Only the caller
   * knows which its message is, so it says so with `failed`. */
  function showStatus(node, message, failed) {
    if (!node) return;
    /* The role stands before the text lands in it, so the
     * announcement is made as the kind it is. */
    node.setAttribute('role', failed && message ? 'alert' : 'status');
    node.textContent = message || '';
    node.hidden = !message;
    node.classList.toggle('is-error', !!failed && !!message);
  }

  /* Opens an address through the shell, so a web page opens
   * proxied and an internal page opens as itself. Standalone (no
   * shell around this page), the address goes to the hand-off
   * target (common/url-codec.js gotoTarget: the container's goto
   * hand-off for a web page, the page's own path for an internal
   * page). common/shell-client.js and common/url-codec.js load
   * before this file in every internal page's bundle. */
  function openAddress(url, newTab) {
    if (Y.shellClient.submit(url, !!newTab)) return true;
    if (Y.shellClient.inShell()) return false;
    var target = Y.urlCodec.gotoTarget(url);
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
    ['history', 'History', 'clock'],
    ['bookmarks', 'Bookmarks', 'star'],
    ['downloads', 'Downloads', 'download'],
    ['settings', 'Settings', 'settings'],
    ['version', 'Version', 'info']
  ];

  function initNav(current) {
    var host = document.querySelector('[data-internal-nav]');
    if (!host) return;
    host.textContent = '';
    /* A navigation that could not be opened (the shell did not
     * take it, or a standalone new tab was blocked) says so
     * beside the navigation instead of silently doing nothing. */
    var status = $('internal-nav-status');
    if (!status) {
      status = el('p', 'notice');
      status.id = 'internal-nav-status';
      status.setAttribute('role', 'status');
      status.hidden = true;
      host.parentNode.insertBefore(status, host.nextSibling);
    }
    function go(name, newTab) {
      var opened = openInternal(name, null, newTab);
      showStatus(status, opened
        ? '' : 'That page could not be opened from here.', !opened);
    }
    NAV_PAGES.forEach(function (pair) {
      var link = el('a', 'internal-nav-link');
      Y.icons.prepend(link, pair[2]);
      link.appendChild(el('span', null, pair[1]));
      link.href = '/internal/' + pair[0] + '.html';
      if (pair[0] === current) link.setAttribute('aria-current', 'page');
      link.addEventListener('click', function (ev) {
        ev.preventDefault();
        go(pair[0], ev.ctrlKey || ev.metaKey || ev.shiftKey);
      });
      /* A middle click fires auxclick, never click: without this
       * it would follow the raw href out of the shell instead of
       * opening the page in a new tab through it. */
      link.addEventListener('auxclick', function (ev) {
        if (ev.button !== 1) return;
        ev.preventDefault();
        go(pair[0], true);
      });
      host.appendChild(link);
    });
    /* Every internal page starts keyboard focus on its heading,
     * however it was reached - Alt+H / Alt+B / Alt+J, the menu,
     * a typed yoroxy:// address, or a nav link - as the error
     * page does, instead of leaving it in the address bar or on
     * the page body depending on the route. Tab then walks the
     * page from its title. A page that opens at a named section
     * (Settings) moves focus on to that section after this. */
    focusHeading();
  }

  /* ------------------------------------------------- confirmations, undo */

  /* Where focus lands when the control holding it goes away and
   * nothing nearer survives: the page heading, where a keyboard
   * user can find their place again. */
  function focusHeading() {
    var heading = document.querySelector('h1');
    if (!heading) return;
    if (!heading.hasAttribute('tabindex')) {
      heading.setAttribute('tabindex', '-1');
    }
    heading.focus();
  }

  var dialog = null;
  var dialogTitle = null;
  var dialogText = null;
  var dialogScroll = null;
  var dialogActions = null;
  var dialogConfirm = null;
  var confirmCurrent = null; // { opts, returnFocus } on screen
  var confirmQueue = []; // requests waiting their turn, in order

  /* The scrolling text and the answer row are Tab stops only
   * while they overflow: at a height where everything stands
   * in view an extra stop on text that cannot scroll is one
   * Tab press spent on nothing, and on a low screen a region
   * no key can reach leaves the end of the confirmation
   * unread before it is answered. Judged when the dialog is
   * shown, at each Tab, and whenever either region's size
   * changes, so a resize or a zoom step while it stands is
   * picked up at once, not at the next Tab. */
  function reflectDialogScrollFocusable() {
    if (dialogScroll) {
      dialogScroll.tabIndex =
        dialogScroll.scrollHeight > dialogScroll.clientHeight ? 0 : -1;
    }
    if (dialogActions) {
      dialogActions.tabIndex =
        dialogActions.scrollHeight > dialogActions.clientHeight ? 0 : -1;
    }
  }

  function ensureDialog() {
    if (dialog) return true;
    dialog = $('confirm-dialog');
    if (!dialog) return false;
    dialogTitle = $('confirm-dialog-title');
    dialogText = $('confirm-text');
    dialogScroll = dialog.querySelector('.dialog-scroll');
    dialogActions = dialog.querySelector('.actions');
    if (dialogActions) {
      /* The answer row is named,
       * as the scrolling text is in the markup, so the Tab
       * stop it becomes while it overflows says what it
       * holds. */
      dialogActions.setAttribute('role', 'region');
      dialogActions.setAttribute('aria-label', 'Confirmation answers');
    }
    if (global.ResizeObserver) {
      var dialogObserver =
        new global.ResizeObserver(reflectDialogScrollFocusable);
      if (dialogScroll) dialogObserver.observe(dialogScroll);
      if (dialogActions) dialogObserver.observe(dialogActions);
    }
    dialogConfirm = dialog.querySelector('button[value="confirm"]') ||
      dialog.querySelector('.btn-danger-solid');
    /* Tab cycles the dialog's own stops - the scrolling text
     * while it overflows, then its buttons: left to the native
     * modal cycle, it steps onto the document body between the
     * last button and the first, where no control stands. */
    dialog.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Tab' || ev.altKey || ev.ctrlKey || ev.metaKey) return;
      reflectDialogScrollFocusable();
      var stops = (dialogScroll && dialogScroll.tabIndex === 0
        ? [dialogScroll] : [])
        .concat(dialogActions && dialogActions.tabIndex === 0
          ? [dialogActions] : [])
        .concat(Array.prototype.filter.call(
          dialog.querySelectorAll('button'),
          function (btn) { return !btn.disabled && !btn.hidden; }));
      if (!stops.length) return;
      ev.preventDefault();
      var at = stops.indexOf(document.activeElement);
      var step = ev.shiftKey ? -1 : 1;
      var next = at === -1
        ? (ev.shiftKey ? stops.length - 1 : 0)
        : (at + step + stops.length) % stops.length;
      stops[next].focus();
    });
    dialog.addEventListener('close', function () {
      var current = confirmCurrent;
      confirmCurrent = null;
      var confirmed = dialog.returnValue &&
        dialog.returnValue !== 'cancel';
      /* The queue and focus are settled whatever onConfirm does:
       * one throwing must not strand the requests behind it (a
       * feature switch held on, say, still waiting for its answer)
       * or leave focus on the closed dialog. The error itself is
       * not swallowed - it is rethrown once the queue has moved. */
      var error = null;
      try {
        if (confirmed && current && current.opts.onConfirm) {
          current.opts.onConfirm();
        }
      } catch (err) {
        error = err;
      }
      while (confirmQueue.length && !confirmCurrent) {
        try {
          showConfirm(confirmQueue.shift());
        } catch (err) {
          if (!error) error = err;
        }
      }
      var focusLost = !document.activeElement ||
        document.activeElement === document.body ||
        document.activeElement === dialog;
      /* A return target that has since been disabled, or hidden
       * by a [hidden] on itself or an ancestor, cannot take focus
       * back: naming it would drop focus to the body, so it counts
       * as gone and the heading fallback below applies. (Hiding by
       * CSS alone, with no [hidden], is not seen here.) */
      var returnUsable = current && current.returnFocus &&
        current.returnFocus.focus &&
        document.contains(current.returnFocus) &&
        !dialog.contains(current.returnFocus) &&
        !current.returnFocus.disabled &&
        !(current.returnFocus.closest &&
          current.returnFocus.closest('[hidden]'));
      if (!confirmCurrent && returnUsable &&
          (!confirmed || focusLost)) {
        current.returnFocus.focus();
      } else if (!confirmCurrent && focusLost) {
        /* The control that asked is gone, or stood inside the
         * dialog itself: focus would fall to the body. */
        focusHeading();
      }
      if (error) throw error;
    });
    return true;
  }

  /*
   * One confirmation dialog for every destructive action that asks:
   * opts = { title, text, confirmLabel, danger, value?, key?,
   * onConfirm }. `danger` picks the confirm button's colour:
   * destructive actions pass true, merely opening tabs false.
   * title / text / confirmLabel may be functions, read when the
   * dialog is actually shown, so a request that waited in the
   * queue names the counts as they then stand, not as they stood
   * when it was asked. A second request while one is up queues
   * behind it instead of being silently dropped; a queued
   * request with the same `key` is replaced by the newer one
   * (an import file chosen again supersedes the earlier file).
   * Cancel (or Escape) changes nothing and returns focus to the
   * control that asked.
   */
  function confirmText(value) {
    return typeof value === 'function' ? value() : value;
  }

  function showConfirm(entry) {
    /* The texts are read before the entry becomes current: one
     * that throws must not leave a phantom current dialog that
     * every later request queues behind forever. */
    var title = confirmText(entry.opts.title) || 'Are you sure?';
    var text = confirmText(entry.opts.text);
    var label = confirmText(entry.opts.confirmLabel);
    confirmCurrent = entry;
    /* returnValue survives closing: clear it, or dismissing the
     * dialog (Escape) after an earlier confirmation would read as
     * another. */
    dialog.returnValue = '';
    dialogTitle.textContent = title;
    dialogText.textContent = text;
    dialogConfirm.textContent = label;
    dialogConfirm.className = entry.opts.danger
      ? 'btn btn-danger-solid' : 'btn btn-primary';
    dialogConfirm.value = entry.opts.value || 'confirm';
    try {
      dialog.showModal();
    } catch (err) {
      /* No dialog went up: the entry must not stay current, or
       * every later request queues behind a phantom. The caller
       * (the close handler's queue loop, or openConfirm) moves
       * the queue on. */
      confirmCurrent = null;
      throw err;
    }
    /* The dialog element is reused, and its scrolling text
     * keeps the last confirmation's scroll position: every
     * confirmation opens from its title, not from wherever
     * the previous one was read to. */
    if (dialogScroll) dialogScroll.scrollTop = 0;
    reflectDialogScrollFocusable();
    /* The safe choice takes focus first. */
    dialog.querySelector('button[value="cancel"]').focus();
  }

  function openConfirm(opts) {
    if (!ensureDialog()) return;
    /* A request asked while a confirmation is on screen finds
     * focus inside that dialog; naming its button as the return
     * target would strand focus there once both have closed.
     * The waiting request inherits the showing one's return
     * target instead - also when it replaces a queued request
     * of the same key. */
    var returnFocus = document.activeElement;
    if (confirmCurrent && returnFocus && dialog.contains(returnFocus)) {
      returnFocus = confirmCurrent.returnFocus;
    }
    var entry = { opts: opts, returnFocus: returnFocus };
    if (opts.key) {
      for (var i = 0; i < confirmQueue.length; i++) {
        if (confirmQueue[i].opts.key === opts.key) {
          confirmQueue[i] = entry;
          return;
        }
      }
    }
    if (confirmCurrent || dialog.open || confirmQueue.length) {
      confirmQueue.push(entry);
      return;
    }
    try {
      showConfirm(entry);
    } catch (err) {
      /* The queue still moves: a request that could not be shown
       * must not strand the ones behind it. */
      while (confirmQueue.length && !confirmCurrent) {
        try { showConfirm(confirmQueue.shift()); } catch (nextErr) { /* next */ }
      }
      throw err;
    }
  }

  var undoStack = [];

  function renderUndo() {
    var bar = $('undo-bar');
    if (!bar) return;
    var top = undoStack[undoStack.length - 1];
    /* The bar hiding under the focus - the last entry expiring,
     * or the last Undo (or its close) being pressed - would drop
     * focus to the page body: land it on the heading instead.
     * Focus elsewhere is never taken, and while entries remain
     * the bar and its buttons stand, so focus stays put. */
    var hadFocus = !top && bar.contains(document.activeElement);
    bar.hidden = !top;
    if (!top) {
      if (hadFocus) focusHeading();
      return;
    }
    $('undo-text').textContent = top.message +
      (undoStack.length > 1
        ? ' (' + (undoStack.length - 1) + ' earlier undo' +
          (undoStack.length > 2 ? 's' : '') + ' waiting)'
        : '');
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
      /* A confirmation on screen owns the keyboard: Ctrl+Z must
       * not run the undo behind it, and the key is left to the
       * dialog (no preventDefault). */
      if (confirmCurrent || (dialog && dialog.open)) return;
      if (popUndo(true)) ev.preventDefault();
    });
  }

  /* -------------------------------------------------------- saved rows */

  /* The lists' names and the blocked-list wording are the
   * store's (settings/store.js), shared with the shell. */
  var FEATURE_NAMES = S.featureNames;
  var listBlockedText = S.listBlockedText;

  /* What turning session restore on means, said the same way
   * in Settings and on the History page's Turn on button. */
  function sessionRestoreOnText() {
    return FEATURE_NAMES.sessionRestore + ' is on. ' +
      'Open web tabs are saved as they change.';
  }

  /* What tells one saved row from another across a rebuild, for
   * focus restoration: its address and saved moment (and title /
   * pin, which tell identical addresses apart in a session).
   * A caller with a stabler name for the row passes opts.identity. */
  function savedIdentity(item) {
    return JSON.stringify([item.url || '', item.at || null,
      item.title || '', item.pinned ? 1 : 0]);
  }

  /* One action button in a saved row's actions, named for focus
   * restoration by its label. */
  function actionButton(actions, label, ariaLabel, danger, run) {
    var btn = el('button',
      'btn btn-small' + (danger ? ' btn-danger' : ''), label);
    btn.type = 'button';
    btn.setAttribute('aria-label', ariaLabel);
    btn.setAttribute('data-focus-control', label);
    btn.addEventListener('click', run);
    actions.appendChild(btn);
    return btn;
  }

  /* One saved page: a real link whose href is the goto hand-off
   * (common/url-codec.js gotoTarget), so even the browser's own
   * open-in-new-tab, drag and copy-link routes land in a shell
   * that opens the page proxied; a plain or modifier click is
   * routed through this shell instead. The real address stands
   * as the row's text and the title's tooltip. Its saved date
   * and actions sit beside it. */
  function savedRow(item, opts) {
    opts = opts || {};
    var row = el('div', 'saved-row');
    row.__savedIdentity = opts.identity || savedIdentity(item);
    var main = el('div', 'saved-main');
    /* A restricted entry (a closed tab or saved session tab
     * closed under sandbox restrictions) has no goto hand-off:
     * following it, dragging it or copying it would reopen the
     * address without its restrictions, so its title is a
     * button, not a link to nowhere: it opens only through
     * the row's own action, which carries them. */
    var link;
    if (item.sandboxRestrictions) {
      link = el('button', 'saved-title', item.title || item.url);
      link.type = 'button';
    } else {
      link = el('a', 'saved-title', item.title || item.url);
      link.href = Y.urlCodec.gotoTarget(item.url);
    }
    link.title = (item.title || item.url) + '\n' + item.url;
    link.setAttribute('aria-label', 'Open ' + (item.title || item.url));
    link.setAttribute('data-focus-control', 'open');
    function open(newTab) {
      var opened = opts.onOpen ? opts.onOpen(item, newTab)
        : openAddress(item.url, newTab);
      if (!opened && opts.onOpenFailed) opts.onOpenFailed();
    }
    link.addEventListener('click', function (ev) {
      ev.preventDefault();
      open(ev.ctrlKey || ev.metaKey || ev.shiftKey ||
        ev.button === 1);
    });
    link.addEventListener('auxclick', function (ev) {
      if (ev.button !== 1) return;
      ev.preventDefault();
      open(true);
    });
    main.appendChild(link);
    main.appendChild(el('span', 'saved-url', item.url));
    var meta = [];
    if (opts.meta) meta.push(opts.meta);
    if (item.at && !opts.hideSavedDate) {
      meta.push(formatWhen(item.at));
    }
    if (meta.length) {
      main.appendChild(el('span', 'saved-meta', meta.join(' · ')));
    }
    row.appendChild(main);
    var actions = el('span', 'saved-actions');
    (opts.extraActions || []).forEach(function (extra) {
      actionButton(actions, extra.label,
        extra.ariaLabel || extra.label, !!extra.danger, extra.run);
    });
    if (opts.onDelete) {
      actionButton(actions, 'Delete',
        'Delete ' + (item.title || item.url), true, opts.onDelete);
    }
    row.appendChild(actions);
    return row;
  }

  /* After a row is deleted, focus lands on the row that took its
   * place (its Delete button), or the section when none is left.
   * `index` is the deleted row's place among the rows shown, not
   * in the stored list: under a filter the two differ, and focus
   * must land on the visible neighbour. A row without a Delete
   * button (an editor) is passed over for the nearest row with
   * one, forward first. */
  function focusAfterDelete(listEl, index, sectionId) {
    var rows = listEl.querySelectorAll('.saved-row');
    if (rows.length) {
      var at = Math.min(Math.max(index, 0), rows.length - 1);
      var order = [];
      var i;
      for (i = at; i < rows.length; i++) order.push(i);
      for (i = at - 1; i >= 0; i--) order.push(i);
      for (i = 0; i < order.length; i++) {
        var button = rows[order[i]].querySelector(
          '.saved-actions .btn-danger');
        if (button) { button.focus(); return; }
      }
      var link = rows[at].querySelector('.saved-title');
      if (link) { link.focus(); return; }
    }
    var section = $(sectionId);
    if (section) section.focus();
  }

  /* Where focus stands in a saved list, by row identity and
   * control, so a rebuild (a settings change from another tab,
   * say) puts it back on the same row's same control instead
   * of dropping it to the page body. Null when focus is
   * elsewhere or on a row with no identity (an editor). */
  function captureSavedFocus(listEl) {
    var active = document.activeElement;
    if (!active || !listEl.contains(active)) return null;
    var row = active.closest ? active.closest('.saved-row') : null;
    if (!row || row.__savedIdentity === undefined) return null;
    var rows = listEl.querySelectorAll('.saved-row');
    return {
      identity: row.__savedIdentity,
      control: active.getAttribute
        ? active.getAttribute('data-focus-control') : null,
      index: Array.prototype.indexOf.call(rows, row)
    };
  }

  function restoreSavedFocus(listEl, captured) {
    if (!captured) return;
    var rows = listEl.querySelectorAll('.saved-row');
    function controlIn(row) {
      if (!row) return null;
      /* Focus stood on the row itself (the Bookmarks
       * manager's rows are Tab stops): it stands there
       * again, not on the row's Delete button. */
      if (!captured.control && row.tabIndex >= 0) return row;
      var controls = row.querySelectorAll('[data-focus-control]');
      for (var i = 0; i < controls.length; i++) {
        if (controls[i].getAttribute('data-focus-control') ===
            captured.control && !controls[i].disabled) {
          return controls[i];
        }
      }
      var title = row.querySelector('.saved-title');
      return row.querySelector('.saved-actions .btn-danger:not([disabled])') ||
        /* A title that is not a link (the History page's entry
         * rows) cannot take focus; naming it here would leave
         * focus on the page body instead of a real control. */
        (title && (title.tagName === 'A' || title.tabIndex >= 0)
          ? title : null) ||
        row.querySelector('button:not([disabled])');
    }
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].__savedIdentity === captured.identity) {
        var same = controlIn(rows[i]);
        if (same) { same.focus(); return; }
      }
    }
    /* The row itself is gone: the row that took its place, as
     * after a deletion, or the empty list's one control. */
    if (rows.length) {
      var at = Math.min(Math.max(captured.index, 0), rows.length - 1);
      var neighbour = controlIn(rows[at]);
      if (neighbour) { neighbour.focus(); return; }
    }
    var turnOn = listEl.querySelector('.saved-empty button');
    if (turnOn) { turnOn.focus(); return; }
    /* Nothing in the list can take it: the section, not
     * the page body. */
    var section = listEl.closest ? listEl.closest('section') : null;
    if (section) section.focus();
  }

  /* Focus on a list page's non-row control (the session Turn on, a clear /
   * restore button, the search box): a render that hides it or
   * replaces it (that button is rebuilt with the empty
   * list) would drop focus to the page body. The page captures
   * it before rendering, naming the section each control
   * belongs to - pairs of [element or container, sectionId] -
   * and restores after: a control still standing shown keeps
   * the focus it never lost, a hidden or replaced one hands
   * focus to its section. Row controls are captureSavedFocus's
   * above, not this. */
  function captureControlFocus(pairs) {
    var active = document.activeElement;
    if (!active) return null;
    for (var i = 0; i < pairs.length; i++) {
      var host = pairs[i][0];
      if (host && (host === active ||
          (host.contains && host.contains(active)))) {
        return { control: active, sectionId: pairs[i][1] };
      }
    }
    return null;
  }

  function restoreControlFocus(captured) {
    if (!captured) return;
    var control = captured.control;
    if (document.contains(control) && !control.disabled &&
        !(control.closest && control.closest('[hidden]'))) return;
    var section = $(captured.sectionId);
    if (section) section.focus();
  }

  function renderSavedList(listId, items, opts) {
    var listEl = $(listId);
    if (!listEl) return;
    var captured = captureSavedFocus(listEl);
    listEl.textContent = '';
    if (!items.length) {
      var empty = el('div', 'saved-empty');
      empty.appendChild(el('p', 'row-desc', opts.emptyText));
      if (opts.turnOnSessionRestore) {
        var turnOn = el('button', 'btn btn-small',
          'Turn on ' + FEATURE_NAMES.sessionRestore);
        turnOn.type = 'button';
        turnOn.addEventListener('click', function () {
          /* Refused while the saved settings cannot be read:
           * the gate is unknown, and turning session restore on
           * would clear a readable session as stale. */
          var turnedOn = S.setSessionRestore(true);
          if (opts.onStatus) {
            var isOn = S.load().features.sessionRestore;
            opts.onStatus(turnedOn
              ? sessionRestoreOnText()
              : isOn
                ? FEATURE_NAMES.sessionRestore +
                  ' is on in this window only: the change could ' +
                  'not be saved to storage, so it will not stand ' +
                  'when this window closes.'
                : FEATURE_NAMES.sessionRestore +
                  ' could not be turned on: ' +
                  (S.loadError()
                    ? 'saved settings could not be read, so ' +
                      'nothing was changed. Open Settings to ' +
                      'copy or discard the unreadable value.'
                    : 'the change could not be saved to ' +
                      'storage, so nothing was changed.'),
              !turnedOn);
          }
        });
        empty.appendChild(turnOn);
      }
      listEl.appendChild(empty);
      restoreSavedFocus(listEl, captured);
      return;
    }
    /* Identical rows (the same tab twice in a session) are told
     * apart by their occurrence among equals, so focus returns
     * to the same one of them. */
    var seenIdentities = Object.create(null);
    items.forEach(function (item, index) {
      var base = opts.identity ? opts.identity(item, index)
        : savedIdentity(item);
      var occurrence = seenIdentities[base] || 0;
      seenIdentities[base] = occurrence + 1;
      listEl.appendChild(savedRow(item, {
        identity: base + '#' + occurrence,
        meta: opts.meta ? opts.meta(item, index) : '',
        onOpen: opts.onOpen
          ? function (entry, newTab) {
              return opts.onOpen(entry, index, newTab);
            }
          : null,
        onOpenFailed: opts.onOpenFailed,
        extraActions: opts.extraActions
          ? opts.extraActions(item, index) : null,
        onDelete: opts.onDelete
          ? function () { opts.onDelete(item, index); } : null
      }));
    });
    restoreSavedFocus(listEl, captured);
  }

  /* Why changes are not reaching storage, or '': the warning
   * every internal page shows while it stands. The memory
   * fallback is per top window, so the text says exactly that:
   * other windows do not see these changes, and they are lost
   * when this window closes. A divergence (another window's
   * saved value replaced an unsaved change here) is named
   * instead, as the more specific loss. */
  function storageWarningText() {
    if (S.storageDiverged && S.storageDiverged()) {
      /* The loss stands until a write reaches storage again
       * (persistence.js clears the record then). While storage
       * is saving again but no write has landed yet, only the
       * loss itself is stated, in the past tense: the present
       * tense claim that changes cannot be saved would not
       * be true. */
      if (S.isPersistent()) {
        return 'Another window saved newer settings or saved ' +
          'pages, and an unsaved change in this window was ' +
          'replaced by them.';
      }
      return 'Another window saved newer settings or saved ' +
        'pages, and an unsaved change in this window was ' +
        'replaced by them. Changes that cannot be saved apply ' +
        'in this window only, are not seen by other windows, ' +
        'and are lost when this window closes.';
    }
    if (!S.isPersistent()) {
      return 'Changes cannot be saved to storage right now ' +
        '(it may be full or unavailable). They apply in this ' +
        'window only, are not seen by other windows, and are ' +
        'lost when this window closes.';
    }
    return '';
  }

  /* The storage warning as a banner at the top of the page,
   * standing in the markup as a live region and filled
   * only when its text changes. */
  function renderStorageWarning() {
    var banner = $('storage-warning');
    if (!banner) return;
    var text = storageWarningText();
    banner.hidden = !text;
    if (text && banner.textContent !== text) {
      banner.textContent = text;
    }
  }

  /* The status element stands in the page's markup, as
   * every other live region does: one created and filled
   * in the same task may never be announced. */
  function savedStatus(sectionId) {
    return function (message, failed) {
      showStatus($(sectionId + '-status'), message, failed);
    };
  }

  /* Bulk deletion: asks first, and what was deleted can be put
   * back from the undo bar. The undo is scoped to the one feature
   * cleared (opts.feature): it merges that list back and leaves
   * every other setting and list, including changes made while
   * the undo was offered, as they stand. */
  function confirmClearAll(opts) {
    openConfirm({
      danger: true,
      title: opts.title,
      text: function () { return confirmText(opts.text) + ' You can undo this.'; },
      confirmLabel: opts.confirmLabel,
      onConfirm: function () {
        /* A list that cannot be read whole is not cleared
         * behind a count of its readable entries: the clear
         * refuses, nothing is deleted, and no undo is offered
         * for a deletion that did not happen. */
        var blocked = listBlockedText(opts.feature);
        if (blocked || S.loadError()) {
          savedStatus(opts.sectionId)(blocked ||
            'Saved settings could not be read, so nothing was ' +
            'changed. Open Settings to copy or discard the ' +
            'unreadable value.', true);
          var blockedSection = $(opts.sectionId);
          if (blockedSection) blockedSection.focus();
          return;
        }
        var snapshot = S.snapshotFeature(opts.feature);
        var standing = snapshot && (snapshot.session
          ? snapshot.session.tabs.length
          : (snapshot.list || []).length);
        if (!standing) {
          /* Emptied elsewhere while the confirmation stood:
           * this press removed nothing, so no Undo stands
           * for it. */
          savedStatus(opts.sectionId)(opts.alreadyText, false);
          var emptySection = $(opts.sectionId);
          if (emptySection) emptySection.focus();
          return;
        }
        var cleared = opts.clear();
        showUndo(cleared === false
          ? opts.doneText + ' The deletion could not be saved ' +
            'to storage, so the list may return when this ' +
            'window closes.'
          : opts.doneText, function () {
          /* The undo is spent either way: entries that could
           * not be put back (session restore went off, or the
           * list filled meanwhile) are named in the section's
           * status instead of silently staying deleted.
           * Entries already back are not failures. */
          var result = S.restoreFeature(snapshot, false);
          if (result && !result.missing && !result.persisted) {
            savedStatus(opts.sectionId)(
              'Undo restored the entries in this window only: ' +
              'the change could not be saved to storage.', true);
          } else if (!result || result.missing) {
            savedStatus(opts.sectionId)(result && result.restored
              ? 'Undo restored ' + result.restored + ' of ' +
                (result.restored + result.missing) + ' entries; ' +
                plural(result.missing, 'entry', 'entries') +
                ' could not be restored.'
              : 'The deleted entries could not be restored.', true);
          }
        });
        var section = $(opts.sectionId);
        if (section) section.focus();
      }
    });
  }

  /* A list page's search box: typing filters, Escape clears, and
   * the clear button follows the text. `apply(query, text)`
   * re-renders: query is trimmed and lower-cased for matching,
   * text is the trimmed input as typed, for quoting back. */
  function initListSearch(inputId, clearId, apply) {
    var input = $(inputId);
    var clear = $(clearId);
    if (!input) return function () { return ''; };
    function run() {
      /* Apply first, then hide the clear button: hiding it
       * while it holds focus (its own click) drops focus to
       * the body before the render can capture where it stood
       * and hand it to the section when the whole search box
       * hides with the cleared query. */
      apply(input.value.trim().toLowerCase(), input.value.trim());
      if (clear) clear.hidden = !input.value;
    }
    input.addEventListener('input', run);
    input.addEventListener('keydown', function (ev) {
      if (ev.isComposing || ev.keyCode === 229) return;
      /* Plain Escape only: a modified Escape is not this field's. */
      if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey && !ev.shiftKey && input.value) {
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
    actionButton: actionButton,
    openInternal: openInternal,
    initNav: initNav,
    openConfirm: openConfirm,
    showUndo: showUndo,
    initUndo: initUndo,
    FEATURE_NAMES: FEATURE_NAMES,
    sessionRestoreOnText: sessionRestoreOnText,
    savedRow: savedRow,
    captureSavedFocus: captureSavedFocus,
    restoreSavedFocus: restoreSavedFocus,
    captureControlFocus: captureControlFocus,
    restoreControlFocus: restoreControlFocus,
    focusAfterDelete: focusAfterDelete,
    renderSavedList: renderSavedList,
    storageWarningText: storageWarningText,
    renderStorageWarning: renderStorageWarning,
    listBlockedText: listBlockedText,
    savedStatus: savedStatus,
    confirmClearAll: confirmClearAll,
    initListSearch: initListSearch,
    matchesQuery: matchesQuery
  };
})(window);
