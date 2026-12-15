/*
 * Bookmarks page (yoroxy://bookmarks): the saved bookmarks,
 * kept only while the Bookmarks feature is on in Settings.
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
  var getQuery = P.initListSearch('bookmark-search',
    'bookmark-search-clear', function (q) {
      query = q;
      render();
    });

  /* The bookmark being edited, by address, or null. The edit form
   * replaces its row until it is saved or cancelled. */
  var editingUrl = null;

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
    titleInput.value = item.title || '';
    titleInput.maxLength = 200;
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
    urlInput.value = item.url;
    urlInput.setAttribute('aria-describedby', 'bookmark-edit-error');
    urlField.appendChild(urlLabel);
    urlField.appendChild(urlInput);
    var error = el('p', 'field-error');
    error.id = 'bookmark-edit-error';
    error.setAttribute('role', 'alert');
    error.hidden = true;
    var actions = el('div', 'actions');
    var save = el('button', 'btn btn-primary', 'Save');
    save.type = 'submit';
    var cancel = el('button', 'btn', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', function () {
      editingUrl = null;
      render();
      focusEditButton(item.url);
    });
    actions.appendChild(save);
    actions.appendChild(cancel);
    form.appendChild(titleField);
    form.appendChild(urlField);
    form.appendChild(error);
    form.appendChild(actions);
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var updated = S.updateBookmark(item.url, {
        title: titleInput.value,
        url: urlInput.value.trim()
      });
      if (!updated) {
        error.textContent = 'That address cannot be saved: it must ' +
          'be an http or https address without credentials, at most ' +
          '8192 characters, and not already bookmarked.';
        error.hidden = false;
        urlInput.setAttribute('aria-invalid', 'true');
        urlInput.focus();
        return;
      }
      editingUrl = null;
      P.savedStatus('bookmarks')('Bookmark saved.');
      render();
      focusEditButton(updated.url);
    });
    row.appendChild(form);
    return { row: row, titleInput: titleInput };
  }

  function focusEditButton(url) {
    var buttons = $('bookmark-list')
      .querySelectorAll('[data-edit-url]');
    for (var i = 0; i < buttons.length; i++) {
      if (buttons[i].getAttribute('data-edit-url') === url) {
        buttons[i].focus();
        return;
      }
    }
    $('bookmarks').focus();
  }

  function render() {
    query = getQuery();
    var features = S.getFeatures();
    var bookmarks = features.bookmarks ? S.getBookmarks() : [];
    var shown = bookmarks.filter(function (item) {
      return P.matchesQuery(query, [item.title, item.url]);
    });
    $('bookmark-count').textContent = features.bookmarks
      ? plural(bookmarks.length, 'bookmark', 'bookmarks') + ' of ' +
        S.limits.bookmarks + ' saved.' +
        (query ? ' Showing ' + shown.length + ' matching.' : '')
      : 'Bookmarks are off; nothing is stored.';

    var listEl = $('bookmark-list');
    if (!shown.length) {
      P.renderSavedList('bookmark-list', [], {
        emptyText: query && bookmarks.length
          ? 'No bookmark matches "' + query + '".'
          : features.bookmarks
            ? 'No bookmarks yet. Use the star in the toolbar (or Alt+Shift+B) to save a page.'
            : 'Bookmarks are off. Turn them on to save pages with the star in the toolbar.',
        turnOnFeature: features.bookmarks || query ? null : 'bookmarks',
        onStatus: P.savedStatus('bookmarks')
      });
    } else {
      listEl.textContent = '';
      shown.forEach(function (item) {
        if (editingUrl === item.url) {
          var edit = editRow(item);
          listEl.appendChild(edit.row);
          edit.titleInput.focus();
          edit.titleInput.select();
          return;
        }
        var row = P.savedRow(item, {
          onStatus: P.savedStatus('bookmarks'),
          extraActions: [{
            label: 'Edit',
            ariaLabel: 'Edit bookmark ' + (item.title || item.url),
            run: function () {
              editingUrl = item.url;
              render();
            }
          }],
          onDelete: function () {
            var index = S.getBookmarks().findIndex(function (b) {
              return b.url === item.url;
            });
            S.removeBookmark(item.url);
            if (editingUrl === item.url) editingUrl = null;
            P.showUndo('Bookmark "' + (item.title || item.url) +
              '" deleted.', function () {
              S.restoreBookmark(item, index);
            });
            P.focusAfterDelete($('bookmark-list'),
              Math.max(0, index), 'bookmarks');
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
    $('bookmark-clear').disabled = !bookmarks.length;
    $('bookmark-clear').textContent = bookmarks.length
      ? 'Delete all bookmarks (' + bookmarks.length + ')'
      : 'Delete all bookmarks';
    var restoreAll = $('bookmark-restore-all');
    restoreAll.disabled = !shown.length;
    restoreAll.textContent = shown.length
      ? 'Open all ' + plural(shown.length, 'bookmark', 'bookmarks') +
        ' in new tabs'
      : 'Open all in new tabs';
  }

  $('bookmark-clear').addEventListener('click', function () {
    var count = S.getBookmarks().length;
    if (!count) return;
    P.confirmClearAll({
      title: 'Delete all bookmarks?',
      text: 'Delete all ' + plural(count, 'bookmark', 'bookmarks') + '?',
      confirmLabel: 'Delete all',
      doneText: 'All bookmarks deleted.',
      sectionId: 'bookmarks',
      clear: function () {
        editingUrl = null;
        S.clearBookmarks();
      }
    });
  });

  $('bookmark-restore-all').addEventListener('click', function () {
    var bookmarks = S.getBookmarks().filter(function (item) {
      return P.matchesQuery(query, [item.title, item.url]);
    });
    if (!bookmarks.length) return;
    P.openConfirm({
      title: 'Open all bookmarks?',
      text: 'Open ' + plural(bookmarks.length, 'bookmark', 'bookmarks') +
        ' in new tabs?',
      confirmLabel: 'Open all',
      onConfirm: function () {
        var opened = 0;
        bookmarks.forEach(function (item) {
          if (P.openAddress(item.url, true)) opened++;
        });
        P.savedStatus('bookmarks')(opened === bookmarks.length
          ? 'Opening ' + plural(opened, 'bookmark', 'bookmarks') +
            ' in new tabs.'
          : 'Opened ' + opened + ' of ' + bookmarks.length +
            ' bookmarks; the tab limit stopped the rest.');
      }
    });
  });

  S.onChange(render);
  render();
})(window);
