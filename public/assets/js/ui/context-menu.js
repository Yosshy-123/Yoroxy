/*
 * The shell's context menu (#ctxmenu): a list of buttons positioned at the
 * pointer, closed by Escape, an outside click or window blur.
 *
 *   Y.ui.showContextMenu(x, y, [{ label, action, disabled? }], opts?)
 *   opts: { onClose(), returnFocus: element to refocus when the menu closes
 *           without the pointer choosing a new focus target }
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  Y.ui = Y.ui || {};

  var menuEl = null;
  var menuCleanup = null;
  var menuOnClose = null;
  var menuReturnFocus = null;

  function hideContextMenu(restoreFocus) {
    if (menuCleanup) menuCleanup();
    menuCleanup = null;
    var onClose = menuOnClose;
    var returnFocus = menuReturnFocus;
    menuOnClose = null;
    menuReturnFocus = null;
    if (menuEl) {
      menuEl.hidden = true;
      menuEl.textContent = '';
    }
    if (restoreFocus && returnFocus && returnFocus.isConnected) {
      try { returnFocus.focus(); } catch (err) { /* ignore */ }
    }
    if (onClose) onClose();
  }

  /* items: [{ label, action, disabled }] */
  function showContextMenu(x, y, items, opts) {
    menuEl = menuEl || document.getElementById('ctxmenu');
    if (!menuEl) return;
    hideContextMenu(false);
    menuOnClose = opts && opts.onClose ? opts.onClose : null;
    menuReturnFocus = (opts && opts.returnFocus) || document.activeElement;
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

    var w = menuEl.offsetWidth;
    var h = menuEl.offsetHeight;
    menuEl.style.left = Math.max(4, Math.min(x, global.innerWidth - w - 4)) + 'px';
    menuEl.style.top = Math.max(4, Math.min(y, global.innerHeight - h - 4)) + 'px';

    var enabled = buttons.filter(function (b) { return !b.disabled; });
    if (enabled[0]) enabled[0].focus();

    function onKey(ev) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        hideContextMenu(true);
        return;
      }
      if (ev.key === 'Tab') {
        hideContextMenu(false); // focus moves on by itself
        return;
      }
      if (!enabled.length) return;
      var i = enabled.indexOf(document.activeElement);
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        i = ev.key === 'ArrowDown' ? (i + 1) % enabled.length : (i - 1 + enabled.length) % enabled.length;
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
    menuCleanup = function () {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onOutside, true);
      menuEl.removeEventListener('focusout', onFocusOut);
      global.removeEventListener('blur', onBlur);
    };
  }

  Y.ui.showContextMenu = showContextMenu;
})(window);
