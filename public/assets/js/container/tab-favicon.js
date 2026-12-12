/*
 * Favicon handling for a tab. The icon is fetched from inside the tab's own
 * frame, so the request goes through the proxy like any other subresource;
 * no third-party favicon service is ever contacted.
 *
 * `onChange(tab)` is called whenever tab.favicon changes.
 *
 * A fetch in flight belongs to the icon source it started for. Anything that
 * makes that source stale - the tab leaving the web, a different icon, an
 * icon that needs no fetch - aborts it and advances tab.faviconToken, so a
 * late response can never overwrite the current icon. A fetch that does not
 * finish within FETCH_TIMEOUT_MS (response, body and decoding included) is
 * aborted and counts as a failed attempt, so a hanging icon server cannot
 * pin the tab's icon state.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

  var RETRY_DELAY_MS = 1500;
  var MAX_ATTEMPTS = 2; // per icon source: the first fetch and one retry
  var FETCH_TIMEOUT_MS = 10000;

  function ignore(promise) {
    if (promise && typeof promise.catch === 'function') promise.catch(function () {});
  }

  /*
   * The icon URL comes from the page and the response from its server, so
   * the size is bounded twice: a declared Content-Length over the limit is
   * refused before reading, and the body is read as a stream that is
   * cancelled the moment it exceeds the limit (a server may omit or lie
   * about Content-Length). Resolves to a Blob, or null when too large.
   */
  function readLimited(res) {
    var max = C.MAX_FAVICON_BYTES;
    var declared = parseInt(res.headers.get('content-length'), 10);
    if (declared > max) {
      if (res.body) ignore(res.body.cancel());
      return Promise.resolve(null);
    }
    if (!res.body) return Promise.resolve(null); // an empty response: no icon
    var reader = res.body.getReader();
    var chunks = [];
    var total = 0;
    function pump() {
      return reader.read().then(function (step) {
        if (step.done) return new Blob(chunks, { type: res.headers.get('content-type') || '' });
        total += step.value.length;
        if (total > max) {
          ignore(reader.cancel());
          return null;
        }
        chunks.push(step.value);
        return pump();
      });
    }
    return pump();
  }

  function setFavicon(tab, src, onChange) {
    if (tab.closed || tab.favicon === src) return;
    tab.favicon = src;
    onChange(tab);
  }

  /* Aborts any fetch in flight and makes its result stale. */
  function invalidate(tab) {
    tab.faviconToken = (tab.faviconToken || 0) + 1;
    if (tab.faviconAbort) {
      try { tab.faviconAbort.abort(); } catch (err) { /* ignore */ }
      tab.faviconAbort = null;
    }
  }

  function clearRetry(tab) {
    if (tab.faviconRetryTimer != null) {
      clearTimeout(tab.faviconRetryTimer);
      tab.faviconRetryTimer = null;
    }
  }

  /* One pending retry at most, however often it is asked for. */
  function scheduleRetry(tab, onChange) {
    clearRetry(tab);
    tab.faviconRetryTimer = setTimeout(function () {
      tab.faviconRetryTimer = null;
      if (!tab.closed) updateFavicon(tab, onChange);
    }, RETRY_DELAY_MS);
  }

  /* The tab is gone or no longer shows a web page: nothing may land later. */
  function cancelFavicon(tab) {
    clearRetry(tab);
    invalidate(tab);
  }

  /*
   * The icon is kept as a data: URL, not a blob: URL: the browser interface
   * runs in a sandboxed frame with an opaque origin, which is not allowed to
   * load a blob: URL made by this origin.
   */
  function toDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result)); };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsDataURL(blob);
    });
  }

  function updateFavicon(tab, onChange) {
    if (tab.closed) {
      cancelFavicon(tab);
      return;
    }
    if (tab.kind !== 'web') {
      cancelFavicon(tab);
      tab.faviconSource = null;
      setFavicon(tab, null, onChange);
      return;
    }
    var win, doc;
    try {
      win = tab.iframe.contentWindow;
      doc = win.document;
    } catch (err) {
      invalidate(tab); // the frame moved on; its icon fetch is stale
      return;
    }
    var iconUrl = null;
    try {
      var link = doc.querySelector('link[rel~="icon"]');
      if (link && link.href) iconUrl = link.href;
    } catch (err) { /* ignore */ }
    if (!iconUrl) {
      try { iconUrl = new URL('/favicon.ico', tab.url).href; } catch (err) {
        invalidate(tab);
        tab.faviconSource = null;
        setFavicon(tab, null, onChange);
        return;
      }
    }
    /* The source already current: its fetch is in flight, or its result -
     * including a definite "no icon" - is showing. Nothing to redo. */
    if (iconUrl === tab.faviconSource) return;

    if (/^data:image\//i.test(iconUrl)) {
      invalidate(tab);
      /* An oversized data: URL is not kept as the source: it would pin the
       * whole string on the tab. The retry re-checks its length instead. */
      var fits = iconUrl.length <= C.MAX_FAVICON_BYTES;
      tab.faviconSource = fits ? iconUrl : null;
      setFavicon(tab, fits ? iconUrl : null, onChange);
      return;
    }
    if (!/^https?:/i.test(iconUrl) || iconUrl.length > C.MAX_BRIDGE_URL ||
        typeof win.fetch !== 'function') {
      invalidate(tab);
      tab.faviconSource = null;
      setFavicon(tab, null, onChange);
      return;
    }
    tab.faviconSource = iconUrl;
    if (tab.faviconAttemptSource !== iconUrl) {
      tab.faviconAttemptSource = iconUrl;
      tab.faviconAttempts = 0;
    }
    tab.faviconAttempts = (tab.faviconAttempts || 0) + 1;

    invalidate(tab); // abort the previous source's fetch, if any
    var token = tab.faviconToken;
    var controller = null;
    try {
      var AbortCtor = win.AbortController || global.AbortController;
      if (AbortCtor) controller = new AbortCtor();
    } catch (err) { /* fetch without a signal; the token still guards */ }
    tab.faviconAbort = controller;

    var fetched;
    try {
      fetched = controller ? win.fetch(iconUrl, { signal: controller.signal }) : win.fetch(iconUrl);
    } catch (err) {
      /* A signal from another realm can be refused; the token guard alone
       * still keeps a stale response from landing. */
      try { fetched = win.fetch(iconUrl); } catch (err2) { fetched = Promise.reject(err2); }
    }
    /* Set when the timeout below fires. Aborting does not stop every stage
     * (a fetch that refused the signal, the body read, the data: URL
     * conversion), so the outcome handlers check this as well as the token:
     * a result that arrives after the timeout must not land over the
     * failure the timeout already reported. */
    var expired = false;
    var operation = Promise.resolve(fetched).then(function (res) {
      if (!res.ok) throw new Error('favicon ' + res.status);
      return readLimited(res);
    }).then(function (blob) {
      if (expired || tab.closed || token !== tab.faviconToken) return;
      if (tab.faviconAbort === controller) tab.faviconAbort = null;
      if (!blob) { setFavicon(tab, null, onChange); return; }
      var type = (blob.type || '').toLowerCase();
      var ok = blob.size > 0 && (type.indexOf('image/') === 0 || type === '' || type === 'application/octet-stream');
      if (!ok) { setFavicon(tab, null, onChange); return; }
      /* a missing or generic type is declared as an image; the browser recognises the format itself */
      var image = type.indexOf('image/') === 0 ? blob : new Blob([blob], { type: 'image/x-icon' });
      return toDataUrl(image).then(function (url) {
        if (expired || tab.closed || token !== tab.faviconToken) return;
        setFavicon(tab, url, onChange);
      });
    });
    /* The timeout bounds the whole operation, not just the response: a
     * body that trickles or a decode that hangs is cut off the same way.
     * The timer is local to this fetch and is cleared when it settles; if
     * the fetch was made stale meanwhile, the token guard in the handlers
     * drops the outcome. */
    var timeoutTimer = null;
    var timedOut = new Promise(function (resolve, reject) {
      timeoutTimer = setTimeout(function () {
        expired = true;
        if (controller) {
          try { controller.abort(); } catch (err) { /* ignore */ }
        }
        reject(new Error('favicon timed out'));
      }, FETCH_TIMEOUT_MS);
    });
    Promise.race([operation, timedOut]).catch(function () {
      if (tab.closed || token !== tab.faviconToken) return;
      if (tab.faviconAbort === controller) tab.faviconAbort = null;
      setFavicon(tab, null, onChange);
      /* A failed fetch is not a definite "no icon": forget the source so
       * the retry fetches again instead of matching it and returning, and
       * make sure a retry is pending even if the scheduled one already ran
       * while this fetch was in flight. Bounded by MAX_ATTEMPTS. */
      if (tab.faviconSource === iconUrl) tab.faviconSource = null;
      if (tab.faviconAttempts < MAX_ATTEMPTS) scheduleRetry(tab, onChange);
    }).then(function () {
      if (timeoutTimer !== null) clearTimeout(timeoutTimer);
    });
  }

  /*
   * Looks the icon up right away and once more shortly after. Some sites add
   * or change their <link rel="icon"> from JavaScript after the load event,
   * so the first lookup can miss it. Do not "deduplicate" the second call.
   */
  function updateFaviconWithRetry(tab, onChange) {
    if (tab.closed) return;
    updateFavicon(tab, onChange);
    if (!tab.closed) scheduleRetry(tab, onChange);
  }

  Y.tabFavicon = { updateFaviconWithRetry: updateFaviconWithRetry, cancelFavicon: cancelFavicon };
})(window);
