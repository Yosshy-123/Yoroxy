/*
 * The address a saved list may store, judged in one place: the
 * settings store (common/settings/store.js) records through it,
 * and the bookmarks bar (ui/bookmark-bar.js), which stands in a
 * document without the store, makes the same judgement before an
 * edit is sent so a refused edit is named in its form with the
 * draft standing, as on the Bookmarks page. The credential-
 * stripped form a stored address is compared and shared by
 * stands here too, so the store's removal lookup and the
 * container's bookmark matching judge one form, not two
 * copies of it.
 *
 *   Y.storedAddress.storableUrl(url) -> the address as stored,
 *     or null when it may not be stored
 *   Y.storedAddress.stripCredentials(url) -> the http(s)
 *     address with any user name and password removed and the
 *     rest normalised, or null when it is not an http(s)
 *     address at all. Compared against stored addresses and
 *     shared in a #goto= link, never stored itself: a stored
 *     or shared credential would outlive the visit that
 *     typed it, and an address past the stored cap - which
 *     may not be stored - still names the bookmark standing
 *     under its stripped form for removal.
 *   Y.storedAddress.bookmarkEditRefusalText() -> why an edited
 *     bookmark address may not be saved, in the one form the
 *     Bookmarks page, the bookmarks bar and the container's
 *     answer name it
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

  /* The cap is on the address as stored, not as handed in:
   * normalisation can expand it far past the cap (a short
   * address of characters the URL parser percent-encodes), and
   * storing that form would write a row the next read drops as
   * unusable and the list then stands unreadable. Judging the
   * normalised href is what every recording path shares -
   * bookmarks, closed tabs, the session, downloads and import
   * all store through here. A URL with credentials is never
   * stored either: storing one would keep a secret. */
  function storableUrl(url) {
    if (typeof url !== 'string' || url.length > C.MAX_STORED_URL) return null;
    try {
      var u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      if (u.username || u.password) return null;
      return u.href.length <= C.MAX_STORED_URL ? u.href : null;
    } catch (err) {
      return null;
    }
  }

  function stripCredentials(url) {
    if (typeof url !== 'string') return null;
    try {
      var u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      u.username = '';
      u.password = '';
      return u.href;
    } catch (err) {
      return null;
    }
  }

  function bookmarkEditRefusalText() {
    return 'That address cannot be saved: it must be an http ' +
      'or https address without credentials, at most ' +
      C.MAX_STORED_URL +
      ' characters as stored, and not already bookmarked.';
  }

  Y.storedAddress = Object.freeze({
    storableUrl: storableUrl,
    stripCredentials: stripCredentials,
    bookmarkEditRefusalText: bookmarkEditRefusalText
  });
})(window);
