/*
 * A tab's sound: whether its media is playing audibly, and holding
 * its media elements muted while the tab's site is muted.
 *
 * The container can reach every document in a tab (the proxied page
 * and its nested frames are same-origin documents of this shell),
 * so this walks them directly - no patch hook and no message from
 * the page is involved, and nothing here trusts the page: media
 * state is read and written through this realm's native media
 * accessors, captured below, never the element's own
 * properties, so a descriptor the page defines on an element
 * (muted reading true, volume reading 0, an audioTracks of
 * length 0 where the browser carries none) cannot stand in
 * for the medium's state or take the site mute's write.
 *
 *   var audio = Y.tabAudio.create({ onChange(tab) });
 *   audio.scan(tab)   re-read the tab: apply tab.muted to every
 *                     media element, recompute tab.audible, and
 *                     report through onChange when audible changed
 *
 * scan runs on a timer (tab-manager.js), on load, and when the
 * mute state flips. Between scans, capture-phase media events on
 * each document found (play / playing / pause / ended /
 * volumechange) re-run the scan at once, so media that starts -
 * including media added after load - is muted and reported without
 * waiting for the timer. A document the walk cannot reach (a
 * nested frame whose document is not same-origin with the shell)
 * cannot be muted or counted, and the scan is incomplete for it:
 * tab.audibleUnknown says silence was not established, rather
 * than the tab reading as silent.
 *
 * Muting remembers each element's own muted state and restores it
 * on unmute, so a page that muted its own media stays muted. A
 * page muting its media while the site mute already holds it
 * muted is not observable from here (a same-value set fires no
 * volumechange); the patch holds that intent in the page realm
 * and puts the mute back as the restore's volumechange passes
 * (scramjet-patch.js). An
 * element is audible when it is playing, has volume, and would be
 * heard but for the site mute; a video with no audio track the
 * browser reports (audioTracks, where present) is not audible.
 * Sound a page makes without a media element (Web Audio) is
 * neither detected nor muted. Media in an open shadow tree is
 * walked like media in the document (its frames too); media in a
 * closed shadow tree and media never attached to the document
 * (a detached element a script plays) cannot be reached from
 * here and is neither detected nor muted either.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  /* Bounds on one scan: a page cannot make the shell walk an
   * unbounded frame tree or media list several times a second,
   * and the walk itself stops at the caps instead of first
   * materialising the whole document to count it: a document's
   * media and frames come from its live tag collections, read
   * only as far as the caps reach, and the shadow-host walk is
   * a tree walker that stops at the examined cap, so one scan
   * of a document costs the caps, not the document's size. An
   * open shadow root has no tag collection, so its media and
   * frames are selector queries over that tree, in proportion
   * to the tree; its shadow-host walk stops at the same cap.
   * Playing media is scanned first, so paused filler cannot push
   * the sounding element past the paused cap and out of the mute;
   * it has a cap of its own (the same per-document number), and
   * one scan examines at most MAX_MEDIA_EXAMINED elements of a
   * document looking for it, so neither list is walked whole
   * however long it is. A scan that stops at any cap - documents,
   * examined, playing - or cannot reach a document in the tab is
   * incomplete: what it found stands, and
   * tab.audibleUnknown says silence was not established, instead
   * of reporting the tab audible (which it may not be) or silent
   * (which it may not be either). The examined cap is a design
   * choice: past it, a sounding element can stand unmuted and
   * unreported-but-for-the-unknown flag, which is the price of
   * bounding the walk. */
  var MAX_AUDIO_DOCUMENTS = 32;
  var MAX_MEDIA_PER_DOCUMENT = 200;
  var MAX_MEDIA_EXAMINED = 1000;

  /* This realm's native accessors, captured as the script
   * loads: called on an element of a proxied document they
   * answer for the element itself, whatever descriptor the
   * page defined on it or on its own realm's prototype. A
   * property this browser's media element does not carry
   * (audioTracks in Chromium) has no getter here and is not
   * read live either: a page-defined stand-in would answer
   * in its place. */
  function nativeGetter(ctor, prop) {
    var desc = ctor && ctor.prototype &&
      Object.getOwnPropertyDescriptor(ctor.prototype, prop);
    return desc && typeof desc.get === 'function' ? desc.get : null;
  }
  var mediaMutedDesc = global.HTMLMediaElement &&
    Object.getOwnPropertyDescriptor(
      global.HTMLMediaElement.prototype, 'muted');
  var getMuted = mediaMutedDesc && mediaMutedDesc.get;
  var setMuted = mediaMutedDesc && mediaMutedDesc.set;
  var getVolume = nativeGetter(global.HTMLMediaElement, 'volume');
  var getPaused = nativeGetter(global.HTMLMediaElement, 'paused');
  var getEnded = nativeGetter(global.HTMLMediaElement, 'ended');
  var getAudioTracks = nativeGetter(global.HTMLMediaElement, 'audioTracks');
  var getShadowRoot = nativeGetter(global.Element, 'shadowRoot');
  var nativeAddEventListener = global.EventTarget &&
    global.EventTarget.prototype.addEventListener;
  function read(getter, el) {
    return getter ? getter.call(el) : undefined;
  }

  function create(opts) {
    var onChange = (opts && opts.onChange) || function () {};
    /* element -> the muted state the page itself had, recorded
     * when the site mute first silences it */
    var pageMuted = new WeakMap();
    /* Documents already carrying the capture listeners, each with
     * the tab it currently belongs to. The listeners are attached
     * once per document and read the tab from the record: a
     * document a pooled frame element carries into a new tab (an
     * about:blank or internal document that survives the reuse)
     * must not collect a fresh set of listeners, closing over
     * each dead tab in turn, on every reuse. */
    var watched = new WeakMap();

    function watch(tab, doc) {
      var record = watched.get(doc);
      if (record) {
        record.tab = tab;
        return;
      }
      record = { tab: tab };
      watched.set(doc, record);
      ['play', 'playing', 'pause', 'ended', 'volumechange'].forEach(function (type) {
        try {
          nativeAddEventListener.call(doc, type, function () {
            if (record.tab && !record.tab.closed) scan(record.tab);
          }, true);
        } catch (err) { /* a document going away mid-scan */ }
      });
    }

    function applyTo(tab, el) {
      try {
        if (tab.muted) {
          if (!pageMuted.has(el)) pageMuted.set(el, !!read(getMuted, el));
          else if (!read(getMuted, el)) {
            /* The page unmuted its own media under the site mute:
             * that is its current intent, remembered for the
             * unmute, and the element is silenced again at once. */
            pageMuted.set(el, false);
          }
          if (!read(getMuted, el)) setMuted.call(el, true);
        } else if (pageMuted.has(el)) {
          var own = pageMuted.get(el);
          pageMuted.delete(el);
          if (!!read(getMuted, el) !== own) setMuted.call(el, own);
        }
      } catch (err) { /* an element going away mid-scan */ }
    }

    function isAudible(tab, el) {
      try {
        if (read(getPaused, el) || read(getEnded, el) ||
            !(read(getVolume, el) > 0)) return false;
        /* Muted by the page itself is silent; muted by the site
         * mute is playing sound the user chose not to hear. */
        var ownMuted = pageMuted.has(el) ? pageMuted.get(el)
          : !!read(getMuted, el);
        if (ownMuted) return false;
        var tracks = read(getAudioTracks, el);
        if (tracks && typeof tracks.length === 'number' && tracks.length === 0) {
          return false;
        }
        return true;
      } catch (err) {
        return false;
      }
    }

    /* One document's media, frames and open shadow roots. A media
     * element in an open shadow tree is not in the document's own
     * query, and its play event does not cross the shadow boundary
     * to the document listeners, so the trees are walked: each
     * root's media and frames are collected, then its elements are
     * examined for an open shadow root to walk in turn, within the
     * examined cap - past it the walk is incomplete, as a media
     * list past the cap already was. A closed shadow tree reports
     * no root here and stands unreachable. */
    function collect(doc) {
      var media = [];
      var frames = [];
      var roots = [];
      var queue = [doc];
      var incomplete = false;
      var examined = 0;
      /* One tag list into `out`, as far as `cap` reaches: past
       * the cap the rest is not read and the scan is incomplete,
       * as a list past the cap already was. A document's lists
       * are its live tag collections, so reading the first
       * entries costs those entries, not the document; a shadow
       * root's are selector results (the header note). Audio
       * stands before video and iframe before frame, where a
       * selector answered in document order: within the caps the
       * set collected is the same, and past a cap the scan is
       * incomplete either way. */
      function take(list, out, cap) {
        var room = cap - out.length;
        if (list.length > room) incomplete = true;
        var count = Math.min(list.length, Math.max(room, 0));
        for (var i = 0; i < count; i++) out.push(list[i]);
      }
      while (queue.length) {
        var root = queue.shift();
        if (roots.indexOf(root) !== -1) continue;
        roots.push(root);
        try {
          if (root.getElementsByTagName) {
            take(root.getElementsByTagName('audio'),
              media, MAX_MEDIA_EXAMINED);
            take(root.getElementsByTagName('video'),
              media, MAX_MEDIA_EXAMINED);
            /* Frames past the document cap cannot be visited
             * (documentsOf), so they are not collected either. */
            take(root.getElementsByTagName('iframe'),
              frames, MAX_AUDIO_DOCUMENTS);
            take(root.getElementsByTagName('frame'),
              frames, MAX_AUDIO_DOCUMENTS);
          } else {
            take(root.querySelectorAll('audio, video'),
              media, MAX_MEDIA_EXAMINED);
            take(root.querySelectorAll('iframe, frame'),
              frames, MAX_AUDIO_DOCUMENTS);
          }
          var owner = root.ownerDocument || root;
          var walker = owner.createTreeWalker(root, 1); // elements
          var element;
          while ((element = walker.nextNode())) {
            if (examined >= MAX_MEDIA_EXAMINED) {
              incomplete = true;
              break;
            }
            examined++;
            var shadow = null;
            try { shadow = read(getShadowRoot, element); }
            catch (err) { /* an element going away mid-scan */ }
            if (shadow) queue.push(shadow);
          }
        } catch (err) { incomplete = true; }
      }
      return {
        media: media, frames: frames, roots: roots,
        incomplete: incomplete
      };
    }

    /* Every reachable document in the tab, the top one first, up
     * to the cap, each with its collected media; `incomplete` says
     * frames stood past the cap, a document in the tab could not
     * be reached at all, or a document's walk stopped at its cap. */
    function documentsOf(tab) {
      var docs = [];
      var queue = [];
      var incomplete = false;
      try {
        if (tab.iframe.contentWindow) queue.push(tab.iframe.contentWindow);
        else incomplete = true;
      } catch (err) { incomplete = true; }
      while (queue.length && docs.length < MAX_AUDIO_DOCUMENTS) {
        var win = queue.shift();
        var doc = null;
        try { doc = win.document; } catch (err) { /* not reachable */ }
        if (!doc) { incomplete = true; continue; }
        if (docs.some(function (entry) { return entry.doc === doc; })) {
          continue;
        }
        var entry = collect(doc);
        entry.doc = doc;
        if (entry.incomplete) incomplete = true;
        docs.push(entry);
        for (var i = 0; i < entry.frames.length; i++) {
          if (docs.length + queue.length >= MAX_AUDIO_DOCUMENTS) {
            incomplete = true;
            break;
          }
          try {
            var childWin = Y.frameAccess.contentWindow(entry.frames[i]);
            if (childWin) {
              queue.push(childWin);
            } else incomplete = true;
          } catch (err) { incomplete = true; }
        }
      }
      if (queue.length) incomplete = true;
      return { docs: docs, incomplete: incomplete };
    }

    function scan(tab) {
      if (!tab || tab.closed) return;
      var audible = false;
      var incomplete = false;
      var found = documentsOf(tab);
      if (found.incomplete) incomplete = true;
      found.docs.forEach(function (entry) {
        /* The capture listeners stand on every root walked, so a
         * play inside an open shadow tree - whose event does not
         * reach the document - still re-runs the scan at once. */
        entry.roots.forEach(function (root) { watch(tab, root); });
        var media = entry.media;
        /* Playing media first: the mute and the audible judgement
         * must reach the sounding element however many paused ones
         * precede it, within the examined and playing caps.
         * Paused media fills its own cap, for restoring its own
         * muted state on unmute. */
        var pausedBudget = MAX_MEDIA_PER_DOCUMENT;
        var playingBudget = MAX_MEDIA_PER_DOCUMENT;
        var i;
        for (i = 0; i < media.length; i++) {
          if (i >= MAX_MEDIA_EXAMINED) { incomplete = true; break; }
          var playing = false;
          try {
            playing = !read(getPaused, media[i]) &&
              !read(getEnded, media[i]);
          }
          catch (err) { /* an element going away */ }
          if (!playing) continue;
          if (playingBudget <= 0) { incomplete = true; continue; }
          playingBudget--;
          applyTo(tab, media[i]);
          if (!audible && isAudible(tab, media[i])) audible = true;
        }
        for (i = 0; i < media.length && pausedBudget > 0; i++) {
          if (i >= MAX_MEDIA_EXAMINED) { incomplete = true; break; }
          var isPaused = false;
          try {
            isPaused = read(getPaused, media[i]) ||
              read(getEnded, media[i]);
          }
          catch (err) { /* an element going away */ }
          if (!isPaused) continue;
          pausedBudget--;
          applyTo(tab, media[i]);
        }
      });
      /* Past a cap, or short of a document, silence is not
       * established: audible reports only what was found sounding,
       * and audibleUnknown carries the rest, so the display never
       * claims either way. */
      if (tab.audible !== audible || tab.audibleUnknown !== incomplete) {
        tab.audible = audible;
        tab.audibleUnknown = incomplete;
        onChange(tab);
      }
    }

    return { scan: scan };
  }

  Y.tabAudio = { create: create };
})(window);
