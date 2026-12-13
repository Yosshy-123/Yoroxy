/*
 * The shell's keyboard shortcuts. They work while focus is in the browser
 * interface (not inside a tab's page). Ctrl+T/W/N are reserved by browsers, so
 * Alt-based keys are used:
 *
 *   Alt+T         new tab            Alt+W   close the active tab
 *   Alt+L         focus the address bar
 *   Alt+1..8      tab by position    Alt+9   the last tab
 *   Escape        close the tab drawer
 *   mouse back / forward buttons     history back / forward
 *
 *   Y.installShortcuts({ newTab(), closeActive(), focusAddress(),
 *                        closeDrawer(), activateAt(n), back(), forward() })
 *
 * activateAt(n): n is 1..8 for that position, 9 for the last tab. The
 * same actions arrive from the container as 'ui:shortcut' messages when
 * the shortcut is pressed with focus inside a tab's page
 * (protocol/ui-messages.js); both paths run the same handlers.
 * Held keys do not repeat a shortcut, keys belonging to an IME composition
 * are left to the composition, and no shortcut runs while the context menu
 * or a permission prompt is open (they own the keyboard then).
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  function overlayOpen() {
    var menu = document.getElementById('ctxmenu');
    return !!(menu && !menu.hidden);
  }

  /* A permission prompt does not lock the tab bar: tab switching
   * shortcuts run while it is shown, the rest do not. */
  function promptOpen() {
    var prompt = document.getElementById('permission-backdrop');
    return !!(prompt && !prompt.hidden);
  }

  function installShortcuts(deps) {
    /* The mouse back / forward buttons navigate the active tab, never
     * this document: their default action would move the interface
     * frame itself through its own history. */
    document.addEventListener('mousedown', function (ev) {
      if (ev.button === 3 || ev.button === 4) ev.preventDefault();
    });
    document.addEventListener('auxclick', function (ev) {
      if (ev.button !== 3 && ev.button !== 4) return;
      ev.preventDefault();
      if (overlayOpen() || promptOpen()) return;
      if (ev.button === 3) deps.back();
      else deps.forward();
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.repeat || ev.isComposing || ev.keyCode === 229) return;
      if (overlayOpen()) return;
      if (ev.key === 'Escape') {
        /* While the address bar is being edited, Escape belongs to it
         * (revert); it must not also close the drawer. */
        var target = ev.target;
        var editing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' ||
          target.isContentEditable);
        if (!editing) deps.closeDrawer();
        return;
      }
      if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
      if (promptOpen() && ev.code !== 'KeyT' && ev.code !== 'KeyW' &&
          !/^Digit[1-9]$/.test(ev.code)) return;
      if (ev.code === 'KeyT') {
        ev.preventDefault();
        deps.newTab();
      } else if (ev.code === 'KeyW') {
        ev.preventDefault();
        deps.closeActive();
      } else if (ev.code === 'KeyL') {
        ev.preventDefault();
        deps.focusAddress();
      } else if (/^Digit[1-9]$/.test(ev.code)) {
        ev.preventDefault();
        deps.activateAt(Number(ev.code.slice(5)));
      }
    });
  }

  Y.installShortcuts = installShortcuts;
})(window);
