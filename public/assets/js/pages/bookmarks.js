/*
 * Bookmarks page (yoroxy://bookmarks): the bookmark manager,
 * as in a browser - a folder tree beside the selected
 * folder's contents, search across every folder, drag and
 * drop to reorder and file, editing with a folder picker,
 * and undo for deletions.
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

  var selected = ''; // folder id, '' for the bookmarks bar
  var selectedChain = []; // its ancestor folder ids, root first
  var expanded = Object.create(null);
  var editing = null; // { kind:'bookmark'|'folder'|'new-bookmark'|'new-folder', url?, id?, draft }
  var dragNode = null;

  function nodes() { return S.getBookmarkNodes(); }
  function children(list, parent) {
    return list.filter(function (n) {
      return (n.parent || '') === (parent || '');
    });
  }
  function folderById(list, id) {
    var found = null;
    list.forEach(function (n) {
      if (n.folder && n.id === id) found = n;
    });
    return found;
  }
  function labelOf(node) {
    return node.title || (node.folder ? 'New folder' : node.url);
  }
  function pathOf(list, parent) {
    var parts = ['Bookmarks bar'];
    var chain = [];
    var at = parent;
    var seen = Object.create(null);
    while (at && !seen[at]) {
      seen[at] = true;
      var folder = folderById(list, at);
      if (!folder) break;
      chain.unshift(labelOf(folder));
      at = folder.parent;
    }
    return parts.concat(chain).join(' / ');
  }
  function status(message, failed) {
    P.savedStatus('bookmarks')(message, failed);
  }
  /* A landed change, named with whether it reached storage. */
  function statusSaved(done, persisted) {
    status(persisted === false
      ? done + ' in this window only: the change could ' +
        'not be saved to storage.'
      : done + '.', persisted === false);
  }
  function blocked() {
    return P.listBlockedText('bookmarks');
  }
  /* A move's outcome, named the same on every drop ground;
   * a saved move needs no word - the row's place says it. */
  function moveStatus(moved) {
    if (moved === null) {
      status(blocked() || 'That cannot be moved there.', true);
    } else if (moved === false) {
      status('Moved in this window only: the change ' +
        'could not be saved to storage.', true);
    }
  }
  /* A drop whose dragged item or target went while the
   * drag was in hand moves nothing, and says so. */
  function dropGoneStatus(node) {
    status('That ' + (node && node.folder ? 'folder' : 'bookmark') +
      ' is no longer saved, so nothing was moved.', true);
  }
  /* The shell's bookmark bar carries its own copy of this
   * walk (ui/bookmark-bar.js): the node shapes differ - a
   * folder flag here, kind there - and a shared helper
   * would need an adapter in each bundle for the forty
   * lines it saved, so the copies stand, kept alike by
   * hand where the choice itself changes. */
  function fillFolderSelect(select, list, value, excludeId) {
    select.textContent = '';
    var root = el('option', '', 'Bookmarks bar');
    root.value = '';
    select.appendChild(root);
    var excluded = Object.create(null);
    if (excludeId) {
      excluded[excludeId] = true;
      var grew = true;
      while (grew) {
        grew = false;
        list.forEach(function (n) {
          if (n.folder && excluded[n.parent] && !excluded[n.id]) {
            excluded[n.id] = true;
            grew = true;
          }
        });
      }
    }
    (function walk(parent, depth) {
      children(list, parent).forEach(function (n) {
        if (!n.folder || excluded[n.id]) return;
        var opt = el('option', '',
          new Array(depth + 1).join(' ') + labelOf(n));
        opt.value = n.id;
        select.appendChild(opt);
        walk(n.id, depth + 1);
      });
    })('', 1);
    /* A chosen folder that no longer stands (or is excluded)
     * keeps a named option: falling back to the bar would file
     * at a root never chosen, with no change event to restate. */
    if (value && !Array.prototype.some.call(select.options,
        function (opt) { return opt.value === value; })) {
      var gone = el('option', '', list.some(function (n) {
        return n.folder && n.id === value;
      }) ? 'That folder cannot be chosen'
        : 'Folder no longer saved');
      gone.value = value;
      select.appendChild(gone);
    }
    select.value = value || '';
    if (select.value !== (value || '')) select.value = '';
  }
  function field(labelText, input) {
    var wrap = el('div', 'field');
    var label = el('label', '', labelText);
    label.appendChild(input);
    wrap.appendChild(label);
    return wrap;
  }
  function textInput(value, maxLength) {
    var input = el('input');
    input.type = 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.value = value || '';
    if (maxLength) input.maxLength = maxLength;
    return input;
  }

  /* The inline editor for a bookmark, a folder, or a new one
   * of either. The draft stands across re-renders. */
  function editorRow(list) {
    var row = el('div', 'saved-row saved-edit');
    var form = el('form', 'saved-edit-form');
    var isFolder = editing.kind === 'folder' ||
      editing.kind === 'new-folder';
    form.setAttribute('aria-label',
      (editing.kind.indexOf('new-') === 0 ? 'New ' : 'Edit ') +
      (isFolder ? 'folder' : 'bookmark'));
    var titleInput = textInput(editing.draft.title,
      Y.config.MAX_STORED_TITLE);
    titleInput.id = 'bookmark-edit-title';
    titleInput.setAttribute('aria-describedby',
      'bookmark-edit-error');
    if (!editing.touched) editing.touched = {};
    titleInput.addEventListener('input', function () {
      editing.touched.title = true;
      editing.draft.title = titleInput.value;
      editing.draft.error = '';
      error.hidden = true;
      error.textContent = '';
      if (urlInput) urlInput.removeAttribute('aria-invalid');
    });
    form.appendChild(field(isFolder ? 'Folder name' : 'Title',
      titleInput));
    var urlInput = null;
    if (!isFolder) {
      urlInput = textInput(editing.draft.address);
      urlInput.id = 'bookmark-edit-url';
      urlInput.inputMode = 'url';
      urlInput.autocapitalize = 'off';
      urlInput.setAttribute('aria-describedby',
        'bookmark-edit-error');
      /* A rebuild stands the address refusal's mark back
       * up with its text, as the engine editor's does: the
       * error alone is not the field's invalid state. */
      if (editing.draft.error ===
          Y.storedAddress.bookmarkEditRefusalText()) {
        urlInput.setAttribute('aria-invalid', 'true');
      }
      urlInput.addEventListener('input', function () {
        editing.touched.address = true;
        editing.draft.address = urlInput.value;
        editing.draft.error = '';
        error.hidden = true;
        error.textContent = '';
        urlInput.removeAttribute('aria-invalid');
      });
      form.appendChild(field('Address', urlInput));
    }
    var folderSelect = el('select');
    folderSelect.id = 'bookmark-edit-folder';
    fillFolderSelect(folderSelect, list, editing.draft.parent,
      editing.kind === 'folder' ? editing.id : null);
    folderSelect.setAttribute('aria-describedby',
      'bookmark-edit-error');
    folderSelect.addEventListener('change', function () {
      editing.touched.parent = true;
      editing.draft.parent = folderSelect.value;
      editing.draft.error = '';
      error.hidden = true;
      error.textContent = '';
      if (urlInput) urlInput.removeAttribute('aria-invalid');
    });
    form.appendChild(field('Folder', folderSelect));
    var error = el('p', 'field-error');
    error.id = 'bookmark-edit-error';
    error.setAttribute('role', 'alert');
    error.hidden = !editing.draft.error;
    error.textContent = editing.draft.error || '';
    form.appendChild(error);
    var actions = el('div', 'actions');
    var save = el('button', 'btn btn-primary',
      editing.kind.indexOf('new-') === 0 ? 'Add' : 'Save');
    save.type = 'submit';
    save.id = 'bookmark-edit-save';
    var cancel = el('button', 'btn', 'Cancel');
    cancel.type = 'button';
    cancel.id = 'bookmark-edit-cancel';
    function cancelEdit() {
      var was = editing;
      editing = null;
      render();
      /* A cancelled new entry returns to its opening button. */
      if (was.kind === 'new-folder') {
        $('bookmark-new-folder').focus();
      } else if (was.kind === 'new-bookmark') {
        $('bookmark-add').focus();
      } else focusAfterEdit(was);
    }
    cancel.addEventListener('click', cancelEdit);
    actions.appendChild(save);
    actions.appendChild(cancel);
    form.appendChild(actions);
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
      /* Focus lands on the refusal's field; only an address
       * refusal marks the address invalid. */
      function refuse(text, field, addressInvalid) {
        editing.draft.error = text;
        error.textContent = text;
        error.hidden = false;
        if (urlInput) {
          if (addressInvalid) {
            urlInput.setAttribute('aria-invalid', 'true');
          } else urlInput.removeAttribute('aria-invalid');
        }
        if (field) field.focus();
      }
      var name = titleInput.value;
      var parent = folderSelect.value || null;
      /* An untouched editor saves nothing: the node may have
       * been renamed or moved elsewhere while it stood, and
       * writing the values it opened with back would undo
       * that change silently. A typed draft still lands. */
      if ((editing.kind === 'bookmark' ||
           editing.kind === 'folder') && editing.original &&
          !editing.touched.title && !editing.touched.parent &&
          !editing.touched.address &&
          name === editing.original.title &&
          folderSelect.value === editing.original.parent &&
          (!urlInput ||
           urlInput.value === editing.original.address)) {
        var untouched = editing;
        editing = null;
        render();
        focusAfterEdit(untouched);
        return;
      }
      /* Fields the user did not change take the node's
       * standing values, not the ones the editor opened
       * with: changing only the name must not move the
       * node back over a move made elsewhere, and the
       * reverse. */
      var freshNode = editing.kind === 'folder'
        ? folderById(nodes(), editing.id)
        : editing.kind === 'bookmark'
          ? nodes().find(function (n) {
              return !n.folder && n.url === editing.url;
            }) : null;
      /* A field the user typed in lands as shown even
       * when taken back to the value it opened with: that
       * value was stated, not merely left standing. */
      var nameChanged = editing.touched.title ||
        name !== editing.original.title;
      var folderChanged = editing.touched.parent ||
        folderSelect.value !== editing.original.parent;
      var effectiveAddress = urlInput ? urlInput.value.trim() : '';
      if (freshNode && editing.original) {
        if (!nameChanged) name = freshNode.title || '';
        if (!folderChanged) parent = freshNode.parent || null;
        if (urlInput && !editing.touched.address &&
            urlInput.value === editing.original.address) {
          effectiveAddress = freshNode.url;
        }
      }
      /* The folder the draft named went meanwhile: saving
       * into the bar would file the entry somewhere the user
       * never chose. The select names the gone folder until
       * a folder (the bar included) is chosen, which restates
       * the draft. An unchanged filing names no folder: the
       * node keeps the one it stands in now. */
      if ((editing.kind.indexOf('new-') === 0 || folderChanged) &&
          editing.draft.parent &&
          !folderById(nodes(), editing.draft.parent)) {
        refuse('That folder is no longer saved. ' +
          'Choose a folder to save in.', folderSelect);
        return;
      }
      if (editing.kind === 'new-folder') {
        var created = S.createBookmarkFolder(name, parent);
        if (!created) {
          refuse(blocked() ||
            'The folder could not be created ' +
            '(the bookmark limit is reached).');
          return;
        }
        editing = null;
        if (parent) expanded[parent] = true;
        var createdId = created.id;
        statusSaved('Folder created', created.persisted);
        render();
        focusRow({ folder: true, id: createdId });
        if (document.activeElement === document.body) {
          $('bookmark-new-folder').focus();
        }
        return;
      }
      if (editing.kind === 'folder') {
        /* Judged before the rename lands: a move that cannot
         * happen (the chosen folder went, or now stands in
         * this folder's own subtree) refuses whole, instead
         * of renaming and then refusing the move. */
        var cycle = false;
        var up = parent ? folderById(nodes(), parent) : null;
        while (up) {
          if (up.id === editing.id) { cycle = true; break; }
          up = up.parent ? folderById(nodes(), up.parent) : null;
        }
        if (cycle) {
          refuse('That folder cannot be moved there.',
            folderSelect);
          return;
        }
        var wasFolder = editing;
        var renamed = nameChanged
          ? S.renameBookmarkFolder(editing.id, name)
          : freshNode && { persisted: true };
        if (!renamed) {
          refuse(blocked() || 'That folder is no longer saved.');
          return;
        }
        var standing = folderById(nodes(), editing.id);
        var moved = true;
        if (standing && (standing.parent || '') !==
            (parent || '')) {
          moved = S.moveBookmarkNode({ folderId: editing.id }, parent);
        }
        if (moved === null) {
          refuse(blocked() || 'That folder cannot be moved there.',
            folderSelect);
          return;
        }
        editing = null;
        statusSaved('Folder saved',
          moved !== false && renamed.persisted !== false);
        render();
        focusAfterEdit(wasFolder);
        return;
      }
      if (editing.kind === 'new-bookmark') {
        var address = urlInput.value.trim();
        if (!Y.storedAddress.storableUrl(address)) {
          refuse(Y.storedAddress.bookmarkEditRefusalText(),
            urlInput, true);
          return;
        }
        var added = S.addBookmark(address, name, parent);
        if (!added) {
          var limit = nodes().length >= Y.config.MAX_BOOKMARKS;
          refuse(blocked() || (limit
            ? 'The bookmark could not be added ' +
              '(the bookmark limit is reached).'
            : Y.storedAddress.bookmarkEditRefusalText()),
            blocked() || limit ? null : urlInput,
            !(blocked() || limit));
          return;
        }
        editing = null;
        var addedUrl = added.url;
        if (added.existing) {
          var standingFolder = added.parent
            ? folderById(nodes(), added.parent) : null;
          status('That address is already bookmarked ' +
            (standingFolder
              ? 'in "' + labelOf(standingFolder) + '"'
              : 'on the bookmarks bar') +
            ', so nothing was changed.',
            added.persisted === false);
        } else statusSaved('Bookmark added', added.persisted);
        render();
        focusRow({ folder: false, url: addedUrl });
        if (document.activeElement === document.body) {
          $('bookmark-add').focus();
        }
        return;
      }
      if (!nodes().some(function (n) {
        return !n.folder && n.url === editing.url;
      })) {
        refuse('That bookmark is no longer saved, ' +
          'so nothing was changed.', urlInput);
        return;
      }
      var updated = S.updateBookmark(editing.url, {
        title: name, url: effectiveAddress, parent: parent
      });
      if (!updated) {
        refuse(blocked() ||
          Y.storedAddress.bookmarkEditRefusalText(),
          blocked() ? null : urlInput, !blocked());
        return;
      }
      var wasBookmark = editing;
      /* The row stands under the new address: focus lands
       * back on it, not on the neighbour the old address's
       * absence would name. */
      wasBookmark.url = updated.url;
      editing = null;
      statusSaved('Bookmark saved', updated.persisted);
      render();
      focusAfterEdit(wasBookmark);
    });
    row.appendChild(form);
    return row;
  }

  function focusAfterEdit(was) {
    var rows = $('bookmark-list').querySelectorAll('.saved-row');
    for (var i = 0; i < rows.length; i++) {
      var node = rows[i].__node;
      if (node && was &&
          ((was.kind === 'bookmark' && !node.folder &&
            node.url === was.url) ||
           (was.kind === 'folder' && node.folder &&
            node.id === was.id))) {
        var btns = rows[i].querySelectorAll('.saved-actions .btn');
        for (var j = 0; j < btns.length; j++) {
          if (btns[j].textContent === 'Edit') {
            btns[j].focus();
            return;
          }
        }
      }
    }
    P.focusAfterDelete($('bookmark-list'),
      was && typeof was.shownIndex === 'number'
        ? was.shownIndex : 0, 'bookmarks');
  }
  /* A draft the user typed is not thrown away by opening
   * another editor (or a new entry) over it: the standing
   * editor keeps its draft and takes focus back, as the
   * bar's forms do, until it is saved or cancelled. An
   * untouched draft switches freely. */
  function draftStands() {
    if (!editing || !editing.original) return false;
    var draft = editing.draft;
    var original = editing.original;
    if (draft.title === original.title &&
        draft.parent === original.parent &&
        (draft.address || '') === (original.address || '')) {
      return false;
    }
    status('Finish or cancel the current edit first; ' +
      'its draft stands.', true);
    var titleField = $('bookmark-edit-title');
    if (titleField) titleField.focus();
    return true;
  }
  function startEdit(node) {
    if (draftStands()) return;
    editing = node.folder
      ? { kind: 'folder', id: node.id,
          draft: { title: labelOf(node), parent: node.parent || '',
            error: '' } }
      : { kind: 'bookmark', url: node.url,
          draft: { title: node.title || '', address: node.url,
            parent: node.parent || '', error: '' } };
    editing.original = { title: editing.draft.title,
      address: editing.draft.address,
      parent: editing.draft.parent };
    render();
  }

  function deleteNode(node, shownIndex) {
    var text = blocked();
    if (text) { status(text, true); return; }
    var list = nodes();
    if (node.folder) {
      var deleted = S.deleteBookmarkFolder(node.id);
      if (!deleted) {
        status('That folder was already removed.', false);
        render();
        return;
      }
      if (editing && editing.id === node.id) editing = null;
      /* The folder on show went with the deleted subtree:
       * land on the deleted folder's parent, not the bar. */
      var selectedAt = selected
        ? folderById(list, selected) : null;
      while (selectedAt && selectedAt.id !== node.id) {
        selectedAt = selectedAt.parent
          ? folderById(list, selectedAt.parent) : null;
      }
      if (selectedAt) selected = node.parent || '';
      var count = deleted.removed.filter(function (pair) {
        return !pair.node.folder;
      }).length;
      P.showUndo('Folder "' + labelOf(node) + '" deleted' +
        (count ? ' with ' + plural(count, 'bookmark',
          'bookmarks') : '') + '.' +
        (deleted.persisted ? '' :
          ' The deletion could not be saved to storage, so ' +
          'it may return when this window closes.'),
        function () {
          var restored = S.restoreBookmarkNodes(deleted.removed);
          if (restored === 'restored-unsaved') {
            status('Folder restored in this window only: the ' +
              'change could not be saved to storage.', true);
          } else if (!restored) {
            status(blocked() ||
              'The folder could not be restored.', true);
          }
        });
    } else {
      var index = list.findIndex(function (n) {
        return !n.folder && n.url === node.url;
      });
      if (index === -1) {
        status('That bookmark was already removed.', false);
        render();
        return;
      }
      var removed = S.removeBookmark(node.url);
      if (editing && editing.url === node.url) editing = null;
      P.showUndo('Bookmark "' + labelOf(node) + '" deleted.' +
        (removed ? '' :
          ' The deletion could not be saved to storage, so ' +
          'it may return when this window closes.'),
        function () {
          var restored = S.restoreBookmark(node, index);
          if (restored === 'restored-unsaved') {
            status('Bookmark restored in this window only: ' +
              'the change could not be saved to storage.', true);
          } else if (!restored) {
            status(blocked() || 'Bookmark "' + labelOf(node) +
              '" could not be restored.', true);
          }
        });
    }
    render();
    P.focusAfterDelete($('bookmark-list'), shownIndex, 'bookmarks');
  }

  /* A folder may not be dropped into itself or its own
   * subtree: the store refuses that move, so the drop is
   * not offered in the first place. */
  function dropRefused(list, target) {
    if (!dragNode || sameNode(dragNode, target)) return true;
    if (!dragNode.folder) return false;
    var at = target;
    while (at) {
      if (at.folder && at.id === dragNode.id) return true;
      at = at.parent ? folderById(list, at.parent) : null;
    }
    return false;
  }
  function attachDrag(row, node, list, shownIndex) {
    row.draggable = true;
    row.addEventListener('dragstart', function (ev) {
      dragNode = node;
      row.classList.add('is-dragging');
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = 'move';
        try {
          /* No label either: a title may itself be an
           * address the user typed, and a drag dropped on
           * an address bar must not carry it there. The
           * type is the bar's own, as a tab drag's is: a
           * text/plain 'bookmark' dropped on the address
           * bar or the tab strip would open as a search
           * for that word. */
          ev.dataTransfer.setData(
            'application/x-yoroxy-bookmark',
            node.folder ? 'folder' : 'bookmark');
        } catch (err) { /* internal drag state stands */ }
      }
    });
    row.addEventListener('dragend', function () {
      dragNode = null;
      row.classList.remove('is-dragging');
      clearDropMarks();
    });
    row.addEventListener('dragover', function (ev) {
      if (dropRefused(list, node)) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
      clearDropMarks();
      var r = row.getBoundingClientRect();
      var pos = (ev.clientY - r.top) / r.height;
      if (node.folder && pos > 0.25 && pos < 0.75) {
        row.classList.add('drop-into');
        row.__dropMode = 'into';
      } else {
        row.classList.add(pos < 0.5 ? 'drop-before' : 'drop-after');
        row.__dropMode = pos < 0.5 ? 'before' : 'after';
      }
    });
    row.addEventListener('dragleave', function () {
      row.classList.remove('drop-before', 'drop-after', 'drop-into');
    });
    row.addEventListener('drop', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      /* Judged against the list as it stands at the drop, not
       * as it stood when the row was drawn: another tab may
       * have moved either node while the drag was in hand. */
      list = nodes();
      var freshDrag = dragNode && list.find(function (n) {
        return sameNode(n, dragNode);
      });
      var freshTarget = list.find(function (n) {
        return sameNode(n, node);
      });
      if (!freshDrag || !freshTarget) {
        dropGoneStatus(freshDrag ? node : dragNode);
        dragNode = null;
        clearDropMarks();
        render();
        return;
      }
      dragNode = freshDrag;
      node = freshTarget;
      if (dropRefused(list, node)) {
        /* Onto itself is a no-op; into its own subtree -
         * offered only if the target moved there while the
         * drag was in hand - is named, as a refused move is. */
        if (!sameNode(dragNode, node)) moveStatus(null);
        dragNode = null;
        clearDropMarks();
        return;
      }
      var mode = row.__dropMode || 'after';
      var moved;
      if (mode === 'into' && node.folder) {
        moved = S.moveBookmarkNode(refOf(dragNode), node.id);
      } else {
        var siblings = children(list, node.parent || '');
        var at = siblings.findIndex(function (n) {
          return sameNode(n, node);
        }) + (mode === 'after' ? 1 : 0);
        if ((dragNode.parent || '') === (node.parent || '')) {
          var from = siblings.findIndex(function (n) {
            return sameNode(n, dragNode);
          });
          if (from !== -1 && from < at) at--;
        }
        moved = S.moveBookmarkNode(refOf(dragNode),
          node.parent || null, at);
      }
      dragNode = null;
      clearDropMarks();
      moveStatus(moved);
      if (moved === true && query) {
        /* As the Alt+Arrow move in search results names
         * the folder the move landed in: the results do
         * not show that folder's order. */
        status('Moved in ' + pathOf(nodes(),
          mode === 'into' && node.folder
            ? node.id : node.parent || '') + '.');
      }
      render();
    });
    row.addEventListener('keydown', function (ev) {
      /* Enter (or Space) on the row itself opens it, as a
       * focused row in a browser's manager does: a folder
       * shows its contents, a bookmark opens (in a new tab
       * with Ctrl, Cmd or Shift, as its link does). A
       * control in the row keeps its own keys. */
      if (ev.target === row && !ev.altKey &&
          (ev.key === 'Enter' ||
           (ev.key === ' ' && !ev.ctrlKey && !ev.metaKey &&
            !ev.shiftKey))) {
        ev.preventDefault();
        if (node.folder) {
          selected = node.id;
          expanded[node.parent || ''] = true;
          clearSearch();
          render();
        } else if (!P.openAddress(node.url,
            ev.ctrlKey || ev.metaKey || ev.shiftKey)) {
          status('That bookmark could not be opened from here.',
            true);
        }
        return;
      }
      /* Delete on the row (or a control in it) deletes, as
       * on the bookmarks bar, with the same undo. The
       * editor replaces the row, so no text field is in
       * reach of this handler. */
      if (ev.key === 'Delete' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey && !ev.shiftKey) {
        ev.preventDefault();
        deleteNode(node, shownIndex);
        return;
      }
      if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) {
        return;
      }
      var delta = ev.key === 'ArrowUp' ? -1
        : ev.key === 'ArrowDown' ? 1 : 0;
      if (!delta) return;
      ev.preventDefault();
      var siblings = children(nodes(), node.parent || '');
      var at = siblings.findIndex(function (n) {
        return sameNode(n, node);
      });
      var to = at + delta;
      if (at === -1 || to < 0 || to >= siblings.length) return;
      var control = ev.target.closest
        ? ev.target.closest('[data-focus-control]') : null;
      var moved = S.moveBookmarkNode(
        refOf(node), node.parent || null, to);
      if (moved !== true) moveStatus(moved);
      else if (query) {
        /* The move lands in the node's folder, which the
         * search results do not show in order: name it. */
        status('Moved in ' +
          pathOf(nodes(), node.parent || '') + '.');
      }
      render();
      focusRow(node, control &&
        control.getAttribute('data-focus-control'));
    });
  }
  function sameNode(a, b) {
    return a.folder && b.folder ? a.id === b.id
      : !a.folder && !b.folder && a.url === b.url;
  }
  function refOf(node) {
    return node.folder ? { folderId: node.id } : { url: node.url };
  }
  function clearDropMarks() {
    document.querySelectorAll(
      '.drop-before,.drop-after,.drop-into').forEach(function (n) {
      n.classList.remove('drop-before', 'drop-after', 'drop-into');
    });
  }
  /* Focus lands on the row, or on the same control in it
   * the key stood on (an Alt+Arrow move from its Edit
   * button keeps that button, as the bar's move does). */
  function focusRow(node, control) {
    var rows = $('bookmark-list').querySelectorAll('.saved-row');
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].__node && sameNode(rows[i].__node, node)) {
        if (control) {
          var btns = rows[i].querySelectorAll(
            '[data-focus-control]');
          for (var j = 0; j < btns.length; j++) {
            if (btns[j].getAttribute('data-focus-control') ===
                control) {
              btns[j].focus();
              return;
            }
          }
        }
        rows[i].focus();
        return;
      }
    }
  }

  /* Opening a folder leaves search behind, as in a browser's
   * manager: the folder's contents stand, not the results. */
  function clearSearch() {
    if (!query) return;
    query = '';
    queryText = '';
    $('bookmark-search').value = '';
    $('bookmark-search-clear').hidden = true;
  }

  /* Where focus stands in the tree, so a rebuild (this
   * page's own action, or another tab's change) puts it
   * back on the same control instead of dropping it to
   * the page body. Rows are the saved lists' own capture
   * (internal-common.js), by the identity set in render. */
  function captureTreeFocus() {
    var active = document.activeElement;
    return active && active.getAttribute
      ? active.getAttribute('data-focus-key') : null;
  }

  function renderTree(list) {
    var tree = $('bookmark-tree');
    tree.textContent = '';
    function treeRow(id, label, depth, hasKids) {
      var row = el('div', 'bookmark-tree-row');
      row.style.paddingLeft = (0.5 + depth * 1) + 'rem';
      /* The bar stands expanded until collapsed; a folder
       * stands collapsed until expanded. */
      var isExpanded = id === '' ? expanded[id] !== false
        : !!expanded[id];
      if (hasKids) {
        var toggle = el('button', 'bookmark-tree-toggle',
          isExpanded ? '▾' : '▸');
        toggle.type = 'button';
        toggle.setAttribute('aria-label',
          (isExpanded ? 'Collapse ' : 'Expand ') + label);
        toggle.setAttribute('aria-expanded',
          isExpanded ? 'true' : 'false');
        toggle.setAttribute('data-focus-key', 'tree-toggle:' + id);
        toggle.addEventListener('click', function () {
          expanded[id] = !isExpanded;
          render();
        });
        row.appendChild(toggle);
      } else {
        row.appendChild(el('span', 'bookmark-tree-toggle'));
      }
      var btn = el('button', 'bookmark-tree-name' +
        (selected === id && !query ? ' is-selected' : ''));
      btn.type = 'button';
      var treeIcon = el('span', 'bookmark-tree-icon');
      treeIcon.setAttribute('aria-hidden', 'true');
      treeIcon.innerHTML = Y.icons.svg('folder');
      btn.appendChild(treeIcon);
      btn.appendChild(el('span', 'bookmark-tree-label', label));
      btn.setAttribute('data-focus-key', 'tree:' + id);
      if (selected === id && !query) {
        btn.setAttribute('aria-current', 'true');
      }
      btn.addEventListener('click', function () {
        selected = id;
        clearSearch();
        render();
      });
      /* Dropping on a tree folder files into it. */
      btn.addEventListener('dragover', function (ev) {
        if (!dragNode || (id &&
            dropRefused(list, folderById(list, id) || dragNode))) {
          return;
        }
        ev.preventDefault();
        clearDropMarks();
        btn.classList.add('drop-into');
      });
      btn.addEventListener('dragleave', function () {
        btn.classList.remove('drop-into');
      });
      btn.addEventListener('drop', function (ev) {
        ev.preventDefault();
        list = nodes();
        var freshDrag = dragNode && list.find(function (n) {
          return sameNode(n, dragNode);
        });
        if (!freshDrag || (id && !folderById(list, id))) {
          dropGoneStatus(freshDrag ? { folder: true } : dragNode);
          dragNode = null;
          clearDropMarks();
          render();
          return;
        }
        if (id && dropRefused(list, folderById(list, id))) {
          if (!sameNode(freshDrag, folderById(list, id))) {
            moveStatus(null);
          }
          dragNode = null;
          clearDropMarks();
          return;
        }
        dragNode = freshDrag;
        var moved = S.moveBookmarkNode(refOf(dragNode), id || null);
        dragNode = null;
        clearDropMarks();
        moveStatus(moved);
        if (moved === true && query) {
          status('Moved in ' + pathOf(nodes(), id || '') + '.');
        }
        render();
      });
      row.appendChild(btn);
      tree.appendChild(row);
    }
    treeRow('', 'Bookmarks bar', 0,
      children(list, '').some(function (n) { return n.folder; }));
    if (expanded[''] !== false) {
      (function walk(parent, depth) {
        children(list, parent).forEach(function (n) {
          if (!n.folder) return;
          var kids = children(list, n.id).some(function (k) {
            return k.folder;
          });
          treeRow(n.id, labelOf(n), depth, kids);
          if (expanded[n.id]) walk(n.id, depth + 1);
        });
      })('', 1);
    }
  }

  function render() {
    var treeFocusKey = captureTreeFocus();
    var savedFocus = P.captureSavedFocus($('bookmark-list'));
    /* Non-row controls this render can hide or disable. */
    var capturedControl = P.captureControlFocus([
      [document.querySelector('.settings-search'), 'bookmarks'],
      [$('bookmark-sort'), 'bookmarks'],
      [$('bookmark-restore-all'), 'bookmarks'],
      [$('bookmark-clear'), 'bookmarks']
    ]);
    P.renderStorageWarning();
    query = getQuery();
    var list = nodes();
    if (selected && !folderById(list, selected)) {
      /* The folder on show went elsewhere (deleted in
       * another window, with its subtree): land on the
       * nearest ancestor still standing, as deleting it
       * here lands on its parent, not on the bar. */
      selected = '';
      for (var ci = selectedChain.length - 1; ci >= 0; ci--) {
        if (folderById(list, selectedChain[ci])) {
          selected = selectedChain[ci];
          break;
        }
      }
    }
    selectedChain = [];
    var chainAt = selected ? folderById(list, selected) : null;
    while (chainAt && chainAt.parent) {
      selectedChain.unshift(chainAt.parent);
      chainAt = folderById(list, chainAt.parent);
    }
    renderTree(list);
    $('bookmark-breadcrumb').textContent = query
      ? 'Search results'
      : pathOf(list, selected);
    var shown;
    if (query) {
      shown = list.filter(function (n) {
        return P.matchesQuery(query,
          [n.title, n.folder ? '' : n.url]);
      });
    } else {
      shown = children(list, selected);
    }
    var listEl = $('bookmark-list');
    var editorFocus = null;
    if (editing && listEl.contains(document.activeElement) &&
        document.activeElement.id) {
      editorFocus = {
        id: document.activeElement.id,
        start: document.activeElement.selectionStart,
        end: document.activeElement.selectionEnd
      };
    }
    /* The node being edited went (deleted in another tab):
     * the editor and its draft stand, named as gone, as the
     * bar's form stands. */
    function isEditingNode(n) {
      return !!editing &&
        (editing.kind === 'folder'
          ? n.folder && n.id === editing.id
          : editing.kind === 'bookmark' && !n.folder &&
            n.url === editing.url);
    }
    var editGone = !!editing &&
      editing.kind.indexOf('new-') !== 0 &&
      !list.some(isEditingNode);
    if (editing) {
      var goneText = 'That ' +
        (editing.kind === 'folder' ? 'folder' : 'bookmark') +
        ' is no longer saved, so nothing was changed.';
      if (editGone) {
        editing.draft.error = goneText;
      } else if (editing.draft.error === goneText) {
        /* Only this gone-node error clears when the node
         * stands again; a folder refusal stands until chosen. */
        editing.draft.error = '';
      }
    }
    listEl.textContent = '';
    /* The editor stands at the head whenever its node is
     * not among the rows shown (new, gone, or left out by
     * the search or selected folder), draft and all. */
    if (editing && !shown.some(isEditingNode)) {
      listEl.appendChild(editorRow(list));
    }
    if (!shown.length && !editing) {
      var empty = el('div', 'saved-empty');
      empty.appendChild(el('p', '',
        query
          ? 'No bookmark matches "' + queryText + '".'
          : selected
            ? 'This folder is empty.'
            : 'No bookmarks yet.'));
      listEl.appendChild(empty);
    }
    shown.forEach(function (node, shownIndex) {
      if (isEditingNode(node)) {
        editing.shownIndex = shownIndex;
        listEl.appendChild(editorRow(list));
        return;
      }
      var row;
      if (node.folder) {
        row = el('div', 'saved-row bookmark-folder-row');
        row.tabIndex = 0;
        var main = el('div', 'saved-main');
        var open = el('button', 'saved-title bookmark-folder-open',
          labelOf(node));
        open.type = 'button';
        open.setAttribute('aria-label',
          'Open folder ' + labelOf(node));
        open.setAttribute('data-focus-control', 'open');
        open.addEventListener('click', function () {
          selected = node.id;
          expanded[node.parent || ''] = true;
          clearSearch();
          render();
        });
        main.appendChild(open);
        var inside = list.filter(function (n) {
          return (n.parent || '') === node.id;
        }).length;
        main.appendChild(el('span', 'saved-meta',
          plural(inside, 'item', 'items') +
          (query ? ' · ' + pathOf(list, node.parent || '') : '')));
        row.appendChild(main);
        var actions = el('span', 'saved-actions');
        row.appendChild(actions);
        P.actionButton(actions, 'Open all',
          'Open all bookmarks in ' + labelOf(node), false,
          function () { openAllIn(node.id); });
        P.actionButton(actions, 'Edit',
          'Edit folder ' + labelOf(node), false,
          function () { startEdit(node); });
        P.actionButton(actions, 'Delete',
          'Delete folder ' + labelOf(node), true,
          function () { deleteNode(node, shownIndex); });
      } else {
        row = P.savedRow(node, {
          identity: node.url,
          hideSavedDate: true,
          meta: query ? pathOf(list, node.parent || '') : '',
          onOpenFailed: function () {
            status('That bookmark could not be opened from here.',
              true);
          },
          extraActions: [{
            label: 'Edit',
            ariaLabel: 'Edit bookmark ' + labelOf(node),
            run: function () { startEdit(node); }
          }],
          onDelete: function () { deleteNode(node, shownIndex); }
        });
        row.tabIndex = 0;
      }
      var icon = el('span', 'bookmark-row-icon');
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = Y.icons.svg(node.folder ? 'folder' : 'globe');
      row.insertBefore(icon, row.firstChild);
      row.__node = node;
      row.__savedIdentity = node.folder
        ? 'f:' + node.id : 'b:' + node.url;
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label',
        labelOf(node) + (node.folder ? ', folder' : ''));
      row.setAttribute('aria-keyshortcuts',
        'Enter Alt+ArrowUp Alt+ArrowDown Delete');
      attachDrag(row, node, list, shownIndex);
      listEl.appendChild(row);
    });
    /* The editor takes focus when it opens, now that its
     * row stands in the list: a timer would focus a row a
     * rebuild in between had already replaced, dropping
     * focus to the page body. */
    if (editing && !editing.draft.focused) {
      editing.draft.focused = true;
      var titleField = $('bookmark-edit-title');
      if (titleField) {
        titleField.focus();
        titleField.select();
      }
    }
    if (editorFocus && editing) {
      var fieldEl = $(editorFocus.id);
      if (fieldEl) {
        fieldEl.focus();
        try {
          fieldEl.setSelectionRange(editorFocus.start,
            editorFocus.end);
        } catch (err) { /* not a text field */ }
      }
    }
    var bookmarks = list.filter(function (n) { return !n.folder; });
    $('bookmark-clear').hidden = !list.length;
    /* The folders go with the bookmarks: the button names
     * both, as its confirmation does. */
    var folderCount = list.length - bookmarks.length;
    $('bookmark-clear').textContent = 'Delete all bookmarks' +
      (folderCount ? ' and folders' : '') +
      ' (' + list.length + ')';
    document.querySelector('.settings-search').hidden =
      !list.length && !query;
    /* Sort acts on the selected folder; while search results
     * stand there is no one folder on show to sort. */
    $('bookmark-sort').disabled = !!query;
    var restoreAll = $('bookmark-restore-all');
    var openable = openableBookmarks(list);
    restoreAll.hidden = !openable.length;
    restoreAll.textContent = openable.length
      ? 'Open all ' + plural(openable.length, 'bookmark',
          'bookmarks') + ' in new tabs'
      : 'Open all in new tabs';
    /* The actions row itself goes with its buttons, as on
     * History and Downloads: an empty row still takes its
     * margin under an empty list. */
    restoreAll.parentElement.hidden =
      restoreAll.hidden && $('bookmark-clear').hidden;
    if (capturedControl) {
      P.restoreControlFocus(capturedControl);
    } else if (document.activeElement === document.body) {
      /* The editor takes focus when it opens; focus that stood
       * in the tree or on another row is put back where it was. */
      var keyed = treeFocusKey && document.querySelector(
        '[data-focus-key="' + treeFocusKey + '"]');
      var editingIdentity = editing &&
        (editing.kind === 'folder' ? 'f:' + editing.id
          : editing.kind === 'bookmark' ? 'b:' + editing.url
            : null);
      if (keyed) keyed.focus();
      else if (treeFocusKey) {
        /* The tree control focus stood on went with its folder
         * (deleted elsewhere), or its toggle went with the last
         * subfolder: land on that folder's name where it still
         * stands, else the selected folder's, else the bar's,
         * instead of the page body. */
        var fallbackKey = treeFocusKey.indexOf('tree-toggle:') === 0
          ? 'tree:' + treeFocusKey.slice('tree-toggle:'.length)
          : 'tree:' + selected;
        var fallback = document.querySelector(
          '[data-focus-key="' + fallbackKey + '"]') ||
          document.querySelector('[data-focus-key="tree:"]');
        if (fallback) fallback.focus();
      } else if (!savedFocus ||
          savedFocus.identity !== editingIdentity) {
        P.restoreSavedFocus(listEl, savedFocus);
      }
    }
  }
  /* What Open all would open as things stand, read at the
   * press, the confirmation's showing, and its answer. */
  function openableBookmarks(list) {
    list = list || nodes();
    return query
      ? list.filter(function (n) {
          return !n.folder && P.matchesQuery(query,
            [n.title, n.url]);
        })
      : descendants(list, selected);
  }
  function descendants(list, parent) {
    var inside = Object.create(null);
    inside[parent || ''] = true;
    var grew = true;
    while (grew) {
      grew = false;
      list.forEach(function (n) {
        if (n.folder && inside[n.parent || ''] && !inside[n.id]) {
          inside[n.id] = true;
          grew = true;
        }
      });
    }
    return list.filter(function (n) {
      return !n.folder && inside[n.parent || ''];
    });
  }
  function openUrls(urls) {
    if (Y.shellClient.openAll(urls)) {
      status('Sent ' + plural(urls.length, 'bookmark',
        'bookmarks') + ' to open in new tabs.');
      return;
    }
    if (Y.shellClient.inShell()) {
      status('The bookmarks could not be sent to open.', true);
      return;
    }
    var sent = 0;
    urls.forEach(function (url) {
      if (P.openAddress(url, true)) sent++;
    });
    status(sent === urls.length
      ? 'Sent ' + plural(sent, 'bookmark', 'bookmarks') +
        ' to open in new tabs.'
      : 'Sent ' + sent + ' of ' + urls.length +
        ' bookmarks to open; the rest could not be sent.',
      sent !== urls.length);
  }
  function openAllIn(parent) {
    if (parent && !folderById(nodes(), parent)) {
      status('That folder is no longer saved.', true);
      return;
    }
    if (!descendants(nodes(), parent).length) {
      status('That folder holds no bookmarks.', false);
      return;
    }
    /* Asked first, as Open all in new tabs below is: a
     * folder can hold every bookmark there is, and a
     * hundred tabs opened by one press have no undo. */
    P.openConfirm({
      danger: false,
      title: 'Open all bookmarks?',
      text: function () {
        var folder = parent ? folderById(nodes(), parent) : null;
        if (parent && !folder) {
          return 'That folder is no longer saved.';
        }
        return 'Open ' + plural(
          descendants(nodes(), parent).length,
          'bookmark', 'bookmarks') + ' in ' +
          (folder ? '"' + labelOf(folder) + '"' : 'the bookmarks bar') +
          ' in new tabs?';
      },
      confirmLabel: 'Open all',
      onConfirm: function () {
        /* As they stand at the confirmation, not as they
         * stood when it was asked. */
        if (parent && !folderById(nodes(), parent)) {
          status('That folder is no longer saved.', true);
          return;
        }
        var urls = descendants(nodes(), parent).map(function (n) {
          return n.url;
        });
        if (!urls.length) {
          status('That folder holds no bookmarks.', false);
          return;
        }
        openUrls(urls);
      }
    });
  }

  $('bookmark-new-folder').addEventListener('click', function () {
    if (draftStands()) return;
    editing = { kind: 'new-folder',
      draft: { title: 'New folder', parent: selected, error: '' },
      original: { title: 'New folder', parent: selected } };
    render();
  });
  $('bookmark-add').addEventListener('click', function () {
    if (draftStands()) return;
    editing = { kind: 'new-bookmark',
      draft: { title: '', address: '', parent: selected,
        error: '' },
      original: { title: '', address: '', parent: selected } };
    render();
  });
  $('bookmark-sort').addEventListener('click', function () {
    var sorted = S.sortBookmarks(selected || null);
    if (sorted === null) {
      status(blocked() || 'Bookmarks could not be sorted: that ' +
        'folder is no longer saved.', true);
      return;
    }
    statusSaved('Sorted by name', sorted);
    render();
  });
  $('bookmark-clear').addEventListener('click', function () {
    if (!nodes().length) return;
    P.confirmClearAll({
      title: 'Delete all bookmarks?',
      text: function () {
        var all = nodes();
        return 'Delete all ' + plural(
          all.filter(function (n) { return !n.folder; }).length,
          'bookmark', 'bookmarks') + ' and ' + plural(
          all.filter(function (n) { return n.folder; }).length,
          'folder', 'folders') + '?';
      },
      confirmLabel: 'Delete all',
      doneText: 'All bookmarks deleted.',
      alreadyText: 'All bookmarks were already deleted.',
      sectionId: 'bookmarks',
      feature: 'bookmarks',
      clear: function () {
        /* The editor and its draft stand, as they do when
         * the node goes elsewhere: a new entry's draft is
         * not part of what was deleted, and an existing
         * node's editor names it gone until cancelled. */
        selected = '';
        return S.clearBookmarks();
      }
    });
  });
  $('bookmark-restore-all').addEventListener('click', function () {
    if (!openableBookmarks().length) return;
    /* The folder asked about, named at the press: if it
     * goes while the confirmation stands, the page lands
     * on its parent, and opening that folder's bookmarks
     * instead would open a set nobody confirmed. */
    var target = query ? '' : selected;
    function targetGone() {
      return !!target && !folderById(nodes(), target);
    }
    P.openConfirm({
      danger: false,
      title: 'Open all bookmarks?',
      text: function () {
        if (targetGone()) return 'That folder is no longer saved.';
        if (!openableBookmarks().length) {
          return query
            ? 'No bookmark matches "' + queryText + '".'
            : 'That folder holds no bookmarks.';
        }
        return 'Open ' + plural(openableBookmarks().length,
          'bookmark', 'bookmarks') + ' in new tabs?';
      },
      confirmLabel: 'Open all',
      onConfirm: function () {
        if (targetGone()) {
          status('That folder is no longer saved.', true);
          return;
        }
        /* As they stand at the confirmation, not as they
         * stood when it was asked. */
        var urls = openableBookmarks().map(function (n) {
          return n.url;
        });
        if (!urls.length) {
          status(query
            ? 'No bookmark matches "' + queryText + '".'
            : 'That folder holds no bookmarks.', false);
          return;
        }
        openUrls(urls);
      }
    });
  });
  /* The list's own ground files into the folder being
   * shown, so an empty folder (and the end of a long one)
   * can be dropped onto without aiming at a row. Search
   * results have no one folder, so they offer no ground. */
  var listGround = $('bookmark-list');
  listGround.addEventListener('dragover', function (ev) {
    if (!dragNode || query ||
        ev.target.closest('.saved-row')) return;
    if (selected &&
        dropRefused(nodes(), folderById(nodes(), selected) ||
          dragNode)) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
    listGround.classList.add('drop-into');
  });
  listGround.addEventListener('dragleave', function (ev) {
    if (!listGround.contains(ev.relatedTarget)) {
      listGround.classList.remove('drop-into');
    }
  });
  listGround.addEventListener('drop', function (ev) {
    listGround.classList.remove('drop-into');
    if (!dragNode || query ||
        ev.target.closest('.saved-row')) return;
    ev.preventDefault();
    var freshList = nodes();
    var freshDrag = freshList.find(function (n) {
      return sameNode(n, dragNode);
    });
    if (!freshDrag || (selected &&
        !folderById(freshList, selected))) {
      dropGoneStatus(freshDrag ? { folder: true } : dragNode);
      dragNode = null;
      clearDropMarks();
      render();
      return;
    }
    dragNode = freshDrag;
    var moved = S.moveBookmarkNode(refOf(dragNode),
      selected || null);
    dragNode = null;
    clearDropMarks();
    moveStatus(moved);
    render();
  });

  S.onChange(render);
  render();
})(window);
