/*
 * A tab's sound: whether its media is playing audibly, and holding
 * its media elements muted while the tab's site is muted.
 *
 * The container can reach every document in a tab (the proxied page
 * and its nested frames are same-origin documents of this shell),
 * so this walks them directly - no patch hook and no message from
 * the page is involved, and nothing here trusts the page: media
 * state is read from the elements themselves, and the only write
 * is the `muted` property of media elements.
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
 * is skipped: its media is neither muted nor counted.
 *
 * Muting remembers each element's own muted state and restores it
 * on unmute, so a page that muted its own media stays muted. An
 * element is audible when it is playing, has volume, and would be
 * heard but for the site mute; a video with no audio track the
 * browser reports (audioTracks, where present) is not audible.
 * Sound a page makes without a media element (Web Audio) is
 * neither detected nor muted.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  /* Bounds on one scan: a page cannot make the shell walk an
   * unbounded frame tree or media list several times a second. */
  var MAX_DOCUMENTS = 32;
  var MAX_MEDIA_PER_DOCUMENT = 200;

  function create(opts) {
    var onChange = (opts && opts.onChange) || function () {};
    /* element -> the muted state the page itself had, recorded
     * when the site mute first silences it */
    var pageMuted = new WeakMap();
    /* documents already carrying the capture listeners, and the
     * tab each belongs to (a pooled frame element serves a new tab
     * with a fresh document, so a document names one tab for life) */
    var watched = new WeakMap();

    function watch(tab, doc) {
      if (watched.get(doc) === tab) return;
      watched.set(doc, tab);
      ['play', 'playing', 'pause', 'ended', 'volumechange'].forEach(function (type) {
        try {
          doc.addEventListener(type, function () {
            if (!tab.closed) scan(tab);
          }, true);
        } catch (err) { /* a document going away mid-scan */ }
      });
    }

    function applyTo(tab, el) {
      try {
        if (tab.muted) {
          if (!pageMuted.has(el)) pageMuted.set(el, !!el.muted);
          if (!el.muted) el.muted = true;
        } else if (pageMuted.has(el)) {
          var own = pageMuted.get(el);
          pageMuted.delete(el);
          if (!!el.muted !== own) el.muted = own;
        }
      } catch (err) { /* an element going away mid-scan */ }
    }

    function isAudible(tab, el) {
      try {
        if (el.paused || el.ended || !(el.volume > 0)) return false;
        /* Muted by the page itself is silent; muted by the site
         * mute is playing sound the user chose not to hear. */
        var ownMuted = pageMuted.has(el) ? pageMuted.get(el) : !!el.muted;
        if (ownMuted) return false;
        var tracks = el.audioTracks;
        if (tracks && typeof tracks.length === 'number' && tracks.length === 0) {
          return false;
        }
        return true;
      } catch (err) {
        return false;
      }
    }

    /* Every reachable document in the tab, the top one first. */
    function documentsOf(tab) {
      var docs = [];
      var queue = [];
      try {
        if (tab.iframe.contentWindow) queue.push(tab.iframe.contentWindow);
      } catch (err) { /* frame gone */ }
      while (queue.length && docs.length < MAX_DOCUMENTS) {
        var win = queue.shift();
        var doc = null;
        try { doc = win.document; } catch (err) { /* not reachable */ }
        if (!doc || docs.indexOf(doc) !== -1) continue;
        docs.push(doc);
        try {
          var frames = doc.querySelectorAll('iframe, frame');
          for (var i = 0; i < frames.length && docs.length + queue.length < MAX_DOCUMENTS; i++) {
            try {
              if (frames[i].contentWindow) queue.push(frames[i].contentWindow);
            } catch (err) { /* not reachable */ }
          }
        } catch (err) { /* document going away */ }
      }
      return docs;
    }

    function scan(tab) {
      if (!tab || tab.closed) return;
      var audible = false;
      documentsOf(tab).forEach(function (doc) {
        watch(tab, doc);
        var media;
        try {
          media = doc.querySelectorAll('audio, video');
        } catch (err) {
          return;
        }
        var count = Math.min(media.length, MAX_MEDIA_PER_DOCUMENT);
        for (var i = 0; i < count; i++) {
          applyTo(tab, media[i]);
          if (!audible && isAudible(tab, media[i])) audible = true;
        }
      });
      if (tab.audible !== audible) {
        tab.audible = audible;
        onChange(tab);
      }
    }

    return { scan: scan };
  }

  Y.tabAudio = { create: create };
})(window);
