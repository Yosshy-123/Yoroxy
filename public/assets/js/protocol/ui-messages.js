/*
 * The message tables of the container <-> interface protocol: which messages
 * exist in each direction and the exact shape of each. The rules that apply
 * them are in validators.js; the delivery is in ui-channel.js.
 *
 *   Y.uiMessages.FROM_UI          interface -> container
 *   Y.uiMessages.FROM_CONTAINER   container -> interface
 *   Y.uiMessages.SHORTCUT_ACTIONS the shell shortcut action names
 *   Y.uiMessages.SHORTCUT         the { action, index } entry both
 *                                 shortcut messages carry
 *   Y.uiMessages.TAB_ID           the tab id shape, read by the
 *                                 internal pages' bridge too
 *                                 (container/bridge-internal.js),
 *                                 so the shape stands once
 *
 * Both documents (container.html and shell-ui.html) load this file.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var V = Y.validators.V;
  var ok = Y.validators.ok;
  var NO = Y.validators.NO;
  var entry = Y.validators.entry;

  var TAB_ID = function (v) { return typeof v === 'string' && /^tab-\d{1,9}$/.test(v) ? ok(v) : NO; };
  var TOAST_ID = function (v) { return typeof v === 'string' && /^toast-\d{1,9}$/.test(v) ? ok(v) : NO; };
  var PERMISSION_ID = function (v) { return typeof v === 'string' && /^perm-\d{1,9}$/.test(v) ? ok(v) : NO; };

  /* The shell shortcut actions, named once: 'ui:shortcut' below,
   * the internal pages' 'yoroxy:shortcut' (bridge-internal.js) and
   * the proxied pages' forwarded shortcut gate (bridge-proxy.js)
   * all read this list. index is 1..9 for activateAt (Alt+1..9,
   * where 9 means the last tab) and null for every other action. */
  var SHORTCUT_ACTIONS = Object.freeze([
    'newTab', 'closeActive', 'focusAddress', 'activateAt', 'back',
    'forward', 'reload', 'home', 'openHistory', 'openBookmarks',
    'openDownloads', 'bookmarkPage', 'reopenClosed', 'nextTab',
    'prevTab', 'zoomIn', 'zoomOut', 'zoomReset', 'interfaceZoomIn',
    'interfaceZoomOut', 'interfaceZoomReset', 'find', 'findNext',
    'findPrev', 'toastAction', 'print', 'escape'
  ]);
  var SHORTCUT = entry(
    {
      action: V.oneOf(SHORTCUT_ACTIONS),
      index: V.nullable(V.int(1, 9))
    },
    function (msg) {
      return msg.action === 'activateAt'
        ? msg.index !== null
        : msg.index === null;
    }
  );

  /*
   * A site permission request names the real origin asking (scheme, host and
   * port exactly as a URL serialises them, nothing else) and the features it
   * wants. The feature names are every powerful feature the Scramjet
   * patch intercepts, defined once in common/config.js
   * (PERMISSION_FEATURES) and read from there; the wording keyed by
   * these names lives in ui/permission-dialog.js (the prompt) and
   * pages/settings.js (the grant labels).
   */
  var MAX_PERMISSION_ORIGIN = C.MAX_PERMISSION_ORIGIN;
  var MAX_PERMISSION_FEATURES = C.MAX_PERMISSION_FEATURES;
  var PERMISSION_FEATURE = V.oneOf(C.PERMISSION_FEATURES);
  var ORIGIN = function (v) {
    return Y.permissionDetail.isOrigin(v) ? ok(v) : NO;
  };

  /*
   * The detail of a request (common/permission-detail.js): null, or
   * the canonical detail object for the one feature it names. The
   * validator here only bounds the shape that crosses the wire - a
   * plain object of at most the known keys, strings, booleans and
   * string lists within the config caps, each list's entries
   * under the cap its key carries there (an origin list's
   * entries under the origin cap, an XR list's under the item
   * cap) - and the entry check below runs the one definition
   * over it, so what reaches the prompt is exactly the detail
   * the container validated.
   */
  var DETAIL_KEYS = Y.permissionDetail.keys;
  var DETAIL_VALUE = function (key, v) {
    if (typeof v === 'boolean') return ok(v);
    if (typeof v === 'string') {
      return v.length <= MAX_PERMISSION_ORIGIN ? ok(v) : NO;
    }
    if (Array.isArray(v)) {
      if (v.length > C.MAX_PERMISSION_DETAIL_LIST) return NO;
      var itemCap = key === 'paymentMethods' ||
        key === 'identityProviders'
        ? MAX_PERMISSION_ORIGIN : C.MAX_PERMISSION_DETAIL_ITEM;
      for (var i = 0; i < v.length; i++) {
        if (typeof v[i] !== 'string' ||
            v[i].length > itemCap) return NO;
      }
      return ok(v.slice());
    }
    return NO;
  };
  var DETAIL = V.nullable(function (v) {
    if (!Y.validators.isPlainObject(v)) return NO;
    var keys = Object.keys(v);
    if (!keys.length || keys.length > DETAIL_KEYS.length) return NO;
    var out = {};
    for (var i = 0; i < keys.length; i++) {
      if (DETAIL_KEYS.indexOf(keys[i]) === -1) return NO;
      var r = DETAIL_VALUE(keys[i], v[keys[i]]);
      if (!r.ok) return NO;
      out[keys[i]] = r.value;
    }
    return ok(out);
  });

  /* One request, one decision: the features are a non-empty set, so a
   * decision (and a permanent grant) covers each of them exactly once.
   * A detail beside them must be the canonical detail for the one
   * feature it names, exactly as the container sends it. */
  var PERMISSION_REQUEST = entry(
    { id: PERMISSION_ID, origin: ORIGIN, topOrigin: V.nullable(ORIGIN), features: V.list(PERMISSION_FEATURE, MAX_PERMISSION_FEATURES), detail: DETAIL },
    function (msg) {
      if (msg.features.length < 1) return false;
      var seen = Object.create(null);
      for (var i = 0; i < msg.features.length; i++) {
        if (seen[msg.features[i]]) return false;
        seen[msg.features[i]] = true;
      }
      var canonical = Y.permissionDetail.normalize(msg.detail, msg.features);
      return canonical !== undefined &&
        Y.permissionDetail.key(canonical) ===
          Y.permissionDetail.key(msg.detail);
    }
  );

  /* A tab icon is a data:image/ URL (or none); see config.js
   * MAX_FAVICON_DATA_URL for the wire limit, the encoded form of the
   * 64 KiB image cap. The interface drops a larger one rather than
   * showing it (ui/shell-ui.js). */
  var FAVICON = V.nullable(function (v) {
    return typeof v === 'string' && v.length <= C.MAX_FAVICON_DATA_URL && /^data:image\//i.test(v) ? ok(v) : NO;
  });

  /*
   * An icon id is "<high 32 bits in base 36>-<low 32 bits in base 36>" of a
   * 64-bit hash of the icon data (see container/tab-view.js). The interface
   * keeps icons in a null-prototype object keyed by this id, and the shape
   * is pinned down exactly anyway: names such as "__proto__" or
   * "constructor" must never be usable as a key.
   */
  var FAVICON_ID = V.nullable(function (v) {
    return typeof v === 'string' && /^[a-z0-9]{1,12}-[a-z0-9]{1,12}$/.test(v) ? ok(v) : NO;
  });

  var TAB_VIEW = V.obj({
    id: TAB_ID,
    url: V.str(C.MAX_BRIDGE_URL),
    title: V.str(C.MAX_TAB_TITLE),
    favicon: FAVICON,
    faviconId: FAVICON_ID,
    loadState: V.oneOf(['idle', 'loading', 'loaded', 'stopped', 'failed']),
    canGoBack: V.bool,
    canGoForward: V.bool,
    address: V.str(C.MAX_BRIDGE_URL),
    bookmarked: V.bool,
    permissionWaiting: V.int(0, C.MAX_PERMISSION_QUEUE),
    pinned: V.bool,
    muted: V.bool,
    audible: V.bool,
    audibleUnknown: V.bool,
    /* the tab's page zoom, exactly one of the shell's levels */
    zoom: V.oneOf(C.ZOOM_LEVELS),
    /* the address shown is the capped form of a longer one,
     * marked with an ellipsis (tab-view.js) */
    truncated: V.bool
  }, function (tab) {
    /* An icon sent without its id could not be cached or shown. */
    return tab.favicon === null || tab.faviconId !== null;
  });

  /* A tab list: ids are unique, and the active tab is one of them. */
  function tabsCheck(msg) {
    var seen = Object.create(null);
    for (var i = 0; i < msg.tabs.length; i++) {
      if (seen[msg.tabs[i].id]) return false;
      seen[msg.tabs[i].id] = true;
    }
    return msg.activeId === null || seen[msg.activeId] === true;
  }

  var TABS = entry(
    { tabs: V.list(TAB_VIEW, C.MAX_TABS), activeId: V.nullable(TAB_ID),
      reopenCount: V.int(0, C.MAX_CLOSED_STACK) },
    tabsCheck
  );

  /* How long a toast stays, in milliseconds; null is the
   * interface's default. The one producer (container/toast-registry.js)
   * sends null for the default, never 0. */
  var TIMEOUT = V.nullable(V.int(1, C.MAX_TOAST_TIMEOUT_MS));

  /* A rectangle in CSS pixels of the container window. */
  var RECT = V.obj({
    x: V.num(-100000, 100000),
    y: V.num(-100000, 100000),
    w: V.num(0, 100000),
    h: V.num(0, 100000)
  });

  var NONE = {};

  var FROM_UI = {
    /* The token the container put in this document's URL query
     * when it loaded the interface: it names the document the
     * container loaded, so a document that replaced it cannot
     * announce itself as the interface. */
    'ui:ready': { token: V.str(64) },
    'ui:geometry': { content: RECT, modal: V.bool },
    'ui:new': NONE,
    'ui:activate': { id: TAB_ID },
    'ui:close': { id: TAB_ID },
    /* index is a position in the tab list, so its last valid value is
     * MAX_TABS - 1, not MAX_TABS */
    'ui:move': { id: TAB_ID, index: V.int(0, C.MAX_TABS - 1) },
    'ui:context': { id: TAB_ID, action: V.oneOf(['reload', 'stop', 'duplicate', 'pin', 'unpin', 'mute', 'unmute', 'close', 'closeOthers', 'closeAfter']) },
    'ui:back': NONE,
    'ui:forward': NONE,
    'ui:reload': NONE,
    /* Print the active tab's page (Ctrl+P, the menu's Print). */
    'ui:print': NONE,
    'ui:stop': NONE,
    'ui:home': NONE,
    /* Open an internal page (the main menu and the history /
     * bookmarks / downloads shortcuts), reusing its tab when one is
     * open. The page and the Settings section are named exactly,
     * never a free-form address; section is null except for a
     * Settings sub-page. */
    'ui:internal': entry(
      {
        page: V.oneOf(['history', 'bookmarks', 'downloads', 'settings',
          'version']),
        section: V.nullable(V.oneOf(['appearance', 'search', 'content',
          'shortcuts', 'reset']))
      },
      function (msg) {
        return msg.page === 'settings' || msg.section === null;
      }
    ),
    /* An action on one tab that is not a navigation: bookmark it,
     * copy its address, make a share link, or open its site
     * settings. The tab is named by id, never by address. */
    'ui:action': {
      id: TAB_ID,
      action: V.oneOf(['bookmark', 'copy', 'share', 'site'])
    },
    'ui:reopenClosed': NONE,
    /* A bookmarks-bar action on one saved bookmark, named by
     * its address: open it in this tab or a new one, edit its
     * title and address, or delete it. title and address stand
     * only for an edit (the new values); every other action
     * carries them empty. The container checks the address
     * against the saved list as it then stands, so a stale bar
     * or menu acts on nothing. */
    'ui:bookmark': entry(
      {
        action: V.oneOf(['open', 'openNew', 'edit', 'delete',
          'addFolder', 'renameFolder', 'deleteFolder', 'move',
          'addCurrent', 'openAll', 'sort']),
        url: V.str(C.MAX_STORED_URL),
        title: V.str(C.MAX_STORED_TITLE),
        address: V.str(C.MAX_STORED_URL),
        /* A folder's id, or '' when the action names a
         * bookmark by address or no node at all. */
        id: V.str(64),
        /* The folder an add, edit or move lands in; '' is
         * the root, and ':keep' (an edit that does not move
         * the bookmark) is stated as such - a spelling no
         * folder id can take, so a folder actually named
         * 'keep' by an import is filed into like any other. */
        parent: V.str(64),
        /* The place among the new siblings a move lands at;
         * -1 is the end. */
        index: V.int(-1, C.MAX_BOOKMARKS)
      },
      function (msg) {
        if (msg.action === 'edit') {
          return msg.url !== '' && msg.address !== '' && msg.id === '';
        }
        if (msg.action === 'addFolder') {
          return msg.url === '' && msg.address === '' && msg.id !== '';
        }
        if (msg.action === 'renameFolder' ||
            msg.action === 'deleteFolder' ||
            msg.action === 'openAll') {
          return msg.url === '' && msg.address === '' && msg.id !== '';
        }
        if (msg.action === 'move') {
          return msg.address === '' && msg.title === '' &&
            ((msg.url !== '') !== (msg.id !== ''));
        }
        if (msg.action === 'addCurrent' || msg.action === 'sort') {
          return msg.url === '' && msg.address === '' &&
            msg.id === '' && msg.title === '';
        }
        return msg.url !== '' && msg.title === '' &&
          msg.address === '' && msg.id === '';
      }
    ),
    /* Zoom the active tab's page one level in or out, or back to
     * 100%. The tab is the active one, never named: the menu, the
     * address-bar zoom button and the shortcuts all act on the
     * page in front. */
    'ui:zoom': { action: V.oneOf(['in', 'out', 'reset']) },
    /* Find in page on the active tab. open shows the bar (the
     * container seeds the query from the page selection when there
     * is one, and answers with the query it searched); search runs
     * as the user types, preserve keeping the current match's
     * place across a tab switch back to a bar that stayed open;
     * next / prev step; close clears the highlights and returns
     * focus to the page, and carries no query. The tab is the
     * active one, never named. */
    'ui:find': entry(
      {
        action: V.oneOf(['open', 'search', 'next', 'prev', 'close']),
        query: V.str(C.MAX_FIND_QUERY),
        preserve: V.bool
      },
      function (msg) {
        if (msg.action === 'close') {
          return msg.query === '' && msg.preserve === false;
        }
        return msg.action === 'search' || msg.preserve === false;
      }
    ),
    /* The Back / Forward history list: the interface asks, the
     * container answers with 'ui:historyEntries', and a chosen entry
     * comes back by its index and label; the container recomputes
     * the step from where the tab stands then. */
    'ui:historyMenu': { direction: V.oneOf(['back', 'forward']) },
    'ui:historyGo': { index: V.int(0, C.MAX_TAB_HISTORY_ENTRIES - 1),
      label: V.str(C.MAX_HISTORY_MENU_LABEL) },
    'ui:submit': { text: V.str(C.MAX_BRIDGE_URL), newTab: V.bool },
    'ui:toastAction': { id: TOAST_ID },
    'ui:toastDismiss': { id: TOAST_ID },
    /* The address-bar text as the user types it, for suggestions.
     * Only its first characters cross (config MAX_SUGGESTION_QUERY):
     * matching needs no more, and the typed text is the user's. */
    'ui:addressInput': { text: V.str(C.MAX_SUGGESTION_QUERY) },
    /* The answer to a 'ui:permissionRequest': allow this once, allow and
     * remember for this origin, block, or dismiss (Escape or a click
     * outside the prompt: no answer, and no block cooldown).
     * `features` is always sent: the subset an allowing answer
     * allows (the checked features, or every feature asked for),
     * and empty for block / dismiss. The features left out of an
     * allowing answer are refused. */
    'ui:permissionDecision': entry(
      {
        id: PERMISSION_ID,
        decision: V.oneOf(['allow', 'always', 'block', 'dismiss']),
        features: V.list(PERMISSION_FEATURE, MAX_PERMISSION_FEATURES)
      },
      function (msg) {
        var seen = Object.create(null);
        for (var i = 0; i < msg.features.length; i++) {
          if (seen[msg.features[i]]) return false;
          seen[msg.features[i]] = true;
        }
        /* An allowing answer names at least one feature it
         * allows (the prompt cannot answer allow with none
         * checked); block and dismiss allow none. */
        return msg.decision === 'allow' || msg.decision === 'always'
          ? msg.features.length > 0
          : msg.features.length === 0;
      }
    ),
    /* The prompt closed with focus still in it and no place in
     * the interface to return it to: it came from the page, and
     * the container returns it to the element the page had
     * focused when the prompt was shown. Sent before the
     * decision it belongs to, or after a withdrawal. */
    'ui:permissionFocusReturn': { id: PERMISSION_ID }
  };

  var FROM_CONTAINER = {
    'ui:tabs': TABS,
    'ui:active': TABS,
    'ui:update': { tab: TAB_VIEW, activeId: V.nullable(TAB_ID) },
    'ui:layout': { layout: V.oneOf(['horizontal', 'vertical']),
      theme: V.oneOf(['system', 'light', 'dark']) },
    'ui:toast': { id: TOAST_ID, message: V.str(C.MAX_TOAST_MESSAGE), actionLabel: V.nullable(V.str(C.MAX_TOAST_ACTION_LABEL)), timeout: TIMEOUT,
      kind: V.oneOf(['info', 'warning', 'error']) },
    /* The container taking a toast down itself (the tab a
     * confirmation named was closed, say): the interface
     * dismisses that toast, and its own dismissal report for
     * it is then a no-op in the container. */
    'ui:toastDismiss': { id: TOAST_ID },
    /* onlyIfFocusDropped is always sent: true for the delayed
     * last-tab replacement, which takes focus only when it is
     * nowhere, false for an ordinary focus request. */
    'ui:focusAddress': { onlyIfFocusDropped: V.bool },
    /* The answer to a 'ui:find', and the same report when the page
     * changes under an open bar (a navigation, a reload, the page
     * rewriting itself): the tab it belongs to, the query that was
     * searched (echoed, so a result for older input is never shown
     * against newer input), the current match and the total, both
     * within the match cap, capped when the count is a lower
     * bound, and seeded when the query came from the page
     * selection on open rather than from the bar. */
    'ui:findResult': entry(
      {
        id: TAB_ID,
        query: V.str(C.MAX_FIND_QUERY),
        current: V.int(0, C.MAX_FIND_MATCHES),
        total: V.int(0, C.MAX_FIND_MATCHES),
        capped: V.bool,
        seeded: V.bool
      },
      function (msg) {
        return msg.current <= msg.total &&
          (msg.total > 0 || msg.current === 0);
      }
    ),
    /* Entries around the current one for the Back / Forward list,
     * nearest first; the current entry is marked.
     * id names the tab the entries belong to (null when none is
     * active), so an answer arriving after a tab switch is dropped
     * rather than shown over the new tab. Labels are addresses
     * without passwords, capped by the container; they are
     * untrusted text like a tab title. */
    'ui:historyEntries': {
      id: V.nullable(TAB_ID),
      direction: V.oneOf(['back', 'forward']),
      entries: V.list(V.obj({
        index: V.int(0, C.MAX_TAB_HISTORY_ENTRIES - 1),
        label: V.str(C.MAX_HISTORY_MENU_LABEL),
        title: V.str(C.MAX_HISTORY_TITLE),
        current: V.bool
      }), C.MAX_HISTORY_MENU_ENTRIES)
    },
    /* Address suggestions for the text of 'ui:addressInput', from
     * what is already on this device (bookmarks, closed tabs, open
     * tabs' history), each naming where it came from. The count
     * and the address and title caps are config's suggestion caps,
     * the ones the container offers within (suggestionsFor). */
    'ui:suggestions': {
      /* The text the list answers, echoed so a list for older input
       * is never shown against newer input. */
      text: V.str(C.MAX_SUGGESTION_QUERY),
      items: V.list(V.obj({
        url: V.str(C.MAX_SUGGESTION_URL),
        title: V.str(C.MAX_SUGGESTION_TITLE),
        source: V.oneOf(['Bookmark', 'Open tab history', 'Closed tab'])
      }), C.MAX_SUGGESTIONS)
    },
    /*
     * A shell shortcut pressed while focus was inside a tab's page,
     * forwarded by the container so it does exactly what the same
     * shortcut does with focus in the interface (ui/shortcuts.js):
     * the Alt-based chords, the Ctrl zoom and find chords and F3
     * listed there, and the mouse back / forward buttons.
     */
    'ui:shortcut': SHORTCUT,
    'ui:permissionRequest': PERMISSION_REQUEST,
    /* The requesting tab went away or moved on: withdraw the request. The
     * interface closes it without sending a decision. */
    'ui:permissionCancel': { id: PERMISSION_ID },
    /* The saved bookmarks, for the bookmarks bar: title and
     * address in list order, within the store's own caps. The
     * interface shows the title and names the address back in
     * 'ui:bookmark'; it never places the address where the
     * browser would load it directly. blocked names why the
     * list cannot be changed ('' while it can), so a form
     * whose save the container would refuse whole - the
     * folder form, which no answer message reaches - refuses
     * in the form with its draft standing instead. */
    'ui:bookmarks': {
      items: V.list(V.obj({
        kind: V.oneOf(['bookmark', 'folder']),
        id: V.str(64),
        url: V.str(C.MAX_STORED_URL),
        title: V.str(C.MAX_STORED_TITLE),
        parent: V.str(64)
      }), C.MAX_BOOKMARKS),
      blocked: V.str(C.MAX_TOAST_MESSAGE)
    },
    /* The star's popup: the bookmark it edits, named by
     * address, after the container added it or found it
     * standing; `added` tells the two apart, as a browser's
     * bubble titles them ("Bookmark added" / "Edit
     * bookmark"). The interface reads its name and folder
     * from 'ui:bookmarks'. */
    'ui:bookmarkPopup': {
      url: V.str(C.MAX_STORED_URL), added: V.bool
    },
    /* The answer to a bookmarks-bar edit ('ui:bookmark' with
     * action 'edit'): the edit form stands until this arrives,
     * so a refusal only the container can see - the saved list
     * unreadable, the new address bookmarked meanwhile, the
     * bookmark gone - is named in the form with the draft
     * standing, as on the Bookmarks page, instead of closing
     * the form over it. url names the bookmark as it stood,
     * address the one it stands under now (empty on a
     * refusal), and message the refusal (empty when the edit
     * landed), within the toast message cap. */
    'ui:bookmarkEditResult': entry(
      {
        url: V.str(C.MAX_STORED_URL),
        ok: V.bool,
        address: V.str(C.MAX_STORED_URL),
        message: V.str(C.MAX_TOAST_MESSAGE)
      },
      function (msg) {
        return msg.ok
          ? msg.address !== '' && msg.message === ''
          : msg.address === '' && msg.message !== '';
      }
    )
  };

  Y.uiMessages = Object.freeze({ FROM_UI: FROM_UI, FROM_CONTAINER: FROM_CONTAINER, SHORTCUT_ACTIONS: SHORTCUT_ACTIONS, SHORTCUT: SHORTCUT, TAB_ID: TAB_ID });
})(window);
