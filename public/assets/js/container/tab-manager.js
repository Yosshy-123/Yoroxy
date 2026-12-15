/*
 * TabManager: owns the tabs and their <iframe>s.
 *
 * - Every tab is a same-origin iframe inside #content. Inactive tabs stay
 *   alive (hidden with visibility, never display:none).
 * - The displayed URL / title / favicon / loading state of a tab is derived
 *   from the iframe's real location (all frames are same-origin).
 * - Navigations are described by descriptors from Yoroxy.url.resolve()
 *   (or a plain real URL string, or 'about:blank').
 *
 * Pinned tabs lead the list (tab-registry.js). Muting is by site:
 * the muted origins are held here for the life of the shell, a
 * tab's `muted` follows its current page's origin, and
 * tab-audio.js holds the tab's media elements muted and reports
 * whether it is audible. Zoom is by site too: the level for each
 * origin (and each internal page) is held here for the life of
 * the shell, a tab's `zoom` follows its current page, and the
 * level is applied to the tab's iframe alone, never to the
 * interface.
 *
 * Events: 'tabs' (list changed), 'active' (active tab changed),
 *         'update' (tab fields changed), 'limit' (the tab limit was
 *         reached), 'notice' (a page event the shell announces:
 *         fullscreen entered or left), 'truncated' (a history entry
 *         too long to reopen from its stored form),
 *         'focusAddress' (the last tab closed and its replacement is a New
 *         Tab page: focus belongs in the address bar).
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

  var Model = Y.tabModel;
  var Nav = Y.tabNavigation;
  var Favicon = Y.tabFavicon;
  var Poller = Y.tabSyncPoller;

  /*
   * opts: { content: HTMLElement, scramjet: container-scramjet instance }
   */
  function createTabManager(opts) {
    var content = opts.content;
    var registry = Y.tabRegistry.create();
    var tabs = registry.list(); // the live array, in tab-bar order
    var activeId = null;
    var seq = 0;
    var navSeq = 0;
    var handlers = {};
    var traversal = null; // created below, once its dependencies exist

    /* ----------------------------------------------------- pin / mute */
    var mutedOrigins = Object.create(null); // origin -> true, for this shell only
    var audio = Y.tabAudio.create({
      onChange: function (tab) { emit('update', tab); }
    });

    /* The origin a tab's displayed page belongs to, or null for an
     * internal or blank page. The displayed URL may be capped, but
     * the scheme and host sit at its start, so the origin parses. */
    function originOf(tab) {
      if (!tab || tab.kind !== 'web' || !tab.url) return null;
      try {
        var u = new URL(tab.url);
        return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
      } catch (err) {
        return null;
      }
    }

    /* Brings tab.muted in line with its site. Muting applies at
     * once, including to a page still loading; unmuting waits
     * until no load is in flight, so the page being left cannot
     * sound again while it is still showing. Returns whether the
     * state changed. */
    function syncMuted(tab) {
      var origin = originOf(tab);
      var want = !!(origin && mutedOrigins[origin]);
      if (want === tab.muted) return false;
      if (!want && (tab.pending || tab.loading)) return false;
      tab.muted = want;
      return true;
    }

    function setPinned(id, pinned) {
      if (registry.setPinned(id, pinned)) emit('tabs');
    }

    /* Mutes or unmutes the tab's site: every tab showing that
     * origin follows, and a tab that later opens it starts muted.
     * A tab with no site (internal, blank) cannot be muted. */
    function setMuted(tab, muted) {
      var origin = originOf(tab);
      if (!origin) return false;
      if (muted) mutedOrigins[origin] = true;
      else delete mutedOrigins[origin];
      tabs.forEach(function (t) {
        var changed = syncMuted(t);
        audio.scan(t);
        if (changed) emit('update', t);
      });
      return true;
    }

    /* ---------------------------------------------------------- zoom */
    /*
     * The zoom level per site, in percent, for this shell only:
     * keyed by the page's origin, and by internal page
     * ('yoroxy://settings' and its kin, one level per page, the
     * Settings sections sharing theirs). Nothing is written to
     * storage: a list of zoomed origins would name sites the user
     * visited, and saved pages are opt-in (Settings), so zoom
     * follows the site mute and lives in memory, gone when the
     * shell closes. The map is bounded, oldest first out, so a
     * long session cannot grow it without limit; a level of 100%
     * is the default and is not kept at all.
     */
    var MAX_ZOOM_SITES = 200;
    var zoomLevels = new Map(); // origin or yoroxy://page -> percent

    /* The zoom key of the page a tab shows (or is heading to: the
     * displayed fields name the destination while it loads, so the
     * page arrives at its level instead of reflowing after it
     * lands), or null for a blank page, which zooms at 100%. */
    function zoomKeyOf(tab) {
      if (!tab) return null;
      if (tab.kind === 'internal' && tab.internalName) {
        return 'yoroxy://' + tab.internalName;
      }
      return originOf(tab);
    }

    /* Applies the tab's level to its frame. The CSS zoom of the
     * iframe element is the browser's own page zoom for the
     * document inside it: its viewport shrinks or grows in CSS
     * pixels and media queries follow (devicePixelRatio follows
     * in Chromium; in Firefox it depends on the version), and
     * the frame's box in the shell does not move, so the
     * interface around it is not zoomed. */
    function applyZoom(tab) {
      var value = tab.zoom === 100 ? '' : String(tab.zoom / 100);
      if (tab.iframe.style.zoom !== value) tab.iframe.style.zoom = value;
    }

    /* Brings tab.zoom in line with its site. Returns whether the
     * level changed. */
    function syncZoom(tab) {
      var key = zoomKeyOf(tab);
      var want = (key && zoomLevels.get(key)) || 100;
      var changed = want !== tab.zoom;
      tab.zoom = want;
      applyZoom(tab);
      return changed;
    }

    /* A refresh can move a tab to another site (a load landing, a
     * page-started navigation, a traversal): the zoom follows in
     * the same step, so no update ever carries the old site's
     * level for the new page. Returns whether anything changed. */
    function refreshTab(tab) {
      var changed = Poller.refresh(tab, registry.rename);
      if (syncZoom(tab)) changed = true;
      return changed;
    }

    /* Zooms the tab's site one level in or out, or back to 100%
     * ('in' / 'out' / 'reset'): every tab showing that site
     * follows, and a tab that later opens it starts at the level.
     * A tab with no site and no internal page (blank) has nothing
     * to remember a level for and does not zoom. */
    function setZoom(tab, action) {
      var key = zoomKeyOf(tab);
      if (!key || !tab || tab.closed) return false;
      var current = zoomLevels.get(key) || 100;
      var next = action === 'reset' ? 100
        : Y.zoom.step(current, action === 'in' ? 1 : -1);
      if (next === 100) zoomLevels.delete(key);
      else {
        /* Re-inserted, so the bound evicts the site zoomed
         * longest ago, not the one just used. */
        zoomLevels.delete(key);
        zoomLevels.set(key, next);
        while (zoomLevels.size > MAX_ZOOM_SITES) {
          zoomLevels.delete(zoomLevels.keys().next().value);
        }
      }
      tabs.forEach(function (t) {
        if (syncZoom(t)) emit('update', t);
      });
      return true;
    }

    /* New media and page-started navigations fire no shell event:
     * re-read every tab's sound on the active-tab poll cadence.
     * The capture listeners tab-audio.js installs cover the gaps
     * for documents already seen. The zoom sync rides along as a
     * backstop: a page-started navigation to another site is
     * picked up by the poller, and this keeps the level right
     * even if that report is missed. */
    var audioTimer = setInterval(function () {
      if (document.hidden) return;
      tabs.forEach(function (tab) {
        var changed = syncMuted(tab);
        if (syncZoom(tab)) changed = true;
        audio.scan(tab);
        if (changed) emit('update', tab);
      });
    }, C.SYNC_ACTIVE_MS);

    /* ---------------------------------------------------------- events */
    function on(type, fn) {
      (handlers[type] = handlers[type] || []).push(fn);
    }
    function emit(type, payload) {
      (handlers[type] || []).slice().forEach(function (fn) {
        try { fn(payload); } catch (err) { console.error('[Yoroxy] handler failed', err); }
      });
    }

    /* ------------------------------------------------------------- proxy */
    /* Registration only: building the controller (and loading its transport)
     * is left to the caller's prewarm or the first web navigation. */
    function ensureSW() {
      var register = opts.scramjet.registerSW || opts.scramjet.ensure;
      return register.call(opts.scramjet);
    }

    /* ----------------------------------------------------------- lookups */
    var indexOf = registry.indexOf;
    var find = registry.find;
    var findByName = registry.findByName;
    var findInternal = registry.findInternal;
    var tabForWindow = registry.tabForWindow;
    var frameWindow = Y.tabRegistry.frameWindow;

    function getActive() {
      return find(activeId);
    }

    /* ---------------------------------------------------------- creating */

    /*
     * Closed tabs' iframe elements, kept for reuse. A Scramjet frame is bound
     * to its element and the controller offers no way to drop one, so a fresh
     * element per tab would accumulate frames without bound; reusing the
     * element reuses its frame. The total number of elements in existence -
     * live, pooled, and closed-but-not-yet-pooled while a navigation chain
     * settles - is capped at MAX_IFRAME_ELEMENTS: past it no new element is
     * made, and a tab that cannot be given one is not created, rather than
     * the element (and frame) count growing with tab churn.
     */
    var iframePool = [];
    var iframeElements = 0;
    var MAX_IFRAME_ELEMENTS = C.MAX_TABS * 2;

    /* The frame's browsing-context name: unique to this use of the element
     * and not guessable from the tab id, because a name is a navigation
     * target - a page that could name another tab's frame could navigate
     * it. The shell reads the name back from the element where it needs it
     * (a form target), so nothing else has to know it. */
    function frameName(id) {
      var suffix;
      try {
        var bytes = new Uint8Array(6);
        global.crypto.getRandomValues(bytes);
        suffix = Array.prototype.map.call(bytes, function (b) {
          return ('0' + b.toString(16)).slice(-2);
        }).join('');
      } catch (err) {
        suffix = Math.floor(Math.random() * 0xffffffff).toString(16);
      }
      return 'yoroxy-' + id + '-' + suffix;
    }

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
     * shell about (the settings schema's PERMISSION_FEATURES) is
     * delegated to this origin ('self': the proxied document's origin),
     * because the browser would otherwise refuse it before the page could
     * ask; whether a given site may actually use one is decided per
     * request by the shell's permission prompt (the patch intercepts the
     * APIs and asks through the bridge; see container.js), and the
     * browser's own prompt or picker may still follow. Six of the
     * intercepted features have no Permissions-Policy name -
     * notifications, credential-management, device-motion,
     * device-orientation, persistent-storage and device-enumeration -
     * so they are not written here at all and are controlled by the
     * patch's prompt alone. Fullscreen, clipboard-write,
     * picture-in-picture, autoplay and web-share are ordinary page
     * behaviour and are delegated without a prompt (the browser's own
     * gesture, share-sheet and autoplay rules still apply).
     * Everything else named here - the sensor readings, topics, ads
     * and similar features, which have no intercepted
     * request API to prompt on - is denied outright, spelled out feature
     * by feature: a feature left unnamed keeps its default delegation,
     * which for a same-origin document is 'self'.
     */
    var TAB_ALLOW = [
      "accelerometer 'none'", "ambient-light-sensor 'none'",
      "attribution-reporting 'none'", "autoplay 'self'",
      "bluetooth 'self'", "browsing-topics 'none'", "camera 'self'",
      "clipboard-read 'self'", "clipboard-write 'self'",
      "compute-pressure 'none'", "display-capture 'self'",
      "encrypted-media 'self'", "fullscreen 'self'",
      "gamepad 'self'", "geolocation 'self'", "gyroscope 'none'",
      "hid 'self'", "identity-credentials-get 'self'",
      "idle-detection 'self'", "interest-cohort 'none'",
      "join-ad-interest-group 'none'", "keyboard-map 'none'",
      "local-fonts 'self'", "magnetometer 'none'",
      "microphone 'self'", "midi 'self'", "otp-credentials 'self'",
      "payment 'self'", "picture-in-picture 'self'",
      "publickey-credentials-create 'self'",
      "publickey-credentials-get 'self'", "run-ad-auction 'none'",
      "screen-wake-lock 'self'", "serial 'self'",
      "shared-storage 'none'", "shared-storage-select-url 'none'",
      "speaker-selection 'self'", "storage-access 'self'",
      "usb 'self'", "web-share 'self'", "window-management 'self'",
      "xr-spatial-tracking 'self'"
    ].join('; ');

    function obtainIframe(id) {
      var iframe = iframePool.pop();
      if (!iframe) {
        if (iframeElements >= MAX_IFRAME_ELEMENTS) return null;
        iframe = document.createElement('iframe');
        iframeElements++;
      }
      iframe.__yoroxyReleased = false;
      iframe.style.zoom = '';
      iframe.className = 'tab-frame';
      iframe.name = frameName(id);
      /* Named after the page once it is known (tab-sync-poller.js). */
      iframe.title = 'Tab content';
      /* Deliberately not sandboxed: same-origin access is required. */
      iframe.setAttribute('allow', TAB_ALLOW);
      iframe.setAttribute('data-tab-id', id);
      iframe.removeAttribute('src');
      if (!iframe.__yoroxyLoadWired) {
        iframe.__yoroxyLoadWired = true;
        iframe.addEventListener('load', function () {
          var current = iframe.__yoroxyTab;
          if (current && !current.closed) onLoad(current);
        });
      }
      return iframe;
    }

    function releaseIframe(tab) {
      var iframe = tab.iframe;
      if (iframe.__yoroxyReleased) return; // one release per use of the element
      iframe.__yoroxyReleased = true;
      iframe.__yoroxyTab = null;
      iframe.style.zoom = '';
      iframe.classList.remove('is-active');
      iframe.removeAttribute('name');
      iframe.removeAttribute('data-tab-id');
      iframe.title = '';
      try { iframe.src = 'about:blank'; } catch (err) { /* ignore */ }
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      if (iframePool.length < C.MAX_TABS) iframePool.push(iframe);
      else iframeElements--; // discarded: it no longer counts against the cap
    }

    /*
     * The descriptor a tab may navigate to, re-checked and normalised at
     * this boundary: only known internal pages, blank, known error pages
     * and http(s) URLs. The result is always a fresh object carrying only
     * the fields of its kind, with strings capped and shapes checked, so
     * nothing a caller attached to the descriptor (an internal page's
     * "search" that is really a path, an error's oversized name) reaches
     * the frame. Normalising an already normalised descriptor returns an
     * equal one.
     */
    var MAX_ERROR_NAME_CHARS = 512;
    var ERROR_TYPES = { 'not-found': true, 'unsupported-scheme': true, 'credentials': true, 'sw-failed': true, 'invalid-address': true };
    var WEB_VIA = { url: true, host: true, search: true };

    /* An internal page's search ("?...") or hash ("#...") suffix, or ''.
     * Anything else is dropped: the suffix is appended to the page's path,
     * so it must not be able to become part of the path itself. */
    function internalSuffix(value, prefix) {
      if (typeof value !== 'string' || value.length > C.MAX_BRIDGE_URL ||
          value.charAt(0) !== prefix || /\s/.test(value)) return '';
      for (var i = 0; i < value.length; i++) {
        var code = value.charCodeAt(i);
        if (code < 0x20 || code === 0x7f) return '';
      }
      if (prefix === '?' && value.indexOf('#') !== -1) return '';
      return value;
    }

    function validateError(target) {
      var type = Object.prototype.hasOwnProperty.call(ERROR_TYPES, target.type)
        ? target.type : 'not-found';
      var desc = { kind: 'error', type: type };
      if (type === 'not-found') {
        desc.name = typeof target.name === 'string'
          ? Y.text.truncate(target.name, MAX_ERROR_NAME_CHARS) : '';
      } else if (type === 'unsupported-scheme') {
        var scheme = typeof target.scheme === 'string' ? target.scheme.toLowerCase() : '';
        desc.scheme = /^[a-z][a-z0-9+.-]{0,63}$/.test(scheme) ? scheme : '';
      } else if (typeof target.url === 'string' && target.url.length <= C.MAX_BRIDGE_URL) {
        try {
          var url = new URL(target.url);
          /* The error page shows this address and offers it as a retry:
           * a password in it is neither shown nor carried there. */
          if (url.protocol === 'http:' || url.protocol === 'https:') {
            desc.url = Y.url.stripPassword(url.href);
          }
        } catch (err) { /* no retry address */ }
      }
      return desc;
    }

    function validateTarget(target) {
      if (typeof target === 'string') {
        if (target === 'about:blank') return { kind: 'blank' };
        target = { kind: 'web', url: target, via: 'url' };
      }
      if (!target || typeof target !== 'object') return { kind: 'internal', name: 'newtab' };
      if (target.kind === 'internal') {
        if (!Object.prototype.hasOwnProperty.call(Model.INTERNAL_TITLES, target.name)) {
          return validateError({ type: 'not-found', name: String(target.name || '') });
        }
        var desc = { kind: 'internal', name: target.name };
        if (target.name === 'settings' && typeof target.path === 'string' &&
            Y.url.SETTINGS_SECTIONS &&
            Object.prototype.hasOwnProperty.call(
              Y.url.SETTINGS_SECTIONS, target.path)) {
          desc.path = target.path;
        }
        var search = internalSuffix(target.search, '?');
        var hash = internalSuffix(target.hash, '#');
        if (search) desc.search = search;
        if (hash) desc.hash = hash;
        return desc;
      }
      if (target.kind === 'blank') return { kind: 'blank' };
      if (target.kind === 'error') return validateError(target);
      if (target.kind === 'web') {
        try {
          var url = new URL(target.url);
          if (url.protocol === 'http:' || url.protocol === 'https:') {
            var via = Object.prototype.hasOwnProperty.call(WEB_VIA, target.via) ? target.via : 'url';
            return { kind: 'web', url: url.href, via: via };
          }
          return validateError({
            type: 'unsupported-scheme',
            scheme: url.protocol.replace(':', '')
          });
        } catch (err) {
          return { kind: 'error', type: 'not-found', name: '' };
        }
      }
      return { kind: 'internal', name: 'newtab' };
    }
    /*
     * o: { target, active = true, openerId, origin = 'user', name, index,
     *      history, favicon, faviconSource, title, pinned }
     *   history: a tab history snapshot to start from (duplicate); favicon
     *   and title are what the duplicate shows until its page loads
     * Returns the tab, or null when the tab limit is reached.
     */
    /* How many tabs may be open: the user's setting, within the hard
     * cap. Read fresh so a Settings change applies to the next tab;
     * lowering it below the open count closes nothing, it only stops
     * new tabs until enough are closed. */
    function tabLimit() {
      try {
        var value = Y.settings && Y.settings.load().maxTabs;
        if (typeof value === 'number' && isFinite(value)) {
          return Math.max(C.MIN_MAX_TABS, Math.min(C.MAX_TABS, Math.floor(value)));
        }
      } catch (err) { /* the default below */ }
      return C.DEFAULT_MAX_TABS;
    }

    function createTab(o) {
      o = o || {};
      if (tabs.length >= tabLimit()) {
        emit('limit');
        return null;
      }
      var id = 'tab-' + (++seq);
      var iframe = obtainIframe(id);
      if (!iframe) {
        /* The element cap above: every element is live or still settling
         * out of a closed tab. Reported like the tab limit, because
         * closing (or letting a closing tab settle) is what frees one. */
        emit('limit');
        return null;
      }

      var tab = Model.createTabRecord({ id: id, iframe: iframe, openerId: o.openerId, origin: o.origin, name: o.name, pinned: o.pinned });
      if (o.history) tab.history = Y.tabHistory.create(o.history); // a duplicate starts with its source's entries
      iframe.__yoroxyTab = tab;

      registry.insert(tab, o);
      content.appendChild(iframe);

      emit('tabs');
      navigate(tab, validateTarget(o.target || { kind: 'internal', name: 'newtab' }));
      if (syncMuted(tab) || syncZoom(tab)) emit('update', tab);
      if (tab.pendingKind === 'web') {
        if (typeof o.favicon === 'string' && /^data:image\//i.test(o.favicon) &&
            o.favicon.length <= C.MAX_FAVICON_DATA_URL) {
          tab.favicon = o.favicon;
          tab.faviconSource = typeof o.faviconSource === 'string' &&
            o.faviconSource.length <= C.MAX_BRIDGE_URL ? o.faviconSource : null;
        }
        if (typeof o.title === 'string' && o.title) {
          tab.title = Y.text.truncate(o.title, C.MAX_TAB_TITLE);
          tab.iframe.title = tab.title;
          if (tab.pending) tab.pendingTitle = tab.title;
        }
      }
      if (o.active !== false) activate(id);
      return tab;
    }

    /* -------------------------------------------------------- navigating */
    /* How long one async web navigation may hold the tab's chain. The
     * controller start behind it has its own budget
     * (container-scramjet.js CONTROLLER_TIMEOUT_MS) and fails first, with
     * the host discarded; this is the backstop behind that, so a stuck
     * start cannot stop every later navigation of the tab (or keep a
     * closed tab's iframe out of the pool) for good. */
    var WEB_NAV_TIMEOUT_MS =
      ((Y.containerScramjet && Y.containerScramjet.CONTROLLER_TIMEOUT_MS) || 15000) + 5000;

    var navCtx = {
      nextToken: function () { return ++navSeq; },
      /* Web navigations resolve the controller host asynchronously. They run
       * one at a time per tab, and a queued one whose tab has closed or moved
       * on to a newer navigation never loads at all. */
      navigateWeb: function (tab, url, token) {
        var run = function () {
          if (tab.closed || tab.navToken !== token) return null;
          return new Promise(function (resolve, reject) {
            var timer = setTimeout(function () {
              reject(new Error('proxy navigation timed out'));
            }, WEB_NAV_TIMEOUT_MS);
            var started;
            try {
              started = opts.scramjet.navigate(tab, url, function () {
                return !tab.closed && tab.navToken === token;
              });
            } catch (err) {
              clearTimeout(timer);
              reject(err);
              return;
            }
            Promise.resolve(started).then(function (value) {
              clearTimeout(timer);
              /* The load has been handed to the frame. Until this point a
               * load or same-document step in the tab is the page's own
               * navigation, and it supersedes this delayed one (onLoad,
               * watchNavigation, tab-sync-poller.js); from here, loads are
               * this navigation's outcome. This runs in a microtask after
               * the load starts, before any load or navigation event for
               * it can be delivered. */
              if (!tab.closed && tab.navToken === token) tab.navStartedToken = token;
              resolve(value);
            }, function (err) {
              clearTimeout(timer);
              reject(err);
            });
          });
        };
        var chain = (tab.webNavChain || Promise.resolve()).then(run, run);
        tab.webNavChain = chain.then(function () {}, function () {});
        return chain;
      },
      refresh: function (tab) { return refreshTab(tab); },
      /* A fragment step fires no load event, so it is recorded here. An
       * unchanged fragment records nothing unless a traversal is waiting to
       * settle on it. The step is remembered briefly so the navigation
       * event / poll reporting it does not record it again. */
      recordSameDocument: function (tab, changed) {
        if (!changed && tab.history.pendingIndex() === -1) return;
        Poller.recordNavigation(tab, 'push', 'note');
        try {
          var href = tab.iframe.contentWindow.location.href;
          tab.fragmentRecorded = {
            url: Y.tabHistory.storedKey(Poller.identityUrl(href)),
            at: performance.now()
          };
        } catch (err) { /* ignore */ }
      },
      emit: emit
    };

    function navigate(tab, target) {
      if (!tab || tab.closed) return;
      /* No target, or a descriptor that resolved to nothing, navigates
       * nowhere; anything else is normalised at this boundary. */
      if (!target || target.kind === 'none') return;
      tab.replaceNext = false;
      if (traversal) traversal.cancel(tab);
      var desc = validateTarget(target);
      /* Heading to a muted site mutes the tab before the page
       * loads, so its media cannot sound on the way in; leaving a
       * muted site unmutes only once the load lands (syncMuted). */
      if (desc.kind === 'web') {
        try {
          if (mutedOrigins[new URL(desc.url).origin]) tab.muted = true;
        } catch (err) { /* validateTarget already parsed it */ }
      }
      Nav.navigate(tab, desc, navCtx);
      if (syncZoom(tab)) emit('update', tab);
      audio.scan(tab);
    }

    function onFaviconChange(tab) {
      emit('update', tab);
    }

    /* ---------------------------------------------------------- syncing */
    function onLoad(tab) {
      if (tab.closed) return;
      var win = null;
      var href = '';
      try {
        win = tab.iframe.contentWindow;
        href = win.location.href;
      } catch (err) { /* ignore */ }

      /* the initial about:blank load that precedes our first navigation */
      if (tab.awaiting && href === 'about:blank' && !tab.wantBlank) return;

      /* A web navigation whose load has not been handed to the frame yet
       * (the controller is still starting) has not caused this load: the
       * page navigated itself, or a native traversal landed. That
       * navigation is the tab's current one, so the delayed shell
       * navigation is superseded - advancing the token makes its eventual
       * load a no-op instead of overwriting the page the user is now on -
       * and this load is recorded as the page-started load it is. */
      var delayedWebNav = tab.pending && tab.pendingKind === 'web' &&
        tab.navStartedToken !== tab.navToken;
      if (delayedWebNav) tab.navToken = ++navSeq;

      /* A load the shell itself started (address bar, Back / Forward, ...) is the
       * entry that navigation was for, even if the page then redirected itself
       * with location.replace before the load event: the browser calls that a
       * replacement, but of an entry the shell has not recorded yet. Only a
       * load the page started on its own is believed when it says "replace". */
      var startedByShell = !!tab.pending && !delayedWebNav;
      /* The page said its next load replaces it (a meta refresh, see
       * scramjet-patch.js): in a window that records no session history the
       * browser cannot tell. */
      var replaceAsked = tab.replaceNext;
      tab.replaceNext = false;
      var late = startedByShell ? null : tab.lateLoad;
      tab.lateLoad = null;
      tab.fragmentRecorded = null;

      tab.awaiting = false;
      tab.wantBlank = false;
      tab.loading = false;
      tab.loadState = tab.pendingInternal === 'error' ? 'failed' : 'loaded';
      tab.pending = null;
      tab.pendingKind = null;
      tab.pendingTitle = null;
      tab.pendingInternal = null;

      var doc = null;
      try { doc = win ? win.document : null; } catch (err) { /* ignore */ }
      if (win && doc && tab.listenedDocument !== doc) {
        /* Per-document listeners, attached once per document however many
         * load events it fires. */
        tab.listenedDocument = doc;
        try {
          win.addEventListener('pagehide', function () {
            if (tab.closed || tab.iframe.__yoroxyTab !== tab) return;
            tab.loading = true;
            tab.loadState = 'loading';
            tab.loadStarted = performance.now();
            emit('update', tab);
          });
        } catch (err) { /* ignore */ }
        try {
          doc.addEventListener('fullscreenchange', function () {
            if (tab.closed || tab.iframe.__yoroxyTab !== tab) return;
            emit('notice', {
              tab: tab,
              kind: doc.fullscreenElement ? 'fullscreen' : 'fullscreen-exit'
            });
          });
        } catch (err) { /* ignore */ }
        watchNavigation(tab, win);
      }

      var recordType = startedByShell ? 'push' : (replaceAsked ? 'replace' : undefined);
      var identityUrl = Poller.identityUrl(href);
      if (!startedByShell && tab.history.pendingIndex() !== -1 &&
          !tab.history.matchesPending(identityUrl)) {
        /* The page started this load itself while a same-document Back /
         * Forward step was still waiting to settle (the shell had not
         * loaded anything for the step yet). The step is abandoned and the
         * load is the new entry it is, not the step's outcome. A load of
         * the step's own URL is left to settle the step. */
        if (traversal) traversal.cancel(tab);
        recordType = 'push';
      } else if (late && late.url && !replaceAsked) {
        /* The load of a navigation that already timed out (see the poller):
         * it is still that navigation, so it pushes a new entry - or, when
         * it lands on the traversal target it was heading for, settles on
         * that entry, forward entries intact. */
        if (late.targetIndex !== -1 &&
            tab.history.matchesAt(late.targetIndex, identityUrl) &&
            tab.history.resumeTraversal(late.targetIndex)) {
          recordType = undefined;
        } else {
          recordType = 'push';
        }
      }
      Poller.recordNavigation(tab, recordType, 'load');
      if (tab.history.pendingIndex() === -1) clearNativeTraverse(tab);
      refreshTab(tab);
      syncMuted(tab);
      audio.scan(tab);
      Favicon.updateFaviconWithRetry(tab, onFaviconChange);
      emit('update', tab);
    }

    /* Same-document navigations (pushState, replaceState, hash links) fire no
     * load event; the document's Navigation API reports them. It is
     * per-document, so this runs again for every load. Without a Navigation
     * API the poller records them instead (tab.navigationEvents). */
    function watchNavigation(tab, win) {
      var nav = null;
      try { nav = win.navigation; } catch (err) { /* ignore */ }
      tab.navigationEvents = !!(nav && nav.addEventListener);
      if (!tab.navigationEvents) return;
      nav.addEventListener('currententrychange', function (event) {
        if (tab.closed) return;
        /* A same-document step confirmed while a shell web navigation is
         * still waiting for the controller (pushState, a hash link, a
         * native traversal landing) is not that navigation's doing: it
         * supersedes the delayed load, which must not overwrite it.
         * recordNavigation clears the pending state and records the step. */
        Poller.recordNavigation(tab, event.navigationType, 'event');
        if (tab.history.pendingIndex() === -1) clearNativeTraverse(tab);
        if (refreshTab(tab)) emit('update', tab);
      });
    }

    var pollerTimer = Poller.startSyncPoller(
      function () { return tabs; },
      function () { return activeId; },
      function (tab) { syncZoom(tab); emit('update', tab); },
      registry.rename
    );

    /* --------------------------------------------------------- operations */
    function activate(id) {
      var tab = find(id);
      if (!tab) return;
      var previous = find(activeId);
      activeId = id;
      if (previous && previous !== tab) previous.iframe.classList.remove('is-active');
      tab.iframe.classList.add('is-active');
      refreshTab(tab);
      emit('active', tab);
    }

    function focusTab(tab) {
      if (!tab || tab.closed) return;
      if (tab.internalName === 'newtab' || tab.pendingInternal === 'newtab') {
        emit('focusAddress');
        return;
      }
      try { tab.iframe.focus(); } catch (err) { /* ignore */ }
    }

    /* focusOpts.focus === false: the caller moves focus itself. */
    function close(id, focusOpts) {
      var tab = find(id);
      if (!tab) return;
      var wasActive = tab.id === activeId;
      var i = registry.remove(id);
      tab.closed = true;
      tab.navToken = ++navSeq; // invalidate any queued web navigation
      tab.lateLoad = null;
      tab.fragmentRecorded = null;
      if (traversal) traversal.cancel(tab);
      Favicon.cancelFavicon(tab);
      if (tab.webNavChain) {
        /* An in-flight navigation may still load into the element; pool it
         * only once that has settled (releaseIframe resets it). The chain
         * is time-bounded, so this cannot wait for good. */
        var iframe = tab.iframe;
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        iframe.__yoroxyTab = null;
        tab.webNavChain.then(function () { releaseIframe(tab); });
      } else {
        releaseIframe(tab);
      }

      if (tabs.length === 0) {
        activeId = null;
        createTab({ target: { kind: 'internal', name: 'newtab' }, active: true, origin: 'user' });
        emit('focusAddress');
        return;
      }
      emit('tabs');
      if (wasActive) {
        /* Focus was in the closed tab's frame; hand it to the tab that
         * takes its place instead of dropping it on the shell document. */
        var next = tabs[Math.min(i, tabs.length - 1)];
        activate(next.id);
        if (!focusOpts || focusOpts.focus !== false) focusTab(next);
      }
    }

    function move(id, toIndex) {
      if (registry.move(id, toIndex)) emit('tabs');
    }

    function duplicate(id) {
      var src = find(id);
      if (!src) return null;
      /* While a step is in flight the copy starts at its target, matching
       * the snapshot's effective position. */
      if (src.history.truncatedAt(-1) && !src.history.pendingUrl()) {
        /* The current address is stored truncated; a copy opened
         * from that form would show a different page. */
        emit('truncated', src);
        return null;
      }
      var desc = Y.tabTraversal.describeUrl(src.history.pendingUrl() || src.url);
      if (desc.kind === 'none') desc = { kind: 'internal', name: 'newtab' };
      /* The copy starts from the source's history (at its effective
       * position, document groupings intact) and shows its title and icon
       * until the page loads. It is not pinned, even when the source
       * is: the copy lands after the pinned tabs. A muted site's
       * copy is muted and a zoomed site's copy is zoomed, because
       * both belong to the site. */
      return createTab({
        target: desc,
        active: true,
        origin: 'user',
        index: indexOf(id) + 1,
        history: src.history.snapshot(),
        favicon: src.favicon,
        faviconSource: src.faviconSource,
        title: src.title
      });
    }

    function reload(tab) {
      if (!tab || tab.closed) return;
      var win = frameWindow(tab);
      if (!win) return;
      if (traversal) traversal.cancel(tab); // reloading supersedes a waiting step
      /* A web navigation still resolving the controller host must not
       * load over the reload: advancing the token invalidates it. */
      tab.navToken = ++navSeq;
      tab.lateLoad = null;
      tab.fragmentRecorded = null;
      tab.loading = true;
      tab.loadState = 'loading';
      tab.loadStarted = performance.now();
      try {
        win.location.reload();
      } catch (err) { /* the frame went away while closing: nothing to reload */ }
      emit('update', tab);
    }

    function stop(tab) {
      if (!tab || tab.closed) return;
      var win = frameWindow(tab);
      try { if (win) win.stop(); } catch (err) { /* ignore */ }
      /* A web navigation still resolving the controller host must not load
       * after Stop: advancing the token makes the queued run a no-op and
       * its completion stale. */
      tab.navToken = ++navSeq;
      tab.loading = false;
      tab.loadState = 'stopped';
      tab.pending = null;
      tab.pendingKind = null;
      tab.pendingTitle = null;
      tab.pendingInternal = null;
      tab.awaiting = false;
      tab.wantBlank = false;
      tab.replaceNext = false;
      tab.lateLoad = null;
      tab.fragmentRecorded = null;
      if (traversal) traversal.cancel(tab);
      refreshTab(tab);
      syncMuted(tab);
      audio.scan(tab);
      emit('update', tab);
    }

    /* Windows whose next history traversal the shell itself starts (a
     * same-document Back / Forward step): the patch must let that one run
     * natively instead of routing it back to the shell. */
    /* window -> the document the mark was made for. A mark is only honoured
     * in that document, and is cleared when the step settles, falls back or
     * times out (tab-traversal.js) and when the tab closes. */
    var nativeTraverseMarks = new WeakMap();
    function markNativeTraverse(tab) {
      var win = frameWindow(tab);
      if (!win) return;
      var doc = null;
      try { doc = win.document; } catch (err) { /* ignore */ }
      nativeTraverseMarks.set(win, doc);
    }
    function clearNativeTraverse(tab) {
      var win = frameWindow(tab);
      if (win) nativeTraverseMarks.delete(win);
    }
    function consumeNativeTraverse(win) {
      if (!nativeTraverseMarks.has(win)) return false;
      var doc = nativeTraverseMarks.get(win);
      nativeTraverseMarks.delete(win);
      try {
        return !doc || win.document === doc;
      } catch (err) {
        return false;
      }
    }

    traversal = Y.tabTraversal.create({
      navigate: function (tab, desc) { Nav.navigate(tab, desc, navCtx); },
      refresh: function (tab) { return refreshTab(tab); },
      emitUpdate: function (tab) { emit('update', tab); },
      markNativeTraverse: markNativeTraverse,
      clearNativeTraverse: clearNativeTraverse,
      onTruncated: function (tab) { emit('truncated', tab); },
      settle: function (tab) {
        try {
          var href = tab.iframe.contentWindow.location.href;
          /* Judged on the full URL in the history's stored form,
           * not the capped display form: a step to a URL past the
           * display cap has still landed when the frame is on it. */
          if (tab.history.matchesPending(Poller.identityUrl(href))) {
            Poller.recordNavigation(tab, undefined, 'poll');
          }
        } catch (err) { /* ignore */ }
      }
    });
    var traverse = traversal.traverse;

    return {
      on: on,
      ensureSW: ensureSW,
      createTab: createTab,
      navigate: navigate,
      activate: activate,
      close: close,
      move: move,
      setPinned: setPinned,
      setMuted: setMuted,
      setZoom: setZoom,
      duplicate: duplicate,
      reload: reload,
      stop: stop,
      back: function (tab) { traverse(tab, -1); },
      forward: function (tab) { traverse(tab, 1); },
      go: traverse,
      replaceNext: function (tab) { if (tab && !tab.closed) tab.replaceNext = true; },
      find: find,
      indexOf: indexOf,
      getTabs: function () { return tabs.slice(); },
      tabLimit: tabLimit,
      getActive: getActive,
      framePrefix: function (tab) { return opts.scramjet.ensureFrame(tab); },
      findByName: findByName,
      rename: registry.rename,
      findInternal: findInternal,
      tabForWindow: tabForWindow,
      consumeNativeTraverse: consumeNativeTraverse,
      noteHistory: function (tab, type) {
        if (!tab || tab.closed) return;
        Poller.noteHistory(tab, type);
        if (tab.history.pendingIndex() === -1) clearNativeTraverse(tab);
        if (refreshTab(tab)) emit('update', tab);
      },
      /* Stops the background poller. The tabs themselves are left as they are
       * (close them first if they should go): for a manager that is discarded,
       * such as in a test, so its interval does not keep running. */
      destroy: function () { clearInterval(pollerTimer); clearInterval(audioTimer); }
    };
  }

  Y.createTabManager = createTabManager;
})(window);
