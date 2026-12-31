/*
 * Shell shortcuts while focus is in the container document itself
 * (container.html): on its body, or on a frame element - the
 * places focus lands when it is dropped from the interface or a
 * page, or tabbed out of either. Keys pressed there reach
 * neither the interface document (ui/shortcuts.js) nor a tab's
 * page (which forwards its own), so without this they would do
 * nothing until Tab re-entered a frame. The chord is read the
 * same way the interface reads it (common/shortcut-keys.js)
 * and sent to the interface as the same 'ui:shortcut'
 * message a tab's page forwards; the interface applies the same
 * menu / prompt / drawer rules to it (ui/shell-ui.js
 * runShortcut). Only fixed action names derived from a key event
 * in this document are sent; nothing a page does reaches here.
 *
 * This document has no editable fields, so a key reaching it is
 * a shell chord or nothing. The mouse back / forward buttons
 * are forwarded the same way: their default action would move
 * this document through its own history.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  /* Captured while loading: boot-seal.js deletes the namespace
   * once the page has started. */
  var altAction = Y.shortcutKeys.altAction;
  var zoomAction = Y.shortcutKeys.zoomAction;
  var interfaceZoomAction = Y.shortcutKeys.interfaceZoomAction;
  var findAction = Y.shortcutKeys.findAction;

  function forward(action, index) {
    var frame = document.getElementById('ui');
    if (!frame || !frame.contentWindow) return;
    frame.contentWindow.postMessage(
      { type: 'ui:shortcut', action: action, index: index || null }, '*');
  }

  document.addEventListener('mousedown', function (ev) {
    if (ev.button === 3 || ev.button === 4) ev.preventDefault();
  });
  document.addEventListener('auxclick', function (ev) {
    if (ev.button !== 3 && ev.button !== 4) return;
    ev.preventDefault();
    forward(ev.button === 3 ? 'back' : 'forward');
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.isComposing || ev.keyCode === 229) return;
    /* Zoom, interface zoom and find-stepping repeat on a held
     * key, as in the interface; the rest do not. The zoom and
     * find chords are claimed even where the interface will not
     * run them (a menu or prompt open), so the host browser's
     * own zoom and find never take the shell. */
    var zoom = zoomAction(ev) || interfaceZoomAction(ev);
    if (zoom) {
      ev.preventDefault();
      forward(zoom);
      return;
    }
    if (ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey &&
        ev.code === 'KeyP') {
      ev.preventDefault();
      if (!ev.repeat) forward('print');
      return;
    }
    var find = findAction(ev);
    if (find) {
      ev.preventDefault();
      if (find !== 'find' || !ev.repeat) forward(find);
      return;
    }
    if (ev.repeat) {
      /* A held F5 or Alt chord does not repeat its action, and
       * its repeat is claimed the same way, so the host
       * browser's own reload or history traversal does not
       * take the shell on the repeat. */
      if ((ev.code === 'F5' && !ev.altKey && !ev.ctrlKey &&
           !ev.metaKey) || altAction(ev)) {
        ev.preventDefault();
      }
      return;
    }
    if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey &&
        !ev.metaKey && !ev.shiftKey) {
      forward('escape');
      return;
    }
    if (ev.code === 'F5' && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
      ev.preventDefault();
      forward('reload');
      return;
    }
    var alt = altAction(ev);
    if (!alt) return;
    ev.preventDefault();
    forward(alt.action, alt.index);
  });
})(window);
