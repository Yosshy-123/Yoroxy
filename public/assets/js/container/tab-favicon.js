/*
 * Favicon handling for a tab. The icon is fetched from inside the tab's own
 * frame, so the request goes through the proxy like any other subresource;
 * no third-party favicon service is ever contacted. Of the icons a page
 * declares, the smallest sufficient one within the 64 KiB cap is chosen
 * (collectCandidates), with the next candidate tried when one definitely
 * fails.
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
  /* Candidates considered per page, and link elements scanned for
   * them: a page can declare any number, and only the best few are
   * ever worth fetching. */
  var MAX_CANDIDATES = 8;
  var MAX_SCANNED_LINKS = 32;
  /* The size an icon is chosen for: shown at 16px, so 32 covers a
   * retina display without fetching a large touch icon. */
  var TARGET_ICON_SIZE = 32;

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

  /*
   * The icon candidates a page declares, best first. The cap is
   * 64 KiB (config.js MAX_FAVICON_BYTES), so the choice is the
   * smallest sufficient icon, not the largest a page offers: a PNG
   * declared at a size near the target first, then a scalable SVG,
   * then smaller or undeclared PNGs, other formats, and the large
   * apple-touch icons last. /favicon.ico is the candidate only
   * when the page declares no icon at all. A candidate that
   * definitely fails - too large, not
   * an image, an HTTP error - is passed over for the next one
   * (updateFavicon below), so one oversized icon does not leave
   * the tab with none while a smaller declaration exists.
   */
  function iconFormat(url, type) {
    var declared = (type || '').toLowerCase().split(';')[0].trim();
    if (declared === 'image/svg+xml') return 'svg';
    if (declared === 'image/png') return 'png';
    if (declared === 'image/x-icon' || declared === 'image/vnd.microsoft.icon') return 'ico';
    if (/^data:image\/svg\+xml/i.test(url)) return 'svg';
    if (/^data:image\/png/i.test(url)) return 'png';
    if (/^data:image\/(x-icon|vnd\.microsoft\.icon)/i.test(url)) return 'ico';
    var path = url.split(/[?#]/)[0].toLowerCase();
    if (/\.svg$/.test(path)) return 'svg';
    if (/\.png$/.test(path)) return 'png';
    if (/\.ico$/.test(path)) return 'ico';
    return 'other';
  }

  /* The declared size that matters: the smallest at or above the
   * target, else the largest, else null (undeclared or 'any'). */
  function iconSize(sizes) {
    if (!sizes) return null;
    var declared = [];
    sizes.toLowerCase().split(/\s+/).forEach(function (token) {
      var match = /^(\d+)x(\d+)$/.exec(token);
      if (match) declared.push(Math.max(Number(match[1]), Number(match[2])));
    });
    if (!declared.length) return null;
    var sufficient = declared.filter(function (size) {
      return size >= TARGET_ICON_SIZE;
    });
    return sufficient.length
      ? Math.min.apply(null, sufficient)
      : Math.max.apply(null, declared);
  }

  function candidateScore(url, type, sizes, appleTouch) {
    var format = iconFormat(url, type);
    var size = iconSize(sizes);
    var score;
    if (format === 'png' && size !== null && size >= TARGET_ICON_SIZE) {
      score = 10 + Math.min(size, 1024) / 16;
    } else if (format === 'svg') {
      score = 70;
    } else if (format === 'png' && size !== null) {
      score = 75 + (TARGET_ICON_SIZE - size) / 2;
    } else if (format === 'png') {
      score = 85;
    } else if (format === 'ico') {
      score = size !== null && size >= TARGET_ICON_SIZE ? 88 : 92;
    } else {
      score = 95;
    }
    return appleTouch ? score + 70 : score;
  }

  function usableCandidate(url) {
    if (/^data:image\//i.test(url)) return url.length <= C.MAX_FAVICON_DATA_URL;
    return /^https?:/i.test(url) && url.length <= C.MAX_BRIDGE_URL;
  }

  function collectCandidates(doc, docUrl) {
    var scored = [];
    var seen = Object.create(null);
    var declared = false;
    function add(url, score) {
      if (!url || seen[url] || !usableCandidate(url)) return;
      seen[url] = true;
      scored.push({ url: url, score: score, order: scored.length });
    }
    try {
      var links = doc.querySelectorAll(
        'link[rel~="icon"], link[rel~="apple-touch-icon"], ' +
        'link[rel~="apple-touch-icon-precomposed"]');
      var scanned = Math.min(links.length, MAX_SCANNED_LINKS);
      for (var i = 0; i < scanned; i++) {
        var link = links[i];
        try {
          var href = link.href;
          if (href) declared = true;
          var rel = (link.getAttribute('rel') || '').toLowerCase().split(/\s+/);
          var appleTouch = rel.indexOf('apple-touch-icon') !== -1 ||
            rel.indexOf('apple-touch-icon-precomposed') !== -1;
          add(href, candidateScore(
            href, link.getAttribute('type'),
            link.getAttribute('sizes'), appleTouch));
        } catch (err) { /* one unreadable link is not the page's only icon */ }
      }
    } catch (err) { /* no readable links: the fallback below still applies */ }
    if (!declared) {
      try {
        add(new URL('/favicon.ico', docUrl).href, 200);
      } catch (err) { /* no fallback for this document URL */ }
    }
    scored.sort(function (a, b) {
      return a.score - b.score || a.order - b.order;
    });
    return scored.slice(0, MAX_CANDIDATES).map(function (c) { return c.url; });
  }

  /* A short name for a candidate set, so a changed declaration (a
   * script adding an icon after load) is told from the set already
   * tried without keeping the URLs themselves, data: URLs included. */
  function candidateKey(candidates) {
    var text = candidates.join('\n');
    var hash = 0x811c9dc5;
    for (var i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return text.length + ':' + (hash >>> 0).toString(36);
  }

  /* Whether two URLs name the same document for icon purposes: the
   * fragment aside (a hash step keeps the document and its icon), and
   * allowing for the tab's stored URL being cut at the display cap
   * (config.MAX_BRIDGE_URL) where the document's is not. */
  function sameDocumentUrl(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
    var x = a.split('#')[0];
    var y = b.split('#')[0];
    return x === y ||
      x.slice(0, C.MAX_BRIDGE_URL) === y ||
      x === y.slice(0, C.MAX_BRIDGE_URL);
  }

  function updateFavicon(tab, onChange) {
    if (tab.closed) {
      cancelFavicon(tab);
      return;
    }
    if (tab.kind !== 'web') {
      cancelFavicon(tab);
      tab.faviconSource = null;
      tab.faviconCandidateKey = null;
      tab.faviconFailed = null;
      setFavicon(tab, null, onChange);
      return;
    }
    var win, doc, href;
    try {
      win = tab.iframe.contentWindow;
      doc = win.document;
      href = win.location.href;
    } catch (err) {
      invalidate(tab); // the frame moved on; its icon fetch is stale
      return;
    }
    /*
     * The tab's kind already says web while a web navigation is still
     * pending, but the frame may still show the previous document - an
     * internal page, whose declared icon is this app's own, or the
     * previous web page. Reading candidates from it would put that
     * icon on the web tab until the real page's icon settles. Only
     * the document the tab is actually on - its URL, or the pending
     * navigation's URL when that document has already arrived -
     * declares the tab's icon; anything else, a proxied form that
     * does not decode included, clears it, exactly as a non-web tab
     * does.
     */
    var loc = Y.url ? Y.url.fromLocation(href) : null;
    if (!loc || loc.kind !== 'web' || loc.undecodable ||
        !(sameDocumentUrl(loc.url, tab.url) ||
          sameDocumentUrl(loc.url, tab.pending))) {
      cancelFavicon(tab);
      tab.faviconSource = null;
      tab.faviconCandidateKey = null;
      tab.faviconFailed = null;
      setFavicon(tab, null, onChange);
      return;
    }
    var candidates = collectCandidates(doc, loc.url);
    if (!candidates.length) {
      invalidate(tab);
      tab.faviconSource = null;
      tab.faviconCandidateKey = null;
      tab.faviconFailed = null;
      setFavicon(tab, null, onChange);
      return;
    }
    var key = candidateKey(candidates);
    if (key !== tab.faviconCandidateKey) {
      tab.faviconCandidateKey = key;
      tab.faviconFailed = Object.create(null);
    }
    var failed = tab.faviconFailed || (tab.faviconFailed = Object.create(null));
    var iconUrl = null;
    for (var i = 0; i < candidates.length; i++) {
      if (!failed[candidates[i]]) { iconUrl = candidates[i]; break; }
    }
    if (!iconUrl) {
      /* Every candidate definitely failed: that is the result for
       * this candidate set, and the empty source marks it settled
       * so the retry does not fetch them all again. A changed
       * declaration is a different set and is tried afresh. */
      invalidate(tab);
      tab.faviconSource = '';
      setFavicon(tab, null, onChange);
      return;
    }
    /* The source already current: its fetch is in flight, or its result
     * is showing. Nothing to redo. */
    if (iconUrl === tab.faviconSource) return;

    if (/^data:image\//i.test(iconUrl)) {
      invalidate(tab);
      /* collectCandidates already kept only a data: URL within the
       * encoded cap, so it is shown as it is. */
      tab.faviconSource = iconUrl;
      setFavicon(tab, iconUrl, onChange);
      return;
    }
    if (typeof win.fetch !== 'function') {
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
    /* This candidate is definitely not the tab's icon (too large,
     * not an image, an HTTP error, or out of attempts): record it
     * against this candidate set and move to the next candidate.
     * The set is re-read, so a declaration that changed meanwhile
     * starts afresh instead. */
    function failCandidate() {
      if (tab.faviconFailed) tab.faviconFailed[iconUrl] = true;
      if (tab.faviconSource === iconUrl) tab.faviconSource = null;
      updateFavicon(tab, onChange);
    }
    var operation = Promise.resolve(fetched).then(function (res) {
      if (!res.ok) {
        var err = new Error('favicon ' + res.status);
        err.definite = true;
        throw err;
      }
      return readLimited(res);
    }).then(function (blob) {
      if (expired || tab.closed || token !== tab.faviconToken) return;
      if (tab.faviconAbort === controller) tab.faviconAbort = null;
      if (!blob) { failCandidate(); return; }
      var type = (blob.type || '').toLowerCase();
      var ok = blob.size > 0 && (type.indexOf('image/') === 0 || type === '' || type === 'application/octet-stream');
      if (!ok) { failCandidate(); return; }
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
    var timedOut = new Promise(function (_resolve, reject) {
      timeoutTimer = setTimeout(function () {
        expired = true;
        if (controller) {
          try { controller.abort(); } catch (err) { /* ignore */ }
        }
        reject(new Error('favicon timed out'));
      }, FETCH_TIMEOUT_MS);
    });
    Promise.race([operation, timedOut]).catch(function (err) {
      if (tab.closed || token !== tab.faviconToken) return;
      if (tab.faviconAbort === controller) tab.faviconAbort = null;
      if (err && err.definite) { failCandidate(); return; }
      /* A failed fetch is not a definite "no icon": forget the source so
       * the retry fetches again instead of matching it and returning, and
       * make sure a retry is pending even if the scheduled one already ran
       * while this fetch was in flight. Bounded by MAX_ATTEMPTS; a
       * candidate out of attempts is passed over for the next one. */
      if (tab.faviconAttempts < MAX_ATTEMPTS) {
        setFavicon(tab, null, onChange);
        if (tab.faviconSource === iconUrl) tab.faviconSource = null;
        scheduleRetry(tab, onChange);
      } else {
        failCandidate();
      }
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
