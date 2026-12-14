/*
 * The shell's context menu (#ctxmenu): a list of buttons positioned at the
 * pointer, closed by Escape, an outside click or window blur. While it is
 * open it owns the keyboard: focus stays inside it (Tab cycles through the
 * items) and shell shortcuts do not run.
 *
 *   Y.ui.showContextMenu(x, y, items, opts?)
 *   items: [{ label, action, disabled?, hint?, checked?, radio?,
 *             detail?, icon?, ariaLabel? } | { separator: true }]
 *          hint is the shortcut shown at the item's right edge;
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
    if (menuEl) {
      menuEl.hidden = true;
      menuEl.textContent = '';
    }
    if (restoreFocus && returnFocus && returnFocus.isConnected) {
      try { returnFocus.focus(); } catch (err) { /* ignore */ }
    }
    if (onClose) onClose();
  }

  /* Keep the whole menu inside the viewport, opening up / to the left of
   * the anchor when there is no room below / to the right of it. The menu
   * itself is capped to the viewport size in CSS, so this also holds on
   * screens narrower than the menu's usual width. */
  function place() {
    if (!menuEl || !menuAnchor) return;
    var w = menuEl.offsetWidth;
    var h = menuEl.offsetHeight;
    var x = menuAnchor.x;
    var y = menuAnchor.y;
    if (menuAlign === 'right') x -= w;
    else if (menuAlign !== 'left' && x + w > global.innerWidth - 4) x -= w;
    if (y + h > global.innerHeight - 4) y -= h;
    menuEl.style.left = Math.max(4, Math.min(x, global.innerWidth - w - 4)) + 'px';
    menuEl.style.top = Math.max(4, Math.min(y, global.innerHeight - h - 4)) + 'px';
  }

  /* items: [{ label, action, disabled }] */
  function showContextMenu(x, y, items, opts) {
    menuEl = menuEl || document.getElementById('ctxmenu');
    if (!menuEl) return;
    hideContextMenu(false);
    menuOnClose = opts && opts.onClose ? opts.onClose : null;
    menuReturnFocus = (opts && opts.returnFocus) || document.activeElement;
    menuAnchor = { x: x, y: y };
    menuKey = (opts && opts.key) || null;
    menuAnchorEl = (opts && opts.anchorEl) || null;
    menuAlign = (opts && opts.align) || null;
    var buttons = [];
    var itemCount = items.filter(function (item) {
      return !item.separator;
    }).length;
    var itemIndex = 0;
    items.forEach(function (item) {
      if (item.separator) {
        var sep = document.createElement('div');
        sep.className = 'ctx-separator';
        sep.setAttribute('role', 'separator');
        menuEl.appendChild(sep);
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

    var enabled = buttons.filter(function (b) { return !b.disabled; });
    var initial = enabled[0];
    if (opts && opts.focusChecked) {
      var checkedAt = items.findIndex(function (item) {
        return item.checked && !item.disabled;
      });
      /* buttons holds one entry per non-separator item, in order */
      var buttonIndex = -1;
      var seen = -1;
      items.forEach(function (item, i) {
        if (item.separator) return;
        seen++;
        if (i === checkedAt) buttonIndex = seen;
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
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        hideContextMenu(true);
        return;
      }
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
       * the items starting with it. */
      if (ev.key.length === 1 && ev.key !== ' ') {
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
          if (text && text.textContent.toLowerCase().indexOf(typeBuffer) === 0) {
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
        var page = ev.key === 'PageDown' ? 10 : -10;
        var pageFrom = i === -1 ? 0 : i;
        var to = Math.max(0, Math.min(enabled.length - 1, pageFrom + page));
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
  Y.ui.hideContextMenu = function () { hideContextMenu(true); };
  Y.ui.contextMenuKey = function () {
    return menuEl && !menuEl.hidden ? menuKey : null;
  };
})(window);
