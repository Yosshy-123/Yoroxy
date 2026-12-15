/*
 * The shell's keyboard shortcuts. They work while focus is in the browser
 * interface (not inside a tab's page). Ctrl+T/W/N are reserved by browsers, so
 * Alt-based keys are used, mirroring the browser chords they stand in for:
 *
 *   Alt+T         new tab            Alt+W   close the active tab
 *   Alt+Shift+T   reopen the last closed tab
 *   Alt+L / Alt+D focus the address bar
 *   Alt+1..8      tab by position    Alt+9   the last tab
 *   Alt+PageDown / Alt+PageUp        next / previous tab
 *   Alt+Left / Alt+Right             history back / forward
 *   Alt+R or F5   reload             Alt+Home  home page
 *   Alt+B         bookmarks          Alt+Shift+B  bookmark this page
 *   Alt+H         history            Alt+J   downloads
 *   Escape        close the tab drawer, else stop loading
 *   mouse back / forward buttons     history back / forward
 *
 *   Y.installShortcuts({ newTab(), closeActive(), focusAddress(),
 *                        closeDrawer() -> boolean, stopLoading(),
 *                        activateAt(n), back(), forward(), reload(),
 *                        home(), bookmarkPage(), openHistory(),
 *                        openBookmarks(), openDownloads(), reopenClosed(), nextTab(),
 *                        prevTab() })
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
         * (revert); it must not also close the drawer or stop the
         * page. Otherwise the drawer closes first, and only with no
         * drawer open does Escape stop the loading page, as in a
         * browser. */
        var target = ev.target;
        /* Only an address draft (or its suggestion list) owns
         * Escape in the address bar; with nothing typed, Escape
         * falls through to the drawer / panel / stop layers. */
        var editing = target && target.id === 'address' &&
          (target.getAttribute('data-draft') === 'true' ||
           target.getAttribute('aria-expanded') === 'true');
        var otherField = target && target.id !== 'address' &&
          (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' ||
           target.isContentEditable);
        if (!editing && !otherField && !deps.closeDrawer()) deps.stopLoading();
        return;
      }
      /* F5 reloads the tab, not this interface document. */
      if (ev.code === 'F5' && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
        if (promptOpen()) return;
        ev.preventDefault();
        deps.reload();
        return;
      }
      if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
      /* Shift belongs to exactly two chords (Alt+Shift+T and
       * Alt+Shift+B); every other shifted Alt chord is left to the
       * browser / operating system. */
      if (ev.shiftKey && ev.code !== 'KeyT' && ev.code !== 'KeyB') return;
      /* A permission prompt does not lock the tab bar: opening,
       * closing and switching tabs run while it is shown. */
      if (promptOpen() && !(ev.code === 'KeyT' && !ev.shiftKey) &&
          ev.code !== 'KeyW' && ev.code !== 'PageDown' &&
          ev.code !== 'PageUp' && !/^Digit[1-9]$/.test(ev.code)) return;
      var action = null;
      if (ev.code === 'KeyT') action = ev.shiftKey ? 'reopenClosed' : 'newTab';
      else if (ev.code === 'KeyW') action = 'closeActive';
      else if (ev.code === 'KeyL' || ev.code === 'KeyD') action = 'focusAddress';
      else if (ev.code === 'KeyR') action = 'reload';
      else if (ev.code === 'KeyB') action = ev.shiftKey ? 'bookmarkPage' : 'openBookmarks';
      else if (ev.code === 'KeyH') action = 'openHistory';
      else if (ev.code === 'KeyJ') action = 'openDownloads';
      else if (ev.code === 'ArrowLeft') action = 'back';
      else if (ev.code === 'ArrowRight') action = 'forward';
      else if (ev.code === 'Home') action = 'home';
      else if (ev.code === 'PageDown') action = 'nextTab';
      else if (ev.code === 'PageUp') action = 'prevTab';
      if (action) {
        ev.preventDefault();
        deps[action]();
      } else if (/^Digit[1-9]$/.test(ev.code)) {
        ev.preventDefault();
        deps.activateAt(Number(ev.code.slice(5)));
      }
    });
  }

  Y.installShortcuts = installShortcuts;
})(window);
