/*
 * The shell's context menu (#ctxmenu): a list of buttons positioned at the
 * pointer, closed by Escape, an outside click or window blur. While it is
 * open it owns the keyboard: focus stays inside it (Tab and Shift+Tab
 * cycle through the items, rather than closing the menu and moving on
 * as the ARIA menu pattern has it - the menu stands over the page
 * slot, so Tab leaving it would land in the page or the toolbar
 * behind a menu that is still open; Escape is the keyboard way out,
 * and it returns focus to the control that opened the menu) and
 * shell shortcuts do not run, the zoom chords excepted
 * (the find chords are claimed by the shortcut handler and do
 * not run either, so the browser's own find stays out).
 *
 *   Y.ui.showContextMenu(x, y, items, opts?)
 *   items: [{ label, action, disabled?, hint?, checked?, radio?,
 *             detail?, icon?, ariaLabel?, contextAction?,
 *             middleAction?, submenu?, danger? } |
 *           { separator: true } |
 *          action(ev) runs on the row's click, with the click
 *          event, so a row can tell a modifier click from a
 *          plain one; contextAction(x, y) replaces the menu
 *          with another at that point on a right-click or a
 *          touch or pen long press of the row (the release
 *          runs neither the row nor a row of the menu that
 *          replaced it), and middleAction()
 *          runs on a middle-click of it, each as the control
 *          behind the row would.
 *           { zoom: { percent, canOut, canIn, onStep(direction) } }]
 *          a zoom item is the Zoom row: the label, the current
 *          percent, and minus / plus buttons that step the level
 *          without closing the menu; each button is a menu item
 *          of its own for the keyboard cycle.
 *          hint is the shortcut shown at the item's right edge,
 *          also carried as the item's aria-keyshortcuts so it is
 *          not visual-only;
 *          checked marks the current choice (menuitemradio when
 *          radio is set, as for a list with one current entry,
 *          menuitemcheckbox otherwise); submenu marks an item
 *          whose action replaces this menu with another (it
 *          carries aria-haspopup and a chevron, and ArrowRight
 *          opens it as Enter does); detail is a second line
 *          under the label (a host, an address); icon names an
 *          icon from common/icons.js, or is a data: image URL;
 *          danger marks an item that deletes stored data or a
 *          saved entry, in the danger colour a deleting button
 *          carries on the internal pages.
 *   opts: { onClose(), returnFocus, key, anchorEl, align,
 *           focusChecked, focusLabel, onBack() }
 *          key names the menu for Y.ui.contextMenuKey(), so the
 *          control that opened it can close it on a second press;
 *          anchorEl is that control (a press on it does not count
 *          as an outside press); align is 'left' or 'right' for a
 *          menu anchored to a control's edge; focusChecked starts
 *          focus on the checked item instead of the first, and
 *          focusLabel on the item with that label; onBack marks
 *          this menu a submenu: ArrowLeft and Escape close it
 *          back to its parent menu through onBack (which shows
 *          that menu again) instead of closing the whole menu.
 *   Y.ui.hideContextMenu(restoreFocus?)
 *                            close it if it is open, restoring
 *                            focus unless restoreFocus is false -
 *                            the caller then puts focus where it
 *                            belongs itself (a rebuild that
 *                            removes the return button, say)
 *   Y.ui.contextMenuKey()    the open menu's key, or null
 *   Y.ui.updateContextZoom(percent, canOut, canIn)
 *                            the open menu's zoom row follows a level
 *                            changed elsewhere (a zoom chord, or the
 *                            row's own buttons once the container
 *                            answers); no menu or no row, no-op
 *
 * Typing the start of an item's label moves to it, as in a native
 * menu; the typed prefix is forgotten after a short pause.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  Y.ui = Y.ui || {};

  var menuEl = null;
  var menuCleanup = null;
  var menuOnClose = null;
  var menuReturnFocus = null;
  var menuAnchor = null;
  var menuKey = null;
  var menuAnchorEl = null;
  var menuAlign = null;
  var menuOnBack = null;
  /* The open menu's zoom row, for updateContextZoom. */
  var menuZoom = null;

  /* Pointers whose long press replaced the menu, keyed by
   * pointerId: the release click that follows must run
   * nothing. The row pressed is removed when the menu is
   * replaced, so its implicit pointer capture goes with it
   * and the release is hit-tested afresh - onto a row of
   * the new menu standing under the finger, whose own
   * click handler knows nothing of the press. The
   * suppression therefore stands at document level, past
   * the menu that was replaced and the one that replaced
   * it, and the new menu's rows answer it too. The whole
   * release sequence is swallowed, not the click alone:
   * the compatibility mousedown before it, landing just
   * past the new menu's edge, would otherwise take focus
   * out of the menu and close it on focusout. Those
   * compatibility events carry no pointerId of their own
   * (the click does), and the pointerup itself may never
   * reach the document - its capture element was the row
   * removed - so they are judged by a suppression
   * standing at all, unless a mouse or pen press stands
   * behind them: that press's own pointerdown precedes
   * its mousedown, as no compatibility mousedown's does,
   * so a genuine mouse or pen press while the finger is
   * still held is not swallowed. It is spent by that one
   * release click, wherever it lands, and cleared after
   * the pointer's release, on a later press reusing the
   * pointer's id, or on blur either way, so that press
   * is not swallowed and a release that produced no
   * click does not leave it standing over it. A press
   * with another id clears nothing: the long-pressing
   * pointer may still be held beside it, its release
   * still to swallow, whether or not a menu stands. */
  var releaseClickSuppress = Object.create(null);
  function suppressReleaseClick(pointerId) {
    if (pointerId === null || pointerId === undefined) return;
    releaseClickSuppress[pointerId] = true;
  }
  function takeReleaseClickSuppress(pointerId) {
    if (!releaseClickSuppress[pointerId]) return false;
    delete releaseClickSuppress[pointerId];
    return true;
  }
  /* A mouse or pen pointerdown awaiting its mousedown, and
   * that press standing until its mouseup: the genuine
   * press the compatibility suppression above must not
   * swallow. A touch pointerdown arms neither - its
   * compatibility mousedown comes after its release, not
   * after its press. */
  var mouseDownPending = false;
  var mousePressStanding = false;
  document.addEventListener('mousedown', function (ev) {
    if (mouseDownPending) {
      mouseDownPending = false;
      mousePressStanding = true;
      return;
    }
    /* Only while a menu stands: that is the focus the
     * compatibility mousedown would take, and a
     * suppression left standing by a release that
     * produced no click must not swallow mouse presses
     * for the rest of the session. */
    if (!menuEl || menuEl.hidden ||
        !Object.keys(releaseClickSuppress).length) return;
    ev.preventDefault();
    ev.stopPropagation();
  }, true);
  document.addEventListener('mouseup', function (ev) {
    if (mousePressStanding) {
      mousePressStanding = false;
      return;
    }
    if (!menuEl || menuEl.hidden ||
        !Object.keys(releaseClickSuppress).length) return;
    /* preventDefault alone: the compatibility mouseup
     * must not run the press it lands on, but the
     * document-level cleanup other handlers hang on
     * mouseup (the address bar's, ui/toolbar.js) is not
     * this suppression's to stop. */
    ev.preventDefault();
  }, true);
  document.addEventListener('click', function (ev) {
    if (!takeReleaseClickSuppress(ev.pointerId)) return;
    ev.preventDefault();
    ev.stopPropagation();
  }, true);
  document.addEventListener('pointerdown', function (ev) {
    /* Only the suppression naming this press's id: reusing
     * the id proves that pointer's release already ended,
     * wherever it ended, while another pointer's
     * suppression may still name a finger held beside
     * this press. */
    delete releaseClickSuppress[ev.pointerId];
    if (ev.pointerType === 'mouse' || ev.pointerType === 'pen') {
      mouseDownPending = true;
    }
  }, true);
  global.addEventListener('blur', function () {
    releaseClickSuppress = Object.create(null);
    mouseDownPending = false;
    mousePressStanding = false;
  });
  ['pointerup', 'pointercancel'].forEach(function (type) {
    document.addEventListener(type, function (ev) {
      /* A mouse or pen press whose mousedown never came (its
       * pointerdown was prevented) leaves no pending press
       * for a later compatibility mousedown to be mistaken
       * for. */
      if (ev.pointerType === 'mouse' || ev.pointerType === 'pen') {
        mouseDownPending = false;
      }
      if (!releaseClickSuppress[ev.pointerId]) return;
      var ownerId = ev.pointerId;
      /* After the click this release produces: the
       * compatibility mouse sequence is dispatched in a
       * later task than this pointerup (measured ~2ms
       * after it), so a zero timeout clears the suppression
       * before the mousedown it exists to swallow. A
       * genuine mouse or pen press in the window is judged
       * by its own pointerdown above, not swallowed. */
      setTimeout(function () {
        delete releaseClickSuppress[ownerId];
      }, 100);
    });
  });

  /* A hint names the shortcut as the menu prints it ('Ctrl+P',
   * 'Alt+Left'); aria-keyshortcuts names the same chord by key
   * value ('Control+P', 'Alt+ArrowLeft'). Only the tokens the
   * shell's hints actually use are translated. */
  var KEYSHORTCUT_TOKENS = {
    Ctrl: 'Control', Up: 'ArrowUp', Down: 'ArrowDown',
    Left: 'ArrowLeft', Right: 'ArrowRight'
  };
  function keyshortcutsOf(hint) {
    return hint.split('+').map(function (token) {
      return KEYSHORTCUT_TOKENS[token] || token;
    }).join('+');
  }

  function hideContextMenu(restoreFocus) {
    if (!menuCleanup && (!menuEl || menuEl.hidden)) return;
    if (menuCleanup) menuCleanup();
    menuCleanup = null;
    var onClose = menuOnClose;
    var returnFocus = menuReturnFocus;
    menuOnClose = null;
    menuReturnFocus = null;
    menuAnchor = null;
    menuKey = null;
    menuAnchorEl = null;
    menuAlign = null;
    menuOnBack = null;
    menuZoom = null;
    if (menuEl) {
      menuEl.hidden = true;
      menuEl.textContent = '';
    }
    /* A return target since disabled, or hidden by a [hidden] on
     * itself or an ancestor, cannot take focus back: naming it
     * would drop focus to the body all the same, so it counts as
     * gone, as a disconnected one does. (Hiding by CSS alone,
     * with no [hidden], is not seen here.) */
    if (restoreFocus && returnFocus && returnFocus.isConnected &&
        !returnFocus.disabled &&
        !(returnFocus.closest && returnFocus.closest('[hidden]'))) {
      try { returnFocus.focus(); } catch (err) { /* ignore */ }
    }
    if (onClose) onClose();
  }

  /* Keep the whole menu inside the viewport, opening up / to the left of
   * the anchor when there is no room below / to the right of it. The menu
   * itself is capped to the viewport size in CSS, so this also holds on
   * screens narrower than the menu's usual width. A menu anchored to a
   * control (align set) opens below it instead of flipping over it, and
   * scrolls inside the room below, so the control stays reachable for
   * the press that closes the menu however long the menu is. */
  function place() {
    if (!menuEl || !menuAnchor) return;
    /* An anchored menu follows its control: the anchor point is
     * read again, so a window resize or an interface zoom step
     * (ui/shell-ui.js) does not leave the menu where the control
     * stood when it opened, overflowing the edge it grew past. */
    if (menuAlign && menuAnchorEl) {
      var r = menuAnchorEl.getBoundingClientRect();
      menuAnchor = {
        x: menuAlign === 'right' ? r.right : r.left,
        y: r.bottom + 4
      };
    }
    var w = menuEl.offsetWidth;
    var h = menuEl.offsetHeight;
    var x = menuAnchor.x;
    var y = menuAnchor.y;
    if (menuAlign === 'right') x -= w;
    else if (menuAlign !== 'left' && x + w > global.innerWidth - 4) x -= w;
    if (menuAlign) {
      menuEl.style.maxHeight =
        Math.max(0, global.innerHeight - y - 4) + 'px';
      menuEl.style.left =
        Math.max(4, Math.min(x, global.innerWidth - w - 4)) + 'px';
      menuEl.style.top = y + 'px';
      return;
    }
    menuEl.style.maxHeight = '';
    if (y + h > global.innerHeight - 4) y -= h;
    menuEl.style.left = Math.max(4, Math.min(x, global.innerWidth - w - 4)) + 'px';
    menuEl.style.top = Math.max(4, Math.min(y, global.innerHeight - h - 4)) + 'px';
  }

  /* items: [{ label, action, disabled }] */
  function showContextMenu(x, y, items, opts) {
    menuEl = menuEl || document.getElementById('ctxmenu');
    if (!menuEl) return;
    /* Closing the previous menu runs its onClose, which may open a
     * menu of its own; that menu is the previous generation too,
     * and this show replaces it rather than appending to it and
     * orphaning its listeners and onClose. */
    while (menuCleanup || (menuEl && !menuEl.hidden)) {
      hideContextMenu(false);
    }
    menuOnClose = opts && opts.onClose ? opts.onClose : null;
    menuReturnFocus = (opts && opts.returnFocus) || document.activeElement;
    menuAnchor = { x: x, y: y };
    menuKey = (opts && opts.key) || null;
    menuAnchorEl = (opts && opts.anchorEl) || null;
    menuAlign = (opts && opts.align) || null;
    menuOnBack = (opts && opts.onBack) || null;
    /* The rows' long-press timers, cancelled when this menu
     * closes: a press still standing when the menu goes - by
     * Escape, an outside press, a permission prompt, or the
     * next menu replacing this one - must not fire afterwards
     * and revive a menu (closing the one that replaced it). */
    var pressCancels = [];
    var buttons = [];
    var itemCount = items.reduce(function (count, item) {
      return count + (item.separator ? 0 : item.zoom ? 2 : 1);
    }, 0);
    var itemIndex = 0;
    items.forEach(function (item) {
      if (item.separator) {
        var sep = document.createElement('div');
        sep.className = 'ctx-separator';
        sep.setAttribute('role', 'separator');
        menuEl.appendChild(sep);
        return;
      }
      if (item.zoom) {
        var row = document.createElement('div');
        row.className = 'ctx-zoom';
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', 'Zoom, ' + item.zoom.percent + '%');
        var zoomMark = document.createElement('span');
        zoomMark.className = 'ctx-check';
        zoomMark.setAttribute('aria-hidden', 'true');
        row.appendChild(zoomMark);
        if (Y.icons) {
          var zoomIcon = document.createElement('span');
          zoomIcon.className = 'ctx-icon';
          zoomIcon.setAttribute('aria-hidden', 'true');
          zoomIcon.innerHTML = Y.icons.svg('zoom-in');
          row.appendChild(zoomIcon);
        }
        var zoomLabel = document.createElement('span');
        zoomLabel.className = 'ctx-label';
        zoomLabel.textContent = 'Zoom';
        row.appendChild(zoomLabel);
        var zoomPercent = document.createElement('span');
        zoomPercent.className = 'ctx-zoom-percent';
        /* The percent is visual here: the group label names it,
         * and stepping zoom (which keeps the menu open) announces
         * the new level through the status region outside the
         * menu (#zoom-status) - a live region inside role=menu
         * is not a menu-owned child. */
        zoomPercent.setAttribute('aria-hidden', 'true');
        zoomPercent.textContent = item.zoom.percent + '%';
        row.appendChild(zoomPercent);
        var zoomButtons = {};
        /* The accessible name starts with the visible symbol, so
         * the name contains the label a voice-control user sees. */
        [['out', -1, '\u2212', '\u2212 Zoom out', 'Zoom out (Ctrl+Minus)',
          'Control+-'],
         ['in', 1, '+', '+ Zoom in', 'Zoom in (Ctrl+Plus)',
          'Control++']
        ].forEach(function (spec) {
          var zb = document.createElement('button');
          zb.type = 'button';
          zb.className = 'ctx-zoom-btn';
          zb.setAttribute('role', 'menuitem');
          itemIndex++;
          zb.setAttribute('aria-posinset', String(itemIndex));
          zb.setAttribute('aria-setsize', String(itemCount));
          zb.setAttribute('aria-label', spec[3]);
          zb.setAttribute('aria-keyshortcuts', spec[5]);
          zb.title = spec[4];
          zb.textContent = spec[2];
          zb.disabled = spec[0] === 'out'
            ? !item.zoom.canOut : !item.zoom.canIn;
          zb.addEventListener('click', function () {
            /* The release of the long press that replaced
             * the menu runs nothing here either: the
             * document-level suppression above stops that
             * click in its capture phase, before any row. */
            /* Stepping zoom does not close the menu. */
            item.zoom.onStep(spec[1]);
          });
          row.appendChild(zb);
          buttons.push(zb);
          zoomButtons[spec[0]] = zb;
        });
        menuZoom = {
          row: row,
          percent: zoomPercent,
          out: zoomButtons.out,
          into: zoomButtons['in']
        };
        menuEl.appendChild(row);
        return;
      }
      var b = document.createElement('button');
      b.type = 'button';
      if (item.danger) b.className = 'ctx-danger';
      b.setAttribute('role', item.checked === undefined
        ? 'menuitem' : (item.radio ? 'menuitemradio' : 'menuitemcheckbox'));
      if (item.checked !== undefined) {
        b.setAttribute('aria-checked', item.checked ? 'true' : 'false');
      }
      if (item.submenu) {
        b.setAttribute('aria-haspopup', 'menu');
        b.setAttribute('aria-expanded', 'false');
      }
      b.__item = item;
      itemIndex++;
      b.setAttribute('aria-posinset', String(itemIndex));
      b.setAttribute('aria-setsize', String(itemCount));
      if (item.ariaLabel) b.setAttribute('aria-label', item.ariaLabel);
      b.disabled = !!item.disabled;
      /* The label is untrusted text (a tab title, an address): it is
       * only ever written with textContent. */
      var mark = document.createElement('span');
      mark.className = 'ctx-check';
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = item.checked ? '\u2713' : '';
      b.appendChild(mark);
      if (item.icon) {
        var icon = document.createElement('span');
        icon.className = 'ctx-icon';
        icon.setAttribute('aria-hidden', 'true');
        if (/^data:image\//i.test(item.icon)) {
          var img = document.createElement('img');
          img.alt = '';
          img.src = item.icon;
          icon.appendChild(img);
        } else if (Y.icons) {
          icon.innerHTML = Y.icons.svg(item.icon);
        }
        b.appendChild(icon);
      }
      var text = document.createElement('span');
      text.className = 'ctx-text';
      var label = document.createElement('span');
      label.className = 'ctx-label';
      label.textContent = item.label;
      text.appendChild(label);
      if (item.detail) {
        var detail = document.createElement('span');
        detail.className = 'ctx-detail';
        detail.textContent = item.detail;
        text.appendChild(detail);
      }
      b.appendChild(text);
      if (item.hint) {
        /* The printed hint is visual-only; the same chord rides
         * on the item as aria-keyshortcuts. */
        b.setAttribute('aria-keyshortcuts', keyshortcutsOf(item.hint));
        var hint = document.createElement('span');
        hint.className = 'ctx-hint';
        hint.setAttribute('aria-hidden', 'true');
        hint.textContent = item.hint;
        b.appendChild(hint);
      }
      if (item.submenu) {
        var chevron = document.createElement('span');
        chevron.className = 'ctx-submenu';
        chevron.setAttribute('aria-hidden', 'true');
        chevron.textContent = '\u203a';
        b.appendChild(chevron);
      }
      b.title = item.detail ? item.label + '\n' + item.detail : item.label;
      /* A touch or pen long press on a row with a
       * contextAction replaces the menu as a right-click
       * does, as a long press on the control behind the row
       * opens its menu (ui/bookmark-bar.js): the contextmenu
       * event alone is not fired by every touch browser.
       * The release must not also run the row: replacing
       * the menu removes this row, so the suppression
       * stands at document level alone (above), where the
       * release click is stopped in its capture phase
       * before any row of either menu. A contextmenu
       * arriving first cancels the timer and arms that
       * same suppression. */
      var pressTimer = null;
      var pressId = null;
      var pressX = 0;
      var pressY = 0;
      function cancelPress() {
        if (pressTimer !== null) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
        pressId = null;
      }
      b.addEventListener('click', function (ev) {
        hideContextMenu(true);
        item.action(ev);
      });
      if (item.contextAction) {
        pressCancels.push(cancelPress);
        b.addEventListener('pointerdown', function (ev) {
          if (ev.pointerType === 'mouse' || ev.button !== 0) return;
          if (pressId !== null) return;
          pressId = ev.pointerId;
          pressX = ev.clientX;
          pressY = ev.clientY;
          pressTimer = setTimeout(function () {
            pressTimer = null;
            suppressReleaseClick(pressId);
            var action = item.contextAction;
            hideContextMenu(false);
            action(pressX, pressY);
          }, 500);
        });
        b.addEventListener('pointermove', function (ev) {
          if (pressTimer !== null && ev.pointerId === pressId &&
              (Math.abs(ev.clientX - pressX) > 10 ||
               Math.abs(ev.clientY - pressY) > 10)) {
            cancelPress();
          }
        });
        b.addEventListener('pointerleave', function (ev) {
          if (ev.pointerId === pressId) cancelPress();
        });
        ['pointerup', 'pointercancel'].forEach(function (type) {
          b.addEventListener(type, function (ev) {
            if (ev.pointerId === pressId) cancelPress();
          });
        });
        b.addEventListener('contextmenu', function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          /* A touch or pen press standing behind this event
           * releases onto the new menu, as the timer's
           * does; a mouse right-click has no press standing
           * and its release produces no click to suppress. */
          suppressReleaseClick(pressId);
          cancelPress();
          var action = item.contextAction;
          hideContextMenu(false);
          action(ev.clientX, ev.clientY);
        });
      }
      if (item.middleAction) {
        b.addEventListener('mousedown', function (ev) {
          if (ev.button === 1) ev.preventDefault();
        });
        b.addEventListener('auxclick', function (ev) {
          if (ev.button !== 1) return;
          ev.preventDefault();
          hideContextMenu(true);
          item.middleAction();
        });
      }
      menuEl.appendChild(b);
      buttons.push(b);
    });
    menuEl.hidden = false;
    place();

    /* Read fresh wherever the cycle runs: the zoom row's buttons
     * disable and enable as the level reaches an end. */
    function enabledButtons() {
      return buttons.filter(function (b) { return !b.disabled; });
    }
    var enabled = enabledButtons();
    var initial = enabled[0];
    if (opts && opts.focusChecked) {
      var checkedAt = items.findIndex(function (item) {
        return item.checked && !item.disabled;
      });
      /* buttons holds one entry per menu item, in order (a zoom
       * row contributes its two buttons) */
      var buttonIndex = -1;
      var seen = -1;
      items.forEach(function (item, i) {
        if (item.separator) return;
        seen++;
        if (i === checkedAt) buttonIndex = seen;
        if (item.zoom) seen++;
      });
      if (buttonIndex !== -1 && buttons[buttonIndex]) {
        initial = buttons[buttonIndex];
      }
    }
    if (opts && opts.focusLabel) {
      var labelled = buttons.find(function (b) {
        return b.__item && b.__item.label === opts.focusLabel &&
          !b.disabled;
      });
      if (labelled) initial = labelled;
    }
    var typeBuffer = '';
    var typeAt = 0;
    /* With no enabled item the menu itself takes focus, so Escape still
     * closes it and focus is not left on the page behind it. */
    (initial || menuEl).focus();

    function onKey(ev) {
      if (ev.isComposing || ev.keyCode === 229) return;
      enabled = enabledButtons();
      /* Plain Escape only, as everywhere in the shell. */
      if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey && !ev.shiftKey) {
        ev.preventDefault();
        ev.stopPropagation();
        if (menuOnBack) {
          var back = menuOnBack;
          hideContextMenu(false);
          back();
        } else hideContextMenu(true);
        return;
      }
      /* A zoom chord runs while the menu is open (the menu's zoom
       * row follows it, and interface zoom enlarges the menu
       * itself) and a find chord is claimed without
       * running; the shortcut handler does both. F3 carries no
       * modifier, so it is named here too. */
      if (Y.zoomShortcutAction(ev)) return;
      if (Y.interfaceZoomShortcutAction(ev)) return;
      if (Y.findShortcutAction(ev)) return;
      /* Modified keys are shell shortcuts; none of them run while the
       * menu is open. */
      if (ev.altKey || ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      if (ev.key === 'Tab') {
        ev.preventDefault();
        ev.stopPropagation();
        if (!enabled.length) return;
        var at = enabled.indexOf(document.activeElement);
        var step = ev.shiftKey ? -1 : 1;
        /* Focus outside the cycle enters at the end the direction
         * implies: Shift+Tab lands on the last item. */
        var next = at === -1
          ? (ev.shiftKey ? enabled.length - 1 : 0)
          : (at + step + enabled.length) % enabled.length;
        enabled[next].focus();
        return;
      }
      /* A submenu opens to the right and closes back to the
       * left, as in a native menu: ArrowRight on its item
       * runs it (the action replaces this menu), and
       * ArrowLeft in the submenu returns to the parent. */
      if (ev.key === 'ArrowLeft' && !ev.shiftKey && menuOnBack) {
        ev.preventDefault();
        ev.stopPropagation();
        var goBack = menuOnBack;
        hideContextMenu(false);
        goBack();
        return;
      }
      if (ev.key === 'ArrowRight' && !ev.shiftKey) {
        var focused = document.activeElement;
        if (focused && focused.__item && focused.__item.submenu &&
            !focused.disabled) {
          ev.preventDefault();
          ev.stopPropagation();
          hideContextMenu(true);
          focused.__item.action(ev);
        }
        return;
      }
      if (!enabled.length) return;
      /* Type-ahead: printable keys build a prefix and move to the
       * next item whose label starts with it (wrapping), so a long
       * list - every open tab, say - is reachable by name. A pause
       * starts a new prefix; repeating one letter cycles through
       * the items starting with it. Space joins a prefix already
       * started, so a label with a space in it ("Page 2") is
       * reachable whole; with no prefix standing it keeps its
       * menu meaning and activates the focused item. */
      if (ev.key.length === 1 &&
          (ev.key !== ' ' ||
           (typeBuffer && performance.now() - typeAt <= 800))) {
        ev.preventDefault();
        var now = performance.now();
        if (now - typeAt > 800) typeBuffer = '';
        typeAt = now;
        var repeated = typeBuffer.length > 0 &&
          typeBuffer.split('').every(function (c) { return c === ev.key.toLowerCase(); });
        typeBuffer = repeated ? ev.key.toLowerCase()
          : typeBuffer + ev.key.toLowerCase();
        var from = enabled.indexOf(document.activeElement);
        for (var offset = 1; offset <= enabled.length; offset++) {
          var candidate = enabled[(from + offset + enabled.length) % enabled.length];
          var text = candidate.querySelector('.ctx-label');
          /* The zoom buttons carry their name in aria-label, not
           * a label span, and it starts with the visible symbol:
           * past that symbol, "z" reaches Zoom out, then Zoom in. */
          /* A nested folder's label stands indented (the
           * bookmarks bar's Move to folder list): the
           * indent is not part of the name typed for. */
          var name = text ? text.textContent.replace(/^\s+/, '')
            : (candidate.getAttribute('aria-label') || '')
              .replace(/^[^\p{L}\p{N}]+/u, '');
          if (name.toLowerCase().indexOf(typeBuffer) === 0) {
            candidate.focus();
            break;
          }
        }
        return;
      }
      /* Shift beside a navigation key is another chord, not
       * menu movement, as in a bookmark folder panel; it
       * stands for the type-ahead above (capital letters)
       * and Shift+Tab, which already ran. */
      if (ev.shiftKey) return;
      var i = enabled.indexOf(document.activeElement);
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        i = i === -1
          ? (ev.key === 'ArrowDown' ? 0 : enabled.length - 1)
          : (ev.key === 'ArrowDown' ? (i + 1) % enabled.length
            : (i - 1 + enabled.length) % enabled.length);
        enabled[i].focus();
      } else if (ev.key === 'Home') {
        ev.preventDefault();
        enabled[0].focus();
      } else if (ev.key === 'End') {
        ev.preventDefault();
        enabled[enabled.length - 1].focus();
      } else if (ev.key === 'PageDown' || ev.key === 'PageUp') {
        ev.preventDefault();
        /* Focus outside the cycle enters at the end the direction
         * implies, as the arrows do: PageUp to the last item,
         * PageDown to the first. Inside, a page step clamps. */
        var to = i === -1
          ? (ev.key === 'PageDown' ? 0 : enabled.length - 1)
          : Math.max(0, Math.min(enabled.length - 1,
              i + (ev.key === 'PageDown' ? 10 : -10)));
        enabled[to].focus();
      }
    }
    function onOutside(ev) {
      if (menuEl.contains(ev.target)) return;
      /* A press on the control that opened the menu is that
       * control's to answer (it closes the menu); counting it as
       * an outside press here would close and reopen it. */
      if (menuAnchorEl && menuAnchorEl.contains(ev.target)) return;
      hideContextMenu(false);
    }
    function onFocusOut(ev) {
      if (!ev.relatedTarget || menuEl.contains(ev.relatedTarget)) return;
      /* Focus moving to the anchor control is a press on it, which
       * the control answers by closing the menu. */
      if (menuAnchorEl && menuAnchorEl.contains(ev.relatedTarget)) return;
      hideContextMenu(false);
    }
    function onBlur() { hideContextMenu(false); }
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onOutside, true);
    menuEl.addEventListener('focusout', onFocusOut);
    global.addEventListener('blur', onBlur);
    global.addEventListener('resize', place);
    /* The visual viewport moves under an on-screen keyboard or a
     * pinch zoom without a window resize; the menu follows it. */
    var vv = global.visualViewport;
    if (vv && vv.addEventListener) {
      vv.addEventListener('resize', place);
      vv.addEventListener('scroll', place);
    }
    menuCleanup = function () {
      pressCancels.forEach(function (cancel) { cancel(); });
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onOutside, true);
      menuEl.removeEventListener('focusout', onFocusOut);
      global.removeEventListener('blur', onBlur);
      global.removeEventListener('resize', place);
      if (vv && vv.removeEventListener) {
        vv.removeEventListener('resize', place);
        vv.removeEventListener('scroll', place);
      }
    };
  }

  Y.ui.showContextMenu = showContextMenu;
  Y.ui.suppressReleaseClick = suppressReleaseClick;
  /* Re-place the open menu (interface zoom changed its size). */
  Y.ui.placeContextMenu = place;
  Y.ui.hideContextMenu = function (restoreFocus) {
    hideContextMenu(restoreFocus !== false);
  };
  Y.ui.contextMenuKey = function () {
    return Y.ui.contextMenuOpen() ? menuKey : null;
  };
  Y.ui.updateContextZoom = function (percent, canOut, canIn) {
    if (!menuZoom || !menuEl || menuEl.hidden) return;
    menuZoom.percent.textContent = percent + '%';
    menuZoom.row.setAttribute('aria-label', 'Zoom, ' + percent + '%');
    /* Not announced here: the shell speaks the level a zoom
     * the user asked for landed on (ui/shell-ui.js), and this
     * row following it must not speak it a second time, nor
     * repeat it on every state sync while the menu stands. */
    menuZoom.out.disabled = !canOut;
    menuZoom.into.disabled = !canIn;
    /* A button that disables under the focus hands it to the
     * other one, so the keyboard stays in the menu. */
    if (document.activeElement === menuZoom.out && menuZoom.out.disabled &&
        !menuZoom.into.disabled) menuZoom.into.focus();
    else if (document.activeElement === menuZoom.into &&
        menuZoom.into.disabled && !menuZoom.out.disabled) {
      menuZoom.out.focus();
    }
    place();
  };
})(window);
