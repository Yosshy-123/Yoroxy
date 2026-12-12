/*
 * The shell's context menu (#ctxmenu): a list of buttons positioned at the
 * pointer, closed by Escape, an outside click or window blur. While it is
 * open it owns the keyboard: focus stays inside it (Tab cycles through the
 * items) and shell shortcuts do not run.
 *
 *   Y.ui.showContextMenu(x, y, [{ label, action, disabled? }], opts?)
 *   opts: { onClose(), returnFocus: element to refocus when the menu closes
 *           without the pointer choosing a new focus target }
 *   Y.ui.hideContextMenu()   close it if it is open, restoring focus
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

  function hideContextMenu(restoreFocus) {
    if (!menuCleanup && (!menuEl || menuEl.hidden)) return;
    if (menuCleanup) menuCleanup();
    menuCleanup = null;
    var onClose = menuOnClose;
    var returnFocus = menuReturnFocus;
    menuOnClose = null;
    menuReturnFocus = null;
    menuAnchor = null;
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
    if (x + w > global.innerWidth - 4) x -= w;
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
    var buttons = [];
    items.forEach(function (item) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.textContent = item.label;
      b.disabled = !!item.disabled;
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
    /* With no enabled item the menu itself takes focus, so Escape still
     * closes it and focus is not left on the page behind it. */
    (enabled[0] || menuEl).focus();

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
      }
    }
    function onOutside(ev) {
      if (!menuEl.contains(ev.target)) hideContextMenu(false);
    }
    function onFocusOut(ev) {
      if (ev.relatedTarget && !menuEl.contains(ev.relatedTarget)) hideContextMenu(false);
    }
    function onBlur() { hideContextMenu(false); }
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onOutside, true);
    menuEl.addEventListener('focusout', onFocusOut);
    global.addEventListener('blur', onBlur);
    global.addEventListener('resize', place);
    menuCleanup = function () {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onOutside, true);
      menuEl.removeEventListener('focusout', onFocusOut);
      global.removeEventListener('blur', onBlur);
      global.removeEventListener('resize', place);
    };
  }

  Y.ui.showContextMenu = showContextMenu;
  Y.ui.hideContextMenu = function () { hideContextMenu(true); };
})(window);
