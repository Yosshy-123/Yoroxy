/*
 * Bookmarks page (yoroxy://bookmarks): the saved bookmarks.
 * Editing changes a bookmark's title and address in place;
 * deleting one can be undone.
 */
(function (global) {
  'use strict';

  var Y = global.Yoroxy;
  var S = Y.settings;
  var P = Y.internalPage;
  var $ = P.$;
  var el = P.el;
  var plural = P.plural;

  P.initNav('bookmarks');
  P.initUndo();

  var query = '';
  var queryText = '';
  var getQuery = P.initListSearch('bookmark-search',
    'bookmark-search-clear', function (q, text) {
      query = q;
      queryText = text;
      render();
    });

  /* The bookmark being edited, by address, or null. The edit form
   * replaces its row until it is saved or cancelled. The draft
   * being typed is kept beside it: a re-render (a settings
   * change from another tab, say) rebuilds the list, and must
   * not throw the typed text, the field being edited, or its
   * selection away. */
  var editingUrl = null;
  var editDraft = null; // { url, title, address, error, focusId, start, end, fresh, shownIndex }
  /* Named in the editor when its bookmark goes, as the
   * bookmarks bar names it in its form (ui/bookmark-bar.js). */
  var EDIT_GONE_TEXT = 'That bookmark is no longer saved, ' +
    'so nothing was changed.';

  function editRow(item) {
    var row = el('div', 'saved-row saved-edit');
    var form = el('form', 'saved-edit-form');
    form.setAttribute('aria-label',
      'Edit bookmark ' + (item.title || item.url));
    var titleField = el('div', 'field');
    var titleLabel = el('label', '', 'Title');
    titleLabel.htmlFor = 'bookmark-edit-title';
    var titleInput = el('input');
    titleInput.id = 'bookmark-edit-title';
    titleInput.type = 'text';
    titleInput.autocomplete = 'off';
    titleInput.spellcheck = false;
    titleInput.value = editDraft && editDraft.url === item.url
      ? editDraft.title : (item.title || '');
    titleInput.maxLength = Y.config.MAX_STORED_TITLE;
    titleInput.addEventListener('input', function () {
      if (editDraft) editDraft.title = titleInput.value;
    });
    titleField.appendChild(titleLabel);
    titleField.appendChild(titleInput);
    var urlField = el('div', 'field');
    var urlLabel = el('label', '', 'Address');
    urlLabel.htmlFor = 'bookmark-edit-url';
    var urlInput = el('input');
    urlInput.id = 'bookmark-edit-url';
    urlInput.type = 'text';
    urlInput.inputMode = 'url';
    urlInput.autocapitalize = 'off';
    urlInput.autocomplete = 'off';
    urlInput.spellcheck = false;
    urlInput.value = editDraft && editDraft.url === item.url
      ? editDraft.address : item.url;
    urlInput.setAttribute('aria-describedby', 'bookmark-edit-error');
    /* A failed save marked the address invalid; a re-render
     * rebuilds the field, so the mark is restored from the
     * draft's error beside the error text itself. */
    if (editDraft && editDraft.url === item.url && editDraft.error) {
      urlInput.setAttribute('aria-invalid', 'true');
    }
    urlInput.addEventListener('input', function () {
      if (editDraft) editDraft.address = urlInput.value;
    });
    urlField.appendChild(urlLabel);
    urlField.appendChild(urlInput);
    var error = el('p', 'field-error');
    error.id = 'bookmark-edit-error';
    error.setAttribute('role', 'alert');
    error.hidden = !(editDraft && editDraft.url === item.url && editDraft.error);
    if (!error.hidden) error.textContent = editDraft.error;
    var actions = el('div', 'actions');
    /* Ids, like the fields': a re-render restores the editor's
     * focus by id, and focus standing on Save or Cancel must
     * survive it too. */
    var save = el('button', 'btn btn-primary', 'Save');
    save.type = 'submit';
    save.id = 'bookmark-edit-save';
    var cancel = el('button', 'btn', 'Cancel');
    cancel.type = 'button';
    cancel.id = 'bookmark-edit-cancel';
    function cancelEdit() {
      var shownIndex = editDraft ? editDraft.shownIndex : null;
      editingUrl = null;
      editDraft = null;
      render();
      focusEditButton(item.url, shownIndex);
    }
    cancel.addEventListener('click', cancelEdit);
    actions.appendChild(save);
    actions.appendChild(cancel);
    form.appendChild(titleField);
    form.appendChild(urlField);
    form.appendChild(error);
    form.appendChild(actions);
    /* Plain Escape cancels, as the bar's edit form closes on
     * it (ui/bookmark-bar.js); a modified Escape, and an IME
     * composition's, are not this form's. */
    form.addEventListener('keydown', function (ev) {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey && !ev.shiftKey) {
        ev.preventDefault();
        ev.stopPropagation();
        cancelEdit();
      }
    });
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      /* The bookmark went while the editor stood: the
       * refusal names that, with the draft standing, as
       * the bar's form is answered (ui/bookmark-bar.js). */
      if (!S.getBookmarks().some(function (b) {
        return b.url === item.url;
      })) {
        error.textContent = EDIT_GONE_TEXT;
        error.hidden = false;
        if (editDraft) editDraft.error = error.textContent;
        urlInput.setAttribute('aria-invalid', 'true');
        urlInput.focus();
        return;
      }
      var updated = S.updateBookmark(item.url, {
        title: titleInput.value,
        url: urlInput.value.trim()
      });
      if (!updated) {
        error.textContent = P.listBlockedText('bookmarks') ||
          Y.storedAddress.bookmarkEditRefusalText();
        error.hidden = false;
        if (editDraft) editDraft.error = error.textContent;
        urlInput.setAttribute('aria-invalid', 'true');
        urlInput.focus();
        return;
      }
      editingUrl = null;
      editDraft = null;
      P.savedStatus('bookmarks')(updated.persisted === false
        ? 'Bookmark changed in this window only: the change ' +
          'could not be saved to storage.'
        : 'Bookmark saved.', updated.persisted === false);
      render();
      focusEditButton(updated.url);
    });
    row.appendChild(form);
    return { row: row, titleInput: titleInput };
  }

  function focusEditButton(url, shownIndex) {
    var buttons = $('bookmark-list')
      .querySelectorAll('[data-edit-url]');
    for (var i = 0; i < buttons.length; i++) {
      if (buttons[i].getAttribute('data-edit-url') === url) {
        buttons[i].focus();
        return;
      }
    }
    /* The bookmark is gone: its neighbour takes the focus,
     * as after a deletion, not the body or the section
     * heading while rows stand beside where it was. */
    if (typeof shownIndex === 'number') {
      P.focusAfterDelete($('bookmark-list'), shownIndex,
        'bookmarks');
      return;
    }
    $('bookmarks').focus();
  }

  function render() {
    P.renderStorageWarning();
    query = getQuery();
    var bookmarks = S.getBookmarks();
    var shown = bookmarks.filter(function (item) {
      return P.matchesQuery(query, [item.title, item.url]);
    });
    /* The bookmark being edited is gone (deleted in another
     * tab): the editor and its draft stand where the row
     * was, named as gone, for the user to copy or cancel -
     * as the bookmarks bar's form stands (ui/bookmark-bar.js)
     * - not closed in silence over the draft with focus
     * dropped to the body. It stands even under a filter
     * its draft would not match: the draft is the user's
     * text, not a list entry the filter judges. One merely
     * hidden by the filter keeps its draft out of sight, so
     * clearing the filter brings the editor back as it was.
     * If the bookmark stands again (an undo elsewhere), the
     * naming goes with the disappearance it named. */
    var editGone = !!editingUrl && !bookmarks.some(function (item) {
      return item.url === editingUrl;
    });
    if (editDraft) {
      if (editGone) editDraft.error = EDIT_GONE_TEXT;
      else if (editDraft.error === EDIT_GONE_TEXT) {
        editDraft.error = '';
      }
    }

    var listEl = $('bookmark-list');
    var capturedFocus = P.captureSavedFocus(listEl);
    /* The non-row controls this render can hide or replace:
     * Open all, Delete all, and the search box. */
    var capturedControl = P.captureControlFocus([
      [listEl.querySelector('.saved-empty button'), 'bookmarks'],
      [$('bookmark-restore-all'), 'bookmarks'],
      [$('bookmark-clear'), 'bookmarks'],
      [document.querySelector('.settings-search'), 'bookmarks']
    ]);
    /* Where the edit was, if a re-render is about to rebuild it:
     * focus inside the editor itself, not on a row beside it
     * (that focus is captureSavedFocus's to put back). */
    if (editDraft && listEl.contains(document.activeElement) &&
        document.activeElement.closest &&
        document.activeElement.closest('.saved-edit')) {
      editDraft.focusId = document.activeElement.id || null;
      try {
        editDraft.start = document.activeElement.selectionStart;
        editDraft.end = document.activeElement.selectionEnd;
      } catch (err) { /* not a text field */ }
    } else if (editDraft && !editDraft.fresh) {
      /* Focus is elsewhere: a re-render must not pull it back
       * into the editor. */
      editDraft.focusId = null;
    }
    var editRendered = false;
    /* The rows drawn: the shown bookmarks, with the gone
     * bookmark's editor (a null row) standing where its row
     * was. */
    var rows = shown.slice();
    if (editGone) {
      var goneAt = editDraft &&
          typeof editDraft.shownIndex === 'number'
        ? Math.min(Math.max(editDraft.shownIndex, 0), rows.length)
        : rows.length;
      rows.splice(goneAt, 0, null);
    }
    if (!rows.length) {
      P.renderSavedList('bookmark-list', [], {
        emptyText: query && bookmarks.length
          ? 'No bookmark matches "' + queryText + '".'
          : 'No bookmarks yet.',
        onStatus: P.savedStatus('bookmarks')
      });
    } else {
      listEl.textContent = '';
      rows.forEach(function (item, shownIndex) {
        if (item === null || editingUrl === item.url) {
          editRendered = true;
          if (editDraft) editDraft.shownIndex = shownIndex;
          var edit = editRow(item || {
            url: editingUrl,
            title: editDraft ? editDraft.title : ''
          });
          listEl.appendChild(edit.row);
          if (editDraft && editDraft.fresh) {
            /* Only the render that opened the editor takes focus
             * and selects; a later re-render puts focus and the
             * selection back where the typing left them. */
            editDraft.fresh = false;
            edit.titleInput.focus();
            edit.titleInput.select();
          } else if (editDraft && editDraft.focusId) {
            var field = $(editDraft.focusId);
            if (field) {
              field.focus();
              try {
                field.setSelectionRange(editDraft.start, editDraft.end);
              } catch (err) { /* ignore */ }
            }
          }
          return;
        }
        var row = P.savedRow(item, {
          identity: item.url,
          onStatus: P.savedStatus('bookmarks'),
          onOpenFailed: function () {
            P.savedStatus('bookmarks')(
              'That bookmark could not be opened from here.', true);
          },
          extraActions: [{
            label: 'Edit',
            ariaLabel: 'Edit bookmark ' + (item.title || item.url),
            run: function () {
              editingUrl = item.url;
              editDraft = {
                url: item.url, title: item.title || '',
                address: item.url, error: '', focusId: null,
                start: null, end: null, fresh: true,
                shownIndex: null
              };
              render();
            }
          }],
          onDelete: function () {
            var blocked = P.listBlockedText('bookmarks');
            if (blocked) {
              P.savedStatus('bookmarks')(blocked, true);
              return;
            }
            var index = S.getBookmarks().findIndex(function (b) {
              return b.url === item.url;
            });
            if (index === -1) {
              /* Removed elsewhere since the list was drawn:
               * this press removed nothing, so no Undo stands
               * for it (as a stale grant Remove in Settings). */
              P.savedStatus('bookmarks')(
                'That bookmark was already removed.', false);
              render();
              return;
            }
            var removed = S.removeBookmark(item.url);
            if (editingUrl === item.url) {
              editingUrl = null;
              editDraft = null;
            }
            P.showUndo('Bookmark "' + (item.title || item.url) +
              '" deleted.' + (removed ? '' :
                ' The deletion could not be saved to storage, ' +
                'so it may return when this window closes.'),
              function () {
              /* The three restore outcomes, named as the
               * shell's undo toasts name them: restored in
               * silence, restored in this window only with a
               * warning, or not restored with the reason. */
              var restored = S.restoreBookmark(item, index);
              if (restored === 'restored-unsaved') {
                P.savedStatus('bookmarks')(
                  'Bookmark restored in this window only: the ' +
                  'change could not be saved to storage.', true);
              } else if (!restored) {
                P.savedStatus('bookmarks')(
                  P.listBlockedText('bookmarks') ||
                  'Bookmark "' + (item.title || item.url) +
                  '" could not be restored.', true);
              }
            });
            /* Focus by the row's place among the rows shown; the
             * stored index above is the undo's, and under a filter
             * the two are not the same row. */
            P.focusAfterDelete($('bookmark-list'), shownIndex,
              'bookmarks');
          }
        });
        /* Tag the Edit button so focus can return to it. */
        row.querySelectorAll('.saved-actions .btn').forEach(function (btn) {
          if (btn.textContent === 'Edit') {
            btn.setAttribute('data-edit-url', item.url);
          }
        });
        listEl.appendChild(row);
      });
    }
    /* The editor restores its own focus above, when it was
     * actually drawn; ordinary rows get theirs back by identity,
     * including while the editor stands hidden by the filter
     * or drawn beside the row that held the focus (a captured
     * row focus is never the editor's: its row carries no
     * saved identity). */
    if (!editRendered || capturedFocus) {
      P.restoreSavedFocus(listEl, capturedFocus);
    }
    $('bookmark-clear').hidden = !bookmarks.length;
    document.querySelector('.settings-search').hidden =
      !bookmarks.length && !query;
    $('bookmark-clear').textContent = bookmarks.length
      ? 'Delete all bookmarks (' + bookmarks.length + ')'
      : 'Delete all bookmarks';
    var restoreAll = $('bookmark-restore-all');
    restoreAll.hidden = !shown.length;
    restoreAll.parentElement.hidden =
      restoreAll.hidden && $('bookmark-clear').hidden;
    restoreAll.textContent = shown.length
      ? 'Open all ' + plural(shown.length, 'bookmark', 'bookmarks') +
        ' in new tabs'
      : 'Open all in new tabs';
    P.restoreControlFocus(capturedControl);
  }

  $('bookmark-clear').addEventListener('click', function () {
    var count = S.getBookmarks().length;
    if (!count) return;
    P.confirmClearAll({
      title: 'Delete all bookmarks?',
      text: function () {
        return 'Delete all ' +
          plural(S.getBookmarks().length, 'bookmark', 'bookmarks') + '?';
      },
      confirmLabel: 'Delete all',
      doneText: 'All bookmarks deleted.',
      alreadyText: 'All bookmarks were already deleted.',
      sectionId: 'bookmarks',
      feature: 'bookmarks',
      clear: function () {
        editingUrl = null;
        editDraft = null;
        return S.clearBookmarks();
      }
    });
  });

  $('bookmark-restore-all').addEventListener('click', function () {
    var bookmarks = S.getBookmarks().filter(function (item) {
      return P.matchesQuery(query, [item.title, item.url]);
    });
    if (!bookmarks.length) return;
    P.openConfirm({
      danger: false,
      title: 'Open all bookmarks?',
      text: function () {
        return 'Open ' + plural(S.getBookmarks().filter(function (item) {
          return P.matchesQuery(query, [item.title, item.url]);
        }).length, 'bookmark', 'bookmarks') + ' in new tabs?';
      },
      confirmLabel: 'Open all',
      onConfirm: function () {
        /* The list as it stands at confirmation, not as it stood
         * when the dialog was asked for. */
        bookmarks = S.getBookmarks().filter(function (item) {
          return P.matchesQuery(query, [item.title, item.url]);
        });
        /* One message carrying every address, as a session
         * restore does: sending them one by one would run into
         * the shell's per-page message budget (the 31st in a
         * second silently dropped) and each new tab would land
         * beside this one, reversing the list. The shell opens
         * them in list order and reports in its own toast how
         * many could not be opened. */
        if (Y.shellClient.openAll(
            bookmarks.map(function (item) { return item.url; }))) {
          P.savedStatus('bookmarks')('Sent ' +
            plural(bookmarks.length, 'bookmark', 'bookmarks') +
            ' to open in new tabs.');
          return;
        }
        if (Y.shellClient.inShell()) {
          P.savedStatus('bookmarks')(
            'The bookmarks could not be sent to open.', true);
          return;
        }
        /* Standalone there is no shell to open them in order;
         * each address is handed over on its own, as a single
         * bookmark is. */
        var sent = 0;
        bookmarks.forEach(function (item) {
          if (P.openAddress(item.url, true)) sent++;
        });
        P.savedStatus('bookmarks')(sent === bookmarks.length
          ? 'Sent ' + plural(sent, 'bookmark', 'bookmarks') +
            ' to open in new tabs.'
          : 'Sent ' + sent + ' of ' + bookmarks.length +
            ' bookmarks to open; the rest could not be sent.',
          sent !== bookmarks.length);
      }
    });
  });

  S.onChange(render);
  render();
})(window);
