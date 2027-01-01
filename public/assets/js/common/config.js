/*
 * Yoroxy shared constants: values more than one module (or more than one
 * document, or the documents) must agree on. A bound that only one
 * module uses stays in that module, next to the code it bounds; the
 * few single-reader values here stand beside a shared sibling they
 * are only read against (the background sync interval against the
 * active one).
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  var config = {
    APP_VERSION: '1.0.0',
    /* tabs: MAX_TABS is the fixed cap on open tabs, and the size
     * the protocol and the iframe pool are built for. Inactive
     * tabs stay alive, so the cap is a memory bound, not a layout
     * one: the tab bar scrolls. 100 is a design choice, not a
     * measured optimum; it bounds what a page opening tabs
     * without limit can make the shell hold. */
    MAX_TABS: 100,
    SYNC_ACTIVE_MS: 500,
    SYNC_BACKGROUND_MS: 2000,
    /* How long a load may stand as loading before the shell
     * gives up waiting on it (tab-sync-poller.js): the tab
     * settles as failed and its spinner stops, with no notice;
     * a load that arrives later is still recorded. 45 seconds
     * is a design choice, not a measured optimum. */
    LOADING_TIMEOUT_MS: 45000,
    MAX_TAB_TITLE: 512, // page titles are untrusted and can be arbitrarily long
    MAX_FAVICON_BYTES: 64 * 1024, // larger icons are not shown (and not downloaded further)

    /* proxy: the prefix the container, the controller host and the
     * service worker agree on, and the Wisp path the server side
     * names the same way (src/server/wisp-path.js) */
    PROXY_PREFIX: '/sj/',
    WISP_PATH: '/wisp/',

    /* settings */
    /* The theme choices, one definition: the settings schema
     * validates the stored value against it and common/theme.js
     * applies it. */
    THEMES: Object.freeze(['system', 'light', 'dark']),
    MAX_CUSTOM_ENGINES: 20,
    MAX_ENGINE_NAME: 40,
    MAX_ENGINE_TEMPLATE: 2048,
    SETTINGS_KEY: 'yoroxy:settings',
    /* Stored settings longer than this are not parsed at all, so saving
     * keeps the whole value below it (see settings/schema.js). */
    MAX_SETTINGS_LENGTH: 256 * 1024,

    /* bridge: one address cap everywhere - what the interface may
     * submit, what a tab view carries, and what a history entry
     * stores (container/tab-history.js reads it from here). A
     * longer URL a page settles on is shown
     * truncated with an ellipsis and is never reopened from the
     * truncated form. */
    MAX_BRIDGE_URL: 32768,
    /* The longest URL kept in stored bookmarks / closed tabs / a
     * saved session: those lists hold many URLs in one storage
     * value, so their cap is smaller than the address cap. */
    MAX_STORED_URL: 8192,
    /* The most bookmarks kept; the store enforces it and the
     * open-all message carries at most this many addresses. */
    MAX_BOOKMARKS: 200,
    /* The longest title a stored list entry (bookmark, closed tab,
     * saved session) keeps; the restore-session message carries a
     * saved title within the same cap. */
    MAX_STORED_TITLE: 200,
    /* The most close actions the in-memory reopen stack holds
     * (container/container.js); the tab list on the wire bounds
     * its reopen count by the same number. This counts close
     * actions, each of which may hold several tabs - not the
     * stored closed-tab list's entry cap in the settings store. */
    MAX_CLOSED_STACK: 25,
    /* A tab's window name, as the shell keeps it: longer names are
     * truncated to this wherever the shell stores or compares one. */
    MAX_WINDOW_NAME: 200,

    /* site permissions: every powerful feature the Scramjet patch
     * intercepts and asks the shell about, plus idle-detection,
     * whose request API is not exposed in a proxied document and
     * which stands here for its permissions.query answer alone.
     * The names are the
     * Permissions-Policy feature names where one exists. This list is
     * the one definition: the bridge, the settings schema and the
     * protocol validator read it from here, the patch
     * (container/scramjet-patch.js, page realm) receives it through
     * its boot object, and the wording keyed by these names
     * (ui/permission-dialog.js, pages/settings.js) covers exactly
     * these names. */
    PERMISSION_FEATURES: Object.freeze([
      'camera', 'microphone', 'display-capture', 'geolocation',
      'clipboard-read', 'payment', 'notifications',
      'publickey-credentials-get', 'publickey-credentials-create',
      'credential-management', 'midi', 'usb', 'serial', 'hid', 'bluetooth',
      'idle-detection', 'device-motion', 'device-orientation',
      'window-management', 'local-fonts', 'storage-access',
      'screen-wake-lock', 'xr-spatial-tracking', 'encrypted-media',
      'speaker-selection', 'persistent-storage', 'file-system-access',
      'gamepad',
      'otp-credentials', 'identity-credentials-get', 'device-enumeration'
    ]),
    MAX_PERMISSION_ORIGIN: 512,
    MAX_PERMISSION_FEATURES: 8,
    /* The most permission requests showing or queued at
     * once (container/container.js refuses past it): a tab
     * view's permissionWaiting counts that tab's share of
     * them, so the protocol validator bounds it by the
     * same number from here. */
    MAX_PERMISSION_QUEUE: 8,
    /* The detail object a request may carry beside its feature list
     * (common/permission-detail.js): a list in it holds at most this many
     * entries, an XR feature name in one at most this length (an
     * origin list's entries stand under MAX_PERMISSION_ORIGIN
     * above), and a stored always-allow entry
     * keeps a detail only while its JSON form fits the per-entry cap
     * and the total over all entries fits the total cap (the settings
     * schema reserves room for that total). */
    MAX_PERMISSION_DETAIL_LIST: 32,
    MAX_PERMISSION_DETAIL_ITEM: 100,
    MAX_PERMISSION_DETAIL_JSON: 1024,
    MAX_PERMISSION_DETAIL_TOTAL_JSON: 32 * 1024,

    /* page zoom: the levels the shell steps through, in percent.
     * One definition, read by the tab manager (which applies a
     * level), the protocol validator (a tab view carries exactly
     * one of these) and the interface (the menu's bounds). */
    ZOOM_LEVELS: Object.freeze([
      25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250,
      300, 400, 500
    ]),

    /* find in page: the longest query the find bar sends, and the
     * most matches one search highlights and counts. Both are read
     * by the interface (the input's limit and the count it shows),
     * the container (which searches) and the protocol validator
     * (which bounds both on the wire). A search that reaches the
     * match cap, or stops at the container's scan bounds, reports
     * its count as a lower bound (the count carries a +). */
    MAX_FIND_QUERY: 512,
    MAX_FIND_MATCHES: 1000,

    /* address suggestions: the typed text that crosses for matching
     * (only its first characters - matching needs no more), and the
     * list that comes back: at most this many, each address and
     * title within its cap. The container offers within these, the
     * protocol and bridge validators bound them on the wire, and
     * both interfaces show at most the list cap. */
    MAX_SUGGESTION_QUERY: 512,
    MAX_SUGGESTIONS: 8,
    MAX_SUGGESTION_URL: 2048,
    MAX_SUGGESTION_TITLE: 200,

    /* history shown outside its tab: the History page's window over
     * one open tab's entries (at most this many, addresses within
     * the cap, past it marked truncated), the Back / Forward menu's
     * entries and their labels, and the title either list carries
     * for an entry. The container produces within these and the
     * validators bound them on the wire. */
    MAX_HISTORY_LIST_ENTRIES: 50,
    MAX_HISTORY_LIST_URL: 2048,
    MAX_HISTORY_MENU_ENTRIES: 15,
    MAX_HISTORY_MENU_LABEL: 300,
    MAX_HISTORY_TITLE: 200,
    /* The History page's search text that crosses to the shell. */
    MAX_HISTORY_QUERY: 512,
    /* entries one tab's history stack holds (container/
     * tab-history.js); an entry index on the wire is bounded by
     * this minus one in the validators. */
    MAX_TAB_HISTORY_ENTRIES: 200,

    /* How long an allowing answer stays unresponsive after a
     * shell confirmation appears - the permission dialog's Allow /
     * Always allow (ui/permission-dialog.js) and the external-scheme
     * toast's Open (container/container.js) - so a click or key
     * press already on its way to whatever the confirmation
     * replaced cannot allow an action the user has not seen.
     * Refusing (Block, dismissing the toast) is never held back.
     * One interval for both: the guard is against the in-flight
     * activation, not against either action in particular. */
    ACTIVATION_GUARD_MS: 750,

    /* toasts (protocol/ui-messages.js enforces these on the wire) */
    MAX_TOAST_MESSAGE: 300,
    MAX_TOAST_ACTION_LABEL: 60,
    MAX_TOAST_TIMEOUT_MS: 60000,

    /* community: the Discord invite, stated here as the
     * one definition. The New Tab and Version pages restate
     * it in their markup, so the link works before any
     * script runs (pages/discord-link.js); no script reads
     * this copy, and the static consistency check pins the
     * markup to it. */
    DISCORD_INVITE_URL: 'https://discord.gg/QcrEzNtgVc'
  };

  /*
   * Derived: the longest data: URL a tab icon may have. The container turns an
   * icon into a data: URL (a blob: URL of its origin cannot be loaded by the
   * sandboxed interface), and base64 inflates by 4/3.
   */
  config.MAX_FAVICON_DATA_URL = Math.ceil((config.MAX_FAVICON_BYTES * 4) / 3) + 256;

  /*
   * Stepping a zoom level: step(percent, direction) is the next
   * level up (direction > 0) or down, held at the ends. A percent
   * that is not a level is read as 100 before stepping, so no
   * caller can land outside the levels.
   */
  Y.zoom = Object.freeze({
    isLevel: function (percent) {
      return config.ZOOM_LEVELS.indexOf(percent) !== -1;
    },
    step: function (percent, direction) {
      var levels = config.ZOOM_LEVELS;
      var current = levels.indexOf(percent) !== -1 ? percent : 100;
      var at = levels.indexOf(current);
      var next = direction > 0 ? at + 1 : at - 1;
      return levels[Math.max(0, Math.min(levels.length - 1, next))];
    }
  });

  Y.config = Object.freeze(config);
})(window);
