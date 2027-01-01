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
 *   Alt+Z         the newest toast's action (ui/toast.js owns the
 *                 chord in the interface; forwarded from a tab's
 *                 page it arrives as the toastAction handler)
 *   Ctrl+Plus / Ctrl+Minus / Ctrl+0  zoom the page in / out / reset
 *                                    (Ctrl+= is Plus; a held key repeats)
 *   Alt+Plus / Alt+Minus / Alt+0     zoom this interface in / out /
 *                                    reset, for this window only (the
 *                                    Ctrl chords zoom the page, never
 *                                    the tab bar, menus or prompts;
 *                                    a held key repeats)
 *   Ctrl+F        find in page       Ctrl+G / Ctrl+Shift+G
 *                                    next / previous match
 *   Ctrl+P        print the active tab's page
 *   F3 / Shift+F3 next / previous match (a held key repeats,
 *                                    as Ctrl+G does)
 *   Escape        close the frontmost layer: the tab drawer,
 *                 else the site panel while it holds the
 *                 focus, else the find bar, else the
 *                 bookmarks bar's popup, folder panel or
 *                 edit form, else the site
 *                 panel, else stop loading
 *   mouse back / forward buttons     history back / forward
 *
 *   Y.installShortcuts({ newTab(), closeActive(), focusAddress(),
 *                        escape(),
 *                        activateAt(n), back(), forward(), reload(),
 *                        home(), bookmarkPage(), openHistory(),
 *                        openBookmarks(), openDownloads(), reopenClosed(),
 *                        nextTab(), prevTab(), zoomIn(), zoomOut(),
 *                        zoomReset(), interfaceZoomIn(),
 *                        interfaceZoomOut(), interfaceZoomReset(),
 *                        find(), findNext(), findPrev(), print() })
 *
 * Every handler is required: the one caller (ui/shell-ui.js)
 * supplies them all, so none is guarded here.
 *
 * activateAt(n): n is 1..8 for that position, 9 for the last tab. The
 * same actions arrive from the container as 'ui:shortcut' messages when
 * the shortcut is pressed with focus inside a tab's page
 * (protocol/ui-messages.js); both paths run the same handlers.
 * Interface zoom is forwarded from an internal page, from
 * the container document (ui/container-keys.js) and from a
 * proxied page (the page patch's shortcut forwarding) alike.
 * Held keys do not repeat a shortcut (zoom and find-next /
 * find-previous excepted: holding Ctrl+Plus steps through the
 * levels and holding Ctrl+G steps through the matches, as in a
 * browser), keys belonging to an IME composition are left to the
 * composition, and no shortcut runs while the context menu or a
 * permission prompt is open (they own the keyboard then) - zoom
 * excepted again: it answers no prompt and chooses no menu item,
 * and the menu's zoom row follows it. Interface zoom is excepted
 * the same way, so a menu or a prompt can itself be enlarged
 * while it is open. While the tab drawer is
 * open the find chords are claimed but do not run (the find bar
 * is inert then); the other shortcuts keep their own rules. The
 * zoom and find chords
 * are always claimed, so the browser's own zoom and find never
 * take the whole shell with it; Alt or Meta beside Ctrl is
 * neither a zoom nor a find chord, and Ctrl+Shift+F is not one
 * either.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  /* The chord readers live in common/shortcut-keys.js, shared
   * with the documents that forward these chords here. */
  var zoomAction = Y.shortcutKeys.zoomAction;
  var interfaceZoomAction = Y.shortcutKeys.interfaceZoomAction;
  var findAction = Y.shortcutKeys.findAction;

  function installShortcuts(deps) {
    /* Whether a menu, a permission prompt or the tab drawer is
     * open is read from ui/overlay-state.js, the one reading of
     * the DOM state each owner writes: a menu or prompt owns the
     * keyboard, a prompt does not lock the tab bar (tab switching
     * shortcuts run while it is shown, the rest do not), and the
     * drawer is modal while open (the find bar in it is inert, so
     * the find chords are claimed but do not run then; other
     * shortcuts keep their own rules, and several close the
     * drawer as they run). */
    /* The mouse back / forward buttons navigate the active tab, never
     * this document: their default action would move the interface
     * frame itself through its own history. */
    document.addEventListener('mousedown', function (ev) {
      if (ev.button === 3 || ev.button === 4) ev.preventDefault();
    });
    document.addEventListener('auxclick', function (ev) {
      if (ev.button !== 3 && ev.button !== 4) return;
      ev.preventDefault();
      if (Y.ui.contextMenuOpen() || Y.ui.permissionPromptOpen()) return;
      if (ev.button === 3) deps.back();
      else deps.forward();
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.isComposing || ev.keyCode === 229) return;
      var zoom = zoomAction(ev);
      if (zoom) {
        ev.preventDefault();
        deps[zoom]();
        return;
      }
      var interfaceZoom = interfaceZoomAction(ev);
      if (interfaceZoom) {
        ev.preventDefault();
        deps[interfaceZoom]();
        return;
      }
      if (ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey &&
          ev.code === 'KeyP') {
        /* Ctrl+P prints the active tab's page, not this interface
         * document. Claimed as find is; a held key does not repeat. */
        ev.preventDefault();
        if (Y.ui.contextMenuOpen() || Y.ui.permissionPromptOpen() ||
            Y.ui.drawerOpen()) return;
        if (ev.repeat) return;
        deps.print();
        return;
      }
      var find = findAction(ev);
      if (find) {
        /* Always claimed, even while a menu, a prompt or the
         * drawer owns the keyboard and the action itself does
         * not run: the browser's own find must not take the
         * shell. Opening does not repeat; stepping does. */
        ev.preventDefault();
        if (Y.ui.contextMenuOpen() || Y.ui.permissionPromptOpen() ||
            Y.ui.drawerOpen()) return;
        if (find === 'find' && ev.repeat) return;
        deps[find]();
        return;
      }
      /* F5 reloads the tab, not this interface document. Always
       * claimed, as find is: a repeat, or a menu or prompt owning
       * the keyboard, does not run the reload, and the host
       * browser's own reload must not take the shell instead. */
      if (ev.code === 'F5' && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
        ev.preventDefault();
        if (ev.repeat || Y.ui.contextMenuOpen() ||
            Y.ui.permissionPromptOpen()) return;
        deps.reload();
        return;
      }
      if (ev.repeat) {
        /* A held Alt chord does not repeat its action, and its
         * repeat is claimed the same way: Alt+Left standing
         * unclaimed on a repeat would traverse the host
         * browser's history behind the shell's back. */
        if (Y.shortcutKeys.altAction(ev)) ev.preventDefault();
        return;
      }
      if (Y.ui.contextMenuOpen()) return;
      /* Plain Escape only: a modified Escape is another chord. */
      if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey && !ev.shiftKey) {
        /* While the address bar is being edited, Escape belongs to it
         * (revert); it must not also close a layer or stop the
         * page. Otherwise Escape closes the frontmost layer
         * (the shell's escape handler), as in a browser. */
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
        if (!editing && !otherField) deps.escape();
        return;
      }
      var alt = Y.shortcutKeys.altAction(ev);
      /* Alt+Z is the toast's chord in the interface (ui/toast.js),
       * not a handler here. */
      if (!alt || alt.action === 'toastAction') return;
      /* A permission prompt does not lock the tab bar: opening,
       * closing and switching tabs run while it is shown. */
      if (Y.ui.permissionPromptOpen() &&
          ['newTab', 'closeActive', 'nextTab', 'prevTab', 'activateAt']
            .indexOf(alt.action) === -1) return;
      ev.preventDefault();
      if (alt.action === 'activateAt') deps.activateAt(alt.index);
      else deps[alt.action]();
    });
  }

  Y.installShortcuts = installShortcuts;
  /* The menu and the permission prompt let a zoom, interface
   * zoom or find chord through to the handler above instead of
   * claiming it as a modified key of their own
   * (ui/context-menu.js, ui/permission-dialog.js): both zooms
   * run, find is claimed and
   * does not run while they own the keyboard. Those files load
   * before this one in the shell-ui bundle, but their handlers
   * run only once the whole bundle has loaded, so they read
   * these directly, unguarded. */
  Y.zoomShortcutAction = zoomAction;
  Y.interfaceZoomShortcutAction = interfaceZoomAction;
  Y.findShortcutAction = findAction;
})(window);
