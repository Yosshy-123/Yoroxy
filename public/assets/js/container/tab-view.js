/*
 * What the interface may know about a tab: a small, size-limited view of the
 * tab record (container/tab-model.js). The page's own strings are untrusted
 * and arbitrarily long, so every one is cut here, and an icon that is not a
 * data:image/ URL of a sane size is dropped. ui-messages.js validates the same
 * limits again on the way out.
 *
 *   Y.tabView.viewOf(tab) -> { id, url, title, favicon, faviconId, loadState,
 *                              canGoBack, canGoForward, address, bookmarked,
 *                              permissionWaiting, pinned, muted, audible, audibleUnknown, zoom,
 *                              truncated }
 *
 * permissionWaiting (requests held for this tab) is likewise filled
 * in by the container, which holds the queue; here it is 0.
 *
 * bookmarked is filled in by the container, which holds the
 * bookmark list; this file only states the shape (false).
 *
 * A password in the tab's URL is never part of the view (url-utils.js
 * stripPassword): the interface shows and lets the user copy the address,
 * and neither needs the credential.
 *
 * The icon itself (a data URL, up to MAX_FAVICON_DATA_URL) is sent only when
 * it changed since the last view of this tab; every view carries faviconId,
 * a short 64-bit hash the interface resolves against the icons it already
 * holds. The hash is computed once, when the icon changes, and kept on the
 * tab (tab.faviconId, next to tab.faviconSent). The id only has to agree
 * within the session: the interface's icon cache is in memory, and a fresh
 * interface is sent every icon again. resetFavicons(tabs) forgets what was
 * sent (a fresh interface).
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var truncate = Y.text.truncate;
  /* url-utils.js loads before this file in the container bundle.
   * No fallback: without it this file does not load, rather than
   * show an address with its password still in it. */
  var stripPassword = Y.url.stripPassword;

  /* Tab icons are data: URLs (see tab-favicon.js); anything else is not shown. */
  function iconFor(tab) {
    var icon = tab.favicon;
    return typeof icon === 'string' && /^data:image\//i.test(icon) && icon.length <= C.MAX_FAVICON_DATA_URL ? icon : null;
  }

  /*
   * Short stable id for an icon: the 64-bit FNV-1a hash of the whole data
   * URL, as its two 32-bit halves in base 36 ("<high>-<low>"). Two icons
   * sharing an id would show each other's picture, so the hash is wide
   * enough that distinct icons do not collide in practice. The multiply
   * by the FNV prime (0x100000001b3) is done in 32-bit halves because
   * JavaScript numbers cannot hold a 64-bit product exactly.
   */
  function faviconId(icon) {
    if (!icon) return null;
    var high = 0xcbf29ce4; // offset basis 0xcbf29ce484222325, high half
    var low = 0x84222325; // ... and low half
    for (var i = 0; i < icon.length; i++) {
      low = (low ^ icon.charCodeAt(i)) >>> 0;
      /* (high, low) *= 0x100000001b3, modulo 2^64: the low half's product
       * with 0x1b3 carries into the high half, which also gains low << 8
       * (the prime's 0x100 high half) and high * 0x1b3. */
      var product = low * 0x1b3;
      high = (Math.imul(high, 0x1b3) + Math.imul(low, 0x100) +
        Math.floor(product / 0x100000000)) >>> 0;
      low = product >>> 0;
    }
    return high.toString(36) + '-' + low.toString(36);
  }

  function viewOf(tab) {
    var icon = iconFor(tab);
    var sendIcon = icon !== tab.faviconSent;
    if (sendIcon) {
      tab.faviconSent = icon;
      tab.faviconId = faviconId(icon);
    }
    var shown = stripPassword(tab.url);
    /* A displayed address that is the capped form of a longer one
     * (tab.urlTruncated, set where the cap cut it) crosses marked
     * with an ellipsis, so it is never mistaken for the whole
     * address: the interface shows the truncation and does not
     * submit the marked text as an address. The length alone
     * cannot say so - a whole address exactly at the cap and a
     * capped one are the same length, and a password stripped
     * from a capped one leaves it shorter than the cap. An
     * address still over the cap (an internal page's, never
     * capped on its way in) is cut and marked the same way. */
    var truncated = !!tab.urlTruncated || shown.length > C.MAX_BRIDGE_URL;
    var url = truncated
      ? truncate(shown, C.MAX_BRIDGE_URL - 1) + '\u2026'
      : shown;
    return {
      id: tab.id,
      url: url,
      title: truncate(tab.title, C.MAX_TAB_TITLE),
      favicon: sendIcon ? icon : null,
      faviconId: tab.faviconId || null,
      /* An error page reads as failed however its load ended;
       * a load still in flight reads as loading. */
      loadState: tab.loadState === 'loading' ? 'loading'
        : (tab.internalName === 'error' ? 'failed' : tab.loadState),
      canGoBack: !!tab.canGoBack,
      canGoForward: !!tab.canGoForward,
      address: tab.kind === 'internal' && tab.internalName === 'newtab' ? '' : url,
      bookmarked: false,
      permissionWaiting: 0,
      pinned: !!tab.pinned,
      muted: !!tab.muted,
      audible: !!tab.audible,
      audibleUnknown: !!tab.audibleUnknown,
      /* exactly a zoom level, whatever the tab record holds */
      zoom: Y.zoom && Y.zoom.isLevel(tab.zoom) ? tab.zoom : 100,
      truncated: truncated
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
