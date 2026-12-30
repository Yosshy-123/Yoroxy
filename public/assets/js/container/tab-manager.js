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
 *         'update' (tab fields changed), 'load' (a load landed:
 *         { tab, token, shellStarted, failed } - token names the
 *         navigation standing when it landed, shellStarted whether
 *         that navigation is the load that landed, failed whether
 *         it landed on an error page), 'limit' (the tab limit was
 *         reached), 'notice' (a page event the shell announces:
 *         fullscreen entered or left), 'truncated' (a history entry
 *         too long to reopen from its stored form),
 *         'focusAddress' (the last tab closed and its replacement is a New
 *         Tab page: focus belongs in the address bar; with
 *         { onlyIfFocusDropped: true } when the replacement was
 *         made late by a retry, so focus is taken only when it is
 *         nowhere).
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
    /* Documents carrying the per-document load listeners, each
     * with the tab it currently belongs to: attached once per
     * document, however often it loads or whichever tab a pooled
     * frame element carries it into (see onLoad). */
    var listenedDocuments = new WeakMap();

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

    /* The frame prefix a document address stands under
     * ({PROXY_PREFIX}{controllerId}/{frameId}/, common/url-utils.js),
     * or null when the address is in no proxied form. Judged on
     * the address as it stands, never on a prefix cached before
     * a controller generation change. */
    function proxiedPrefixOf(href) {
      try {
        var pathname = new URL(href).pathname;
        if (pathname.indexOf(C.PROXY_PREFIX) !== 0) return null;
        var parts = pathname.split('/');
        /* ['', controllerId, frameId, encoded] for '/sj/...':
         * the prefix is the first three segments and the slash
         * behind them, whatever PROXY_PREFIX's own segments. */
        var prefixSegments = C.PROXY_PREFIX.split('/').length - 1;
        if (parts.length <= prefixSegments + 2 ||
            !parts[prefixSegments] || !parts[prefixSegments + 1]) {
          return null;
        }
        return parts.slice(0, prefixSegments + 2).join('/') + '/';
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
      if (!want && (tab.pending || tab.loadState === 'loading')) return false;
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
      var timedOutBefore = tab.loadTimeoutNotice;
      var changed = Poller.refresh(tab, registry.rename);
      /* A load that just timed out settles on whatever document
       * stands: its icon is read again, as at a load landing or
       * a Stop, instead of the page being left keeping its icon
       * on a tab that now stands elsewhere (or nowhere). */
      if (!timedOutBefore && tab.loadTimeoutNotice) {
        Favicon.updateFavicon(tab, onFaviconChange,
          faviconFramePrefix, faviconFetchProxied);
      }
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
     * re-read a tab's sound on the sync poller's cadence - the
     * active tab every SYNC_ACTIVE_MS, the others every
     * SYNC_BACKGROUND_MS. The capture listeners tab-audio.js
     * installs cover the gaps for documents already seen, so a
     * background tab's media starting is still muted and
     * reported at once; the timer is the backstop for what no
     * event names. The zoom sync rides along as a backstop: a
     * page-started navigation to another site is picked up by
     * the poller, and this keeps the level right even if that
     * report is missed. */
    var audioTick = 0;
    var audioRatio = Math.max(1,
      Math.round(C.SYNC_BACKGROUND_MS / C.SYNC_ACTIVE_MS));
    var audioTimer = setInterval(function () {
      if (document.hidden) return;
      audioTick++;
      var background = audioTick % audioRatio === 0;
      tabs.forEach(function (tab) {
        if (tab.id !== activeId && !background) return;
        var changed = syncMuted(tab);
        if (syncZoom(tab)) changed = true;
        audio.scan(tab);
        if (changed) emit('update', tab);
      });
    }, C.SYNC_ACTIVE_MS);

    /* Site data was deleted for a host (or, with no host, for
     * every site): the zoom level and mute this shell remembers
     * for it go too, or they would stand as a "visited before"
     * signal the deletion claimed to remove. Internal pages'
     * zoom levels are not site data and stand. Tabs showing the
     * site follow at once, as setMuted/setZoom make them. */
    function forgetSite(host) {
      function namesHost(origin) {
        if (!host) return true;
        try { return new URL(origin).hostname === host; }
        catch (err) { return false; }
      }
      Object.keys(mutedOrigins).forEach(function (origin) {
        if (namesHost(origin)) delete mutedOrigins[origin];
      });
      Array.from(zoomLevels.keys()).forEach(function (key) {
        if (key.indexOf('yoroxy://') !== 0 && namesHost(key)) {
          zoomLevels.delete(key);
        }
      });
      tabs.forEach(function (t) {
        var changed = syncMuted(t);
        if (syncZoom(t)) changed = true;
        audio.scan(t);
        if (changed) emit('update', t);
      });
    }

    /* ---------------------------------------------------------- events */
    function on(type, fn) {
      (handlers[type] = handlers[type] || []).push(fn);
    }
    function emit(type, payload) {
      (handlers[type] || []).slice().forEach(function (fn) {
        try { fn(payload); } catch (err) { console.error('[Yoroxy] handler failed: ' + (err && err.name || 'Error')); }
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
    /* The last tab closed and its replacement could not be made
     * (every element was still settling out of a closed tab):
     * the next element to return to the pool retries it, so the
     * shell is never left with no tab for good. */
    var replacementPending = false;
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
      iframe.setAttribute('allow', Model.TAB_ALLOW);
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
      iframe.style.zoom = '';
      iframe.classList.remove('is-active');
      iframe.removeAttribute('name');
      iframe.removeAttribute('data-tab-id');
      iframe.title = '';
      /* The document is torn down first, so a session write
       * its pagehide handler makes as the tab closes stands
       * before the capture below - where the close already
       * removed the element (an in-flight navigation chain),
       * that write stands from the removal. The closed-tab
       * snapshot then takes the session as it finally stands,
       * pagehide writes included, and only then is it
       * forgotten: the tab's session storage dies with the
       * tab, its entries standing under the frame prefix
       * bound to this element, and left standing they would
       * resurrect in the unrelated tab that reuses the
       * element from the pool (container-scramjet.js
       * forgetSession). */
      try { iframe.src = 'about:blank'; } catch (err) { /* ignore */ }
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      if (tab.closedSnapshot && opts.scramjet.snapshotSession) {
        tab.closedSnapshot.sessionEntries =
          opts.scramjet.snapshotSession(tab);
      }
      if (opts.scramjet.forgetSession) opts.scramjet.forgetSession(tab);
      iframe.__yoroxyTab = null;
      if (iframePool.length < C.MAX_TABS) iframePool.push(iframe);
      else iframeElements--; // discarded: it no longer counts against the cap
      if (replacementPending) {
        replacementPending = false;
        if (tabs.length === 0) {
          if (createTab({ target: { kind: 'internal', name: 'newtab' }, active: true, origin: 'user' })) {
            /* Late: the user may have moved on (opened the
             * drawer, say) since the last tab closed, so this
             * takes focus only when it was dropped. */
            emit('focusAddress', { onlyIfFocusDropped: true });
          } else {
            replacementPending = true;
          }
        }
      }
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
            Y.url.SETTINGS_SECTIONS.indexOf(target.path) !== -1) {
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
            var webDesc = { kind: 'web', url: url.href, via: via };
            /* The origin of the page that asked for this
             * navigation, where one did: its cookies are judged
             * as a browser judges a navigation that page started,
             * not an address-bar one. Only an http(s) origin
             * stands, in its canonical form. */
            if (typeof target.initiatorOrigin === 'string') {
              try {
                var initiator = new URL(target.initiatorOrigin);
                if (initiator.protocol === 'http:' ||
                    initiator.protocol === 'https:') {
                  webDesc.initiatorOrigin = initiator.origin;
                }
              } catch (err) { /* no initiator stands */ }
            }
            /* The asking document as this navigation's
             * referrer source, where the bridge decoded one,
             * and its sandbox opacity: only this load carries
             * them - a history step back to the entry names
             * the initiator alone, as a browser's does. */
            if (typeof target.referrerUrl === 'string') {
              try {
                var referrer = new URL(target.referrerUrl);
                if (referrer.protocol === 'http:' ||
                    referrer.protocol === 'https:') {
                  webDesc.referrerUrl = referrer.href;
                }
              } catch (err) { /* no referrer stands */ }
            }
            if (target.opaqueInitiator === true) {
              webDesc.opaqueInitiator = true;
            }
            return webDesc;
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
     *      history, favicon, faviconSource, title, pinned,
     *      sandboxRestrictions, sessionFrom, sessionEntries }
     *   history: a tab history snapshot to start from (duplicate); favicon
     *   and title are what the duplicate shows until its page loads
     *   sessionFrom: the tab whose session storage this tab starts
     *   with a copy of, as a browser clones it for a duplicate or
     *   an auxiliary tab (window.open, a _blank link or form);
     *   sessionEntries: such a copy already taken
     *   (container-scramjet.js snapshotSession), for a reopened tab
     * Returns the tab, or null when the tab limit is reached.
     */
    /* How many tabs may be open: the user's setting. Loading the
     * settings already clamps it to its range (settings/schema.js),
     * so it is read as it stands. Read fresh so a Settings change
     * applies to the next tab; lowering it below the open count
     * closes nothing, it only stops new tabs until enough are
     * closed. */
    function tabLimit() {
      return Y.settings.load().maxTabs;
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

      var tab = Model.createTabRecord({ id: id, iframe: iframe, openerId: o.openerId, origin: o.origin, name: o.name, pinned: o.pinned, sandboxRestrictions: o.sandboxRestrictions });
      if (o.history) {
        tab.history = Y.tabHistory.create(o.history); // a duplicate starts with its source's entries
        /* The entry it starts on, with its state: the first
         * document loads onto that entry, not a new one. */
        var startIndex = tab.history.committedIndex();
        var startUrls = o.history.urls || [];
        if (startIndex >= 0 && startUrls.length) {
          tab.restoreEntry = {
            url: tab.history.snapshot().urls[startIndex],
            state: tab.history.restoreState()
          };
        }
      }
      iframe.__yoroxyTab = tab;
      /* The session-storage copy this tab starts with, taken
       * now - the source tab may close or move on before this
       * tab's first load - and written into this tab's frame
       * namespace before that load where the frame already
       * stands; where no controller stands yet it stays
       * pending and the first web load (or form target) adopts
       * it (container-scramjet.js adoptSession). An internal
       * page reads no session storage, so no frame is made
       * for one: the copy lands at its first web load. */
      tab.pendingSessionEntries = o.sessionEntries ||
        (o.sessionFrom && opts.scramjet.snapshotSession
          ? opts.scramjet.snapshotSession(o.sessionFrom) : null);
      var target = validateTarget(o.target || { kind: 'internal', name: 'newtab' });

      registry.insert(tab, o);
      content.appendChild(iframe);
      if (tab.pendingSessionEntries &&
          (target.kind === 'web' || target.kind === 'blank') &&
          opts.scramjet.ensureFrame && opts.scramjet.adoptSession) {
        var prefix = null;
        try { prefix = opts.scramjet.ensureFrame(tab); }
        catch (err) { /* no frame stands; the copy stays pending */ }
        if (prefix) opts.scramjet.adoptSession(tab, prefix);
      }

      emit('tabs');
      navigate(tab, target);
      if (syncMuted(tab) || syncZoom(tab)) emit('update', tab);
      if (tab.pendingKind === 'web') {
        if (typeof o.favicon === 'string' && /^data:image\//i.test(o.favicon) &&
            o.favicon.length <= C.MAX_FAVICON_DATA_URL) {
          tab.favicon = o.favicon;
          tab.faviconSource = typeof o.faviconSource === 'string' &&
            o.faviconSource.length <= C.MAX_BRIDGE_URL ? o.faviconSource : null;
        }
        if (typeof o.title === 'string' && o.title) {
          tab.title = Y.text.truncate(
            Y.text.stripControlBidi(o.title).trim(), C.MAX_TAB_TITLE);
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
      Y.containerScramjet.CONTROLLER_TIMEOUT_MS + 5000;

    var navCtx = {
      nextToken: function () { return ++navSeq; },
      /* Web navigations resolve the controller host asynchronously. They run
       * one at a time per tab, and a queued one whose tab has closed or moved
       * on to a newer navigation never loads at all. */
      navigateWeb: function (tab, url, token, initiatorOrigin, referrer) {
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
              }, initiatorOrigin, referrer);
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
      recordSameDocument: function (tab, changed, replace) {
        if (!changed && tab.history.pendingIndex() === -1) return;
        /* This report is the shell's own fragment step completing,
         * and it reads the frame's URL as it stands: when the step
         * became a document load instead (the proxied form of a
         * fragment-only address is a different path, so the load
         * is still on its way), the frame still shows the page
         * being left. Recording that URL would push it as a new
         * entry, cancel a traversal in flight and drop its
         * forward entries, and the load would then push its own
         * entry over the step. Only a frame that has actually
         * moved - onto the traversal's entry, or off the current
         * one - is recorded here; a load still on its way is
         * recorded by its load event. */
        var identity = null;
        try {
          identity = Poller.identityUrl(tab.iframe.contentWindow.location.href);
        } catch (err) { /* ignore */ }
        if (!identity) return;
        if (tab.history.pendingIndex() !== -1) {
          if (!tab.history.matchesPending(identity)) return;
        } else if (changed && tab.history.matchesCurrent(identity)) {
          return;
        }
        Poller.recordNavigation(tab, replace ? 'replace' : 'push', 'note');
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

    /* opts.replace: the load replaces the tab's current history
     * entry when it lands (tab-navigation.js). */
    function navigate(tab, target, opts) {
      if (!tab || tab.closed) return;
      /* No target, or a descriptor that resolved to nothing, navigates
       * nowhere; anything else is normalised at this boundary. */
      if (!target || target.kind === 'none') return;
      tab.replaceNextAt = 0;
      tab.reloadLoad = false;
      tab.committedLoadDoc = null;
      if (traversal) traversal.cancel(tab);
      var desc = validateTarget(target);
      if (tab.restoreEntry && desc.kind === 'web' &&
          Y.tabHistory.storedKey(desc.url) !==
            Y.tabHistory.storedKey(tab.restoreEntry.url)) {
        tab.restoreEntry = null;
      }
      /* Heading to a muted site mutes the tab before the page
       * loads, so its media cannot sound on the way in; leaving a
       * muted site unmutes only once the load lands (syncMuted). */
      if (desc.kind === 'web') {
        try {
          if (mutedOrigins[new URL(desc.url).origin]) tab.muted = true;
        } catch (err) { /* validateTarget already parsed it */ }
      }
      Nav.navigate(tab, desc, navCtx, opts);
      if (syncZoom(tab)) emit('update', tab);
      audio.scan(tab);
    }

    function onFaviconChange(tab) {
      emit('update', tab);
    }

    /* The tab frame's proxied-URL prefix, for the shell's own
     * favicon fetch (tab-favicon.js). */
    function faviconFramePrefix(tab) {
      return opts.scramjet.ensureFrame(tab);
    }

    /* Fetches a proxied address for the favicon from the
     * controller host document, which the service worker
     * controls; this document is not controlled in the
     * launcher's about:blank window, so its own fetch of a
     * proxied address never reaches the worker there. */
    function faviconFetchProxied(path, signal, credentials) {
      if (opts.scramjet.fetchProxied) {
        return opts.scramjet.fetchProxied(path, signal, credentials);
      }
      return global.fetch(path, {
        signal: signal || undefined,
        credentials: credentials || undefined
      });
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

      /* The prefix this document stands under names the tab's
       * session-storage namespace: recorded for a load the
       * shell did not start (a page-started navigation, a form
       * post), whose prefix no navigate() adopted, and a copied
       * session still pending lands there. A prefix the tab
       * already stands under a different one from is left to
       * the next shell load's adopt, which moves the entries
       * before that load reads them. */
      var landedPrefix = proxiedPrefixOf(href);
      if (landedPrefix && opts.scramjet.adoptSession) {
        if (tab.pendingSessionEntries) {
          opts.scramjet.adoptSession(tab, landedPrefix);
        } else if (!tab.sessionPrefix) {
          tab.sessionPrefix = landedPrefix;
        }
      }

      /* A web navigation whose load has not been handed to the frame yet
       * (the controller is still starting) has not caused this load: the
       * page navigated itself, or a native traversal landed. That
       * navigation is the tab's current one, so the delayed shell
       * navigation is superseded - advancing the token makes its eventual
       * load a no-op instead of overwriting the page the user is now on -
       * and this load is recorded as the page-started load it is. */
      var delayedWebNav = tab.pending && tab.pendingKind === 'web' &&
        tab.navStartedToken !== tab.navToken;
      /* The navigation standing as this load lands, captured
       * before a delayed navigation is superseded below: with
       * startedByShell it is the landing's identity, the one
       * thing a listener may bind to this load by (the
       * postMessage guard's redirect learning does). */
      var landingToken = tab.navToken;
      if (delayedWebNav) tab.navToken = ++navSeq;

      /* A load the shell itself started (address bar, Back / Forward, ...) is the
       * entry that navigation was for, even if the page then redirected itself
       * with location.replace before the load event: the browser calls that a
       * replacement, but of an entry the shell has not recorded yet. The one
       * shell load that replaces is the one asked to (a window handle's
       * location.replace, replaceNavToken naming its token). Only a
       * load the page started on its own is believed when it says "replace". */
      var startedByShell = !!tab.pending && !delayedWebNav;
      var shellReplace = startedByShell &&
        tab.replaceNavToken === landingToken;
      tab.replaceNavToken = 0;
      var landingFailed = tab.pendingInternal === 'error';
      /* The page said its next load replaces it (a meta refresh, see
       * scramjet-patch.js): in a window that records no session history the
       * browser cannot tell. */
      /* The mark names the load that was about to start when it
       * was made; a load arriving after that load's timeout is a
       * different navigation and does not inherit it. */
      var replaceAsked = !!tab.replaceNextAt &&
        performance.now() - tab.replaceNextAt < C.LOADING_TIMEOUT_MS;
      tab.replaceNextAt = 0;
      var late = startedByShell ? null : tab.lateLoad;
      tab.lateLoad = null;
      tab.fragmentRecorded = null;

      tab.awaiting = false;
      tab.wantBlank = false;
      tab.loadState = tab.pendingInternal === 'error' ? 'failed' : 'loaded';
      /* A new document stands: its beforeunload handler, if any, is
       * reported by its own patch. Not reset when a navigation
       * starts - a cancelled one leaves the old handler in place.
       * A report from this very document, made while it was still
       * parsing, stands: only another document's report is cleared. */
      var loadedDoc = null;
      try { loadedDoc = win ? win.document : null; } catch (err) { /* ignore */ }
      if (!loadedDoc || tab.beforeUnloadDoc !== loadedDoc) {
        tab.beforeUnload = false;
        tab.beforeUnloadDoc = null;
      }
      Model.clearPending(tab);

      var doc = null;
      try { doc = win ? win.document : null; } catch (err) { /* ignore */ }
      if (win && doc) {
        var listened = listenedDocuments.get(doc);
        if (listened) {
          /* The same document again (a load it fired twice, a
           * return to it, a pooled element carrying it into a new
           * tab): the listeners it already carries now name this
           * tab, and no second set is attached. */
          listened.tab = tab;
          tab.navigationEvents = listened.navigationEvents;
        } else {
          listened = { tab: tab, navigationEvents: false };
          listenedDocuments.set(doc, listened);
          try {
            win.addEventListener('pagehide', function () {
              var owner = listened.tab;
              if (!owner || owner.closed ||
                  owner.iframe.__yoroxyTab !== owner) return;
              owner.loadState = 'loading';
              owner.loadStarted = performance.now();
              emit('update', owner);
            });
            /* A document restored from the back/forward cache
             * fires pageshow, not load: without this the loading
             * state its pagehide set stands until the loading
             * timeout calls it failed. Only a persisted restore
             * with no navigation pending is settled here - an
             * ordinary pageshow follows its load event, which
             * has already settled the tab, and a pending
             * navigation's landing is still its own to record.
             * Whether these frames are cache-eligible at all is
             * not measured; where they are not, this never
             * fires persisted and changes nothing. */
            win.addEventListener('pageshow', function (event) {
              var owner = listened.tab;
              if (!event.persisted || !owner || owner.closed ||
                  owner.iframe.__yoroxyTab !== owner) return;
              if (owner.pending || owner.loadState !== 'loading') return;
              owner.loadState = 'loaded';
              refreshTab(owner);
              emit('update', owner);
            });
          } catch (err) { /* ignore */ }
          try {
            doc.addEventListener('fullscreenchange', function () {
              var owner = listened.tab;
              if (!owner || owner.closed ||
                  owner.iframe.__yoroxyTab !== owner) return;
              emit('notice', {
                tab: owner,
                kind: doc.fullscreenElement ? 'fullscreen' : 'fullscreen-exit'
              });
            });
          } catch (err) { /* ignore */ }
          watchNavigation(tab, win, listened);
        }
      }

      var recordType = shellReplace ? 'replace'
        : startedByShell ? 'push' : (replaceAsked ? 'replace' : undefined);
      if (startedByShell && tab.restoreEntry && tab.pending &&
          Y.tabHistory.storedKey(tab.pending) ===
            Y.tabHistory.storedKey(tab.restoreEntry.url) &&
          tab.history.pendingIndex() === -1) {
        /* A duplicate or reopen whose first document replaced
         * itself before its load event lands over the entry it
         * started from, not past it. */
        recordType = 'replace';
      }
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
         * it is still that navigation, so it pushes a new entry - or
         * replaces the current one, when it was asked to and its
         * token still stands - or, when it lands on the traversal
         * target it was heading for, settles on that entry, forward
         * entries intact. */
        if (late.targetIndex !== -1 &&
            tab.history.matchesAt(late.targetIndex, identityUrl) &&
            tab.history.resumeTraversal(late.targetIndex)) {
          recordType = undefined;
        } else {
          recordType = late.replaceToken &&
            late.replaceToken === landingToken ? 'replace' : 'push';
        }
      }
      /* A new document: whether its entries can be traversed
       * natively is not yet known, whatever the last document did. */
      tab.nativeTraversalWorks = false;
      tab.nativeTraversalFails = false;
      Poller.recordNavigation(tab, recordType, 'load');
      if (tab.history.pendingIndex() === -1) clearNativeTraverse(tab);
      /* A document loaded onto an entry with a state - a step
       * across documents, a duplicate, a reopen - starts with
       * that state: the patch restores it as the document
       * starts, and this is the backstop for a landing it could
       * not name (a redirect). A state the page set during the
       * load is the entry's already and stands. */
      try {
        /* The clone is made only when the backstop will use it:
         * a landing the patch already restored needs none. */
        var entryState = win && win.history.state === null &&
          identityUrl && /^https?:\/\//.test(identityUrl)
          ? tab.history.currentState() : null;
        if (entryState !== null) {
          tab.suppressHistoryNote = true;
          try {
            win.history.replaceState(entryState, '', identityUrl);
          } catch (err) { /* the page keeps the address either way */ }
          tab.suppressHistoryNote = false;
        }
      } catch (err) { /* ignore */ }
      tab.restoreEntry = null;
      tab.committedLoadDoc = null;
      refreshTab(tab);
      syncMuted(tab);
      audio.scan(tab);
      Favicon.updateFaviconWithRetry(tab, onFaviconChange, faviconFramePrefix, faviconFetchProxied);
      /* The landing is reported before the update, so a listener
       * binding trust to this load has settled it before the
       * interface reacts to the page that arrived. */
      /* Focus owed to this load (focusTab while the page was
       * loading) is paid now the document stands, unless the
       * user has since put the keyboard somewhere named - the
       * interface, another tab: only focus still on this frame
       * or dropped on the body is the owed focus arriving. */
      if (tab.focusOnLoad) {
        tab.focusOnLoad = false;
        var focus = document.activeElement;
        if (tab.id === activeId &&
            (focus === tab.iframe || !focus || focus === document.body)) {
          /* A page that claimed the focus itself (autofocus)
           * keeps it; only an unclaimed document is entered. */
          var inner = null;
          try {
            inner = tab.iframe.contentDocument &&
              tab.iframe.contentDocument.activeElement;
          } catch (err) { /* ignore */ }
          if (!inner || inner.tagName === 'BODY') {
            try { tab.iframe.contentWindow.focus(); } catch (err) { /* ignore */ }
          }
        }
      }
      emit('load', { tab: tab, token: landingToken,
        shellStarted: startedByShell, failed: landingFailed });
      emit('update', tab);
    }

    /* Same-document navigations (pushState, replaceState, hash links) fire no
     * load event; the document's Navigation API reports them. It is
     * per-document, so this runs again for every load. Without a Navigation
     * API the poller records them instead (tab.navigationEvents). */
    function watchNavigation(tab, win, listened) {
      var nav = null;
      try { nav = win.navigation; } catch (err) { /* ignore */ }
      tab.navigationEvents = !!(nav && nav.addEventListener);
      listened.navigationEvents = tab.navigationEvents;
      /* A native Back / Forward step landing in this document
       * fires popstate (and hashchange, for a fragment entry).
       * Settling the step on that event, rather than waiting for
       * the poll, keeps a further quick Back composing on it and
       * keeps the step's fallback timer from loading the entry's
       * URL over a landing the poll had not seen yet. Only a
       * landing on the step's own entry settles it: an
       * intermediate entry of a composed step, and a hash link
       * the page followed itself (no step in flight), are left
       * to the navigation event and the poll. */
      var settleNativeStep = function () {
        var tab = listened.tab;
        if (!tab || tab.closed || tab.iframe.__yoroxyTab !== tab) return;
        if (tab.history.pendingIndex() === -1) return;
        var href;
        try { href = win.location.href; } catch (err) { return; }
        if (!tab.history.matchesPending(Poller.identityUrl(href))) return;
        Poller.recordNavigation(tab, 'traverse', 'event');
        if (tab.history.pendingIndex() === -1) clearNativeTraverse(tab);
        if (refreshTab(tab)) emit('update', tab);
      };
      try {
        win.addEventListener('popstate', settleNativeStep);
        win.addEventListener('hashchange', settleNativeStep);
      } catch (err) { /* ignore */ }
      /* An icon link a script adds, switches or removes after load
       * is the tab's icon changing: look again then, not only at
       * load and its one retry. Only link elements matter, so a
       * page building its DOM in bulk pays a tag check per added
       * node and nothing more. */
      try {
        var iconObserver = new MutationObserver(function (records) {
          var tab = listened.tab;
          if (!tab || tab.closed || tab.iframe.__yoroxyTab !== tab) return;
          var relevant = records.some(function (record) {
            if (record.type === 'attributes') {
              return record.target.tagName === 'LINK';
            }
            var nodes = [];
            record.addedNodes.forEach(function (node) { nodes.push(node); });
            record.removedNodes.forEach(function (node) { nodes.push(node); });
            return nodes.some(function (node) {
              return node.tagName === 'LINK' ||
                (node.firstElementChild && node.querySelector('link'));
            });
          });
          if (relevant) {
            Favicon.updateFavicon(tab, onFaviconChange, faviconFramePrefix, faviconFetchProxied);
          }
        });
        iconObserver.observe(win.document.documentElement, {
          childList: true, subtree: true,
          attributes: true, attributeFilter: ['href', 'rel']
        });
      } catch (err) { /* ignore */ }
      if (!tab.navigationEvents) return;
      nav.addEventListener('currententrychange', function (event) {
        var tab = listened.tab;
        if (!tab || tab.closed || tab.iframe.__yoroxyTab !== tab) return;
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
      /* Focus inside the outgoing page would drop to this
       * document's body when its frame hides, where no shell
       * shortcut handler stands: it moves to the incoming tab
       * instead, as a browser keeps it in the page across a
       * tab switch. Focus in the interface (a tab-strip press,
       * a permission prompt) is not the page's and stays. */
      var focusWasInPage = !!(previous && previous !== tab &&
        document.activeElement === previous.iframe);
      activeId = id;
      if (previous && previous !== tab) previous.iframe.classList.remove('is-active');
      tab.iframe.classList.add('is-active');
      refreshTab(tab);
      emit('active', tab);
      if (focusWasInPage) focusTab(tab);
    }

    function focusTab(tab) {
      if (!tab || tab.closed) return;
      if (tab.internalName === 'newtab' || tab.pendingInternal === 'newtab') {
        emit('focusAddress');
        return;
      }
      /* Still loading, the document may be blank and not take
       * window focus from the interface: the frame element is
       * fallback, and focus is owed to the load (onLoad pays
       * it, so Tab starts at the top of the new page). Window
       * focus keeps Tab from an empty stop on the element. */
      tab.focusOnLoad = tab.loadState === 'loading';
      try { tab.iframe.contentWindow.focus(); } catch (err) { /* ignore */ }
      if (document.activeElement !== tab.iframe) tab.iframe.focus();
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
        if (!createTab({ target: { kind: 'internal', name: 'newtab' }, active: true, origin: 'user' })) {
          /* No replacement yet: the interface still hears the
           * list is empty, and releaseIframe retries when an
           * element returns to the pool. */
          replacementPending = true;
          emit('tabs');
        }
        /* focus: false is the caller moving focus itself, the
         * replacement included; the retry above is the one
         * exception, and it takes only dropped focus. */
        if (!focusOpts || focusOpts.focus !== false) {
          emit('focusAddress');
        }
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
      Poller.recordCommittedLoad(src);
      /* While a step is in flight the copy starts at its target, matching
       * the snapshot's effective position. A step target stored
       * truncated cannot be reopened from its stored form (the
       * frame shows the page being left, not the target), so that
       * copy is refused. Otherwise the copy opens the whole
       * address read back from the frame (descriptorOf): a page
       * past the display cap duplicates whole, and a pending
       * destination past the cap - whose whole form the shell does
       * not hold - is refused instead of opening its capped form. */
      var pendingIndex = src.history.pendingIndex();
      var desc;
      if (pendingIndex !== -1) {
        if (src.history.truncatedAt(pendingIndex)) {
          emit('truncated', src);
          return null;
        }
        desc = Y.tabTraversal.describeUrl(src.history.pendingUrl());
      } else {
        desc = Poller.descriptorOf(src);
        if (!desc) {
          emit('truncated', src);
          return null;
        }
      }
      var snapshot = src.history.snapshot(true);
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
        history: snapshot,
        /* The copy starts with the source's session storage,
         * cloned as a browser clones it for a duplicate; from
         * there the two tabs' entries are their own. */
        sessionFrom: src,
        /* The icon and title are the showing page's: they carry
         * over only when the copy opens that same page, not a
         * step's target or a pending destination, whose own
         * title the snapshot names. */
        favicon: !src.pending && pendingIndex === -1 ? src.favicon : null,
        faviconSource: !src.pending && pendingIndex === -1
          ? src.faviconSource : null,
        title: pendingIndex !== -1
          ? (snapshot.titles[snapshot.index] || '')
          : (src.pending ? '' : src.title),
        /* The copy stands under the source's sandbox restrictions:
         * duplicating a restricted tab must not upgrade it to an
         * unrestricted one. */
        sandboxRestrictions: Array.isArray(src.sandboxRestrictions)
          ? src.sandboxRestrictions.map(function (list) {
              return Array.isArray(list) ? list.slice() : list;
            })
          : null
      });
    }

    function reload(tab) {
      if (!tab || tab.closed) return;
      var win = frameWindow(tab);
      if (!win) return;
      /* A web navigation already handed to the frame is the
       * load Reload acts on, as a browser's Reload reloads the
       * destination still loading. Its whole address stands
       * only while it fits the display cap uncapped; past it,
       * the pending form is the capped one and cannot be
       * reopened as the address. */
      var startedPendingWeb = !!tab.pending &&
        tab.pendingKind === 'web' &&
        tab.navStartedToken === tab.navToken;
      var pendingDest = startedPendingWeb && !tab.pendingUrlTruncated
        ? tab.pending : null;
      var pendingReplace = startedPendingWeb &&
        tab.replaceNavToken === tab.navToken;
      var pendingInitiator = startedPendingWeb
        ? tab.pendingInitiatorOrigin : null;
      /* Restart the pending destination as the navigation it
       * was - its replacement intent and initiator standing -
       * instead of reloading the document being left, which is
       * what location.reload() does while the destination has
       * not committed: it discards the destination and reloads
       * the old page. A step in flight keeps its target: the
       * restart goes through the navigation alone, not the
       * manager's navigate, which would cancel the step and
       * push the destination as a new entry. The referrer the
       * first load carried is not held on the tab and does not
       * stand again. */
      function restartPending() {
        var desc = { kind: 'web', url: pendingDest, via: 'url',
          initiatorOrigin: pendingInitiator };
        if (tab.history.pendingIndex() !== -1) {
          tab.replaceNextAt = 0;
          tab.reloadLoad = false;
          tab.committedLoadDoc = null;
          Nav.navigate(tab, desc, navCtx, { replace: pendingReplace });
          if (syncZoom(tab)) emit('update', tab);
          audio.scan(tab);
        } else {
          navigate(tab, desc, { replace: pendingReplace });
        }
      }
      /* A web tab standing on the browser's error document
       * (the server stopped under it, the worker was gone):
       * reloading that document reloads the failed proxied
       * address through the dead transport and strands the tab
       * there, however often Reload is pressed. Navigating to
       * the recorded address afresh is the load that rebuilds
       * the controller and transport, as the failure toast's
       * retry does. The address must be whole: at the display
       * cap it may be the capped form. */
      if (tab.kind === 'web' && tab.url &&
          tab.url.length < C.MAX_BRIDGE_URL) {
        var unreadable = false;
        try { void win.location.href; }
        catch (err) { unreadable = true; }
        if (unreadable || tab.loadState === 'failed') {
          if (unreadable && pendingDest) {
            restartPending();
            return;
          }
          tab.loadState = 'loading';
          navigate(tab, { kind: 'web', url: tab.url, via: 'url' },
            { replace: true });
          return;
        }
      }
      /* Where a started pending load stands decides the reload:
       * committed in the frame, location.reload() reloads the
       * destination document; not yet committed, it would
       * reload the page being left and discard the destination,
       * so the destination is restarted instead - or, past the
       * display cap, where its whole address is not held, left
       * loading as it stands, with its timeout running from
       * the Reload press. A committed load whose entry is
       * already recorded reloads as an ordinary reload of that
       * entry. One not yet recorded keeps its pending state,
       * token and replacement mark, so its landing is recorded
       * as the navigation it was, not as a page-started load
       * the reload happened to produce. */
      var keepPendingIdentity = false;
      if (startedPendingWeb) {
        var frameDoc = null;
        var frameHref = '';
        try {
          frameDoc = win.document;
          frameHref = win.location.href;
        } catch (err) { /* no committed document can be named */ }
        var recorded = !!frameDoc &&
          (frameDoc === tab.loadPushDoc ||
            frameDoc === tab.committedLoadDoc);
        var frameIdentity = frameHref
          ? Poller.identityUrl(frameHref) : null;
        var committed = !!frameDoc && frameHref !== 'about:blank' &&
          (recorded || (tab.recordedDoc
            ? frameDoc !== tab.recordedDoc
            : !!frameIdentity &&
              Y.text.truncate(frameIdentity, C.MAX_BRIDGE_URL) ===
                tab.pending));
        if (!committed) {
          if (pendingDest) {
            restartPending();
          } else {
            tab.loadStarted = performance.now();
            refreshTab(tab);
            emit('update', tab);
          }
          return;
        }
        if (recorded) {
          Model.clearPending(tab);
          tab.awaiting = false;
          tab.wantBlank = false;
        } else {
          keepPendingIdentity = true;
        }
      }
      if (!keepPendingIdentity && traversal) {
        traversal.cancel(tab); // reloading supersedes a waiting step
      }
      /* A web navigation still resolving the controller host must not
       * load over the reload: advancing the token invalidates it.
       * Its pending destination goes with it: the reload loads
       * the page actually showing, and keeping the destination
       * as pending would record that load as the destination's
       * arrival and keep naming it in the address bar. */
      if (tab.pending && tab.pendingKind === 'web' &&
          tab.navStartedToken !== tab.navToken) {
        Model.clearPending(tab);
        tab.awaiting = false;
        tab.wantBlank = false;
      }
      if (!keepPendingIdentity) {
        tab.navToken = ++navSeq;
        tab.replaceNavToken = 0;
      }
      tab.replaceNextAt = 0;
      tab.lateLoad = null;
      tab.fragmentRecorded = null;
      tab.loadTimeoutNotice = false;
      tab.loadState = 'loading';
      tab.loadStarted = performance.now();
      tab.reloadLoad = true;
      tab.committedLoadDoc = null;
      var token = tab.navToken;
      function doReload() {
        try {
          win.location.reload();
        } catch (err) { /* the frame went away while closing */ }
        refreshTab(tab);
        emit('update', tab);
      }
      if (tab.kind !== 'web' || !opts.scramjet.ensure) {
        doReload();
        return;
      }
      /* A web reload goes through the controller and worker
       * again: if either is gone (the worker unregistered, the
       * host poisoned), reloading the proxied address in place
       * reaches the server unintercepted or a dead controller
       * and loops there. Ensuring first rebuilds what is gone.
       * Whether the document may then reload in place is judged
       * on the prefix it actually stands under against the
       * current controller's frame prefix: a document left
       * standing on a discarded controller's prefix - a
       * reconnect already rebuilt the controller before Reload
       * was pressed - reloads natively into that dead prefix
       * and hangs loading, however often Reload is pressed, so
       * the recorded address is navigated to afresh instead,
       * as it is for a document in no proxied form at all. A
       * reload superseded while ensuring (Stop, a navigation,
       * another reload) does not land. */
      refreshTab(tab);
      emit('update', tab);
      opts.scramjet.ensure().then(function () {
        if (tab.closed || tab.navToken !== token) return;
        var prefixAfter = null;
        try { prefixAfter = opts.scramjet.ensureFrame(tab); }
        catch (err) { /* no frame stands on the current controller */ }
        var documentPrefix = null;
        try { documentPrefix = proxiedPrefixOf(win.location.href); }
        catch (err) { /* the document names no prefix */ }
        if (prefixAfter && documentPrefix === prefixAfter) {
          doReload();
        } else if (keepPendingIdentity && pendingDest) {
          /* The committed document stands on a discarded
           * prefix: the destination is restarted as the
           * navigation it was, not replaced over its entry. */
          restartPending();
        } else if (tab.url && tab.url.length < C.MAX_BRIDGE_URL &&
            !keepPendingIdentity) {
          navigate(tab, { kind: 'web', url: tab.url, via: 'url' },
            { replace: true });
        } else {
          Model.clearPending(tab);
          tab.awaiting = false;
          tab.wantBlank = false;
          tab.loadState = 'failed';
          emit('update', tab);
        }
      }, function () {
        if (tab.closed || tab.navToken !== token) return;
        navigate(tab, { kind: 'error', type: 'sw-failed',
          url: tab.url || '' },
          { replace: keepPendingIdentity ? pendingReplace : true });
      });
    }

    /* settledState is 'loaded' where the load ended without the
     * user stopping it - a navigation that became a download
     * leaves the standing page loaded, and announcing 'Loading
     * stopped' for it would name a stop nobody made. */
    function stop(tab, settledState) {
      if (!tab || tab.closed) return;
      var win = frameWindow(tab);
      try { if (win) win.stop(); } catch (err) { /* ignore */ }
      /* A web navigation still resolving the controller host must not load
       * after Stop: advancing the token makes the queued run a no-op and
       * its completion stale. */
      tab.navToken = ++navSeq;
      tab.loadTimeoutNotice = false;
      tab.reloadLoad = false;
      tab.loadState = settledState === 'loaded' ? 'loaded' : 'stopped';
      Model.clearPending(tab);
      tab.awaiting = false;
      tab.wantBlank = false;
      tab.replaceNextAt = 0;
      tab.replaceNavToken = 0;
      tab.lateLoad = null;
      tab.fragmentRecorded = null;
      tab.committedLoadDoc = null;
      if (traversal) traversal.cancel(tab);
      refreshTab(tab);
      /* The document standing after the stop declares the icon,
       * as at a load landing: the page being left must not keep
       * its icon on the page that stayed. */
      Favicon.updateFavicon(tab, onFaviconChange,
        faviconFramePrefix, faviconFetchProxied);
      syncMuted(tab);
      audio.scan(tab);
      emit('update', tab);
    }

    /* Windows whose next history traversal the shell itself starts (a
     * same-document Back / Forward step): the patch must let that one run
     * natively instead of routing it back to the shell. */
    /* window -> { doc, delta }: the document the mark was made
     * for and the exact history.go() delta it lets through. A
     * mark is only honoured in that document for that delta, and
     * is cleared when the step settles, falls back or times out
     * (tab-traversal.js) and when the tab closes. */
    var nativeTraverseMarks = new WeakMap();
    function markNativeTraverse(tab, delta) {
      var win = frameWindow(tab);
      if (!win) return;
      var doc = null;
      try { doc = win.document; } catch (err) { /* ignore */ }
      nativeTraverseMarks.set(win, { doc: doc, delta: delta });
    }
    function clearNativeTraverse(tab) {
      var win = frameWindow(tab);
      if (win) nativeTraverseMarks.delete(win);
    }
    function consumeNativeTraverse(win, delta) {
      if (!nativeTraverseMarks.has(win)) return false;
      var mark = nativeTraverseMarks.get(win);
      /* A move of any other size is the page's own: it neither
       * spends the mark nor runs natively. */
      if (!mark || mark.delta !== delta) return false;
      nativeTraverseMarks.delete(win);
      try {
        return !mark.doc || win.document === mark.doc;
      } catch (err) {
        return false;
      }
    }

    /*
     * Moves the document showing in the tab to `url`, a same-document
     * history entry the browser would not traverse to (tab-traversal.js),
     * without loading it: the frame's URL is replaced in place - the
     * proxied document's own history handling rewrites the address to
     * its proxied form and reports the replacement, which settles the
     * step on its entry - and the popstate (and hashchange, when the
     * fragment changed) a native traversal would have fired is
     * dispatched, so the page reacts as it would to Back / Forward.
     * The state dispatched is the entry's own, as the shell
     * recorded it when the page pushed or replaced it; the scroll
     * position is not the shell's to restore, and only a fragment
     * target is scrolled to. Returns false, leaving the
     * caller to load the URL, when the frame is not still showing
     * the committed entry's document or the move does not land on
     * the step's entry.
     */
    function sameDocumentMove(tab, url, state) {
      var win = frameWindow(tab);
      if (!win) return false;
      var from = null;
      var doc = null;
      try {
        from = Poller.identityUrl(win.location.href);
        doc = win.document;
      } catch (err) { /* ignore */ }
      if (!from || !tab.history.inCurrentDocument(from)) return false;
      /* A load still in flight does not by itself stop the
       * move: Back to an entry of the loading document is a
       * same-document step in a browser, load event or not.
       * What matters is which load it is. The pending load that
       * committed as this document is superseded by the step
       * and the document keeps loading; a load that has not
       * committed in this document is stopped, as a traversal
       * cancels it; a reload that has not committed is stopped
       * the same way, the move standing in the old document. */
      if (tab.pending) {
        if (doc && doc === tab.committedLoadDoc) {
          Model.clearPending(tab);
          tab.navToken = 0;
          tab.replaceNavToken = 0;
          tab.lateLoad = null;
          tab.committedLoadDoc = null;
        } else {
          try { win.stop(); } catch (err) { /* ignore */ }
          tab.navToken = ++navSeq;
          Model.clearPending(tab);
          tab.awaiting = false;
          tab.wantBlank = false;
          tab.replaceNavToken = 0;
          tab.lateLoad = null;
          tab.committedLoadDoc = null;
          tab.loadState = 'loaded';
        }
      } else if (tab.loadState === 'loading') {
        if (doc && doc === tab.loadPushDoc) {
          /* The loading document's own entries: it keeps loading. */
        } else if (tab.reloadLoad && doc && doc !== tab.recordedDoc) {
          /* The reload committed as this document: the entry it
           * reloads belongs to it now, and the step moves in it
           * while it keeps loading. */
          tab.history.regroupCurrent();
          tab.loadPushDoc = doc;
        } else if (doc && doc === tab.recordedDoc) {
          try { win.stop(); } catch (err) { /* ignore */ }
          tab.reloadLoad = false;
          tab.loadState = 'loaded';
        } else {
          return false;
        }
      }
      var fromHash;
      var toHash;
      try {
        fromHash = new URL(from).hash;
        toHash = new URL(url).hash;
      } catch (err) { return false; }
      /* The replacement below must not fire a hashchange of its
       * own beside the one dispatched here: if it does, that
       * one stands and no second is dispatched. */
      var hashFired = false;
      var onHash = function () { hashFired = true; };
      try { win.addEventListener('hashchange', onHash); } catch (err) { /* ignore */ }
      /* The replacement is the shell's own move, not a step the
       * page made: its report records nothing, and the step
       * settles below as the traversal it is. */
      tab.suppressHistoryNote = true;
      try {
        win.history.replaceState(state === undefined ? null : state, '', url);
      } catch (err) {
        tab.suppressHistoryNote = false;
        try { win.removeEventListener('hashchange', onHash); } catch (e) { /* ignore */ }
        return false;
      }
      tab.suppressHistoryNote = false;
      try { win.removeEventListener('hashchange', onHash); } catch (err) { /* ignore */ }
      var now = null;
      try { now = Poller.identityUrl(win.location.href); } catch (err) { /* ignore */ }
      /* The step settles on its entry below, unless the move
       * did not land on it. */
      if (!now || !(tab.history.pendingIndex() !== -1
        ? tab.history.matchesPending(now)
        : tab.history.matchesCurrent(now))) return false;
      if (tab.history.pendingIndex() !== -1) {
        Poller.recordNavigation(tab, 'traverse', 'event');
      }
      try {
        win.dispatchEvent(new win.PopStateEvent('popstate',
          { state: state === undefined ? null : state }));
      } catch (err) { /* the page keeps the URL either way */ }
      if (fromHash !== toHash && !hashFired) {
        try {
          win.dispatchEvent(new win.HashChangeEvent('hashchange',
            { oldURL: from, newURL: now }));
        } catch (err) { /* ignore */ }
        if (toHash) {
          try {
            var id = toHash.slice(1);
            var target = win.document.getElementById(id);
            if (!target) {
              try { target = win.document.getElementById(decodeURIComponent(id)); }
              catch (err) { /* ignore */ }
            }
            if (target) target.scrollIntoView();
          } catch (err) { /* ignore */ }
        }
      }
      return true;
    }

    traversal = Y.tabTraversal.create({
      navigate: function (tab, desc) {
        /* A step that loads its entry restores that entry's
         * state in the document it lands on. */
        if (tab.history.pendingIndex() !== -1) {
          tab.restoreEntry = {
            url: tab.history.pendingUrl(),
            state: tab.history.restoreState()
          };
        }
        tab.committedLoadDoc = null;
        Nav.navigate(tab, desc, navCtx);
      },
      refresh: function (tab) { return refreshTab(tab); },
      emitUpdate: function (tab) { emit('update', tab); },
      markNativeTraverse: markNativeTraverse,
      clearNativeTraverse: clearNativeTraverse,
      onTruncated: function (tab) { emit('truncated', tab); },
      sameDocumentMove: sameDocumentMove,
      settle: function (tab) {
        try {
          var href = tab.iframe.contentWindow.location.href;
          /* Judged on the full URL in the history's stored form,
           * not the capped display form: a step to a URL past the
           * display cap has still landed when the frame is on it. */
          var identity = Poller.identityUrl(href);
          if (tab.history.matchesPending(identity) &&
              !tab.history.matchesCurrent(identity)) {
            Poller.recordNavigation(tab, undefined, 'poll');
          }
        } catch (err) { /* ignore */ }
      }
    });
    var traverse = function (tab, delta) {
      /* A load that committed in the frame is the entry the
       * step is measured from, recorded before the step is
       * taken if the poll has not seen it yet. */
      if (tab && !tab.closed) Poller.recordCommittedLoad(tab);
      return traversal.traverse(tab, delta);
    };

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
      forgetSite: forgetSite,
      duplicate: duplicate,
      reload: reload,
      stop: stop,
      back: function (tab) { traverse(tab, -1); },
      forward: function (tab) { traverse(tab, 1); },
      go: traverse,
      goFromPage: function (tab, delta) {
        if (!tab || tab.closed) return false;
        tab.pageTraversalCall = true;
        try {
          return traverse(tab, delta);
        } finally {
          tab.pageTraversalCall = false;
        }
      },
      replaceNext: function (tab) {
        if (tab && !tab.closed) tab.replaceNextAt = performance.now();
      },
      find: find,
      indexOf: indexOf,
      getTabs: function () { return tabs.slice(); },
      tabLimit: tabLimit,
      getActive: getActive,
      /* A form target's frame prefix: the submission loads
       * under it, so the tab's session entries adopt into its
       * namespace before the post, as a shell navigation's do. */
      framePrefix: function (tab) {
        var prefix = opts.scramjet.ensureFrame(tab);
        if (prefix && opts.scramjet.adoptSession) {
          opts.scramjet.adoptSession(tab, prefix);
        }
        return prefix;
      },
      /* The tab's session-storage copy, for a reopen snapshot
       * (container.js): null where the tab holds none. */
      snapshotSession: function (tab) {
        return opts.scramjet.snapshotSession
          ? opts.scramjet.snapshotSession(tab) : null;
      },
      findByName: findByName,
      rename: registry.rename,
      claimName: registry.claimName,
      findInternal: findInternal,
      tabForWindow: tabForWindow,
      consumeNativeTraverse: consumeNativeTraverse,
      noteHistory: function (tab, type, previousUrl, state, inPopstate) {
        if (!tab || tab.closed) return;
        if (tab.suppressHistoryNote) {
          tab.suppressHistoryNote = false;
          return;
        }
        Poller.noteHistory(tab, type, previousUrl, state, inPopstate);
        if (tab.history.pendingIndex() === -1) clearNativeTraverse(tab);
        if (refreshTab(tab)) emit('update', tab);
      },
      /* The state the document starting at `url` in this tab
       * begins with, when it loads onto an entry that has one
       * (tab.restoreEntry): { state }, or null. The patch asks
       * as the document starts, before page scripts read
       * history.state. */
      initialHistoryState: function (tab, url) {
        if (!tab || tab.closed || !tab.restoreEntry ||
            tab.restoreEntry.state === null ||
            typeof url !== 'string' ||
            Y.tabHistory.storedKey(url) !==
              Y.tabHistory.storedKey(tab.restoreEntry.url)) return null;
        try {
          return { state: structuredClone(tab.restoreEntry.state) };
        } catch (err) {
          return null;
        }
      },
      recordCommittedLoad: function (tab) {
        if (tab && !tab.closed) Poller.recordCommittedLoad(tab);
      },
      /* Stops the background poller. The tabs themselves are left as they are
       * (close them first if they should go): for a manager that is discarded,
       * such as in a test, so its interval does not keep running. */
      destroy: function () { clearInterval(pollerTimer); clearInterval(audioTimer); }
    };
  }

  Y.createTabManager = createTabManager;
})(window);
