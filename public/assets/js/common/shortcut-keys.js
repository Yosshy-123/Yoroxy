/*
 * The chords of the shell shortcuts, in one place: the
 * interface reads them in ui/shortcuts.js, an internal page
 * forwards them from common/shell-client.js, and the container
 * document forwards them from ui/container-keys.js, and all
 * must mean the same action by the same chord.
 *
 *   Y.shortcutKeys.altAction(ev) -> { action, index } | null
 *   Y.shortcutKeys.zoomAction(ev) -> action | null
 *   Y.shortcutKeys.interfaceZoomAction(ev) -> action | null
 *   Y.shortcutKeys.findAction(ev) -> action | null
 *
 * index is 1..9 for activateAt (9 is the last tab) and null for
 * every other action. Shift belongs to exactly two Alt chords
 * (Alt+Shift+T and Alt+Shift+B); every other shifted Alt chord
 * is left to the browser / operating system, as is any chord
 * with Ctrl or Meta beside Alt. Whether a held key repeats the
 * action is the caller's rule, not read here.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  var ALT_ACTIONS = {
    KeyW: 'closeActive',
    KeyL: 'focusAddress',
    KeyD: 'focusAddress',
    KeyR: 'reload',
    KeyH: 'openHistory',
    KeyJ: 'openDownloads',
    KeyZ: 'toastAction',
    ArrowLeft: 'back',
    ArrowRight: 'forward',
    Home: 'home',
    PageDown: 'nextTab',
    PageUp: 'prevTab'
  };

  function altAction(ev) {
    if (!ev.altKey || ev.ctrlKey || ev.metaKey) return null;
    if (ev.shiftKey && ev.code !== 'KeyT' && ev.code !== 'KeyB') return null;
    if (ev.code === 'KeyT') {
      return { action: ev.shiftKey ? 'reopenClosed' : 'newTab', index: null };
    }
    if (ev.code === 'KeyB') {
      return { action: ev.shiftKey ? 'bookmarkPage' : 'openBookmarks', index: null };
    }
    if (/^Digit[1-9]$/.test(ev.code || '')) {
      return { action: 'activateAt', index: Number(ev.code.slice(5)) };
    }
    var action = Object.prototype.hasOwnProperty.call(ALT_ACTIONS, ev.code)
      ? ALT_ACTIONS[ev.code] : null;
    return action ? { action: action, index: null } : null;
  }

  /* The page zoom chord an event is, or null: Ctrl with Plus
   * (or =), Minus, or 0, on the main keys or the numeric pad.
   * The key itself is read, not its position, so the chord is
   * the one the key cap names on any layout. Alt or Meta beside
   * Ctrl is not a zoom chord. */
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

  /* The interface zoom chord an event is, or null: Alt with the
   * same keys Ctrl zooms the page by. Ctrl or Meta beside Alt
   * is another chord, as with the other Alt shortcuts. */
  function interfaceZoomAction(ev) {
    if (!ev.altKey || ev.ctrlKey || ev.metaKey) return null;
    if (ev.key === '+' || ev.key === '=' || ev.code === 'NumpadAdd') {
      return 'interfaceZoomIn';
    }
    if (ev.key === '-' || ev.key === '_' || ev.code === 'NumpadSubtract') {
      return 'interfaceZoomOut';
    }
    if (ev.key === '0' || ev.code === 'Numpad0') {
      return 'interfaceZoomReset';
    }
    return null;
  }

  /* The find action an event is, or null: Ctrl+F opens the bar,
   * Ctrl+G / Ctrl+Shift+G and F3 / Shift+F3 step through the
   * matches. The key itself is read for the Ctrl chords, not
   * its position, as with zoom. Alt or Meta beside Ctrl is not
   * a find chord, and Ctrl+Shift+F is not one either. */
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

  Y.shortcutKeys = Object.freeze({
    altAction: altAction,
    zoomAction: zoomAction,
    interfaceZoomAction: interfaceZoomAction,
    findAction: findAction
  });
})(window);
