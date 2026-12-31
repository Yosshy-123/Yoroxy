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
 *             detail?, icon?, ariaLabel? } | { separator: true } |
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
 *          menuitemcheckbox otherwise); detail is a second line
 *          under the label (a host, an address); icon names an
 *          icon from common/icons.js, or is a data: image URL.
 *   opts: { onClose(), returnFocus, key, anchorEl, align,
 *           focusChecked }
 *          key names the menu for Y.ui.contextMenuKey(), so the
 *          control that opened it can close it on a second press;
 *          anchorEl is that control (a press on it does not count
 *          as an outside press); align is 'left' or 'right' for a
 *          menu anchored to a control's edge; focusChecked starts
 *          focus on the checked item instead of the first.
 *   Y.ui.hideContextMenu()   close it if it is open, restoring focus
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
  /* The open menu's zoom row, for updateContextZoom. */
  var menuZoom = null;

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
      b.setAttribute('role', item.checked === undefined
        ? 'menuitem' : (item.radio ? 'menuitemradio' : 'menuitemcheckbox'));
      if (item.checked !== undefined) {
        b.setAttribute('aria-checked', item.checked ? 'true' : 'false');
      }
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
      b.title = item.detail ? item.label + '\n' + item.detail : item.label;
      b.addEventListener('click', function () {
        hideContextMenu(true);
        item.action();
      });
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
        hideContextMenu(true);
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
          var name = text ? text.textContent
            : (candidate.getAttribute('aria-label') || '')
              .replace(/^[^\p{L}\p{N}]+/u, '');
          if (name.toLowerCase().indexOf(typeBuffer) === 0) {
            candidate.focus();
            break;
          }
        }
        return;
      }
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
  /* Re-place the open menu (interface zoom changed its size). */
  Y.ui.placeContextMenu = place;
  Y.ui.hideContextMenu = function () { hideContextMenu(true); };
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
