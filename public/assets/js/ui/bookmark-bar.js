/*
 * The bookmarks bar under the toolbar: every saved bookmark as a
 * button, in list order, the ones that do not fit behind a >>
 * button at the right edge, as in a browser. It stands whether
 * or not any bookmark is saved, so where bookmarks land is
 * visible before the first one is made.
 *
 * The list is the container's (it holds the store): it arrives
 * as 'ui:bookmarks' and every action goes back as 'ui:bookmark'
 * naming the bookmark by its address, which the container
 * checks against the list as it then stands. A button carries
 * no link target - the address is shown in its tooltip and
 * named in the message, never placed where the browser would
 * load or navigate to it directly.
 *
 * The bar is one Tab stop: the item last focused (the first,
 * at first) is the one Tab reaches, and Left / Right / Home /
 * End move between the items that fit and the >> button,
 * which stands in the same roving order past the last of
 * them - Right from that item reaches it, Left from it
 * returns, End lands on it while it stands, and it is no
 * Tab stop of its own. A re-render or a resize that hides or
 * removes the focused item, the menu's target or its anchor
 * puts focus on the same item, its neighbour, the >> button
 * or the address bar, never on the body; a list that did not
 * change is not rebuilt at all, so a menu standing over it
 * keeps the button it returns focus to.
 *
 * Editing stands in a form under the bar until the container
 * answers it (editResult): a refusal only the container can
 * see is named in the form with the draft standing, as on
 * the Bookmarks page. While that answer is on its way the
 * form is locked - its fields and buttons disabled, Escape
 * not closing it - so the answer is taken by the draft it
 * answers, never by a later edit of the same bookmark.
 * A touch or pen long press on an item, as on a tab, opens
 * its menu; the release does not also open the bookmark.
 *
 *   Y.ui.createBookmarkBar({ send })
 *     -> { setBookmarks(items), editResult(message),
 *          closeEdit() }
 *   closeEdit closes a standing edit form, handing focus
 *   back as Cancel does, and answers whether Escape's
 *   layer was the form's: it is that layer wherever focus
 *   stands (ui/shell-ui.js). A form locked on its answer
 *   does not close, but the layer is still its - Escape
 *   does not fall through to stopping the load while the
 *   form stands, wherever focus stands.
 *   editResult takes the container's answer to the standing
 *   form's save: the form is locked while that answer is on
 *   its way, so the answer always lands on the pending edit
 *   it answers.
 *   send(action, bookmark, fields?) reports one action:
 *   'open' (this tab), 'openNew' (a new tab), 'edit' (fields
 *   { title, address }), 'delete'.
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
    var editError = document.getElementById('bookmark-edit-error');
    var editSave = document.getElementById('bookmark-edit-save');
    var editCancel = document.getElementById('bookmark-edit-cancel');
    editTitle.maxLength = Y.config.MAX_STORED_TITLE;
    var items = []; // [{ url, title }] as last sent
    var overflowFrom = -1; // first index behind >>, -1 when all fit
    var editing = null; // the bookmark the edit form names
    var rovingUrl = null; // the item Tab reaches
    var menuFor = null; // { url, overflow? } or { overflow: true } while a bar menu stands
    /* Long-press click suppression, cleared as the toolbar's
     * is (ui/toolbar.js): the pressing pointer's release
     * anywhere schedules the clearing after the click that
     * release produces, so a pen dragged off the item before
     * release - whose pointerup never reaches the item -
     * cannot leave the flag standing over the next genuine
     * click. Keyed by pointer, as two pointers may long-press
     * two items at once. */
    var suppressClear = Object.create(null);
    ['pointerup', 'pointercancel'].forEach(function (type) {
      document.addEventListener(type, function (ev) {
        var clear = suppressClear[ev.pointerId];
        if (!clear) return;
        delete suppressClear[ev.pointerId];
        setTimeout(clear, 0);
      });
    });

    /* The list holds stored addresses only (http/https, as
     * common/stored-address.js judges them), so an untitled
     * item's host always stands. */
    function labelOf(item) {
      return item.title && item.title.trim()
        ? item.title : new URL(item.url).host;
    }

    function openMenuFor(item, x, y, returnFocus) {
      /* As a tab's menu (ui/shell-ui.js openContextMenu): no
       * menu under a permission prompt, where it would stand
       * inert, and none for a bookmark the list no longer
       * holds - a long press whose timer outlived the item's
       * removal, say. */
      if (Y.ui.permissionPromptOpen()) return;
      if (!items.some(function (other) {
        return other.url === item.url;
      })) return;
      /* The anchor kind stands with the target: an item menu
       * opened from >> is anchored to >>, which a resize
       * judges, not to the item button hidden behind it. */
      menuFor = { url: item.url, overflow: returnFocus === overflowBtn };
      /* The control the menu returns focus to - the item
       * button, or >> for an item behind it - names itself
       * expanded while the menu stands. */
      returnFocus.setAttribute('aria-expanded', 'true');
      Y.ui.showContextMenu(x, y, [
        {
          label: 'Open',
          action: function () { opts.send('open', item); }
        },
        {
          label: 'Open in new tab',
          action: function () { opts.send('openNew', item); }
        },
        { separator: true },
        {
          label: 'Edit…',
          action: function () { startEdit(item); }
        },
        {
          label: 'Delete',
          action: function () { opts.send('delete', item); }
        }
      ], {
        key: 'bookmark-item',
        returnFocus: returnFocus,
        onClose: function () {
          returnFocus.setAttribute('aria-expanded', 'false');
          if (menuFor && menuFor.url === item.url &&
              !!menuFor.overflow === (returnFocus === overflowBtn)) {
            menuFor = null;
          }
        }
      });
    }

    function clearEditError() {
      editError.hidden = true;
      editError.textContent = '';
      editAddress.removeAttribute('aria-invalid');
    }

    function showEditError(text, focusAddress) {
      editError.textContent = text;
      editError.hidden = false;
      editAddress.setAttribute('aria-invalid', 'true');
      if (focusAddress) editAddress.focus();
    }

    /* The form locked on the container's answer, or open to
     * typing again: fields and buttons together, so no part
     * of the draft can move under the answer. Disabling the
     * control holding focus would drop it on the body, so
     * locking hands focus to the form itself first. */
    function setEditPending(pending) {
      if (pending && editForm.contains(document.activeElement)) {
        editForm.focus();
      }
      if (pending) editForm.setAttribute('aria-busy', 'true');
      else editForm.removeAttribute('aria-busy');
      editTitle.disabled = pending;
      editAddress.disabled = pending;
      editSave.disabled = pending;
      editCancel.disabled = pending;
    }

    function startEdit(item) {
      /* A save is pending: its answer names the bookmark by
       * address, so a second edit - of the same bookmark
       * above all - must not take the form over and have the
       * answer land on the wrong draft. The standing form
       * and its lock are the refusal. */
      if (editing && editing.pending) return;
      editing = {
        url: item.url,
        index: items.findIndex(function (other) {
          return other.url === item.url;
        }),
        pending: false
      };
      editTitle.value = item.title || '';
      editAddress.value = item.url;
      setEditPending(false);
      clearEditError();
      editForm.hidden = false;
      editTitle.focus();
      editTitle.select();
    }

    /* Focus returns by the one rule a rebuild or a resize
     * uses (restoreFocus): the bookmark's current button, the
     * >> button while it stands behind it, its neighbour when
     * it is gone, or the address bar - never a button a
     * resize has since hidden, and never the body. */
    function endEdit(handBack, focusUrl) {
      var url = focusUrl || (editing && editing.url);
      var index = editing ? editing.index : -1;
      var at = items.findIndex(function (item) {
        return item.url === url;
      });
      if (at !== -1) index = at;
      editing = null;
      setEditPending(false);
      editForm.hidden = true;
      clearEditError();
      if (handBack) restoreFocus({ url: url, index: index });
    }

    /* The container's answer to a saved edit: the form closes
     * on the bookmark as it now stands, or the refusal is
     * named in it with the draft standing. The pending edit
     * it answers stands locked until here, so no other edit
     * can have taken the form over meanwhile. */
    function editResult(m) {
      editing.pending = false;
      /* The answer moves focus only where focus still stands
       * in the form: a user who moved on while it was on its
       * way is not pulled back to the bar or the address. */
      var focusInForm = editForm.contains(document.activeElement);
      if (m.ok) endEdit(focusInForm, m.address);
      else {
        setEditPending(false);
        showEditError(m.message, focusInForm);
      }
    }

    /* Escape's layer (ui/shell-ui.js): close the standing
     * form as Cancel does, wherever focus stands. A form
     * locked on its answer stands until the answer lands,
     * and Escape is consumed by its layer all the same:
     * with focus in the form its own Escape is already
     * stopped there, so the layer answers the same with
     * focus anywhere else instead of falling through to
     * stopping the load. */
    function closeEdit() {
      if (!editing) return false;
      if (editing.pending) return true;
      endEdit(true);
      return true;
    }

    /* The address as the store would keep it is judged by
     * the one definition (common/stored-address.js), made
     * here so a refused edit is named in the form and the
     * typed text stands, as on the Bookmarks page. The
     * refusals this side cannot see - the saved list itself
     * unreadable, the new address bookmarked in another
     * window meanwhile, the bookmark gone - are the
     * container's to name in its answer, with the form and
     * its draft standing until it arrives. */
    function saveEdit() {
      if (!editing || editing.pending) return;
      var item = { url: editing.url };
      var title = editTitle.value;
      var address = editAddress.value.trim();
      var clean = Y.storedAddress.storableUrl(address);
      var duplicate = !!clean && items.some(function (other) {
        return other.url === clean && other.url !== editing.url;
      });
      if (!clean || duplicate) {
        showEditError(
          Y.storedAddress.bookmarkEditRefusalText(), true);
        return;
      }
      /* The form stands until the container answers
       * (editResult): closing it here would throw the draft
       * away over a refusal only the container can see. */
      editing.pending = true;
      setEditPending(true);
      opts.send('edit', item, { title: title, address: address });
    }
    editSave.addEventListener('click', saveEdit);
    editCancel.addEventListener('click', function () {
      endEdit(true);
    });
    /* The error names the value that was refused; once the
     * address changes it no longer describes what stands. */
    editAddress.addEventListener('input', clearEditError);
    editForm.addEventListener('keydown', function (ev) {
      /* An IME composition's Enter and Escape are the
       * composition's, as everywhere in the shell. */
      if (ev.isComposing || ev.keyCode === 229) return;
      /* Plain Enter only, as the Escape below: a modified
       * Enter is some other command, not a save. */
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
        closeEdit();
      }
    });

    function buildItem(item) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bookmark-item';
      btn.__bookmarkUrl = item.url;
      var icon = document.createElement('span');
      icon.className = 'bookmark-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = Y.icons.svg('globe');
      btn.appendChild(icon);
      var label = document.createElement('span');
      label.className = 'bookmark-label';
      label.textContent = labelOf(item);
      btn.appendChild(label);
      btn.title = labelOf(item) + '\n' + item.url;
      btn.setAttribute('aria-label',
        labelOf(item) + ', ' + item.url);
      btn.setAttribute('aria-haspopup', 'menu');
      btn.setAttribute('aria-expanded', 'false');
      btn.setAttribute('aria-controls', 'ctxmenu');
      /* A touch or pen long press opens the item menu, as a
       * long press on a tab opens the tab menu (ui/tab-bar.js):
       * the contextmenu event alone is not fired by every
       * touch browser. The mouse keeps right-click, so it gets
       * no timer. A press that opens the menu must not also
       * open the bookmark on release, and a contextmenu
       * arriving after the timer must not open the menu twice;
       * a contextmenu arriving first cancels the timer and
       * arms the same release suppression, the press still
       * standing behind it. */
      var pressTimer = null;
      var pressId = null;
      var pressX = 0;
      var pressY = 0;
      /* The pointer whose long press stands, or null: only
       * its own release (through suppressClear) or its own
       * click clears the suppression, as the toolbar's
       * suppressId names its pointer (ui/toolbar.js). Another
       * pointer's click while it stands is swallowed without
       * clearing it, so the owner's release click is still
       * the one suppressed. */
      var longPressedId = null;
      function cancelPress() {
        if (pressTimer !== null) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
        pressId = null;
      }
      /* Arm the release suppression for the pressing pointer,
       * whichever of the timer and a contextmenu opened the
       * menu. */
      function armSuppression(ownerId) {
        longPressedId = ownerId;
        suppressClear[ownerId] = function () {
          if (longPressedId === ownerId) longPressedId = null;
        };
      }
      btn.addEventListener('pointerdown', function (ev) {
        /* A suppression left standing by a release that ended
         * in another document is discarded at the next press,
         * a mouse press included, as on a tab (ui/tab-bar.js):
         * while the long-pressing pointer may still be held
         * another pointer's press discards nothing, and a
         * press reusing its id proves the old press ended. */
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
        /* One press at a time: a second pointer neither
         * restarts the timer at its own point nor, on release,
         * cancels the first pointer's press. */
        if (pressId !== null) return;
        pressId = ev.pointerId;
        pressX = ev.clientX;
        pressY = ev.clientY;
        pressTimer = setTimeout(function () {
          pressTimer = null;
          var ownerId = pressId;
          /* The list was rebuilt under the press (the bookmark
           * changed or went): this button stands nowhere, and
           * its menu would return focus to it. The rebuilt
           * button takes a press of its own. */
          if (!btn.isConnected) {
            pressId = null;
            return;
          }
          armSuppression(ownerId);
          openMenuFor(item, pressX, pressY, btn);
        }, 500);
      });
      btn.addEventListener('pointermove', function (ev) {
        /* Moving off the press point is a scroll of the bar,
         * not a long press. */
        if (pressTimer !== null && ev.pointerId === pressId &&
            (Math.abs(ev.clientX - pressX) > 10 ||
             Math.abs(ev.clientY - pressY) > 10)) {
          cancelPress();
        }
      });
      /* A pen that leaves the item while pressed is no longer
       * pressing it (a touch pointer is captured, so its leave
       * comes with its release). */
      btn.addEventListener('pointerleave', function (ev) {
        if (ev.pointerId === pressId) cancelPress();
      });
      ['pointerup', 'pointercancel'].forEach(function (type) {
        btn.addEventListener(type, function (ev) {
          if (ev.pointerId === pressId) cancelPress();
        });
      });
      btn.addEventListener('click', function (ev) {
        if (longPressedId !== null) {
          if (ev.pointerId === longPressedId) longPressedId = null;
          return;
        }
        /* Ctrl/Cmd-click and Shift-click open a new tab, as a
         * link in a browser does. */
        opts.send(ev.ctrlKey || ev.metaKey || ev.shiftKey
          ? 'openNew' : 'open', item);
      });
      btn.addEventListener('auxclick', function (ev) {
        if (ev.button === 1) {
          ev.preventDefault();
          opts.send('openNew', item);
        }
      });
      /* Middle-click must not start autoscroll over the bar. */
      btn.addEventListener('mousedown', function (ev) {
        if (ev.button === 1) ev.preventDefault();
      });
      btn.addEventListener('contextmenu', function (ev) {
        ev.preventDefault();
        /* The long-press timer already opened this menu. */
        if (longPressedId !== null) return;
        /* A touch or pen press standing behind this event
         * releases onto the item, as the timer's does; a
         * mouse right-click has no press standing and its
         * release produces no click to suppress. */
        if (pressId !== null) armSuppression(pressId);
        cancelPress();
        openMenuFor(item, ev.clientX, ev.clientY, btn);
      });
      btn.addEventListener('keydown', function (ev) {
        /* As a tab's menu key (ui/tab-bar.js): Shift+F10 with
         * Shift alone, and the Menu key with no modifier. */
        if ((ev.shiftKey && !ev.altKey && !ev.ctrlKey && !ev.metaKey &&
              ev.key === 'F10') ||
            (!ev.shiftKey && !ev.altKey && !ev.ctrlKey && !ev.metaKey &&
              ev.key === 'ContextMenu')) {
          ev.preventDefault();
          var r = btn.getBoundingClientRect();
          openMenuFor(item, r.left, r.bottom + 4, btn);
          return;
        }
        if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) {
          return;
        }
        var visible = visibleButtons();
        var at = visible.indexOf(btn);
        var target;
        if (ev.key === 'ArrowRight') {
          target = visible[at + 1] ||
            (overflowBtn.hidden ? null : overflowBtn);
        } else if (ev.key === 'ArrowLeft') {
          target = visible[at - 1] || null;
        } else if (ev.key === 'Home') {
          target = visible[0] || null;
        } else if (ev.key === 'End') {
          target = overflowBtn.hidden
            ? visible[visible.length - 1] || null : overflowBtn;
        } else {
          return;
        }
        ev.preventDefault();
        if (target) target.focus();
      });
      return btn;
    }

    function visibleButtons() {
      var out = [];
      for (var i = 0; i < itemsEl.children.length; i++) {
        if (!itemsEl.children[i].hidden) {
          out.push(itemsEl.children[i]);
        }
      }
      return out;
    }

    /* The Tab stop stands on the item last focused while it
     * fits, and on the first item that fits otherwise. */
    function syncRoving() {
      var visible = visibleButtons();
      var target = null;
      visible.forEach(function (btn) {
        if (btn.__bookmarkUrl === rovingUrl) target = btn;
      });
      if (!target) target = visible[0] || null;
      rovingUrl = target ? target.__bookmarkUrl : null;
      for (var i = 0; i < itemsEl.children.length; i++) {
        itemsEl.children[i].tabIndex =
          itemsEl.children[i] === target ? 0 : -1;
      }
      /* The >> button stands in the roving order, reached by
       * Right and End; it is no Tab stop of its own. */
      overflowBtn.tabIndex = -1;
    }
    itemsEl.addEventListener('focusin', function (ev) {
      if (ev.target.__bookmarkUrl) {
        rovingUrl = ev.target.__bookmarkUrl;
        syncRoving();
      }
    });

    /* Where focus stands in the bar, named so a rebuild or a
     * resize can put it back: an item by address and place,
     * the >> button, or nowhere in the bar. Focus inside a
     * bar menu names the item the menu was opened for. */
    function captureFocus(fromMenu) {
      var active = document.activeElement;
      if (active === overflowBtn) return { overflow: true };
      if (active && active.__bookmarkUrl) {
        return {
          url: active.__bookmarkUrl,
          index: items.findIndex(function (item) {
            return item.url === active.__bookmarkUrl;
          })
        };
      }
      var menuEl = document.getElementById('ctxmenu');
      if (fromMenu && menuFor && menuEl &&
          menuEl.contains(active)) {
        if (menuFor.overflow && !menuFor.url) {
          return { overflow: true };
        }
        return {
          url: menuFor.url,
          index: items.findIndex(function (item) {
            return item.url === menuFor.url;
          })
        };
      }
      return null;
    }

    function restoreFocus(captured) {
      if (!captured) return;
      var visible = visibleButtons();
      if (captured.overflow) {
        if (!overflowBtn.hidden) overflowBtn.focus();
        else if (visible.length) {
          visible[visible.length - 1].focus();
        } else {
          document.getElementById('address').focus();
        }
        return;
      }
      var btn = null;
      for (var i = 0; i < itemsEl.children.length; i++) {
        if (itemsEl.children[i].__bookmarkUrl === captured.url) {
          btn = itemsEl.children[i];
        }
      }
      if (btn && !btn.hidden) {
        btn.focus();
      } else if (btn && !overflowBtn.hidden) {
        /* The item stands behind >> now. */
        overflowBtn.focus();
      } else if (visible.length) {
        /* The item is gone: its neighbour takes the focus. */
        var at = Math.min(Math.max(captured.index, 0),
          itemsEl.children.length - 1);
        var neighbour = itemsEl.children[at];
        if (neighbour && !neighbour.hidden) neighbour.focus();
        else overflowBtn.focus();
      } else {
        document.getElementById('address').focus();
      }
    }

    /* Which items fit: every item is laid out, and the first
     * one past the items box's right edge - with room kept for
     * the >> button - and all after it move behind that
     * button. Rects, not offsets: the bar's place in the
     * window (beside the vertical tab strip, say) is not the
     * items' room. The first item always stands, narrowed to
     * the box with its label cut, rather than the bar showing
     * nothing but >>. */
    function layout(captured) {
      if (captured === undefined) captured = captureFocus();
      var wasOverflowFrom = overflowFrom;
      var buttons = itemsEl.children;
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
          /* Overflow: the >> button takes its place at the
           * right edge, so the items get what is left beside
           * it. */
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
            /* Everything fits beside the button after all
             * (the button itself was the only thing past the
             * edge, or the first item alone fills the box). */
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
      /* A menu standing over the bar names a button this
       * layout may have hidden: the item behind >> now, the
       * >> button gone with everything fitting, or an
       * overflow list the resize has redrawn. Escape or
       * Delete from it would return focus to a hidden button
       * and drop it on the body, so the menu closes here and
       * focus lands by the same rule (restoreFocus). A menu
       * whose target still stands follows its anchor. */
      var key = menuFor ? Y.ui.contextMenuKey() : null;
      if (key === 'bookmark-item' || key === 'bookmark-overflow') {
        var targetGone;
        if (menuFor.overflow && !menuFor.url) {
          targetGone = overflowBtn.hidden ||
            overflowFrom !== wasOverflowFrom;
        } else if (menuFor.overflow) {
          /* An item menu anchored to >> stands while >>
           * stands and its item is still saved; the item
           * button hidden behind >> is not its anchor. */
          targetGone = overflowBtn.hidden ||
            !items.some(function (item) {
              return item.url === menuFor.url;
            });
        } else {
          targetGone = true;
          for (var m = 0; m < buttons.length; m++) {
            if (buttons[m].__bookmarkUrl === menuFor.url &&
                !buttons[m].hidden) {
              targetGone = false;
            }
          }
        }
        if (targetGone) {
          var menuCaptured = captureFocus(true);
          if (!menuCaptured) {
            menuCaptured = menuFor.overflow && !menuFor.url
              ? { overflow: true } : {
              url: menuFor.url,
              index: items.findIndex(function (item) {
                return item.url === menuFor.url;
              })
            };
          }
          var menuEl = document.getElementById('ctxmenu');
          var focusInMenu = menuEl &&
            menuEl.contains(document.activeElement);
          Y.ui.hideContextMenu(false);
          if (focusInMenu ||
              document.activeElement === document.body) {
            restoreFocus(menuCaptured);
          }
          return;
        }
        Y.ui.placeContextMenu();
      }
      restoreFocus(captured);
    }

    function setBookmarks(next) {
      next = next || [];
      var changed = next.length !== items.length ||
        next.some(function (item, i) {
          return item.url !== items[i].url ||
            (item.title || '') !== (items[i].title || '');
        });
      /* An unchanged list is not rebuilt: the buttons stand
       * as they are, so a menu over one keeps the button its
       * Escape returns focus to, and focus itself is nowhere
       * disturbed. */
      if (!changed) return;
      var captured = captureFocus(true);
      /* A menu naming bookmarks from the old list does not
       * stand over a changed one; focus is put back by the
       * layout below, by address and place, not by the
       * button the rebuild is about to remove. */
      var key = Y.ui.contextMenuKey();
      if (key === 'bookmark-overflow' || key === 'bookmark-item') {
        Y.ui.hideContextMenu(false);
      }
      if (editing) {
        var at = next.findIndex(function (item) {
          return item.url === editing.url;
        });
        if (at !== -1) {
          editing.index = at;
        } else if (!editing.pending) {
          /* The bookmark being edited is gone (deleted in
           * another window, say): the form and its draft
           * stand, named as such, for the user to copy or
           * cancel - not closed in silence over the draft.
           * While a save is pending the container's answer
           * names it instead (editResult), the list change
           * being that save's own landing as often as not. */
          showEditError('That bookmark is no longer saved, ' +
            'so nothing was changed.', false);
        }
      }
      items = next;
      itemsEl.textContent = '';
      items.forEach(function (item) {
        itemsEl.appendChild(buildItem(item));
      });
      emptyEl.hidden = items.length > 0;
      layout(captured);
    }

    /* The >> button in the roving order: Left returns to the
     * last item that fits, Home to the first, End and Right
     * stay at the end it is. */
    overflowBtn.addEventListener('keydown', function (ev) {
      if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) {
        return;
      }
      var visible = visibleButtons();
      var target;
      if (ev.key === 'ArrowLeft') {
        target = visible[visible.length - 1] || null;
      } else if (ev.key === 'Home') {
        target = visible[0] || null;
      } else if (ev.key === 'End' || ev.key === 'ArrowRight') {
        target = overflowBtn;
      } else {
        return;
      }
      ev.preventDefault();
      if (target) target.focus();
    });

    overflowBtn.addEventListener('click', function () {
      if (Y.ui.contextMenuKey() === 'bookmark-overflow') {
        Y.ui.hideContextMenu();
        return;
      }
      /* No menu under a permission prompt, as openMenuFor. */
      if (Y.ui.permissionPromptOpen()) return;
      var r = overflowBtn.getBoundingClientRect();
      var rest = overflowFrom === -1 ? [] : items.slice(overflowFrom);
      menuFor = { overflow: true };
      Y.ui.showContextMenu(r.right, r.bottom + 4, rest.map(
        function (item) {
          return {
            label: labelOf(item),
            detail: item.url,
            icon: 'globe',
            /* Ctrl/Cmd/Shift-click opens a new tab, as on the
             * bar button itself. */
            action: function (ev) {
              opts.send(ev && (ev.ctrlKey || ev.metaKey ||
                ev.shiftKey) ? 'openNew' : 'open', item);
            },
            /* Right-click and middle-click on the menu row do
             * what they do on the bar button itself
             * (ui/context-menu.js). */
            contextAction: function (x, y) {
              openMenuFor(item, x, y, overflowBtn);
            },
            middleAction: function () {
              opts.send('openNew', item);
            }
          };
        }), {
          key: 'bookmark-overflow',
          anchorEl: overflowBtn,
          align: 'right',
          returnFocus: overflowBtn,
          onClose: function () {
            if (menuFor && menuFor.overflow && !menuFor.url) {
              menuFor = null;
            }
            overflowBtn.setAttribute('aria-expanded', 'false');
          }
        });
      overflowBtn.setAttribute('aria-expanded', 'true');
    });

    if (global.ResizeObserver) {
      new global.ResizeObserver(function () { layout(); })
        .observe(bar);
    } else {
      global.addEventListener('resize', function () { layout(); });
    }
    layout(null);

    return {
      setBookmarks: setBookmarks, editResult: editResult,
      closeEdit: closeEdit
    };
  }

  Y.ui.createBookmarkBar = createBookmarkBar;
})(window);
