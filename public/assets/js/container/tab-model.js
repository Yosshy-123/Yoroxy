/*
 * Tab data model: the initial shape of a tab record, the titles used for
 * internal pages, and the tab frame's Permissions-Policy inventory.
 * Pure data, no DOM work and no side effects. Every field a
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
   * The tab frame's Permissions-Policy delegation. A proxied page is a
   * same-origin document, so every feature whose default delegation is
   * 'self' would be available to it unless denied here; and the injected
   * shell document carries no Permissions-Policy header for the frame to
   * inherit, so the delegation is spelled out on the frame itself, on
   * both shell routes. On the direct route the container document's
   * Permissions-Policy header (src/server/security-headers.js) must
   * allow the same features for 'self', or the frame could not be
   * delegated them.
   *
   * Every powerful feature the Scramjet patch intercepts and asks the
   * shell about (config.js PERMISSION_FEATURES) is
   * delegated to this origin ('self': the proxied document's origin),
   * because the browser would otherwise refuse it before the page could
   * ask; whether a given site may actually use one is decided per
   * request by the shell's permission prompt (the patch intercepts the
   * APIs and asks through the bridge; see container.js), and the
   * browser's own prompt or picker may still follow. Seven of the
   * intercepted features have no Permissions-Policy name -
   * notifications, credential-management, device-motion,
   * device-orientation, persistent-storage, device-enumeration and
   * file-system-access -
   * so they are not written here at all and are controlled by the
   * patch's prompt alone. Fullscreen, clipboard-write,
   * picture-in-picture, autoplay and web-share are ordinary page
   * behaviour and are delegated without a prompt (the browser's own
   * gesture, share-sheet and autoplay rules still apply).
   * media-playback-while-not-visible is delegated the same way: a
   * background tab is a hidden frame here, so denying it stopped
   * the tab's media and it did not resume on return. The price is
   * that media in a hidden nested frame of a page also keeps
   * playing, as it does in an ordinary browser tab; the shell's
   * own hidden documents still deny it.
   * Everything else named here - the sensor readings, topics, ads
   * and similar features, which have no intercepted
   * request API to prompt on - is denied outright, spelled out feature
   * by feature. Deferred fetch is denied for a stronger reason:
   * the browser sends it itself, outside the service worker, so a
   * proxied page's fetchLater would go to the real URL directly;
   * no prompt could route it through the proxy. The client-hint
   * features (ch-*) are denied the same way: a site gets no
   * delegated hint headers, at the cost of the responsive-image
   * and user-agent hints a site could otherwise ask for (the user
   * agent string itself is unchanged). Cross-origin isolation is
   * denied too: a proxied document carries no COOP/COEP of its
   * own, so it cannot become cross-origin isolated either way,
   * and the denial only keeps that state from being delegated
   * into. The local-network features are denied so a page cannot
   * reach the visitor's own network around the proxy. A feature
   * left unnamed keeps its default delegation, which for a
   * same-origin document is 'self', so the inventory below is
   * spelled out rather than assumed, and the same inventory is
   * denied on the shell's own hidden documents
   * (container-scramjet.js, container.html) and in the
   * Permissions-Policy header (security-headers.js).
   */
  var TAB_ALLOW_ENTRIES = Object.freeze([
    "accelerometer 'none'", "ambient-light-sensor 'none'",
    "aria-notify 'none'", "attribution-reporting 'none'",
    "autoplay 'self'", "battery 'none'", "bluetooth 'self'",
    "browsing-topics 'none'", "camera 'self'",
    "captured-surface-control 'none'", "ch-device-memory 'none'",
    "ch-downlink 'none'", "ch-dpr 'none'", "ch-ect 'none'",
    "ch-prefers-color-scheme 'none'",
    "ch-prefers-reduced-motion 'none'",
    "ch-prefers-reduced-transparency 'none'", "ch-rtt 'none'",
    "ch-save-data 'none'", "ch-ua 'none'", "ch-ua-arch 'none'",
    "ch-ua-bitness 'none'", "ch-ua-form-factors 'none'",
    "ch-ua-full-version 'none'", "ch-ua-full-version-list 'none'",
    "ch-ua-high-entropy-values 'none'", "ch-ua-mobile 'none'",
    "ch-ua-model 'none'", "ch-ua-platform 'none'",
    "ch-ua-platform-version 'none'", "ch-ua-wow64 'none'",
    "ch-viewport-height 'none'", "ch-viewport-width 'none'",
    "ch-width 'none'", "clipboard-read 'self'",
    "clipboard-write 'self'", "compute-pressure 'none'",
    "cross-origin-isolated 'none'", "deferred-fetch 'none'",
    "deferred-fetch-minimal 'none'",
    "digital-credentials-create 'none'",
    "digital-credentials-get 'none'", "display-capture 'self'",
    "document-domain 'none'", "encrypted-media 'self'",
    "focus-without-user-activation 'none'", "fullscreen 'self'",
    "gamepad 'self'", "geolocation 'self'", "gyroscope 'none'",
    "hid 'self'", "identity-credentials-get 'self'",
    "idle-detection 'self'", "interest-cohort 'none'",
    "join-ad-interest-group 'none'", "keyboard-map 'none'",
    "language-detector 'none'", "language-model 'none'",
    "local-fonts 'self'", "local-network 'none'",
    "local-network-access 'none'", "loopback-network 'none'",
    "magnetometer 'none'",
    "media-playback-while-not-visible 'self'",
    "microphone 'self'", "midi 'self'", "navigation-override 'none'",
    "on-device-speech-recognition 'none'", "otp-credentials 'self'",
    "payment 'self'", "picture-in-picture 'self'",
    "private-aggregation 'none'",
    "private-state-token-issuance 'none'",
    "private-state-token-redemption 'none'", "proofreader 'none'",
    "publickey-credentials-create 'self'",
    "publickey-credentials-get 'self'", "rewriter 'none'",
    "run-ad-auction 'none'",
    "screen-wake-lock 'self'", "serial 'self'",
    "shared-autofill 'none'", "shared-storage 'none'",
    "shared-storage-select-url 'none'", "speaker-selection 'self'",
    "storage-access 'self'", "summarizer 'none'", "sync-xhr 'none'",
    "translator 'none'", "unload 'none'", "usb 'self'",
    "vertical-scroll 'none'", "web-app-installation 'none'",
    "web-share 'self'", "window-management 'self'",
    "writer 'none'",
    "xr-spatial-tracking 'self'"
  ]);
  var TAB_ALLOW = TAB_ALLOW_ENTRIES.join('; ');
  /* The inventory's feature names alone, for the shell's own hidden
   * documents to deny every one of them (container-scramjet.js
   * DENY_ALLOW). The inventory stands here, with the tab record,
   * because both readers load after this file in the container
   * bundle and neither may depend on the other. */
  var TAB_POLICY_FEATURES = Object.freeze(TAB_ALLOW_ENTRIES.map(
    function (entry) { return entry.split(' ')[0]; }));

  /*
   * opts: { id, iframe, openerId, origin = 'user', name, pinned,
   *         sandboxRestrictions }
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
      audibleUnknown: false,
      /* the page zoom in percent (tab-manager.js holds the level
       * per site and per internal page; this is the derived state
       * for the tab's current page, one of config.js ZOOM_LEVELS) */
      zoom: 100,
      origin: opts.origin || 'user',
      name: opts.name || null,
      /* the sandbox token lists this tab inherited from the
       * sandboxed document that opened it without
       * allow-popups-to-escape-sandbox (bridge-proxy.js), or
       * null: they stand over every document the tab shows,
       * as an auxiliary context's sandboxing flags do
       * (scramjet-patch.js boot) */
      sandboxRestrictions: opts.sandboxRestrictions || null,
      /* opener group the window name resolves in (tab-registry.js);
       * null until the registry insert or the bridge assigns one */
      groupId: null,
      /* when this tab claimed its current window name, in the
       * registry's claim order (tab-registry.js promotion) */
      nameClaimSeq: 0,
      iframe: opts.iframe,
      history: Y.tabHistory.create(),
      canGoBack: false,
      canGoForward: false,
      navigationEvents: false,
      /* when the page said its next load replaces it (meta refresh,
       * location.replace), on the monotonic clock; 0 for none. The
       * mark expires with the loading timeout (tab-manager.js) */
      replaceNextAt: 0,
      pending: null,
      /* the pending address is the capped form of a longer one
       * (tab-navigation.js): its whole form is not held here, so
       * nothing may reopen the capped form as the address */
      pendingUrlTruncated: false,
      /* the displayed address (url) is likewise the capped form
       * of a longer one (tab-sync-poller.js refresh): the view
       * marks it with an ellipsis (tab-view.js) */
      urlTruncated: false,
      pendingKind: null,
      pendingTitle: null,
      pendingInternal: null,
      /* origin of the page that asked for the pending navigation,
       * where one did (tab-navigation.js); the entry its landing
       * makes records it (tab-sync-poller.js) */
      pendingInitiatorOrigin: null,
      awaiting: true,
      wantBlank: false,
      loadStarted: 0,
      navToken: 0,
      /* token of the navigation that actually started loading, if any */
      navStartedToken: -1,
      /* token of the shell navigation that replaces the current
       * history entry when it lands (a window handle's
       * location.replace, routed through the shell so its landing
       * carries the shell load's identity); 0 for none. Judged by
       * equality with the landing load's token, so a superseded
       * mark can never attach to a later load. */
      replaceNavToken: 0,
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
      /* a POST form's temporary window.name set is armed
       * (bridge-proxy.js noteTempWindowName): the next set is
       * adopted without renaming the tab */
      tempWindowNameArmed: false,
      /* serialises async web navigations; see tab-manager navCtx */
      webNavChain: null,
      /* generation of the latest Back / Forward step; stale native-traversal
       * timers and fallbacks check it before acting */
      traversalToken: 0,
      /* whether this document's entries traverse natively, as a
       * landed native step proved (tab-sync-poller.js), and
       * whether a native step failed to land in it
       * (tab-traversal.js); a new document resets both
       * (tab-manager.js) */
      nativeTraversalWorks: false,
      nativeTraversalFails: false,
      /* a shell-started navigation that timed out while still pending:
       * { url, targetIndex, replaceToken }, so its late load is
       * recorded as the navigation it was, replacement intent
       * included while its token stands; null otherwise */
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
      noticeTimes: [],
      /* when navigation downloads were last recorded and announced
       * for this tab, and the last one noted { url, at } on the
       * monotonic clock (bridge-proxy.js noteNavigationDownload) */
      downloadNoteTimes: [],
      lastNavigationDownload: null,
      /* when script-started downloads were last saved for this
       * tab, for rate limiting (bridge-proxy.js saveDownload) */
      downloadTimes: [],
      /* origin the plaintext-fragment warning was last shown for
       * (bridge-proxy.js notify); once per tab and site */
      fragmentNoticeOrigin: null,
      /* the tab's top document has a beforeunload handler, as the
       * patch reported it (bridge-proxy.js noteBeforeUnload): closing
       * the tab asks first, and a navigation away from it may be
       * cancelled by the page */
      beforeUnload: false,
      /* the document that reported that handler, so a report made
       * while it was still parsing survives its own load event */
      beforeUnloadDoc: null,
      /* the pending navigation left a document with a beforeunload
       * handler, so it may have been cancelled and the old page may
       * still be the one showing */
      pendingBeforeUnload: false,
      /* the load that timed out had left such a document */
      loadTimeoutBeforeUnload: false,
      /* the document whose load the shell has recorded in the
       * tab's history (tab-sync-poller.js), and the document a
       * pushState during its load already recorded entries for,
       * so its load event records nothing a second time */
      recordedDoc: null,
      loadPushDoc: null,
      /* the load in flight is a reload of the current entry, so a
       * pushState during it adds to that entry instead of first
       * recording a new one */
      reloadLoad: false,
      /* the entry a load in flight lands on with its state
       * restored (a step across documents, a duplicate, a
       * reopen): { url, state }, read by the patch as the
       * document starts and by the load landing as a backstop;
       * null otherwise */
      restoreEntry: null,
      /* the shell is writing an entry's state back into the
       * document itself (tab-manager.js onLoad): the patch's
       * report of that replaceState is the shell's own and
       * records nothing */
      suppressHistoryNote: false,
      /* the document a pending load has committed as
       * (tab-sync-poller.js recordCommittedLoad), so a step
       * inside it can tell that load from a later one still on
       * its way; null otherwise */
      committedLoadDoc: null,
      /* a traversal the page itself started is being taken
       * (history.back / forward / go through the bridge): an
       * in-place move for it waits a task, as a native
       * traversal lands after the call returns, so a
       * pushState / replaceState in the same tick is still
       * made from the entry being left */
      pageTraversalCall: false,
      /* focus is owed to the load in flight (focusTab while the
       * page was loading): the landing pays it (tab-manager.js) */
      focusOnLoad: false,
      /* session-storage entries copied from the tab this one was
       * duplicated from, waiting for the prefix they land under
       * ({ fromPrefix, entries }), or null (container-scramjet.js) */
      pendingSessionEntries: null,
      /* the proxied-URL prefix this tab stands under, naming its
       * session-storage namespace, or null before its first
       * proxied document (container-scramjet.js) */
      sessionPrefix: null,
      /* earlier prefixes whose session-storage entries have not
       * all landed under sessionPrefix yet, named so they are
       * landed or forgotten with the tab (container-scramjet.js) */
      sessionStalePrefixes: [],
      /* the opaque storage namespace of this tab's top
       * document while it stands sandbox-restricted, or null:
       * minted on the record (scramjet-patch.js, or
       * container-scramjet.js as a copied session lands) so a
       * duplicate, child or reopen - a new record - clones
       * the session entries under a namespace of its own and
       * never shares this tab's local storage, and a pooled
       * element's next tab inherits neither */
      sandboxNamespace: null,
      /* the closed-tab snapshot this tab's close is standing
       * under (container.js snapshotTab), or null: the
       * element's release refreshes its session entries after
       * the document's pagehide writes, before they are
       * forgotten (tab-manager.js releaseIframe) */
      closedSnapshot: null
    };
  }

  /* The pending navigation's fields, cleared together wherever a
   * load settles, stops or times out. */
  function clearPending(tab) {
    tab.pending = null;
    tab.pendingUrlTruncated = false;
    tab.pendingKind = null;
    tab.pendingTitle = null;
    tab.pendingInternal = null;
    tab.pendingInitiatorOrigin = null;
    tab.pendingBeforeUnload = false;
  }

  Y.tabModel = { INTERNAL_TITLES: INTERNAL_TITLES, SETTINGS_TITLES: SETTINGS_TITLES, createTabRecord: createTabRecord, clearPending: clearPending, TAB_ALLOW: TAB_ALLOW, TAB_POLICY_FEATURES: TAB_POLICY_FEATURES };
})(window);
