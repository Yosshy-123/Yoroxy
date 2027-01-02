/*
 * The bookmarks bar under the toolbar, as in a browser: the
 * root folder's bookmarks and folders in order, the ones
 * that do not fit behind a >> button, a folder opening a
 * panel of its contents (nested folders cascade), right-click
 * menus, drag and drop between the bar and folders, and the
 * star's popup for naming and filing a bookmark.
 *
 * The tree is the container's (it holds the store): it
 * arrives as 'ui:bookmarks' (flat, in sibling order, each
 * node naming its parent folder) and every action goes back
 * as 'ui:bookmark'. A button carries no link target - the
 * address is shown in its tooltip and named in the message,
 * never placed where the browser would load or navigate to
 * it directly, and a drag carries no address either.
 *
 * The bar is one Tab stop with Left / Right / Home / End
 * moving between the items that fit and the >> button;
 * Alt+Left / Alt+Right move the focused item among its
 * siblings. In a folder panel Up / Down move, Tab cycles
 * its rows as a menu's Tab does, PageUp / PageDown step
 * ten, typing a name jumps to it, Right opens a
 * folder, Left or Escape closes one level, Alt+Up / Alt+Down
 * reorder. Editing stands in a form under the bar until the
 * container answers it (editResult), locked while the answer
 * is on its way, as before.
 *
 *   Y.ui.createBookmarkBar({ send, openManager })
 *     -> { setBookmarks(items, blocked), editResult(message),
 *          openPopup(url, added), closeEdit() }
 *   send(action, node, fields?) reports one action; node is
 *   { kind, id, url, title, parent } as last sent, fields
 *   carries { title, address, parent, index } as the action
 *   needs.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  Y.ui = Y.ui || {};

  function createBookmarkBar(opts) {
    var bar = document.getElementById('bookmark-bar');
    var itemsEl = document.getElementById('bookmark-items');
    var emptyEl = document.getElementById('bookmark-empty');
    var overflowBtn = document.getElementById('bookmark-overflow');
    var editForm = document.getElementById('bookmark-edit');
    var editTitle = document.getElementById('bookmark-edit-title');
    var editAddress = document.getElementById('bookmark-edit-address');
    var editFolder = document.getElementById('bookmark-edit-folder');
    var editError = document.getElementById('bookmark-edit-error');
    var editSave = document.getElementById('bookmark-edit-save');
    var editCancel = document.getElementById('bookmark-edit-cancel');
    var folderForm = document.getElementById('bookmark-folder-edit');
    var folderName = document.getElementById('bookmark-folder-name');
    var folderParent = document.getElementById('bookmark-folder-parent');
    var folderError = document.getElementById(
      'bookmark-folder-error');
    var folderSave = document.getElementById('bookmark-folder-save');
    var folderCancel = document.getElementById('bookmark-folder-cancel');
    var popup = document.getElementById('bookmark-popup');
    var popupName = document.getElementById('bookmark-popup-name');
    var popupFolder = document.getElementById('bookmark-popup-folder');
    var popupNewFolder = document.getElementById(
      'bookmark-popup-new-folder');
    var popupFolderNameField = document.getElementById(
      'bookmark-popup-folder-name-field');
    var popupFolderName = document.getElementById(
      'bookmark-popup-folder-name');
    var popupTitle = document.getElementById('bookmark-popup-title');
    var popupRemove = document.getElementById('bookmark-popup-remove');
    var popupDone = document.getElementById('bookmark-popup-done');
    var panelsEl = document.getElementById('bookmark-panels');
    editTitle.maxLength = Y.config.MAX_STORED_TITLE;
    folderName.maxLength = Y.config.MAX_STORED_TITLE;
    popupName.maxLength = Y.config.MAX_STORED_TITLE;
    popupFolderName.maxLength = Y.config.MAX_STORED_TITLE;

    var nodes = [];
    var blockedText = ''; // why the list cannot change, or ''
    var overflowFrom = -1;
    var editing = null; // { url, pending }
    var editingFolder = null; // { id|null, parent }
    var popupUrl = null;
    var popupBase = null; // { title, parent } as the popup opened
    var popupTouched = {}; // fields the user stated in the popup
    var popupNewFolderId = null;
    var rovingKey = null;
    var pendingFolderFocus = null;
    var openPanels = []; // [{ parent, el, anchor }], parent null: >>
    var dragNode = null;
    var menuNodeKey = null;
    var menuAnchor = null;
    var panelTypeBuffer = '';
    var panelTypeAt = 0;
    var suppressClear = Object.create(null);
    ['pointerup', 'pointercancel'].forEach(function (type) {
      document.addEventListener(type, function (ev) {
        var clear = suppressClear[ev.pointerId];
        if (!clear) return;
        delete suppressClear[ev.pointerId];
        setTimeout(clear, 0);
      });
    });

    function keyOf(node) {
      return node.kind === 'folder' ? 'f:' + node.id : 'b:' + node.url;
    }
    function children(parent) {
      return nodes.filter(function (n) {
        return (n.parent || '') === (parent || '');
      });
    }
    /* A folder may not be dropped into itself or its own
     * subtree: the store refuses that move, so the drop is
     * not offered in the first place. */
    function inSubtree(folderId, node) {
      var at = node;
      while (at) {
        if (at.kind === 'folder' && at.id === folderId) return true;
        at = at.parent ? nodeByKey('f:' + at.parent) : null;
      }
      return false;
    }
    function dropRefused(target) {
      return !dragNode || keyOf(dragNode) === keyOf(target) ||
        (dragNode.kind === 'folder' && inSubtree(dragNode.id, target));
    }
    function nodeByKey(key) {
      var found = null;
      nodes.forEach(function (n) {
        if (keyOf(n) === key) found = n;
      });
      return found;
    }
    function labelOf(node) {
      if (node.title && node.title.trim()) return node.title;
      if (node.kind === 'folder') return 'New folder';
      try { return new URL(node.url).host; } catch (err) {
        return node.url;
      }
    }
    /* The folder choices a select offers: the bar, then every
     * folder in tree order, indented by depth. excludeId (the
     * folder being edited or moved) and its subtree are left
     * out. The bookmarks page carries its own copy of this
     * walk (pages/bookmarks.js): the node shapes differ -
     * kind here, a folder flag there - and a shared helper
     * would need an adapter in each bundle for the forty
     * lines it saved, so the copies stand, kept alike by
     * hand where the choice itself changes. */
    function fillFolderSelect(select, value, excludeId) {
      select.textContent = '';
      var root = document.createElement('option');
      root.value = '';
      root.textContent = 'Bookmarks bar';
      select.appendChild(root);
      var excluded = Object.create(null);
      if (excludeId) {
        excluded[excludeId] = true;
        var grew = true;
        while (grew) {
          grew = false;
          nodes.forEach(function (n) {
            if (n.kind === 'folder' && excluded[n.parent] &&
                !excluded[n.id]) {
              excluded[n.id] = true;
              grew = true;
            }
          });
        }
      }
      (function walk(parent, depth) {
        children(parent).forEach(function (n) {
          if (n.kind !== 'folder' || excluded[n.id]) return;
          var opt = document.createElement('option');
          opt.value = n.id;
          opt.textContent = new Array(depth + 1).join(' ') +
            labelOf(n);
          select.appendChild(opt);
          walk(n.id, depth + 1);
        });
      })('', 1);
      /* A chosen folder that no longer stands keeps a named
       * option: falling back to the bar would file the
       * bookmark at a root the user never chose. */
      if (value && !Array.prototype.some.call(select.options,
          function (opt) { return opt.value === value; })) {
        var gone = document.createElement('option');
        gone.value = value;
        gone.textContent = nodes.some(function (n) {
          return n.kind === 'folder' && n.id === value;
        }) ? 'That folder cannot be chosen'
          : 'Folder no longer saved';
        select.appendChild(gone);
      }
      select.value = value || '';
      if (select.value !== (value || '')) select.value = '';
    }
    function newFolderId() {
      return 'f' + Date.now().toString(36) +
        Math.floor(Math.random() * 0xffffffff).toString(36);
    }

    /* ---------------- context menus (Chrome's order) -------- */
    function moveToItems(node) {
      /* The folder it already stands in is checked and
       * choosing it again moves nothing: a move there at
       * the end would silently reorder it. */
      var items = [{
        label: 'Bookmarks bar',
        checked: !node.parent,
        radio: true,
        action: function () {
          if (node.parent) {
            opts.send('move', node, { parent: '', index: -1 });
          }
        }
      }];
      (function walk(parent, depth) {
        children(parent).forEach(function (n) {
          if (n.kind !== 'folder') return;
          items.push({
            label: new Array(depth + 1).join(' ') + labelOf(n),
            icon: 'folder',
            checked: node.parent === n.id,
            radio: true,
            action: function () {
              if (node.parent !== n.id) {
                opts.send('move', node,
                  { parent: n.id, index: -1 });
              }
            }
          });
          walk(n.id, depth + 1);
        });
      })('', 1);
      return items;
    }
    /* A menu closing hands the anchor's expanded state back
     * to the folder panel it may still anchor: the menu and
     * the panel are both its popup, and closing one must not
     * claim the other went with it. */
    function restoreMenuExpanded(anchor) {
      if (!anchor || !anchor.setAttribute ||
          !anchor.getAttribute('aria-haspopup')) return;
      anchor.setAttribute('aria-expanded',
        openPanels.some(function (panel) {
          return panel.anchor === anchor;
        }) ? 'true' : 'false');
    }
    function openMenuFor(node, x, y, returnFocus, focusLabel) {
      if (Y.ui.permissionPromptOpen()) return;
      if (!nodeByKey(keyOf(node))) return;
      menuNodeKey = keyOf(node);
      menuAnchor = returnFocus || null;
      var items;
      if (node.kind === 'folder') {
        items = [
          { label: 'Open all bookmarks', action: function () {
            opts.send('openAll', node);
          } },
          { separator: true },
          { label: 'Rename…', action: function () {
            startFolderEdit(node);
          } },
          { label: 'Delete', danger: true, action: function () {
            opts.send('deleteFolder', node);
          } },
          { separator: true },
          { label: 'Add page…', action: function () {
            opts.send('addCurrent', node, { parent: node.id });
          } },
          { label: 'Add folder…', action: function () {
            startFolderEdit(null, node.id);
          } },
          { label: 'Sort by name', action: function () {
            opts.send('sort', node, { parent: node.id });
          } }
        ];
      } else {
        items = [
          { label: 'Open', action: function () {
            opts.send('open', node);
          } },
          { label: 'Open in new tab', action: function () {
            opts.send('openNew', node);
          } },
          { separator: true },
          { label: 'Edit…', action: function () {
            startEdit(node);
          } },
          { label: 'Move to folder…', submenu: true,
            action: function () {
            /* The submenu is this node's menu too: tracked
             * as the menu it replaced was, so a list change
             * under it closes it instead of leaving it
             * standing over a bookmark that went. ArrowLeft
             * or Escape in it returns to this menu, focus
             * back on the item that opened it. */
            menuNodeKey = keyOf(node);
            menuAnchor = returnFocus || null;
            Y.ui.showContextMenu(x, y, moveToItems(node), {
              key: 'bookmark-move', returnFocus: returnFocus,
              focusChecked: true,
              onBack: function () {
                openMenuFor(node, x, y, returnFocus,
                  'Move to folder…');
              },
              onClose: function () {
                menuNodeKey = null;
                menuAnchor = null;
                restoreMenuExpanded(returnFocus);
              }
            });
          } },
          { label: 'Delete', danger: true, action: function () {
            opts.send('delete', node);
          } },
          { separator: true },
          { label: 'Add page…', action: function () {
            opts.send('addCurrent', node,
              { parent: node.parent || '' });
          } },
          { label: 'Add folder…', action: function () {
            startFolderEdit(null, node.parent || '');
          } }
        ];
      }
      if (returnFocus && returnFocus.setAttribute &&
          returnFocus.getAttribute('aria-haspopup')) {
        returnFocus.setAttribute('aria-expanded', 'true');
      }
      Y.ui.showContextMenu(x, y, items, {
        key: 'bookmark-item',
        returnFocus: returnFocus,
        focusLabel: focusLabel,
        onClose: function () {
          menuNodeKey = null;
          menuAnchor = null;
          restoreMenuExpanded(returnFocus);
        }
      });
    }
    function openBarMenu(x, y, anchorFocus) {
      if (Y.ui.permissionPromptOpen()) return;
      /* The bar itself cannot take focus back: Escape (or an
       * item's press, which hands focus back before it runs)
       * would land on the page body. The control focus stood
       * on keeps it, as the tab strip's menu leaves it; with
       * focus nowhere standing, the bar's first item (or the
       * address bar, while the bar is empty) takes it. */
      var active = document.activeElement;
      var standing = active && active !== document.body &&
        active.isConnected !== false && !active.disabled &&
        !(active.closest && active.closest('[hidden]')) &&
        !(active.closest && active.closest('#ctxmenu'));
      var returnFocus = anchorFocus ||
        (standing ? active : barFocusTarget(null));
      Y.ui.showContextMenu(x, y, [
        { label: 'Add page…', action: function () {
          opts.send('addCurrent', { kind: 'folder', id: '', url: '',
            title: '', parent: '' }, { parent: '' });
        } },
        { label: 'Add folder…', action: function () {
          startFolderEdit(null, '');
        } },
        { separator: true },
        { label: 'Sort by name', action: function () {
          opts.send('sort', { kind: 'folder', id: '', url: '',
            title: '', parent: '' }, { parent: '' });
        } },
        { label: 'Bookmark manager', action: function () {
          if (opts.openManager) opts.openManager();
        } }
      ], { key: 'bookmark-bar', returnFocus: returnFocus,
        onClose: function () {
          if (menuAnchor === returnFocus) menuAnchor = null;
        } });
      /* Tracked as an item menu is: a list change under it
       * closes it instead of leaving it standing over a
       * return control the rebuild removed. */
      menuAnchor = returnFocus;
    }
    bar.addEventListener('contextmenu', function (ev) {
      if (ev.target.closest('.bookmark-item') ||
          ev.target.closest('#bookmark-overflow')) return;
      ev.preventDefault();
      openBarMenu(ev.clientX, ev.clientY);
    });

    /* ---------------- edit forms ---------------- */
    function clearEditError() {
      editError.hidden = true;
      editError.textContent = '';
      editAddress.removeAttribute('aria-invalid');
    }
    /* Only an address refusal marks the address invalid, as on
     * the Bookmarks page: a refusal naming the folder, the
     * bookmark's disappearance or the unreadable list is not
     * the address's fault. */
    function showEditError(text, focusAddress, addressInvalid) {
      editError.textContent = text;
      editError.hidden = false;
      if (addressInvalid) {
        editAddress.setAttribute('aria-invalid', 'true');
      } else editAddress.removeAttribute('aria-invalid');
      if (focusAddress) editAddress.focus();
    }
    function setEditPending(pending) {
      if (pending && editForm.contains(document.activeElement)) {
        editForm.focus();
      }
      if (pending) editForm.setAttribute('aria-busy', 'true');
      else editForm.removeAttribute('aria-busy');
      editTitle.disabled = pending;
      editAddress.disabled = pending;
      editFolder.disabled = pending;
      editSave.disabled = pending;
      editCancel.disabled = pending;
    }
    /* A draft the user typed is not thrown away by opening
     * another editor over it: the standing form keeps its
     * draft and takes focus back, as the manager's editor
     * does, until it is saved or cancelled. An untouched
     * draft switches freely; the star popup stands beside
     * either form and is not replaced by them. */
    function editDraftDirty() {
      return !!editing && !!editing.original &&
        (editTitle.value !== editing.original.title ||
         editAddress.value !== editing.original.address ||
         editFolder.value !== editing.original.parent);
    }
    function folderDraftDirty() {
      return !!editingFolder && !!editingFolder.original &&
        (folderName.value !== editingFolder.original.name ||
         folderParent.value !== editingFolder.original.parent);
    }
    function draftStands(field) {
      if (Y.ui.toast) {
        Y.ui.toast({ message: 'Finish or cancel the current ' +
          'edit first; its draft stands.', kind: 'error' });
      }
      field.focus();
      return true;
    }
    function startEdit(node) {
      if (editing && editing.pending) return;
      if (folderDraftDirty()) { draftStands(folderName); return; }
      if (editDraftDirty()) { draftStands(editTitle); return; }
      /* The star popup already edits this bookmark: a second
       * editor over it would hold the name and filing as they
       * stood before the popup's answer, and its save would
       * silently put them back. The popup keeps the edit. */
      if (popupUrl === node.url) { popupName.focus(); return; }
      closePanels();
      editing = { url: node.url, pending: false,
        parent: node.parent || '', touched: {},
        original: { title: node.title || '', address: node.url,
          parent: node.parent || '' } };
      editTitle.value = node.title || '';
      editAddress.value = node.url;
      fillFolderSelect(editFolder, node.parent || '');
      setEditPending(false);
      clearEditError();
      folderForm.hidden = true;
      editingFolder = null;
      editForm.hidden = false;
      editTitle.focus();
      editTitle.select();
    }
    function endEdit(handBack, focusUrl) {
      var url = focusUrl || (editing && editing.url);
      var node = url && nodeByKey('b:' + url);
      var parent = node ? node.parent || ''
        : (editing && editing.parent) || '';
      editing = null;
      setEditPending(false);
      editForm.hidden = true;
      clearEditError();
      /* A bookmark filed in a folder has no bar button of
       * its own: focus lands on its folder's button, not
       * on the bar's first item. */
      if (handBack) {
        restoreBarFocus(parent ? 'f:' + parent : 'b:' + url);
      }
    }
    function editResult(m) {
      if (!editing || m.url !== editing.url) {
        /* The star popup's edit answers here too, with the
         * popup already closed: a refusal is named in a toast
         * instead of vanishing. An answer naming another
         * bookmark than the form now standing is that popup
         * answer landing late: it must not close this form or
         * name its refusal in it. */
        if (!m.ok && Y.ui.toast) {
          Y.ui.toast({ message: m.message, kind: 'error' });
        }
        return;
      }
      editing.pending = false;
      var focusInForm = editForm.contains(document.activeElement);
      if (m.ok) endEdit(focusInForm, m.address);
      else {
        setEditPending(false);
        /* The address refusal is the one text the container
         * and this form share for it; it alone marks the
         * address invalid, as the local refusal does. */
        showEditError(m.message, focusInForm,
          m.message === Y.storedAddress.bookmarkEditRefusalText());
      }
    }
    function saveEdit() {
      if (!editing || editing.pending) return;
      /* An untouched form saves nothing, as the manager's
       * editor does: writing the values it opened with back
       * would undo a rename or move made elsewhere while
       * it stood. */
      if (editing.original && !editing.touched.title &&
          !editing.touched.address && !editing.touched.parent &&
          editTitle.value === editing.original.title &&
          editAddress.value === editing.original.address &&
          editFolder.value === editing.original.parent) {
        endEdit(true);
        return;
      }
      var address = editAddress.value.trim();
      var clean = Y.storedAddress.storableUrl(address);
      var duplicate = !!clean && nodes.some(function (n) {
        return n.kind === 'bookmark' && n.url === clean &&
          n.url !== editing.url;
      });
      if (!clean || duplicate) {
        showEditError(Y.storedAddress.bookmarkEditRefusalText(),
          true, true);
        return;
      }
      editing.pending = true;
      setEditPending(true);
      /* Unchanged fields take the standing values, as in
       * the manager: changing only the address must not
       * rename the bookmark back over a rename made
       * elsewhere, and an unchanged filing is not stated,
       * so the bookmark keeps its standing folder. */
      var fresh = nodeByKey('b:' + editing.url);
      opts.send('edit', { kind: 'bookmark', id: '', url: editing.url,
        title: '', parent: '' },
        { title: editing.touched.title ||
            editTitle.value !== editing.original.title ||
            !fresh ? editTitle.value : fresh.title || '',
          address: address,
          parent: editing.touched.parent ||
            editFolder.value !== editing.original.parent
            ? editFolder.value : undefined });
    }
    editSave.addEventListener('click', saveEdit);
    editCancel.addEventListener('click', function () { endEdit(true); });
    /* Any field's change takes the refusal down, as in the
     * manager's editor and the folder form below: choosing
     * the folder a folder refusal named must not leave that
     * refusal standing over the choice that answers it. */
    editTitle.addEventListener('input', function () {
      if (editing) editing.touched.title = true;
      clearEditError();
    });
    editAddress.addEventListener('input', function () {
      if (editing) editing.touched.address = true;
      clearEditError();
    });
    editFolder.addEventListener('change', function () {
      if (editing) editing.touched.parent = true;
      clearEditError();
    });
    editForm.addEventListener('keydown', function (ev) {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Enter' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey && !ev.shiftKey &&
          (ev.target === editTitle || ev.target === editAddress)) {
        ev.preventDefault();
        saveEdit();
        return;
      }
      if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey && !ev.shiftKey) {
        ev.preventDefault();
        ev.stopPropagation();
        /* This form's own Escape, as the folder form's and
         * the popup's are theirs: closeEdit would take a
         * standing popup or panel first and leave this form
         * standing over the key that named it. A pending
         * save stays locked until its answer lands. */
        if (editing && !editing.pending) endEdit(true);
      }
    });

    function startFolderEdit(node, parent) {
      /* A pending edit save stands locked until its answer
       * lands, as startEdit already holds: replacing it
       * with the folder form would hide the form its
       * refusal belongs in. */
      if (editing && editing.pending) return;
      if (editDraftDirty()) { draftStands(editTitle); return; }
      if (folderDraftDirty()) { draftStands(folderName); return; }
      closePanels();
      editingFolder = node
        ? { id: node.id, parent: node.parent || '', touched: {} }
        : { id: null, parent: parent || '', touched: {} };
      folderName.value = node ? labelOf(node) : 'New folder';
      editingFolder.original = { name: folderName.value,
        parent: editingFolder.parent };
      fillFolderSelect(folderParent, editingFolder.parent,
        node ? node.id : null);
      editForm.hidden = true;
      editing = null;
      folderError.hidden = true;
      folderError.textContent = '';
      folderForm.setAttribute('aria-label',
        node ? 'Edit folder' : 'New folder');
      folderSave.textContent = node ? 'Save' : 'Add';
      folderForm.hidden = false;
      folderName.focus();
      folderName.select();
    }
    function endFolderEdit(handBack, focusKey) {
      var id = editingFolder && editingFolder.id;
      var node = id && nodeByKey('f:' + id);
      var parent = node ? node.parent || ''
        : (editingFolder && editingFolder.parent) || '';
      editingFolder = null;
      folderForm.hidden = true;
      if (!handBack) return;
      /* A folder standing in a folder has no bar button of
       * its own: focus lands on its parent folder's button
       * (the chosen one, when a save just moved it there),
       * as a new folder cancelled hands focus to its parent
       * folder or the bar, never the page body. */
      restoreBarFocus(focusKey !== undefined ? focusKey
        : parent ? 'f:' + parent
          : id ? 'f:' + id : null);
    }
    folderSave.addEventListener('click', function () {
      if (!editingFolder) return;
      var name = folderName.value.trim() || 'New folder';
      /* An untouched folder form saves nothing either. */
      if (editingFolder.id && editingFolder.original &&
          !editingFolder.touched.name &&
          !editingFolder.touched.parent &&
          name === editingFolder.original.name &&
          folderParent.value === editingFolder.original.parent) {
        endFolderEdit(true);
        return;
      }
      var nameChanged = editingFolder.touched.name ||
        name !== editingFolder.original.name;
      var parentChanged = editingFolder.touched.parent ||
        folderParent.value !== editingFolder.original.parent;
      function refuseFolder(text, field) {
        folderError.textContent = text;
        folderError.hidden = false;
        (field || folderName).focus();
      }
      /* Judged as the list stands at the save, before any
       * part lands: the folder being edited, the folder it
       * would stand in, and its own subtree. A refusal
       * keeps the form and its draft standing, as the
       * bookmark edit form does. */
      if ((!editingFolder.id || parentChanged) &&
          folderParent.value &&
          !nodeByKey('f:' + folderParent.value)) {
        refuseFolder('That folder is no longer saved. ' +
          'Choose a folder to save in.', folderParent);
        return;
      }
      /* A save the container would refuse whole - the list
       * unreadable, or a new folder at the entry cap - is
       * refused here in the form, draft standing, as the
       * bookmark edit form's refusal stands and as the
       * popup's new folder is refused before it is offered:
       * sending it would close the form over a toast and
       * lose the name typed here. */
      if (blockedText) {
        refuseFolder(blockedText);
        return;
      }
      if (!editingFolder.id &&
          nodes.length >= Y.config.MAX_BOOKMARKS) {
        refuseFolder('The folder could not be created ' +
          '(the bookmark limit is reached).');
        return;
      }
      if (editingFolder.id) {
        var node = nodeByKey('f:' + editingFolder.id);
        if (!node) {
          refuseFolder('That folder is no longer saved, ' +
            'so nothing was changed.');
          return;
        }
        if (parentChanged && folderParent.value &&
            inSubtree(editingFolder.id,
              nodeByKey('f:' + folderParent.value))) {
          refuseFolder('That folder cannot be moved there.',
            folderParent);
          return;
        }
        /* Only the changed half lands, as in the manager:
         * an unchanged name or filing must not write the
         * values the form opened with back over a change
         * made elsewhere. */
        if (nameChanged) {
          opts.send('renameFolder', node, { title: name });
        }
        if (parentChanged &&
            (node.parent || '') !== folderParent.value) {
          opts.send('move', node,
            { parent: folderParent.value, index: -1 });
        }
      } else {
        var id = newFolderId();
        opts.send('addFolder',
          { kind: 'folder', id: id, url: '', title: name,
            parent: folderParent.value },
          { title: name, parent: folderParent.value });
        editingFolder.id = id;
      }
      /* The list as it stands still shows the folder where
       * it stood: the landing is owed again when the saved
       * list arrives, as a new folder's already was. An
       * unchanged answer (a refused save) spends it. */
      var landingNode = nodeByKey('f:' + editingFolder.id);
      var landingParent = parentChanged || !landingNode
        ? folderParent.value
        : landingNode.parent || '';
      pendingFolderFocus = landingParent || editingFolder.id;
      endFolderEdit(true, landingParent
        ? 'f:' + landingParent
        : 'f:' + editingFolder.id);
    });
    folderCancel.addEventListener('click', function () {
      endFolderEdit(true);
    });
    [folderName, folderParent].forEach(function (field) {
      function touched() {
        if (editingFolder) {
          editingFolder.touched[field === folderName
            ? 'name' : 'parent'] = true;
        }
        folderError.hidden = true;
        folderError.textContent = '';
      }
      field.addEventListener('input', touched);
      field.addEventListener('change', touched);
    });
    folderForm.addEventListener('keydown', function (ev) {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Enter' && ev.target === folderName &&
          !ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
        ev.preventDefault();
        folderSave.click();
        return;
      }
      if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey && !ev.shiftKey) {
        ev.preventDefault();
        ev.stopPropagation();
        endFolderEdit(true);
      }
    });

    /* ---------------- star popup ---------------- */
    /* The star names the popup it opens: its expanded state
     * follows the popup wherever it closes from. */
    function syncPopupExpanded() {
      var star = document.getElementById('bookmark-btn');
      if (star && star.setAttribute) {
        star.setAttribute('aria-expanded',
          popup.hidden ? 'false' : 'true');
      }
    }
    /* The popup stands whole in the window as it now is:
     * judged when it opens, when its new-folder field
     * makes it taller, and on a resize (layout). */
    function clampPopup() {
      if (!popupUrl && popup.hidden) return;
      if (popup.offsetHeight && isFinite(global.innerHeight)) {
        var top = parseFloat(popup.style.top);
        if (isFinite(top)) {
          popup.style.top = Math.max(8, Math.min(top,
            global.innerHeight - popup.offsetHeight - 8)) + 'px';
        }
      }
      if (popup.offsetWidth && isFinite(global.innerWidth)) {
        var right = parseFloat(popup.style.right);
        if (isFinite(right)) {
          popup.style.right = Math.max(8, Math.min(right,
            global.innerWidth - popup.offsetWidth - 8)) + 'px';
        }
      }
    }
    function openPopup(url, added) {
      if (popupUrl === url) {
        /* The star pressed again over its own popup: the
         * draft stands, as an outside press would have
         * applied it - reopening must not reset it. */
        popupName.focus();
        return;
      }
      if (popupUrl && !closePopup(true)) {
        /* The standing popup's draft could not land (the
         * list went unreadable under it): it keeps the
         * popup instead of being overwritten by this one. */
        popupName.focus();
        return;
      }
      var node = nodeByKey('b:' + url);
      if (!node) {
        /* Deleted between the star's press and the popup's
         * opening: named, not a silent no-show. */
        if (Y.ui.toast) {
          Y.ui.toast({ message: 'That bookmark is no longer saved.',
            kind: 'error' });
        }
        return;
      }
      if (editing && editing.url === url) {
        /* The edit form already edits this bookmark, draft
         * and all: the popup would be a second editor over
         * it, and whichever answered last would silently
         * undo the other's name and filing. */
        closePanels();
        /* While its save is pending the fields are disabled
         * and cannot take focus: the form itself does, as
         * setEditPending landed it. */
        (editing.pending ? editForm : editTitle).focus();
        return;
      }
      closePanels();
      popupUrl = url;
      popupBase = { title: node.title || '',
        parent: node.parent || '' };
      popupTouched = {};
      popupNewFolderId = null;
      popupFolderNameField.hidden = true;
      popupName.value = node.title || '';
      /* A browser's bubble says what just happened: the
       * star added this bookmark, or it already stood and
       * this edits it. */
      if (popupTitle) {
        popupTitle.textContent = added
          ? 'Bookmark added' : 'Edit bookmark';
      }
      fillFolderSelect(popupFolder, node.parent || '');
      popup.hidden = false;
      syncPopupExpanded();
      var star = document.getElementById('bookmark-btn');
      var r = star && star.getBoundingClientRect();
      if (r && r.width) {
        popup.style.top = (r.bottom + 6) + 'px';
        popup.style.right = Math.max(8,
          global.innerWidth - r.right) + 'px';
      } else {
        /* The star folds away at narrow widths and the menu's
         * Bookmark row opens this instead: anchor under the
         * bookmarks bar at the right edge, not at the hidden
         * star's empty rectangle off the screen. */
        popup.style.top = (bar.getBoundingClientRect().bottom +
          6) + 'px';
        popup.style.right = '8px';
      }
      clampPopup();
      popupName.focus();
      popupName.select();
    }
    /* The new folder's name as typed in the popup lands
     * wherever the popup's work ends - Done, Remove, or a
     * second New folder replacing the field - not only on
     * Done: the folder itself was created at the press, so
     * dropping the name would leave it standing as
     * 'New folder' over the name the user typed. */
    function applyPopupFolderName() {
      if (!popupNewFolderId) return;
      /* The folder may not stand in the list yet (its
       * creation is still on its way to the container, or a
       * list change from elsewhere landed first): the rename
       * is sent for the id the creation named, behind that
       * creation in the same channel, so it lands on the
       * folder as made instead of the typed name being
       * dropped for a folder the list has not shown yet. */
      var folder = nodeByKey('f:' + popupNewFolderId) ||
        { kind: 'folder', id: popupNewFolderId, url: '',
          title: 'New folder', parent: '' };
      var name = popupFolderName.value.trim() || 'New folder';
      if (labelOf(folder) !== name) {
        opts.send('renameFolder', folder, { title: name });
      }
      popupNewFolderId = null;
      popupFolderNameField.hidden = true;
    }
    /* Whether the popup holds a change the user typed, judged
     * against the bookmark as the popup opened: a rename
     * elsewhere under an untouched draft is not this popup's
     * change to lose. */
    function popupDraftChanged() {
      if (!popupBase) return false;
      if (popupName.value !== popupBase.title ||
          popupFolder.value !== popupBase.parent) return true;
      if (!popupNewFolderId) return false;
      var folder = nodeByKey('f:' + popupNewFolderId);
      return (folder ? labelOf(folder) : 'New folder') !==
        (popupFolderName.value.trim() || 'New folder');
    }
    function closePopup(apply) {
      if (!popupUrl) return false;
      var node = nodeByKey('b:' + popupUrl);
      if (apply && node && blockedText && popupDraftChanged()) {
        /* The list went unreadable under the popup: applying
         * would be refused whole and the typed name and
         * filing lost with the closing popup, as the edit
         * and folder forms keep their drafts under the same
         * refusal. The popup stands until the draft is
         * taken back or the list can be read again. */
        if (Y.ui.toast) {
          Y.ui.toast({ message: blockedText, kind: 'error' });
        }
        return false;
      }
      if (apply && !node && Y.ui.toast) {
        /* Gone between the popup's opening and its answer:
         * the name and filing typed here land nowhere, and
         * that is named, as openPopup names a bookmark
         * gone before it could open. */
        Y.ui.toast({ message: 'That bookmark is no longer saved.',
          kind: 'error' });
      }
      var pendingFolderId = popupNewFolderId;
      if (apply) applyPopupFolderName();
      else {
        popupNewFolderId = null;
        popupFolderNameField.hidden = true;
      }
      if (apply && node) {
        /* A chosen folder that no longer stands (deleted
         * elsewhere, or a refused new folder) is not filed
         * into the bar instead, nor refused whole: no parent
         * is stated, so the bookmark keeps its folder and
         * the name still lands. The folder made in this
         * popup is not gone for not standing in the list
         * yet: its creation is ahead of this edit in the
         * same channel, so filing into it lands. */
        var chosen = popupFolder.value === '' ||
            popupFolder.value === pendingFolderId ||
            nodeByKey('f:' + popupFolder.value)
          ? popupFolder.value : undefined;
        if (chosen === undefined && Y.ui.toast) {
          /* The name still lands below; the filing does
           * not, and that half is named instead of the
           * bookmark silently staying where it stood. */
          Y.ui.toast({ message: 'That folder is no longer ' +
            'saved, so the bookmark was not filed there.',
            kind: 'error' });
        }
        /* Only what the user changed in the popup lands:
         * an untouched name or filing must not write the
         * values it opened with back over a rename or move
         * made elsewhere while it stood. */
        var nameStated = popupTouched.name ||
          (popupBase && popupName.value !== popupBase.title);
        var folderStated = popupTouched.folder ||
          (popupBase && popupFolder.value !== popupBase.parent);
        if (nameStated || (folderStated && chosen !== undefined)) {
          opts.send('edit', node, {
            title: nameStated ? popupName.value : node.title || '',
            address: node.url,
            parent: folderStated ? chosen : undefined
          });
        }
      }
      popupUrl = null;
      popupBase = null;
      popup.hidden = true;
      syncPopupExpanded();
      return true;
    }
    /* Focus returns to the star, or the address bar while
     * the star is folded away at a narrow width. */
    function focusPopupReturn() {
      var star = document.getElementById('bookmark-btn');
      if (star && star.getClientRects().length) star.focus();
      else document.getElementById('address').focus();
    }
    popupName.addEventListener('input', function () {
      popupTouched.name = true;
    });
    popupFolder.addEventListener('change', function () {
      popupTouched.folder = true;
    });
    popupDone.addEventListener('click', function () {
      if (closePopup(true)) focusPopupReturn();
      else popupName.focus();
    });
    popupRemove.addEventListener('click', function () {
      if (blockedText) {
        /* Refused whole, as the folder form's save is: the
         * popup and its draft stand instead of closing over
         * the refusal. */
        if (Y.ui.toast) {
          Y.ui.toast({ message: blockedText, kind: 'error' });
        }
        return;
      }
      applyPopupFolderName();
      var node = popupUrl && nodeByKey('b:' + popupUrl);
      popupUrl = null;
      popupBase = null;
      popup.hidden = true;
      syncPopupExpanded();
      if (node) opts.send('delete', node);
      else if (Y.ui.toast) {
        Y.ui.toast({ message: 'That bookmark was already removed.' });
      }
      focusPopupReturn();
    });
    popupNewFolder.addEventListener('click', function () {
      var parent = popupFolder.value;
      /* Judged before the folder is offered in the select:
       * a parent that no longer stands, or a list at its
       * cap, would leave a phantom folder standing in the
       * popup - named in its field, chosen in its select -
       * that Done then silently files nothing into. The
       * folder form refuses the same grounds in its form. */
      /* The folder made in this popup a moment ago stands
       * as a parent before the list shows it, as it stands
       * for Done's filing; and it counts toward the cap
       * for the folder made next. */
      if (parent && parent !== popupNewFolderId &&
          !nodeByKey('f:' + parent)) {
        if (Y.ui.toast) {
          Y.ui.toast({ message: 'That folder is no longer saved. ' +
            'Choose a folder to save in.', kind: 'error' });
        }
        popupFolder.focus();
        return;
      }
      if (blockedText) {
        if (Y.ui.toast) {
          Y.ui.toast({ message: blockedText, kind: 'error' });
        }
        return;
      }
      if (nodes.length + (popupNewFolderId &&
          !nodeByKey('f:' + popupNewFolderId) ? 1 : 0) >=
          Y.config.MAX_BOOKMARKS) {
        if (Y.ui.toast) {
          Y.ui.toast({ message: 'The folder could not be created ' +
            '(the bookmark limit is reached).', kind: 'error' });
        }
        return;
      }
      applyPopupFolderName();
      var id = newFolderId();
      opts.send('addFolder',
        { kind: 'folder', id: id, url: '', title: 'New folder',
          parent: parent },
        { title: 'New folder', parent: parent });

      var opt = document.createElement('option');
      opt.value = id;
      opt.textContent = 'New folder';
      popupFolder.appendChild(opt);
      popupFolder.value = id;
      popupTouched.folder = true;
      /* The new folder is named where it was made, as in a
       * browser's edit dialog, instead of standing as
       * 'New folder' until it is renamed elsewhere. */
      popupNewFolderId = id;
      popupFolderName.value = 'New folder';
      popupFolderNameField.hidden = false;
      clampPopup();
      popupFolderName.focus();
      popupFolderName.select();
    });
    popup.addEventListener('keydown', function (ev) {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Enter' &&
          (ev.target === popupName ||
           ev.target === popupFolderName) &&
          !ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
        ev.preventDefault();
        popupDone.click();
      } else if (ev.key === 'Tab' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey) {
        /* Tab cycles the popup's own controls instead of
         * walking away from a popup that stands open: the
         * draft stands wherever focus goes by other means
         * (a press elsewhere applies it, the bar's menu
         * leaves it standing), so the keyboard way out is
         * Done, Remove, or Escape, as the dialog role
         * promises. */
        /* In the order they stand in the popup - name, folder,
         * the new folder's name field under the folder select,
         * then the action row - so Tab walks the popup as it
         * reads instead of jumping to the action row and back
         * up to the name field. */
        var controls = [popupName, popupFolder, popupFolderName,
          popupNewFolder, popupRemove, popupDone]
          .filter(function (c) {
            return c && c.getClientRects().length && !c.disabled;
          });
        var at = controls.indexOf(document.activeElement);
        if (at !== -1) {
          ev.preventDefault();
          controls[(at + (ev.shiftKey ? -1 : 1) +
            controls.length) % controls.length].focus();
        }
      } else if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey && !ev.shiftKey) {
        ev.preventDefault();
        ev.stopPropagation();
        if (closePopup(true)) focusPopupReturn();
        else popupName.focus();
      }
    });
    document.addEventListener('pointerdown', function (ev) {
      if (popupUrl && !popup.contains(ev.target) &&
          ev.target.id !== 'bookmark-btn' &&
          !ev.target.closest('#bookmark-btn')) {
        closePopup(true);
      }
      if (openPanels.length &&
          !panelsEl.contains(ev.target) &&
          !ev.target.closest('.bookmark-item') &&
          !ev.target.closest('#bookmark-overflow') &&
          !ev.target.closest('#ctxmenu')) {
        closePanels();
      }
    }, true);

    function closeEdit() {
      if (popupUrl) { closePopup(true); return true; }
      if (openPanels.length) { closePanels(); return true; }
      if (editingFolder) { endFolderEdit(true); return true; }
      if (!editing) return false;
      if (editing.pending) return true;
      endEdit(true);
      return true;
    }

    /* A drop whose dragged item or target went while the
     * drag was in hand moves nothing, and says so, as the
     * other actions on a gone node do. */
    function dropGoneToast(node) {
      if (Y.ui.toast) {
        Y.ui.toast({ message: 'That ' +
          (node && node.kind === 'folder' ? 'folder' : 'bookmark') +
          ' is no longer saved, so nothing was moved.',
          kind: 'error' });
      }
    }

    /* ---------------- folder panels ---------------- */
    function closePanels(fromLevel) {
      var keep = fromLevel || 0;
      while (openPanels.length > keep) {
        var panel = openPanels.pop();
        panel.el.remove();
        if (panel.anchor && panel.anchor.setAttribute) {
          panel.anchor.setAttribute('aria-expanded', 'false');
          panel.anchor.removeAttribute('aria-controls');
        }
      }
    }
    function panelRow(node, level) {
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'bookmark-panel-row';
      row.__nodeKey = keyOf(node);
      row.setAttribute('role', 'menuitem');
      var icon = document.createElement('span');
      icon.className = 'bookmark-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = Y.icons.svg(
        node.kind === 'folder' ? 'folder' : 'globe');
      row.appendChild(icon);
      var label = document.createElement('span');
      label.className = 'bookmark-label';
      label.textContent = labelOf(node);
      row.appendChild(label);
      if (node.kind === 'folder') {
        var chev = document.createElement('span');
        chev.className = 'bookmark-panel-chevron';
        chev.setAttribute('aria-hidden', 'true');
        chev.innerHTML = Y.icons.svg('chevron-right');
        row.appendChild(chev);
        row.setAttribute('aria-haspopup', 'menu');
        row.setAttribute('aria-expanded', 'false');
      }
      row.setAttribute('aria-keyshortcuts',
        'Alt+ArrowUp Alt+ArrowDown Delete Shift+F10');
      row.title = node.kind === 'folder' ? labelOf(node)
        : labelOf(node) + '\n' + node.url;
      row.setAttribute('aria-label', node.kind === 'folder'
        ? labelOf(node) + ', folder'
        : labelOf(node) + ', ' + node.url);
      attachNodeBehaviour(row, node, {
        inPanel: true, level: level
      });
      return row;
    }
    /* parent is a folder id, or null for the >> panel: no
     * spelling a folder id can take (an import may name a
     * folder '__overflow'), so that folder's panel shows
     * its own contents, not the overflow list. */
    function openPanel(parent, anchor, level, focusFirst) {
      closePanels(level);
      panelTypeBuffer = '';
      var panel = document.createElement('div');
      panel.className = 'bookmark-panel';
      panel.id = 'bookmark-panel-' + level;
      panel.setAttribute('role', 'menu');
      panel.setAttribute('aria-label',
        parent === null ? 'More bookmarks'
          : labelOf(nodeByKey('f:' + parent) ||
            { kind: 'folder', title: 'Folder' }));
      var kids = parent === null
        ? children('').slice(overflowFrom === -1
            ? children('').length : overflowFrom)
        : children(parent);
      if (!kids.length) {
        var empty = document.createElement('p');
        empty.className = 'bookmark-panel-empty';
        /* A disabled item of the menu, as a browser shows
         * it, not loose text a menu reader passes over. */
        empty.setAttribute('role', 'menuitem');
        empty.setAttribute('aria-disabled', 'true');
        empty.textContent = '(empty)';
        panel.appendChild(empty);
      }
      kids.forEach(function (node) {
        panel.appendChild(panelRow(node, level));
      });
      /* The panel's own ground is a drop target for its
       * folder (the root, for the overflow panel), so an
       * empty folder can be filed into without aiming at
       * its button on the bar. A right-click on that ground
       * is the folder's menu, as on its button. */
      panel.addEventListener('dragover', function (ev) {
        if (!dragNode || ev.target.closest('.bookmark-panel-row')) {
          return;
        }
        if (dragNode.kind === 'folder' && parent !== null &&
            inSubtree(dragNode.id,
              nodeByKey('f:' + parent) || dragNode)) return;
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
        panel.classList.add('drop-into');
      });
      panel.addEventListener('dragleave', function (ev) {
        if (!panel.contains(ev.relatedTarget)) {
          panel.classList.remove('drop-into');
        }
      });
      panel.addEventListener('drop', function (ev) {
        panel.classList.remove('drop-into');
        if (!dragNode || ev.target.closest('.bookmark-panel-row')) {
          return;
        }
        ev.preventDefault();
        var freshDrag = nodeByKey(keyOf(dragNode));
        if (!freshDrag || (parent !== null &&
            !nodeByKey('f:' + parent))) {
          dropGoneToast(freshDrag
            ? { kind: 'folder' } : dragNode);
          dragNode = null;
          clearDropMarks();
          return;
        }
        opts.send('move', freshDrag, {
          parent: parent === null ? '' : parent, index: -1
        });
        dragNode = null;
        clearDropMarks();
      });
      panel.addEventListener('contextmenu', function (ev) {
        if (ev.target.closest('.bookmark-panel-row')) return;
        ev.preventDefault();
        if (parent === null) {
          openBarMenu(ev.clientX, ev.clientY, anchor);
          return;
        }
        var folder = nodeByKey('f:' + parent);
        if (folder) openMenuFor(folder, ev.clientX, ev.clientY, anchor);
      });
      panelsEl.appendChild(panel);
      var r = anchor.getBoundingClientRect();
      var top = level === 0 ? r.bottom + 2 : r.top;
      /* A cascade anchored near the bottom stands whole on
       * screen instead of running past it. */
      top = Math.max(8, Math.min(top,
        global.innerHeight - panel.offsetHeight - 8));
      panel.style.top = top + 'px';
      /* The panel's width as it stands at this zoom. */
      var width = panel.getBoundingClientRect().width;
      var left = level === 0 ? r.left : r.right - 2;
      if (left + width > global.innerWidth - 8) {
        left = level === 0
          ? Math.max(8, global.innerWidth - width - 8)
          : Math.max(8, r.left - width + 2);
      }
      panel.style.left = left + 'px';
      if (anchor.setAttribute) {
        anchor.setAttribute('aria-expanded', 'true');
        anchor.setAttribute('aria-controls', panel.id);
      }
      openPanels.push({ parent: parent, el: panel, anchor: anchor });
      if (focusFirst) {
        var first = panel.querySelector('.bookmark-panel-row');
        if (first) first.focus();
      }
      return panel;
    }
    function toggleFolderPanel(node, anchor, level, focusFirst) {
      if (openPanels[level] && openPanels[level].parent === node.id) {
        closePanels(level);
        return;
      }
      openPanel(node.id, anchor, level, focusFirst);
    }

    /* ---------------- node behaviour ---------------- */
    function siblingIndex(node) {
      return children(node.parent || '').findIndex(function (n) {
        return keyOf(n) === keyOf(node);
      });
    }
    function moveBy(node, delta) {
      var at = siblingIndex(node);
      var count = children(node.parent || '').length;
      var to = at + delta;
      if (at === -1 || to < 0 || to >= count) return;
      opts.send('move', node,
        { parent: node.parent || '', index: to });
    }
    function attachNodeBehaviour(btn, node, where) {
      btn.draggable = true;
      btn.addEventListener('dragstart', function (ev) {
        dragNode = node;
        btn.classList.add('is-dragging');
        if (ev.dataTransfer) {
          ev.dataTransfer.effectAllowed = 'move';
          try {
            /* No label either: a title may itself be an
             * address the user typed. The type is the
             * bar's own, as a tab drag's is: a text/plain
             * 'bookmark' dropped on the address bar or the
             * tab strip would open as a search for it. */
            ev.dataTransfer.setData(
              'application/x-yoroxy-bookmark',
              node.kind === 'folder' ? 'folder' : 'bookmark');
          } catch (err) { /* internal drag state stands */ }
        }
      });
      btn.addEventListener('dragend', function () {
        dragNode = null;
        btn.classList.remove('is-dragging');
        clearDropMarks();
      });
      btn.addEventListener('dragover', function (ev) {
        if (dropRefused(node)) return;
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
        clearDropMarks();
        var r = btn.getBoundingClientRect();
        var horizontal = !where.inPanel;
        var pos = horizontal
          ? (ev.clientX - r.left) / r.width
          : (ev.clientY - r.top) / r.height;
        if (node.kind === 'folder' && pos > 0.25 && pos < 0.75) {
          btn.classList.add('drop-into');
          btn.__dropMode = 'into';
        } else {
          btn.classList.add(pos < 0.5 ? 'drop-before' : 'drop-after');
          btn.__dropMode = pos < 0.5 ? 'before' : 'after';
        }
      });
      btn.addEventListener('dragleave', function () {
        btn.classList.remove('drop-before', 'drop-after', 'drop-into');
      });
      btn.addEventListener('drop', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        /* Fresh nodes, as they stand at the drop: either may
         * have been moved or renamed while the drag was in
         * hand, and the index is counted from where they
         * stand now. */
        var freshDrag = dragNode &&
          nodeByKey(keyOf(dragNode));
        var freshTarget = nodeByKey(keyOf(node));
        if (!freshDrag || !freshTarget) {
          dropGoneToast(freshDrag ? node : dragNode);
          dragNode = null;
          clearDropMarks();
          return;
        }
        dragNode = freshDrag;
        node = freshTarget;
        if (dropRefused(node)) {
          /* Onto itself is a no-op; into its own subtree -
           * offered only if the target moved there while the
           * drag was in hand - is named, as the container
           * names a refused move. */
          if (keyOf(dragNode) !== keyOf(node) && Y.ui.toast) {
            Y.ui.toast({ message: 'That folder cannot be ' +
              'moved there.', kind: 'error' });
          }
          dragNode = null;
          clearDropMarks();
          return;
        }
        var mode = btn.__dropMode || 'after';
        if (mode === 'into' && node.kind === 'folder') {
          opts.send('move', dragNode, { parent: node.id, index: -1 });
        } else {
          var at = siblingIndex(node) + (mode === 'after' ? 1 : 0);
          if ((dragNode.parent || '') === (node.parent || '') &&
              siblingIndex(dragNode) < at) at--;
          opts.send('move', dragNode,
            { parent: node.parent || '', index: at });
        }
        dragNode = null;
        clearDropMarks();
      });
      var pressTimer = null;
      var pressId = null;
      var pressX = 0;
      var pressY = 0;
      var longPressedId = null;
      function cancelPress() {
        if (pressTimer !== null) clearTimeout(pressTimer);
        pressTimer = null;
        pressId = null;
      }
      function armSuppression(ownerId) {
        longPressedId = ownerId;
        /* The release sequence is hit-tested afresh and can
         * land on the menu that opened under the finger. */
        if (Y.ui.suppressReleaseClick) {
          Y.ui.suppressReleaseClick(ownerId);
        }
        suppressClear[ownerId] = function () {
          if (longPressedId === ownerId) longPressedId = null;
        };
      }
      btn.addEventListener('pointerdown', function (ev) {
        if (longPressedId !== null && pressId !== longPressedId) {
          delete suppressClear[longPressedId];
          longPressedId = null;
        } else if (longPressedId !== null &&
            ev.pointerId === longPressedId) {
          delete suppressClear[longPressedId];
          longPressedId = null;
          cancelPress();
        }
        if (ev.pointerType === 'mouse' || ev.button !== 0) return;
        if (pressId !== null) return;
        pressId = ev.pointerId;
        pressX = ev.clientX;
        pressY = ev.clientY;
        pressTimer = setTimeout(function () {
          pressTimer = null;
          var ownerId = pressId;
          if (!btn.isConnected) { pressId = null; return; }
          armSuppression(ownerId);
          openMenuFor(node, pressX, pressY, btn);
        }, 500);
      });
      btn.addEventListener('pointermove', function (ev) {
        if (pressTimer !== null && ev.pointerId === pressId &&
            (Math.abs(ev.clientX - pressX) > 10 ||
             Math.abs(ev.clientY - pressY) > 10)) cancelPress();
      });
      btn.addEventListener('pointerleave', function (ev) {
        if (ev.pointerId === pressId) cancelPress();
      });
      ['pointerup', 'pointercancel'].forEach(function (type) {
        btn.addEventListener(type, function (ev) {
          if (ev.pointerId === pressId) cancelPress();
        });
      });
      if (where.inPanel && node.kind === 'folder') {
        btn.addEventListener('pointerenter', function (ev) {
          if (ev.pointerType === 'mouse' && !dragNode) {
            openPanel(node.id, btn, where.level + 1, false);
          }
        });
      }
      if (!where.inPanel && node.kind === 'folder') {
        btn.addEventListener('pointerenter', function (ev) {
          if (ev.pointerType === 'mouse' && openPanels.length &&
              openPanels[0].parent !== node.id) {
            openPanel(node.id, btn, 0, false);
          }
        });
      }
      btn.addEventListener('click', function (ev) {
        if (longPressedId !== null) {
          if (ev.pointerId === longPressedId) longPressedId = null;
          return;
        }
        if (node.kind === 'folder') {
          toggleFolderPanel(node, btn,
            where.inPanel ? where.level + 1 : 0, false);
          return;
        }
        if (!ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
          closePanels();
        }
        opts.send(ev.ctrlKey || ev.metaKey || ev.shiftKey
          ? 'openNew' : 'open', node);
      });
      btn.addEventListener('auxclick', function (ev) {
        if (ev.button !== 1) return;
        ev.preventDefault();
        if (node.kind === 'folder') opts.send('openAll', node);
        else opts.send('openNew', node);
      });
      btn.addEventListener('mousedown', function (ev) {
        if (ev.button === 1) ev.preventDefault();
      });
      btn.addEventListener('contextmenu', function (ev) {
        ev.preventDefault();
        if (longPressedId !== null) return;
        if (pressId !== null) armSuppression(pressId);
        cancelPress();
        openMenuFor(node, ev.clientX, ev.clientY, btn);
      });
      btn.addEventListener('keydown', function (ev) {
        if ((ev.shiftKey && !ev.altKey && !ev.ctrlKey && !ev.metaKey &&
              ev.key === 'F10') ||
            (!ev.shiftKey && !ev.altKey && !ev.ctrlKey && !ev.metaKey &&
              ev.key === 'ContextMenu')) {
          ev.preventDefault();
          var r = btn.getBoundingClientRect();
          openMenuFor(node, r.left, r.bottom + 4, btn);
          return;
        }
        if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
          var delta = where.inPanel
            ? (ev.key === 'ArrowUp' ? -1
              : ev.key === 'ArrowDown' ? 1 : 0)
            : (ev.key === 'ArrowLeft' ? -1
              : ev.key === 'ArrowRight' ? 1 : 0);
          if (delta) {
            ev.preventDefault();
            moveBy(node, delta);
          }
          return;
        }
        if (where.inPanel && ev.key === 'Tab' &&
            !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
          /* A panel is a menu: Tab cycles its rows and the
           * panel stays open, as the context menu's Tab does,
           * instead of walking out of it and leaving it
           * standing over the page. */
          ev.preventDefault();
          var tabRows = Array.prototype.slice.call(
            btn.parentElement.querySelectorAll('.bookmark-panel-row'));
          var tabAt = tabRows.indexOf(btn);
          var step = ev.shiftKey ? -1 : 1;
          tabRows[(tabAt + step + tabRows.length) %
            tabRows.length].focus();
          return;
        }
        if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
        if (where.inPanel) {
          var rows = Array.prototype.slice.call(
            btn.parentElement.querySelectorAll('.bookmark-panel-row'));
          var at = rows.indexOf(btn);
          /* Type-ahead, as the context menu's: a panel can
           * hold every bookmark there is, and arrows alone
           * do not reach the end of it by name. Space joins
           * a prefix already started; with none standing it
           * keeps its button meaning and activates the row. */
          if (ev.key.length === 1 &&
              (ev.key !== ' ' ||
               (panelTypeBuffer &&
                performance.now() - panelTypeAt <= 800))) {
            ev.preventDefault();
            var now = performance.now();
            if (now - panelTypeAt > 800) panelTypeBuffer = '';
            panelTypeAt = now;
            var repeated = panelTypeBuffer.length > 0 &&
              panelTypeBuffer.split('').every(function (c) {
                return c === ev.key.toLowerCase();
              });
            panelTypeBuffer = repeated ? ev.key.toLowerCase()
              : panelTypeBuffer + ev.key.toLowerCase();
            for (var offset = 1; offset <= rows.length; offset++) {
              var candidate = rows[(at + offset) % rows.length];
              var label = candidate.querySelector('.bookmark-label');
              if (label && label.textContent.toLowerCase()
                  .indexOf(panelTypeBuffer) === 0) {
                candidate.focus();
                break;
              }
            }
            return;
          }
          if (ev.shiftKey) return;
          if (ev.key === 'PageDown' || ev.key === 'PageUp') {
            ev.preventDefault();
            rows[Math.max(0, Math.min(rows.length - 1,
              at + (ev.key === 'PageDown' ? 10 : -10)))].focus();
          } else if (ev.key === 'ArrowDown') {
            ev.preventDefault();
            (rows[at + 1] || rows[0]).focus();
          } else if (ev.key === 'ArrowUp') {
            ev.preventDefault();
            (rows[at - 1] || rows[rows.length - 1]).focus();
          } else if (ev.key === 'Home') {
            ev.preventDefault();
            rows[0].focus();
          } else if (ev.key === 'End') {
            ev.preventDefault();
            rows[rows.length - 1].focus();
          } else if (ev.key === 'ArrowRight' &&
              node.kind === 'folder') {
            ev.preventDefault();
            openPanel(node.id, btn, where.level + 1, true);
          } else if (ev.key === 'ArrowLeft' || ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            var anchor = openPanels[where.level] &&
              openPanels[where.level].anchor;
            closePanels(where.level);
            if (anchor) anchor.focus();
          } else if (ev.key === 'Delete') {
            ev.preventDefault();
            /* Focus lands on the panel's anchor before the
             * panel goes, so the rebuild after the deletion
             * has a standing control to judge from instead
             * of the page body. */
            var deleteAnchor = openPanels[where.level] &&
              openPanels[where.level].anchor;
            closePanels();
            if (deleteAnchor) deleteAnchor.focus();
            opts.send(node.kind === 'folder'
              ? 'deleteFolder' : 'delete', node);
          }
          return;
        }
        if (ev.shiftKey) return;
        var visible = visibleButtons();
        var index = visible.indexOf(btn);
        var target;
        if (ev.key === 'ArrowRight') {
          target = visible[index + 1] ||
            (overflowBtn.hidden ? null : overflowBtn);
        } else if (ev.key === 'ArrowLeft') {
          target = visible[index - 1] || null;
        } else if (ev.key === 'Home') {
          target = visible[0] || null;
        } else if (ev.key === 'End') {
          target = overflowBtn.hidden
            ? visible[visible.length - 1] || null : overflowBtn;
        } else if (ev.key === 'ArrowDown' &&
            node.kind === 'folder') {
          ev.preventDefault();
          openPanel(node.id, btn, 0, true);
          return;
        } else if (ev.key === 'Delete') {
          ev.preventDefault();
          opts.send(node.kind === 'folder'
            ? 'deleteFolder' : 'delete', node);
          return;
        } else return;
        ev.preventDefault();
        if (target) target.focus();
      });
    }
    function clearDropMarks() {
      document.querySelectorAll(
        '.drop-before,.drop-after,.drop-into').forEach(function (el) {
        el.classList.remove('drop-before', 'drop-after', 'drop-into');
      });
    }
    bar.addEventListener('dragover', function (ev) {
      if (!dragNode) return;
      if (ev.target.closest('.bookmark-item')) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
    });
    bar.addEventListener('drop', function (ev) {
      if (!dragNode || ev.target.closest('.bookmark-item')) return;
      ev.preventDefault();
      var freshDrag = nodeByKey(keyOf(dragNode));
      if (freshDrag) {
        opts.send('move', freshDrag, { parent: '', index: -1 });
      } else dropGoneToast(dragNode);
      dragNode = null;
      clearDropMarks();
    });

    /* ---------------- bar rendering ---------------- */
    function buildItem(node) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bookmark-item' +
        (node.kind === 'folder' ? ' is-folder' : '');
      btn.__nodeKey = keyOf(node);
      var icon = document.createElement('span');
      icon.className = 'bookmark-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = Y.icons.svg(
        node.kind === 'folder' ? 'folder' : 'globe');
      btn.appendChild(icon);
      var label = document.createElement('span');
      label.className = 'bookmark-label';
      label.textContent = labelOf(node);
      btn.appendChild(label);
      btn.setAttribute('aria-keyshortcuts',
        'Alt+ArrowLeft Alt+ArrowRight Delete Shift+F10');
      btn.title = node.kind === 'folder' ? labelOf(node)
        : labelOf(node) + '\n' + node.url;
      btn.setAttribute('aria-label', node.kind === 'folder'
        ? labelOf(node) + ', folder'
        : labelOf(node) + ', ' + node.url);
      /* Only a folder opens a menu; a bookmark opens its
       * page, and says so by carrying no popup claim. */
      if (node.kind === 'folder') {
        btn.setAttribute('aria-haspopup', 'menu');
        btn.setAttribute('aria-expanded', 'false');
      }
      attachNodeBehaviour(btn, node, { inPanel: false, level: 0 });
      return btn;
    }
    function visibleButtons() {
      var out = [];
      for (var i = 0; i < itemsEl.children.length; i++) {
        if (!itemsEl.children[i].hidden) out.push(itemsEl.children[i]);
      }
      return out;
    }
    function syncRoving() {
      var visible = visibleButtons();
      var target = null;
      visible.forEach(function (btn) {
        if (btn.__nodeKey === rovingKey) target = btn;
      });
      if (!target) target = visible[0] || null;
      rovingKey = target ? target.__nodeKey : null;
      for (var i = 0; i < itemsEl.children.length; i++) {
        itemsEl.children[i].tabIndex =
          itemsEl.children[i] === target ? 0 : -1;
      }
      overflowBtn.tabIndex = -1;
    }
    itemsEl.addEventListener('focusin', function (ev) {
      if (ev.target.__nodeKey) {
        rovingKey = ev.target.__nodeKey;
        syncRoving();
      }
    });
    function barFocusTarget(key, oldIndex) {
      var visible = visibleButtons();
      var btn = null;
      visible.forEach(function (b) {
        if (b.__nodeKey === key) btn = b;
      });
      if (btn) return btn;
      /* A node filed in a nested folder has no bar button of
       * its own, and neither does its folder: the root folder
       * it stands under is the bar item that holds it, not
       * the bar's first item. */
      var node = key && nodeByKey(key);
      var rootKey = null;
      while (node && node.parent) {
        rootKey = 'f:' + node.parent;
        node = nodeByKey(rootKey);
      }
      if (rootKey) {
        visible.forEach(function (b) {
          if (b.__nodeKey === rootKey) btn = b;
        });
        if (btn) return btn;
        key = rootKey;
      }
      if (!overflowBtn.hidden &&
          children('').some(function (n) {
            return keyOf(n) === key;
          })) return overflowBtn;
      if (visible.length) {
        var at = typeof oldIndex === 'number' && oldIndex >= 0
          ? Math.min(oldIndex, visible.length - 1) : 0;
        return visible[at];
      }
      return document.getElementById('address');
    }
    function restoreBarFocus(key, oldIndex) {
      barFocusTarget(key, oldIndex).focus();
    }
    function layout() {
      var buttons = itemsEl.children;
      /* Judged before the measuring below hides >> and the
       * items that do not fit: hiding the focused control
       * drops focus to the body at once, so afterwards there
       * is nothing left to judge from. */
      var activeBefore = document.activeElement;
      overflowFrom = -1;
      overflowBtn.hidden = true;
      for (var i = 0; i < buttons.length; i++) {
        buttons[i].hidden = false;
      }
      if (buttons.length) {
        var box = itemsEl.getBoundingClientRect();
        var last = buttons[buttons.length - 1]
          .getBoundingClientRect();
        if (last.right > box.right + 0.5) {
          overflowBtn.hidden = false;
          box = itemsEl.getBoundingClientRect();
          for (var j = 0; j < buttons.length; j++) {
            if (buttons[j].getBoundingClientRect().right >
                box.right + 0.5) {
              overflowFrom = Math.max(j, 1);
              break;
            }
          }
          if (overflowFrom === -1 ||
              overflowFrom >= buttons.length) {
            overflowFrom = -1;
            overflowBtn.hidden = true;
          } else {
            for (var k = overflowFrom; k < buttons.length; k++) {
              buttons[k].hidden = true;
            }
          }
        }
      }
      syncRoving();
      if (itemsEl.contains(activeBefore) && activeBefore.hidden &&
          !overflowBtn.hidden) {
        overflowBtn.focus();
      } else if (activeBefore === overflowBtn &&
          overflowBtn.hidden) {
        /* The >> button itself went (the bar widened, or
         * bookmarks were deleted elsewhere) under the focus:
         * land on the last item that fits, as the reverse
         * landing above lands on >>. */
        var visible = visibleButtons();
        if (visible.length) visible[visible.length - 1].focus();
        else document.getElementById('address').focus();
      } else if (activeBefore === overflowBtn &&
          document.activeElement !== overflowBtn) {
        /* >> stands again after the measuring hid it: the
         * focus that hiding dropped stands back on it. */
        overflowBtn.focus();
      }
      /* A panel whose anchor the measuring hid - a folder
       * item behind >> after a shrink, or >> itself after a
       * widen - closes instead of standing orphaned over
       * the bar, its Escape landing on a hidden anchor.
       * Focus inside it lands where the anchor's hiding
       * lands focus above; focus elsewhere is not taken. */
      if (openPanels.length && openPanels[0].anchor &&
          openPanels[0].anchor.hidden) {
        var focusInPanel = panelsEl.contains(
          document.activeElement);
        closePanels();
        if (focusInPanel) {
          if (!overflowBtn.hidden) overflowBtn.focus();
          else {
            var standing = visibleButtons();
            if (standing.length) {
              standing[standing.length - 1].focus();
            } else document.getElementById('address').focus();
          }
        }
      }
      if (menuAnchor && (menuAnchor.hidden ||
          menuAnchor.isConnected === false) &&
          !document.getElementById('ctxmenu').hidden) {
        Y.ui.hideContextMenu(false);
        if (!overflowBtn.hidden) overflowBtn.focus();
        else {
          var menuStanding = visibleButtons();
          if (menuStanding.length) {
            menuStanding[menuStanding.length - 1].focus();
          } else document.getElementById('address').focus();
        }
      }
      /* A panel or the popup placed for a wider or taller
       * window stands whole in the window as it now is, as
       * the context menu re-places itself on a resize: the
       * anchor still standing does not keep a panel placed
       * past the edge on screen. */
      openPanels.forEach(function (panel) {
        var width = panel.el.getBoundingClientRect().width;
        var height = panel.el.offsetHeight;
        var left = parseFloat(panel.el.style.left);
        var top = parseFloat(panel.el.style.top);
        if (isFinite(left) && width &&
            isFinite(global.innerWidth)) {
          panel.el.style.left = Math.max(8, Math.min(left,
            global.innerWidth - width - 8)) + 'px';
        }
        if (isFinite(top) && height &&
            isFinite(global.innerHeight)) {
          panel.el.style.top = Math.max(8, Math.min(top,
            global.innerHeight - height - 8)) + 'px';
        }
      });
      if (popupUrl) clampPopup();
    }
    function setBookmarks(next, blocked) {
      next = next || [];
      blockedText = blocked || '';
      var changed = JSON.stringify(next) !== JSON.stringify(nodes);
      if (!changed) {
        /* A new folder that did not land (the cap, a blocked
         * list) answers with the list as it stood: the focus
         * owed to it is spent, not held for a later folder
         * under the same id. */
        pendingFolderFocus = null;
        return;
      }
      var active = document.activeElement;
      var focusKey = active && active.__nodeKey;
      var focusIndex = children('').findIndex(function (n) {
        return keyOf(n) === focusKey;
      });
      var focusInPanel = active && panelsEl.contains(active);
      /* Where focus stands in a panel, by level and row, so
       * a row that goes (deleted, or moved out by its menu)
       * lands focus on the row that took its place in the
       * redrawn panel, as the manager's deletion does,
       * instead of on the bar. The menu's anchor row is
       * named the same way. */
      function panelPlace(el) {
        if (!el || !el.parentElement) return null;
        for (var i = 0; i < openPanels.length; i++) {
          if (openPanels[i].el === el.parentElement) {
            var rows = el.parentElement.querySelectorAll(
              '.bookmark-panel-row');
            return { level: i,
              index: Array.prototype.indexOf.call(rows, el) };
          }
        }
        return null;
      }
      var panelFocusPlace = focusInPanel ? panelPlace(active) : null;
      var menuPanelPlace = panelPlace(menuAnchor);
      var panelState = openPanels.map(function (panel) {
        return { parent: panel.parent,
          anchorKey: panel.anchor && panel.anchor.__nodeKey };
      });
      var focusInPopup = popupUrl &&
        popup.contains(document.activeElement);
      /* Focus standing in the item menu or the star popup
       * when their node goes: closing either under it would
       * drop focus to the page body, so a landing is owed
       * below, as a panel row's rebuild already owes one. */
      var menuEl = document.getElementById('ctxmenu');
      var focusInMenu = !!(menuEl && active &&
        menuEl.contains(active));
      var menuFocusIndex = menuAnchor && menuAnchor.__nodeKey
        ? children('').findIndex(function (n) {
            return keyOf(n) === menuAnchor.__nodeKey;
          }) : -1;
      var menuFocusOwed = false;
      var menuFocusKey = null;
      var menuReturn = null;
      var popupFocusOwed = false;
      nodes = next;
      if (menuNodeKey || (Y.ui.contextMenuKey &&
          Y.ui.contextMenuKey() === 'bookmark-bar')) {
        /* The menu is a snapshot of the list as it stood -
         * its checked folder, its Edit draft's name and
         * filing - and its return button is rebuilt below
         * either way: it closes over a changed list, node
         * standing or gone, instead of standing stale with
         * an Escape that lands on the page body. Focus
         * owed lands back on the node (or its neighbour)
         * once the bar and panels stand again, below. */
        menuFocusOwed = focusInMenu;
        menuFocusKey = menuNodeKey ||
          (menuAnchor && menuAnchor.__nodeKey) || null;
        menuReturn = menuAnchor;
        menuNodeKey = null;
        menuAnchor = null;
        Y.ui.hideContextMenu(false);
      }
      closePanels();
      var root = children('');
      itemsEl.textContent = '';
      root.forEach(function (node) {
        itemsEl.appendChild(buildItem(node));
      });
      emptyEl.hidden = root.length > 0;
      layout();
      /* A change under an open folder (a drag landing, a
       * rename, another tab's edit) redraws the panels in
       * place instead of closing them, as a browser's folder
       * menu stands while its contents move. A level whose
       * folder is gone, or whose anchor no longer stands in
       * the level above, ends the cascade there. */
      for (var level = 0; level < panelState.length; level++) {
        var state = panelState[level];
        var anchor = null;
        if (state.parent === null) {
          if (overflowBtn.hidden) break;
          anchor = overflowBtn;
        } else {
          if (!nodeByKey('f:' + state.parent)) break;
          var scope = level === 0 ? itemsEl
            : openPanels[level - 1].el;
          var buttons = scope.querySelectorAll(
            level === 0 ? '.bookmark-item' : '.bookmark-panel-row');
          for (var i = 0; i < buttons.length; i++) {
            if (buttons[i].__nodeKey === state.anchorKey &&
                !buttons[i].hidden) anchor = buttons[i];
          }
          if (!anchor) break;
        }
        openPanel(state.parent, anchor, level, false);
      }
      if (editing && !nodeByKey('b:' + editing.url) &&
          !editing.pending) {
        showEditError('That bookmark is no longer saved, ' +
          'so nothing was changed.', false);
      } else if (editing && !editError.hidden &&
          editError.textContent ===
            'That bookmark is no longer saved, ' +
            'so nothing was changed.') {
        /* It stands again: only this gone error clears. */
        clearEditError();
      }
      if (editingFolder && editingFolder.id &&
          !nodeByKey('f:' + editingFolder.id)) {
        folderError.textContent = 'That folder is no longer ' +
          'saved, so nothing was changed.';
        folderError.hidden = false;
      } else if (editingFolder && !folderError.hidden &&
          folderError.textContent ===
            'That folder is no longer saved, ' +
            'so nothing was changed.') {
        folderError.hidden = true;
        folderError.textContent = '';
      }
      /* The edit forms' folder choices follow the list as it
       * stands, as the popup's do below and the manager's
       * editor does: a folder made elsewhere is offered, and
       * a chosen folder that went is named as gone instead of
       * standing as a normal choice until the save refuses.
       * The draft's chosen value stands either way. */
      if (editing) fillFolderSelect(editFolder, editFolder.value);
      if (editingFolder) {
        fillFolderSelect(folderParent, folderParent.value,
          editingFolder.id);
      }
      if (popupUrl) {
        var node = nodeByKey('b:' + popupUrl);
        if (!node) {
          popupFocusOwed = !!focusInPopup;
          var draftChanged = popupDraftChanged();
          /* The bookmark went, but the folder made in the
           * popup stands: its typed name lands as the
           * popup goes, as on Remove. A typed name or
           * filing that lands nowhere is named, as
           * closePopup names it; an untouched draft closes
           * silently with its bookmark. */
          applyPopupFolderName();
          popupUrl = null;
          popupBase = null;
          popup.hidden = true;
          syncPopupExpanded();
          if (draftChanged && Y.ui.toast) {
            Y.ui.toast({
              message: 'That bookmark is no longer saved.',
              kind: 'error' });
          }
        } else {
          /* The popup's draft stands while it is open, as
           * the edit forms' drafts do: a change elsewhere
           * updates the folder choices (a chosen folder
           * gone is named as gone), never the name or
           * filing typed here. */
          fillFolderSelect(popupFolder, popupFolder.value);
        }
      }
      function focusPanelPlace(place) {
        if (!place || !openPanels[place.level]) return false;
        var rows = openPanels[place.level].el.querySelectorAll(
          '.bookmark-panel-row');
        if (!rows.length) return false;
        rows[Math.min(Math.max(place.index, 0),
          rows.length - 1)].focus();
        return true;
      }
      if (pendingFolderFocus) {
        var pendingId = pendingFolderFocus;
        pendingFolderFocus = null;
        if (nodeByKey('f:' + pendingId)) {
          restoreBarFocus('f:' + pendingId);
          return;
        }
      }
      if (focusKey && active !== document.body) {
        var inPanel = null;
        if (focusInPanel) {
          panelsEl.querySelectorAll('.bookmark-panel-row')
            .forEach(function (row) {
              if (row.__nodeKey === focusKey) inPanel = row;
            });
        }
        if (inPanel) inPanel.focus();
        else if (!focusPanelPlace(panelFocusPlace)) {
          restoreBarFocus(focusKey, focusIndex);
        }
      }
      /* Focus may still stand on the hidden popup's field at
       * this point, dropping to the body only at the next
       * rendering update: either way the landing is owed. */
      if (menuFocusOwed &&
          (document.activeElement === document.body ||
           (menuEl && menuEl.contains(document.activeElement)))) {
        var menuRow = null;
        panelsEl.querySelectorAll('.bookmark-panel-row')
          .forEach(function (row) {
            if (row.__nodeKey === menuFocusKey) menuRow = row;
          });
        if (menuRow) menuRow.focus();
        else if (focusPanelPlace(menuPanelPlace)) { /* landed */ }
        else if (menuReturn && !menuReturn.__nodeKey &&
            menuReturn.isConnected !== false &&
            !menuReturn.disabled &&
            !(menuReturn.closest &&
              menuReturn.closest('[hidden]'))) {
          /* The bar menu's return control was no bookmark
           * item (the address bar, a form field): it still
           * stands, so focus lands back on it. */
          menuReturn.focus();
        } else restoreBarFocus(menuFocusKey, menuFocusIndex);
      } else if (popupFocusOwed &&
          (document.activeElement === document.body ||
           popup.contains(document.activeElement))) {
        focusPopupReturn();
      }
    }
    overflowBtn.addEventListener('keydown', function (ev) {
      if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
      var visible = visibleButtons();
      var target;
      if (ev.key === 'ArrowLeft') {
        target = visible[visible.length - 1] || null;
      } else if (ev.key === 'Home') {
        target = visible[0] || null;
      } else if (ev.key === 'End' || ev.key === 'ArrowRight') {
        target = overflowBtn;
      } else if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        openPanel(null, overflowBtn, 0, true);
        return;
      } else return;
      ev.preventDefault();
      if (target) target.focus();
    });
    overflowBtn.addEventListener('click', function () {
      if (Y.ui.permissionPromptOpen()) return;
      if (openPanels.length &&
          openPanels[0].parent === null) {
        closePanels();
        return;
      }
      openPanel(null, overflowBtn, 0, false);
    });
    overflowBtn.addEventListener('contextmenu', function (ev) {
      ev.preventDefault();
      openBarMenu(ev.clientX, ev.clientY, overflowBtn);
    });
    /* Middle-click toggles the panel, as a folder item's
     * middle-click acts instead of autoscrolling. */
    overflowBtn.addEventListener('auxclick', function (ev) {
      if (ev.button !== 1) return;
      ev.preventDefault();
      overflowBtn.click();
    });
    overflowBtn.addEventListener('mousedown', function (ev) {
      if (ev.button === 1) ev.preventDefault();
    });
    if (global.ResizeObserver) {
      new global.ResizeObserver(function () { layout(); })
        .observe(bar);
    }
    /* A height-only shrink does not resize the bar, so the
     * observer alone would leave a panel or the popup placed
     * past the bottom edge. */
    global.addEventListener('resize', function () { layout(); });
    layout();

    return {
      setBookmarks: setBookmarks,
      editResult: editResult,
      openPopup: openPopup,
      closeEdit: closeEdit
    };
  }

  Y.ui.createBookmarkBar = createBookmarkBar;
})(window);
