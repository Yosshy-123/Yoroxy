/*
 * Whether each shell overlay is open: the context menu, the
 * permission prompt and the tab drawer. The DOM state each owner
 * writes (the menu's and prompt's hidden attribute, the drawer's
 * data-drawer-open on the root element) is the one reading, kept
 * here so every entrance (shortcuts, toasts, shell-ui, tab-bar)
 * asks the same question the same way, without the owners and
 * their readers depending on each other.
 *
 *   Y.ui.contextMenuOpen()       a context menu is shown
 *   Y.ui.permissionPromptOpen()  a permission prompt is shown
 *   Y.ui.drawerOpen()            the tab drawer is open
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  Y.ui = Y.ui || {};

  function shown(id) {
    var el = document.getElementById(id);
    return !!(el && !el.hidden);
  }

  Y.ui.contextMenuOpen = function () { return shown('ctxmenu'); };
  Y.ui.permissionPromptOpen = function () {
    return shown('permission-backdrop');
  };
  Y.ui.drawerOpen = function () {
    return document.documentElement.hasAttribute('data-drawer-open');
  };
})(window);
