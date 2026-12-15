/*
 * Tab data model: the initial shape of a tab record and the titles used for
 * internal pages. Pure data, no DOM work and no side effects. Every field a
 * tab ever carries is declared here (none is added implicitly later).
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  var INTERNAL_TITLES = {
    newtab: 'New Tab', history: 'History', bookmarks: 'Bookmarks',
    downloads: 'Downloads', settings: 'Settings', version: 'Version',
    error: 'Error'
  };
  /* Settings sub-page titles, by sub-path (yoroxy://settings/content). */
  var SETTINGS_TITLES = {
    appearance: 'Appearance - Settings', search: 'Search - Settings',
    content: 'Site settings - Settings',
    shortcuts: 'Keyboard shortcuts - Settings',
    reset: 'Reset - Settings'
  };

  /*
   * opts: { id, iframe, openerId, origin = 'user', name, pinned }
   * `iframe` is stored as given; creating it is the caller's job.
   */
  function createTabRecord(opts) {
    return {
      id: opts.id,
      kind: 'blank',
      internalName: null,
      url: 'about:blank',
      title: 'Loading…',
      favicon: null,
      loading: false,
      /* idle | loading | loaded | stopped | failed: how the last
       * load ended, for the interface's announcement */
      loadState: 'idle',
      openerId: opts.openerId || null,
      /* pinned tabs sit at the left (top in vertical layout) of the
       * strip, icon-only, ahead of every unpinned tab
       * (tab-registry.js keeps that order) */
      pinned: !!opts.pinned,
      /* the tab's site is muted (tab-manager.js holds the muted
       * origins; this is the derived state for the tab's current
       * page) and whether its media is playing sound (tab-audio.js) */
      muted: false,
      audible: false,
      /* the page zoom in percent (tab-manager.js holds the level
       * per site and per internal page; this is the derived state
       * for the tab's current page, one of config.js ZOOM_LEVELS) */
      zoom: 100,
      origin: opts.origin || 'user',
      name: opts.name || null,
      /* opener group the window name resolves in (tab-registry.js);
       * null until the registry insert or the bridge assigns one */
      groupId: null,
      iframe: opts.iframe,
      history: Y.tabHistory.create(),
      canGoBack: false,
      canGoForward: false,
      navigationEvents: false,
      replaceNext: false,
      pending: null,
      pendingKind: null,
      pendingTitle: null,
      pendingInternal: null,
      awaiting: true,
      wantBlank: false,
      loadStarted: 0,
      navToken: 0,
      /* token of the navigation that actually started loading, if any */
      navStartedToken: -1,
      faviconSource: null,
      /* the icon candidate set the source was chosen from, and the
       * candidates in it that definitely failed (tab-favicon.js) */
      faviconCandidateKey: null,
      faviconFailed: null,
      faviconToken: 0,
      /* in-flight favicon fetch: its AbortController, retry timer, attempt count */
      faviconAbort: null,
      faviconRetryTimer: null,
      faviconAttemptSource: null,
      faviconAttempts: 0,
      popupTimes: [],
      closed: false,
      /* document the load listeners were last attached to (identity guard) */
      listenedDocument: null,
      /* last favicon value sent to the interface, and its short id;
       * faviconSent is undefined when the next view must send the icon again */
      faviconSent: null,
      faviconId: null,
      /* change-detection keys of the last href the poller / refresh saw
       * (tab-sync-poller.js hrefKey), for skipping unchanged tabs */
      lastPolledHref: null,
      lastRefreshHref: null,
      /* last window.name the poller saw in the frame; a change is the
       * page renaming itself, which the registry must follow. Null
       * means the next name seen is adopted without a rename: the
       * initial iframe name, and a POST form's temporary window.name
       * and its restoration (bridge-proxy.js noteTempWindowName) */
      lastWindowName: null,
      /* serialises async web navigations; see tab-manager navCtx */
      webNavChain: null,
      /* generation of the latest Back / Forward step; stale native-traversal
       * timers and fallbacks check it before acting */
      traversalToken: 0,
      /* a shell-started navigation that timed out while still pending:
       * { url, targetIndex }, so its late load is recorded as the
       * navigation it was; null otherwise */
      lateLoad: null,
      /* the fragment step the shell just recorded itself, { url, at }: the
       * navigation event / poll reporting the same step must not record it
       * a second time */
      fragmentRecorded: null,
      /* set by the poller when a load runs past the loading timeout;
       * the shell consumes it to show the timeout notice once */
      loadTimeoutNotice: false,
      /* when page notices (clipboard, fullscreen, download) were
       * last shown for this tab, for rate limiting */
      noticeTimes: []
    };
  }

  Y.tabModel = { INTERNAL_TITLES: INTERNAL_TITLES, SETTINGS_TITLES: SETTINGS_TITLES, createTabRecord: createTabRecord };
})(window);
