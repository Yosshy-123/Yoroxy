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
 *   Ctrl+Plus / Ctrl+Minus / Ctrl+0  zoom in / out / reset
 *                                    (Ctrl+= is Plus; a held key repeats)
 *   Ctrl+F        find in page       Ctrl+G / Ctrl+Shift+G
 *                                    next / previous match
 *   F3 / Shift+F3 next / previous match (a held key repeats,
 *                                    as Ctrl+G does)
 *   Escape        close the tab drawer, else the find bar,
 *                 else stop loading
 *   mouse back / forward buttons     history back / forward
 *
 *   Y.installShortcuts({ newTab(), closeActive(), focusAddress(),
 *                        closeDrawer() -> boolean, stopLoading(),
 *                        activateAt(n), back(), forward(), reload(),
 *                        home(), bookmarkPage(), openHistory(),
 *                        openBookmarks(), openDownloads(), reopenClosed(), nextTab(),
 *                        prevTab(), zoomIn(), zoomOut(), zoomReset(),
 *                        find(), findNext(), findPrev(),
 *                        closeFind() -> boolean })
 *
 * activateAt(n): n is 1..8 for that position, 9 for the last tab. The
 * same actions arrive from the container as 'ui:shortcut' messages when
 * the shortcut is pressed with focus inside a tab's page
 * (protocol/ui-messages.js); both paths run the same handlers.
 * Held keys do not repeat a shortcut (zoom and find-next /
 * find-previous excepted: holding Ctrl+Plus steps through the
 * levels and holding Ctrl+G steps through the matches, as in a
 * browser), keys belonging to an IME composition are left to the
 * composition, and no shortcut runs while the context menu or a
 * permission prompt is open (they own the keyboard then) - zoom
 * excepted again: it answers no prompt and chooses no menu item,
 * and the menu's zoom row follows it. The zoom and find chords
 * are always claimed, so the browser's own zoom and find never
 * take the whole shell with it; Alt or Meta beside Ctrl is
 * neither a zoom nor a find chord, and Ctrl+Shift+F is not one
 * either.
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

  /* The zoom chord an event is, or null: Ctrl with Plus (or =),
   * Minus, or 0, on the main keys or the numeric pad. The key
   * itself is read, not its position, so the chord is the one the
   * key cap names on any layout. */
  function zoomAction(ev) {
    if (!ev.ctrlKey || ev.altKey || ev.metaKey) return null;
    if (ev.key === '+' || ev.key === '=' || ev.code === 'NumpadAdd') {
      return 'zoomIn';
    }
    if (ev.key === '-' || ev.key === '_' || ev.code === 'NumpadSubtract') {
      return 'zoomOut';
    }
    if (ev.key === '0' || ev.code === 'Numpad0') return 'zoomReset';
    return null;
  }

  /* The find action an event is, or null: Ctrl+F opens the bar,
   * Ctrl+G / Ctrl+Shift+G and F3 / Shift+F3 step through the
   * matches. The key itself is read for the Ctrl chords, not its
   * position, as with zoom. */
  function findAction(ev) {
    if (ev.code === 'F3' && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
      return ev.shiftKey ? 'findPrev' : 'findNext';
    }
    if (!ev.ctrlKey || ev.altKey || ev.metaKey) return null;
    var key = typeof ev.key === 'string' ? ev.key.toLowerCase() : '';
    if (key === 'f' && !ev.shiftKey) return 'find';
    if (key === 'g') return ev.shiftKey ? 'findPrev' : 'findNext';
    return null;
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
      if (ev.isComposing || ev.keyCode === 229) return;
      var zoom = zoomAction(ev);
      if (zoom) {
        ev.preventDefault();
        if (deps[zoom]) deps[zoom]();
        return;
      }
      var find = findAction(ev);
      if (find) {
        /* Always claimed, even while a menu or a prompt owns the
         * keyboard and the action itself does not run: the
         * browser's own find must not take the shell. Opening
         * does not repeat; stepping does. */
        ev.preventDefault();
        if (overlayOpen() || promptOpen()) return;
        if (find === 'find' && ev.repeat) return;
        if (deps[find]) deps[find]();
        return;
      }
      if (ev.repeat) return;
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
        if (!editing && !otherField && !deps.closeDrawer() &&
            !(deps.closeFind && deps.closeFind())) deps.stopLoading();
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
  /* The menu and the permission prompt let a zoom or find chord
   * through to the handler above instead of claiming it as a
   * modified key of their own (ui/context-menu.js,
   * ui/permission-dialog.js): zoom runs, find is claimed and
   * does not run while they own the keyboard. */
  Y.zoomShortcutAction = zoomAction;
  Y.findShortcutAction = findAction;
})(window);
