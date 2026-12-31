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
 * An entry is { url, doc, key, hash, title, state, initiatorOrigin };
 * initiatorOrigin is the origin of the page that started the
 * navigation that made the entry, or null where the user did
 * (the address bar, a bookmark): a step back to the entry
 * carries cookies as a browser carries them for that
 * navigation, the Lax set cross-site, not the full set an
 * address-bar navigation gets. title is the document
 * title last seen on that entry (capped), so history lists can name
 * past entries, not only the current one. two entries with the same URL stay
 * distinct. `url` is capped at MAX_URL_LENGTH characters: a longer URL is
 * stored truncated, with `hash` identifying the full URL, so two URLs that
 * differ only past the cap stay distinct entries and a truncated entry is
 * never mistaken for the full one. The stack as a whole is capped at
 * MAX_ENTRIES entries and MAX_TOTAL_CHARS stored URL characters, whichever
 * is reached first, so a run of very long URLs cannot pin unbounded text
 * on the tab; the oldest entries go first, then the farthest forward
 * ones, and the current entry is never dropped to meet the cap.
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
 *      state         the entry's history.state, when the page's
 *                    pushState / replaceState report carries it; a
 *                    traversal step hands it back for the popstate
 *                    the shell dispatches itself. There is no size
 *                    cap on a state beyond the entry cap: the page
 *                    made the value and the browser keeps its own
 *                    copy per entry, and a cap here could only
 *                    hand back a different state than the entry's.
 *                    A stored state is never mutated in place and
 *                    never handed to a page as itself: it is cloned
 *                    on the way in from the page and on the way
 *                    back out, so snapshots, copies and the
 *                    closed-tab stack share the one stored object
 *                    instead of each cloning every entry's state
 *      fromCommitted a pushState / replaceState report made from
 *                    the committed entry while a traversal is
 *                    still in flight (the document has not landed
 *                    yet): the report is recorded against the
 *                    committed entry and the step stands, unless
 *                    the push truncates the step's target away
 *      initiatorOrigin the origin of the page that started the
 *                    navigation being recorded, or null where the
 *                    user did. A same-document entry stands on
 *                    its own origin instead, as a step back to it
 *                    does in a browser. A traversal landing and a
 *                    reload keep the entry's own, whatever is
 *                    passed
 *      keepInitiator a replace that stands on the entry it
 *                    already is (a duplicate or reopen loading
 *                    onto its starting entry) keeps that entry's
 *                    initiator
 *      landedUrl     the address a pushState / replaceState report
 *                    leaves, when that report is made from the
 *                    traversal's target (a popstate handler): the
 *                    step settles on its entry first, then the
 *                    report is recorded from there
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
  var MAX_ENTRIES = Y.config.MAX_TAB_HISTORY_ENTRIES;
  /* The longest URL an entry stores: the bridge address cap
   * (config.js MAX_BRIDGE_URL, loaded before this file in the
   * container bundle), so an entry holds whole any address the
   * interface may submit or show, and only a longer URL the frame
   * settled on is stored truncated, with its hash. */
  var MAX_URL_LENGTH = Y.config.MAX_BRIDGE_URL;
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
    return { url: Y.text.truncate(url, MAX_URL_LENGTH), hash: hashUrl(url) };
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
      /* The title cap the history lists carry (config
       * MAX_HISTORY_TITLE), so a stored title crosses whole. */
      return typeof title === 'string'
        ? Y.text.truncate(Y.text.stripControlBidi(title).trim(),
            Y.config.MAX_HISTORY_TITLE) : '';
    }

    /* The state as the entry keeps it: a clone, as the browser
     * clones it into session history, so a page mutating the
     * object it pushed does not rewrite the entry. A state that
     * does not clone stands as null. */
    function cloneState(state) {
      if (state === null || state === undefined) return null;
      try {
        return structuredClone(state);
      } catch (err) {
        return null;
      }
    }

    /* `adopt` is for a snapshot's states, which are stored states
     * already (see snapshot): the entry shares the object rather
     * than cloning it again. Anything from a page is cloned. */
    /* An initiator origin in canonical form, or null: only an
     * http(s) origin stands. */
    function cleanInitiator(value) {
      if (typeof value !== 'string' || !value) return null;
      try {
        var u = new URL(value);
        return u.protocol === 'http:' || u.protocol === 'https:'
          ? u.origin : null;
      } catch (err) {
        return null;
      }
    }

    function originOfUrl(url) {
      try { return cleanInitiator(new URL(url).origin); }
      catch (err) { return null; }
    }

    function makeEntry(stored, doc, key, title, state, adopt, initiatorOrigin) {
      return { url: stored.url, doc: doc, key: key || null,
        hash: stored.hash || null, title: cleanTitle(title),
        initiatorOrigin: cleanInitiator(initiatorOrigin),
        state: adopt ? (state === undefined ? null : state)
          : cloneState(state) };
    }

    if (snapshot && Array.isArray(snapshot.urls) && snapshot.urls.length) {
      /* Keep a window around the snapshot's position, not simply
       * the newest entries: a copy made while stepped back must
       * stay on that entry and keep its forward entries, within
       * the same cap as any other stack. */
      var rawIndex = typeof snapshot.index === 'number' &&
        isFinite(snapshot.index) ? Math.floor(snapshot.index) : snapshot.urls.length - 1;
      rawIndex = Math.max(0, Math.min(rawIndex, snapshot.urls.length - 1));
      var dropped = Math.max(0, Math.min(rawIndex - Math.floor(MAX_ENTRIES / 2),
        snapshot.urls.length - MAX_ENTRIES));
      var urls = snapshot.urls.slice(dropped, dropped + MAX_ENTRIES);
      urls.forEach(function (u, i) {
        var stored = storedUrl(String(u == null ? '' : u));
        var hash = snapshot.hashes && snapshot.hashes[dropped + i];
        if (typeof hash === 'string' && hash.length <= 32) stored.hash = hash;
        var doc = snapshot.docs && snapshot.docs[dropped + i];
        doc = typeof doc === 'number' && isFinite(doc) && doc > 0 ? Math.floor(doc) : ++docSeq;
        if (doc > docSeq) docSeq = doc;
        entries.push(makeEntry(stored, doc, null,
          snapshot.titles && snapshot.titles[dropped + i],
          snapshot.states && snapshot.states[dropped + i], true,
          snapshot.initiators && snapshot.initiators[dropped + i]));
        totalChars += stored.url.length;
      });
      index = rawIndex - dropped;
      trim();
    }

    /* Drops entries past either cap: the oldest ones first, and
     * when the committed entry is too near the start for that to
     * be enough (a stack stepped far back, or a snapshot of one),
     * the farthest forward entries. The committed entry and a
     * traversal target are never dropped; if those alone are past
     * the character cap, they stay. */
    function trim() {
      while (entries.length > MAX_ENTRIES || totalChars > MAX_TOTAL_CHARS) {
        var low = target === NONE ? index : Math.min(index, target);
        var high = target === NONE ? index : Math.max(index, target);
        if (low > 0) {
          totalChars -= entries[0].url.length;
          entries.splice(0, 1);
          index--;
          if (target !== NONE) target--;
        } else if (entries.length - 1 > high) {
          totalChars -= entries[entries.length - 1].url.length;
          entries.pop();
        } else {
          return;
        }
      }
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

    function push(stored, sameDocument, key, title, state, initiatorOrigin) {
      var doc = sameDocument && index !== NONE ? entries[index].doc : ++docSeq;
      var dropped = entries.splice(index + 1);
      dropped.forEach(function (entry) { totalChars -= entry.url.length; });
      entries.push(makeEntry(stored, doc, key, title, state, false,
        sameDocument ? originOfUrl(stored.url) : initiatorOrigin));
      totalChars += stored.url.length;
      index = entries.length - 1;
      trim();
    }

    function refreshEntry(entry, stored, sameDocument, key, title, state,
        initiatorOrigin, keepInitiator) {
      totalChars += stored.url.length - entry.url.length;
      entry.url = stored.url;
      entry.hash = stored.hash;
      /* A title that is present but empty clears the old one: the
       * document's title went away, and a stale name must not stay
       * on the entry. Only an absent title leaves it alone. */
      if (typeof title === 'string') entry.title = cleanTitle(title);
      /* The entry's own stored state handed back (a restore
       * landing on its entry) is already the stored form. */
      if (state !== undefined && state !== entry.state) {
        entry.state = cloneState(state);
      }
      if (key) entry.key = key;
      if (!keepInitiator) {
        entry.initiatorOrigin = sameDocument
          ? originOfUrl(stored.url) : cleanInitiator(initiatorOrigin);
      }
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
      var state = opts.state;

      if (target !== NONE && opts.fromCommitted) {
        /* The document still stands on the committed entry; the
         * step has not landed. A replace rewrites that entry and
         * the step stands. A push truncates what is ahead of the
         * committed entry: a step heading forward loses its
         * target to that truncation and dies with it, as it does
         * in the browser, while a step heading back keeps its
         * target and the pushed entry joins the forward chain
         * behind the committed entry, where the browser puts it. */
        if (type === 'replace') {
          refreshEntry(entries[index], stored, true, key, title, state);
          return;
        }
        if (target > index) {
          target = NONE;
          push(stored, true, key, title, state);
          return;
        }
        var droppedForward = entries.splice(index + 1);
        droppedForward.forEach(function (entry) { totalChars -= entry.url.length; });
        entries.splice(index + 1, 0,
          makeEntry(stored, entries[index].doc, key, title, state, false,
            originOfUrl(stored.url)));
        totalChars += stored.url.length;
        trim();
        return;
      }
      if (target !== NONE && typeof opts.landedUrl === 'string' && opts.landedUrl) {
        /* The report comes from the step's target: the step has
         * landed in the document, whatever the shell has seen of
         * it. Settle on that entry - keeping its state, which the
         * report's state is not - then record the report from
         * there below. */
        index = target;
        target = NONE;
        refreshEntry(entries[index], storedUrl(opts.landedUrl), true, null, title, undefined, null, true);
      } else if (target !== NONE) {
        index = target;
        target = NONE;
        refreshEntry(entries[index], stored, sameDocument, key, title, state, null, true);
        return;
      }
      if (index === NONE) {
        push(stored, false, key, title, state, opts.initiatorOrigin);
        return;
      }
      if (type === 'replace') {
        refreshEntry(entries[index], stored, sameDocument, key, title, state,
          opts.initiatorOrigin, !!opts.keepInitiator);
        return;
      }
      if (type === 'traverse') {
        var landing = findLanding(stored, key);
        if (landing !== NONE) {
          index = landing;
          refreshEntry(entries[index], stored, sameDocument, key, title, state, null, true);
          return;
        }
      }
      if (sameStored(entries[index], stored)) {
        /* The URL already current. A same-document push (pushState) still
         * makes a new entry in the browser, even for the same URL, so it
         * makes one here; a load of the same URL, a reload and a traverse
         * that landed here only refresh the entry. */
        if (type === 'push' && (sameDocument || opts.entry)) {
          /* opts.entry: a new document's first entry, recorded
           * from its pushState during load, is a new entry even
           * when it names the address already current. */
          push(stored, sameDocument, key, title, state, opts.initiatorOrigin);
        } else {
          refreshEntry(entries[index], stored, sameDocument, key, title, state, null, true);
        }
        return;
      }
      if (type === 'reload') {
        /* A reload that ended on another URL (a redirect): the entry keeps
         * its URL; only the bookkeeping moves. */
        refreshEntry(entries[index], { url: entries[index].url, hash: entries[index].hash }, sameDocument, key, title, state, null, true);
        return;
      }
      push(stored, sameDocument, key, title, state, opts.initiatorOrigin);
    }

    /*
     * Starts a step of `delta` entries from the effective position. Returns
     *   { index, url, key, delta, sameDocument }
     * or null when there is no such entry. `delta` is relative to the
     * committed entry; `sameDocument` is true when the target belongs to
     * the document that is showing now, including a step composed on a
     * traversal still in flight (its target may be the committed entry
     * itself, when a Back and a Forward cancel out).
     */
    function beginTraversal(delta) {
      if (index === NONE || typeof delta !== 'number' || !isFinite(delta) ||
          Math.floor(delta) !== delta || delta === 0) return null;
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
        state: cloneState(entries[t].state),
        initiatorOrigin: entries[t].initiatorOrigin || null,
        delta: t - index,
        sameDocument: entries[t].doc === entries[index].doc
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
      /* Whether `url` is an entry of the committed entry's
       * document: the frame may stand on such an entry rather
       * than the committed one while a step is in flight (a
       * pushState made from the committed entry during it). */
      inCurrentDocument: function (url) {
        if (typeof url !== 'string' || index === NONE) return false;
        var stored = storedUrl(url);
        return entries.some(function (entry) {
          return entry.doc === entries[index].doc && sameStored(entry, stored);
        });
      },
      matchesCurrent: function (url) {
        return typeof url === 'string' && index !== NONE &&
          sameStored(entries[index], storedUrl(url));
      },
      matchesPending: function (url) {
        return typeof url === 'string' && target !== NONE &&
          sameStored(entries[target], storedUrl(url));
      },
      /* Whether `url` is an entry strictly between the committed
       * entry and a traversal target: a composed step (Back pressed
       * twice before the first landed) passes through it on the way
       * to the target, so a report of it is the step in progress,
       * not a navigation of the page's own. */
      pendingProgress: function (url) {
        if (typeof url !== 'string' || target === NONE) return false;
        var stored = storedUrl(url);
        if (target === index) {
          /* A Back and a Forward that cancel out: the step passes
           * through a neighbouring entry and returns, so a report
           * of either neighbour is that excursion. */
          return (index > 0 && sameStored(entries[index - 1], stored)) ||
            (index + 1 < entries.length &&
              sameStored(entries[index + 1], stored));
        }
        var low = Math.min(index, target);
        var high = Math.max(index, target);
        for (var i = low + 1; i < high; i++) {
          if (sameStored(entries[i], stored)) return true;
        }
        return false;
      },
      /* How many entries stand recorded. */
      length: function () { return entries.length; },
      canGoBack: function () { return effective() > 0; },
      canGoForward: function () { var e = effective(); return e !== NONE && e < entries.length - 1; },
      /* The document title changed without a navigation (or arrived
       * after the entry was recorded): keep it on the current entry. */
      setTitle: function (title) {
        if (typeof title !== 'string') return false;
        var clean = cleanTitle(title);
        if (index !== NONE && entries[index].title !== clean) {
          entries[index].title = clean;
          return true;
        }
        return false;
      },
      /* The committed entry's state, cloned: what a document
       * loaded onto that entry (a duplicate, a reopen, a step
       * across documents) starts with. */
      currentState: function () {
        return index === NONE ? null : cloneState(entries[index].state);
      },
      /* The effective entry's stored state itself, shared, for
       * tab.restoreEntry: it only hands the state back through
       * initialHistoryState, which clones it for the page, and
       * through observe, where the identity stands as stored.
       * Never hand it to a page or mutate it. */
      restoreState: function () {
        var e = effective();
        return e === NONE ? null : entries[e].state;
      },
      /* The committed position, for a list that marks where the
       * tab stands rather than where a step is heading. */
      committedIndex: function () { return index; },
      /* The committed entry now belongs to a new document
       * instance (its reload committed and reported a step
       * during the load): entries of the old instance keep their
       * number, so a step back to one loads it instead of moving
       * in place in the reloaded document. */
      regroupCurrent: function () {
        if (index !== NONE) entries[index].doc = ++docSeq;
      },
      /* Plain data, for tests and for duplicating a tab. States
       * are included only when asked for, and then as the stored
       * objects themselves, shared with the entries (and with
       * any copy or closed-tab record made from them): a stored
       * state is never mutated and is cloned before a page sees
       * it, so sharing it cannot rewrite another tab's entry,
       * and closing and reopening the same tab does not clone
       * its states into every record on the reopen stack. The
       * caller must not mutate them either. */
      snapshot: function (includeStates) {
        var snap = {
          urls: entries.map(function (e) { return e.url; }),
          docs: entries.map(function (e) { return e.doc; }),
          hashes: entries.map(function (e) { return e.hash; }),
          titles: entries.map(function (e) { return e.title; }),
          initiators: entries.map(function (e) {
            return e.initiatorOrigin || null;
          }),
          index: effective()
        };
        if (includeStates) {
          snap.states = entries.map(function (e) { return e.state; });
        }
        return snap;
      }
    };
  }

  Y.tabHistory = {
    create: create,
    /* The stack's stored-URL character cap, for the container's
     * restore bound: a snapshot address past it is not kept. */
    MAX_TOTAL_CHARS: MAX_TOTAL_CHARS,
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
