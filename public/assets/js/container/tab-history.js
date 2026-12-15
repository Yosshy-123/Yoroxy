/*
 * A tab's navigation history: the stack behind Back / Forward.
 *
 * The shell owns this stack instead of trusting the frame's session history
 * (Navigation API / history.length). Whether the browser records session
 * history for a frame depends on the window hosting the shell - in the
 * document.write()-injected about:blank window the launcher opens, every
 * document navigation of a tab's iframe replaces its single entry and entries
 * made by pushState cannot be traversed - so that history can't be relied on.
 *
 * Pure logic: no DOM, no timers.
 *
 * An entry is { url, doc, key, hash, title }; title is the document
 * title last seen on that entry (capped), so history lists can name
 * past entries, not only the current one. two entries with the same URL stay
 * distinct. `url` is capped at MAX_URL_LENGTH characters: a longer URL is
 * stored truncated, with `hash` identifying the full URL, so two URLs that
 * differ only past the cap stay distinct entries and a truncated entry is
 * never mistaken for the full one. The stack as a whole is capped at
 * MAX_ENTRIES entries and MAX_TOTAL_CHARS stored URL characters, whichever
 * is reached first, so a run of very long URLs cannot pin unbounded text
 * on the tab; the oldest entries go first and the current entry is never
 * dropped to meet the cap.
 *   doc  the document it belongs to. Entries made by pushState / hash links
 *        share their document's number, so a step between two entries of the
 *        same number is a same-document step (no page load needed)
 *   key  the Navigation API key of the entry, when there is one (a way to
 *        traverse natively); null otherwise
 *
 * Position: `index` is the committed (settled) entry; `target` is the entry a
 * Back / Forward is heading for while it has not settled yet. Everything the
 * interface shows (canGoBack / canGoForward) and every further Back / Forward
 * is measured from the *effective* position - the target if there is one,
 * else the index - so quick repeated presses compose instead of all aiming at
 * the same neighbour.
 *
 * Contract with the caller:
 *  - observe(url, opts) is called with the URL the frame has *settled* on (not
 *    while a navigation is pending). opts:
 *      type          'push' (default) | 'replace' | 'reload' | 'traverse'
 *                    what the browser says happened (Navigation API
 *                    navigationType; 'push' when it can't be told)
 *      sameDocument  true when no new document was loaded (pushState, hash
 *                    link, native traversal inside one document)
 *      key           the Navigation API key of the entry now current, if any
 *    - while a traversal is pending, the observation is its outcome: the index
 *      moves to the target and the target entry takes the observed URL (it may
 *      differ after redirects);
 *    - 'replace' rewrites the current entry (history.replaceState,
 *      location.replace, redirects the browser reports as replacements);
 *    - 'reload', and the same URL loaded again, change nothing but the
 *      bookkeeping; a same-document 'push' of the same URL (pushState) is a
 *      new entry, as it is in the browser;
 *    - 'traverse' without a pending traversal is a move made by someone else
 *      (the browser's own Back button, ...): the index moves to the entry that
 *      matches (key, else the nearest one with that URL) instead of a new
 *      entry being pushed;
 *    - anything else is a new entry, dropping the forward entries.
 *  - Back / forward go through beginTraversal(delta), which returns what to
 *    load. Anything that starts a different navigation first calls
 *    cancelTraversal().
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  var NONE = -1;
  var MAX_ENTRIES = 200;
  /* The longest URL an entry stores. This is the history's own cap, not
   * the bridge URL cap (config MAX_BRIDGE_URL, 8192): that one bounds
   * what a page or the interface may hand the shell in one message,
   * while an entry here is a URL the frame itself settled on, and
   * truncating it sooner would make Back / Forward reopen a different
   * address than the one that was shown. This module is also loaded on
   * its own, so it reads no config. */
  var MAX_URL_LENGTH = 32768;
  /* Stored URL characters across the whole stack (see the note above). */
  var MAX_TOTAL_CHARS = 256 * 1024;
  var MAX_KEY_LENGTH = 256;

  /* 32-bit FNV-1a of a string, as a number. Shared with tab-sync-poller.js
   * (loaded after this file), which keys long hrefs the same way. */
  function hash32(text) {
    var hash = 0x811c9dc5;
    for (var i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash;
  }

  /* Length + FNV-1a of a full URL, for entries whose URL was truncated. */
  function hashUrl(url) {
    return url.length.toString(36) + '-' + hash32(url).toString(36);
  }

  /* { url, hash }: the stored form of `url` (truncated past the cap). */
  function storedUrl(url) {
    if (url.length <= MAX_URL_LENGTH) return { url: url, hash: null };
    var end = MAX_URL_LENGTH;
    var last = url.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1; // do not split a surrogate pair
    return { url: url.slice(0, end), hash: hashUrl(url) };
  }

  function sameStored(entry, stored) {
    return entry.url === stored.url && entry.hash === stored.hash;
  }

  function storedKey(key) {
    return typeof key === 'string' && key && key.length <= MAX_KEY_LENGTH ? key : null;
  }

  /* snapshot (optional): { urls, index, docs?, hashes? } to start from
   * (a duplicated tab). `index` is the effective position: a traversal in
   * flight in the source starts the copy at its target. */
  function create(snapshot) {
    var entries = [];
    var index = NONE;
    var target = NONE;
    var docSeq = 0;
    var totalChars = 0; // stored URL characters, for MAX_TOTAL_CHARS

    function cleanTitle(title) {
      return typeof title === 'string' ? title.trim().slice(0, 200) : '';
    }

    function makeEntry(stored, doc, key, title) {
      return { url: stored.url, doc: doc, key: key || null,
        hash: stored.hash || null, title: cleanTitle(title) };
    }

    if (snapshot && Array.isArray(snapshot.urls) && snapshot.urls.length) {
      var urls = snapshot.urls.slice(-MAX_ENTRIES);
      var dropped = snapshot.urls.length - urls.length;
      urls.forEach(function (u, i) {
        var stored = storedUrl(String(u == null ? '' : u));
        var hash = snapshot.hashes && snapshot.hashes[dropped + i];
        if (typeof hash === 'string' && hash.length <= 32) stored.hash = hash;
        var doc = snapshot.docs && snapshot.docs[dropped + i];
        doc = typeof doc === 'number' && isFinite(doc) && doc > 0 ? Math.floor(doc) : ++docSeq;
        if (doc > docSeq) docSeq = doc;
        entries.push(makeEntry(stored, doc, null,
          snapshot.titles && snapshot.titles[dropped + i]));
        totalChars += stored.url.length;
      });
      var at = typeof snapshot.index === 'number' && isFinite(snapshot.index) ? Math.floor(snapshot.index) - dropped : entries.length - 1;
      index = Math.max(0, Math.min(at, entries.length - 1));
      trim();
    }

    /* Drops the oldest entries past either cap. Only entries before the
     * committed one go, so trimming never touches the current entry or
     * the forward entries; a stack whose current entry alone is past
     * the character cap keeps it. */
    function trim() {
      var drop = 0;
      while (drop < index &&
          (entries.length - drop > MAX_ENTRIES ||
           totalChars - droppedChars(drop) > MAX_TOTAL_CHARS)) {
        drop++;
      }
      if (drop <= 0) return;
      totalChars -= droppedChars(drop);
      entries.splice(0, drop);
      index -= drop;
      if (target !== NONE) target -= drop;
    }

    function droppedChars(count) {
      var chars = 0;
      for (var i = 0; i < count; i++) chars += entries[i].url.length;
      return chars;
    }

    function effective() {
      return target !== NONE ? target : index;
    }

    /* The index of the entry a move made by someone else landed on. */
    function findLanding(stored, key) {
      var i;
      if (key) {
        for (i = 0; i < entries.length; i++) if (entries[i].key === key) return i;
      }
      for (var d = 1; d < entries.length; d++) {
        if (index - d >= 0 && sameStored(entries[index - d], stored)) return index - d;
        if (index + d < entries.length && sameStored(entries[index + d], stored)) return index + d;
      }
      return NONE;
    }

    function push(stored, sameDocument, key, title) {
      var doc = sameDocument && index !== NONE ? entries[index].doc : ++docSeq;
      var dropped = entries.splice(index + 1);
      dropped.forEach(function (entry) { totalChars -= entry.url.length; });
      entries.push(makeEntry(stored, doc, key, title));
      totalChars += stored.url.length;
      index = entries.length - 1;
      trim();
    }

    function refreshEntry(entry, stored, sameDocument, key, title) {
      totalChars += stored.url.length - entry.url.length;
      entry.url = stored.url;
      entry.hash = stored.hash;
      if (cleanTitle(title)) entry.title = cleanTitle(title);
      if (key) entry.key = key;
      if (!sameDocument) entry.doc = ++docSeq;
      trim(); // a longer replacement URL counts against the same cap
    }

    function observe(url, opts) {
      if (typeof url !== 'string' || !url) return;
      opts = opts || {};
      var type = opts.type || 'push';
      var sameDocument = !!opts.sameDocument;
      var key = storedKey(opts.key);
      var stored = storedUrl(url);
      var title = opts.title;

      if (target !== NONE) {
        index = target;
        target = NONE;
        refreshEntry(entries[index], stored, sameDocument, key, title);
        return;
      }
      if (index === NONE) {
        push(stored, false, key, title);
        return;
      }
      if (type === 'replace') {
        refreshEntry(entries[index], stored, sameDocument, key, title);
        return;
      }
      if (type === 'traverse') {
        var landing = findLanding(stored, key);
        if (landing !== NONE) {
          index = landing;
          refreshEntry(entries[index], stored, sameDocument, key, title);
          return;
        }
      }
      if (sameStored(entries[index], stored)) {
        /* The URL already current. A same-document push (pushState) still
         * makes a new entry in the browser, even for the same URL, so it
         * makes one here; a load of the same URL, a reload and a traverse
         * that landed here only refresh the entry. */
        if (type === 'push' && sameDocument) {
          push(stored, true, key, title);
        } else {
          refreshEntry(entries[index], stored, sameDocument, key, title);
        }
        return;
      }
      if (type === 'reload') {
        /* A reload that ended on another URL (a redirect): the entry keeps
         * its URL; only the bookkeeping moves. */
        refreshEntry(entries[index], { url: entries[index].url, hash: entries[index].hash }, sameDocument, key, title);
        return;
      }
      push(stored, sameDocument, key, title);
    }

    /*
     * Starts a step of `delta` entries from the effective position. Returns
     *   { index, url, key, delta, sameDocument }
     * or null when there is no such entry. `delta` is relative to the
     * committed entry (what history.go() would need); `sameDocument` is true
     * only when no other traversal is in flight and the target belongs to the
     * document that is showing now.
     */
    function beginTraversal(delta) {
      if (index === NONE || typeof delta !== 'number' || !isFinite(delta) ||
          Math.floor(delta) !== delta || delta === 0) return null;
      var inFlight = target !== NONE;
      var t = effective() + delta;
      if (t < 0 || t >= entries.length) return null;
      target = t;
      return {
        index: t,
        url: entries[t].url,
        /* True when the stored URL is a truncated form of the real
         * one: loading it would reopen a different address, so the
         * caller must move natively or not at all. */
        truncated: !!entries[t].hash,
        key: entries[t].key,
        delta: t - index,
        sameDocument: !inFlight && t !== index && entries[t].doc === entries[index].doc
      };
    }

    function cancelTraversal() {
      target = NONE;
    }

    /* Puts a cancelled traversal back in flight at `at`, so a load that
     * arrives after the step was given up on still settles on its entry.
     * Returns false when there is no such entry or a step is in flight. */
    function resumeTraversal(at) {
      if (target !== NONE || typeof at !== 'number' || Math.floor(at) !== at || at < 0 || at >= entries.length) return false;
      target = at;
      return true;
    }

    return {
      observe: observe,
      beginTraversal: beginTraversal,
      cancelTraversal: cancelTraversal,
      resumeTraversal: resumeTraversal,
      pendingIndex: function () { return target; },
      pendingUrl: function () { return target === NONE ? null : entries[target].url; },
      /* Whether the entry at `at` (or the committed entry, for -1)
       * is stored truncated: its URL is not the whole address. */
      truncatedAt: function (at) {
        var i = at === -1 ? index : at;
        return i >= 0 && i < entries.length && !!entries[i].hash;
      },
      /* Whether `url` (in full, however long) is the entry at `at`,
       * the committed entry, or the traversal target, judged in the
       * stored form: a caller comparing a displayed URL - capped far
       * below this module's cap - against pendingUrl() would call
       * two URLs that differ only past the
       * display cap the same, and one URL past that cap different
       * from itself. */
      matchesAt: function (at, url) {
        return typeof url === 'string' && at >= 0 && at < entries.length &&
          sameStored(entries[at], storedUrl(url));
      },
      matchesCurrent: function (url) {
        return typeof url === 'string' && index !== NONE &&
          sameStored(entries[index], storedUrl(url));
      },
      matchesPending: function (url) {
        return typeof url === 'string' && target !== NONE &&
          sameStored(entries[target], storedUrl(url));
      },
      canGoBack: function () { return effective() > 0; },
      canGoForward: function () { var e = effective(); return e !== NONE && e < entries.length - 1; },
      /* plain data, for tests and for duplicating a tab */
      /* The document title changed without a navigation (or arrived
       * after the entry was recorded): keep it on the current entry. */
      setTitle: function (title) {
        var clean = cleanTitle(title);
        if (index !== NONE && clean && entries[index].title !== clean) {
          entries[index].title = clean;
          return true;
        }
        return false;
      },
      snapshot: function () {
        return {
          urls: entries.map(function (e) { return e.url; }),
          docs: entries.map(function (e) { return e.doc; }),
          hashes: entries.map(function (e) { return e.hash; }),
          titles: entries.map(function (e) { return e.title; }),
          index: effective()
        };
      }
    };
  }

  Y.tabHistory = {
    create: create,
    hash32: hash32,
    /* The stored form of a URL as one comparable string, for a
     * caller keeping a URL only to tell whether a later report
     * names the same one (tab-sync-poller.js fragmentRecorded). */
    storedKey: function (url) {
      var stored = storedUrl(String(url));
      return JSON.stringify([stored.url, stored.hash]);
    }
  };
})(window);
