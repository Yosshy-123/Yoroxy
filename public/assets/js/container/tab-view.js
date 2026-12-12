/*
 * What the interface may know about a tab: a small, size-limited view of the
 * tab record (container/tab-model.js). The page's own strings are untrusted
 * and arbitrarily long, so every one is cut here, and an icon that is not a
 * data:image/ URL of a sane size is dropped. ui-messages.js validates the same
 * limits again on the way out.
 *
 *   Y.tabView.viewOf(tab) -> { id, url, title, favicon, faviconId, loading,
 *                              canGoBack, canGoForward, address }
 *
 * The icon itself (a data URL, up to MAX_FAVICON_DATA_URL) is sent only when
 * it changed since the last view of this tab; every view carries faviconId,
 * a short hash the interface resolves against the icons it already holds.
 * resetFavicons(tabs) forgets what was sent (a fresh interface).
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var truncate = Y.text.truncate;

  function addressFor(tab) {
    if (tab.kind === 'internal' && tab.internalName === 'newtab') return '';
    return tab.url;
  }

  /* Tab icons are data: URLs (see tab-favicon.js); anything else is not shown. */
  function iconFor(tab) {
    var icon = tab.favicon;
    return typeof icon === 'string' && /^data:image\//i.test(icon) && icon.length <= C.MAX_FAVICON_DATA_URL ? icon : null;
  }

  /* Short stable id for an icon: length + FNV-1a hash, hex. */
  function faviconId(icon) {
    if (!icon) return null;
    var hash = 0x811c9dc5;
    for (var i = 0; i < icon.length; i++) {
      hash ^= icon.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return icon.length.toString(36) + '-' + hash.toString(36);
  }

  function viewOf(tab) {
    var icon = iconFor(tab);
    var id = faviconId(icon);
    var sendIcon = icon !== tab.faviconSent;
    if (sendIcon) {
      tab.faviconSent = icon;
      tab.faviconId = id;
    }
    return {
      id: tab.id,
      url: truncate(tab.url, C.MAX_BRIDGE_URL),
      title: truncate(tab.title, C.MAX_TAB_TITLE),
      favicon: sendIcon ? icon : null,
      faviconId: id,
      loading: !!tab.loading,
      canGoBack: !!tab.canGoBack,
      canGoForward: !!tab.canGoForward,
      address: truncate(addressFor(tab), C.MAX_BRIDGE_URL)
    };
  }

  function resetFavicons(tabs) {
    tabs.forEach(function (tab) {
      tab.faviconSent = undefined;
      tab.faviconId = null;
    });
  }

  Y.tabView = { viewOf: viewOf, resetFavicons: resetFavicons };
})(window);
