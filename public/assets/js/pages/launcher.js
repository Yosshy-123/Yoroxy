/*
 * Launcher (loaded by /index.html).
 *
 * Opens the browser shell in a fresh about:blank tab (so the shell never
 * shows this site's URL), then sends the original tab to a neutral page.
 * If the pop-up is blocked, a button offers to retry from a user gesture (and
 * keeps working for as many tries as it takes). /container.html is a real page
 * (the E2E suite opens it directly), but this launcher is the way in: only an
 * about:blank window keeps the shell's address out of the address bar, so no
 * link to /container.html is ever offered.
 */
(function (global) {
  'use strict';

  var Y = global.Yoroxy;
  var C = Y.config;
  var FRAME_URL = '/container.html';
  var FETCH_TIMEOUT_MS = 10000;
  /*
   * How long fetched frame HTML may be reused for a retry. It names the
   * current asset bundles, so an old copy would open an old shell (or one
   * whose bundles are gone); past this age the button fetches it again
   * instead of writing the stale copy.
   */
  var FRAME_HTML_TTL_MS = 60 * 1000;

  var doc = global.document;
  var message = doc.getElementById('message');
  var button = doc.getElementById('goButton');
  var notice = doc.getElementById('popup-blocked-notice');
  var progress = doc.getElementById('progress');

  function setProgress(busy, text) {
    if (progress) {
      progress.hidden = !busy;
      progress.setAttribute('aria-busy', busy ? 'true' : 'false');
    }
    if (text) message.textContent = text;
  }

  /* A share link's destination, named before the shell opens so the
   * person following it can see where they are going. The encoded
   * form is decoded with the same codec that wrote it; a plain
   * address is shown as written. Any password is left out. */
  function showDestination() {
    var node = doc.getElementById('destination');
    if (!node) return;
    var goto = null;
    try {
      goto = new URLSearchParams(global.location.search).get('goto');
      if (!goto && global.location.hash.length > 1) {
        goto = new URLSearchParams(global.location.hash.slice(1)).get('goto');
      }
    } catch (err) { /* no destination to name */ }
    if (!goto) return;
    var destination = '';
    var candidates = [goto];
    try {
      if (Y.urlCodec) candidates.unshift(Y.urlCodec.decode(goto));
    } catch (err) { /* the plain form below */ }
    for (var i = 0; i < candidates.length && !destination; i++) {
      try {
        var parsed = new URL(candidates[i]);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          parsed.password = '';
          destination = parsed.href;
        }
      } catch (err) { /* next candidate */ }
    }
    node.textContent = destination
      ? 'This link opens ' + destination + ' in Yoroxy.'
      : 'This link carries a destination Yoroxy will open.';
    node.hidden = false;
  }
  showDestination();

  function showNotice(text) {
    notice.textContent = text;
    notice.hidden = false;
  }

  /*
   * Opens the shell in a new tab and injects the frame HTML. Returns true on
   * success. The new tab keeps no opener reference back to this page, and a
   * tab whose document could not be written is closed again rather than left
   * behind as a blank page.
   */
  /* A share link names its destination in this page's fragment
   * (#goto=..., the address in encoded form) or query. It is handed
   * to the shell window in its fragment, where the container reads
   * and then removes it; the written document keeps that URL. */
  function gotoFragment() {
    try {
      var goto = new URLSearchParams(global.location.search).get('goto');
      if (!goto && global.location.hash.length > 1) {
        goto = new URLSearchParams(global.location.hash.slice(1)).get('goto');
      }
      return goto ? '#goto=' + encodeURIComponent(goto) : '';
    } catch (err) {
      return '';
    }
  }

  function openNewShellTab(frameHtml) {
    var tab = null;
    try {
      tab = global.open('about:blank' + gotoFragment(), '_blank');
      if (!tab) return false;
      try { tab.opener = null; } catch (err) { /* the write below still decides */ }
      var base = '<base href="' + global.location.origin + '">';
      /* The base element must land in the document's head for the shell's
       * relative URLs to resolve against this origin. A fetched document
       * without a head gets one inserted after its html element; a
       * document with neither is not the shell page, and writing it would
       * strand the user on a broken page, so it is refused instead. */
      var withBase;
      if (/<head\b[^>]*>/i.test(frameHtml)) {
        withBase = frameHtml.replace(/<head\b[^>]*>/i, function (open) { return open + base; });
      } else if (/<html\b[^>]*>/i.test(frameHtml)) {
        withBase = frameHtml.replace(/<html\b[^>]*>/i, function (open) {
          return open + '<head>' + base + '</head>';
        });
      } else {
        throw new Error('fetched document has no head or html element');
      }
      tab.document.open();
      tab.document.write(withBase);
      tab.document.close();
      if (!tab.document.getElementById('ui') || !tab.document.getElementById('content')) {
        throw new Error('shell document was not written');
      }
      return true;
    } catch (err) {
      console.error('openNewShellTab error', err);
      if (tab) {
        try { tab.close(); } catch (closeErr) { /* nothing more to do */ }
      }
      return false;
    }
  }

  function cloakOriginalTab() {
    /* The redirect target is a config constant, checked before it is
     * used: only an https URL without credentials is ever navigated
     * to, so a damaged or substituted value cannot send the original
     * tab somewhere else (a javascript: or data: URL, say). An
     * unusable value leaves the tab where it is; the shell tab has
     * already opened either way. */
    var target = null;
    try {
      var parsed = new URL(C.CLOAK_REDIRECT_URL);
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
        target = parsed.href;
      }
    } catch (err) { /* no usable target */ }
    if (target) global.location.replace(target);
  }

  /*
   * What the button does now. There is deliberately no link to open
   * /container.html by hand (see the note at the top).
   */
  var onButton = null;

  button.addEventListener('click', function () {
    if (onButton) onButton();
  });

  function showButton(action) {
    onButton = action;
    button.disabled = false;
    button.hidden = false;
    button.focus();
  }

  function handlePopupBlocked(frameHtml, fetchedAt) {
    setProgress(false,
      'The new tab was blocked. Use the button to open Yoroxy.');
    showButton(function () {
      button.disabled = true;
      if (performance.now() - fetchedAt > FRAME_HTML_TTL_MS) {
        /* Too old to write: fetch a current copy. Opening then happens
         * outside this click, so it may be blocked again - in which case
         * the button is offered again with the fresh copy. */
        notice.hidden = true;
        start();
        return;
      }
      if (openNewShellTab(frameHtml)) {
        cloakOriginalTab();
      } else {
        showNotice('Popup is still blocked. Please allow popups for this site.');
        button.disabled = false;
      }
    });
  }

  function handleLoadFailure(err) {
    console.error('Failed to load ' + FRAME_URL, err);
    setProgress(false,
      'Yoroxy could not be loaded. Use the button to try again.');
    showButton(function () {
      button.disabled = true;
      notice.hidden = true;
      start();
    });
  }

  var starting = false;
  var startGeneration = 0;

  function start() {
    if (starting) return;
    starting = true;
    setProgress(true, 'Opening Yoroxy…');
    var generation = ++startGeneration;
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () {
      if (controller) controller.abort();
    }, FETCH_TIMEOUT_MS);
    var fetchOpts = { cache: 'no-store' };
    if (controller) fetchOpts.signal = controller.signal;
    /* The deadline is a race as well as an abort, so a fetch that never
     * settles (or a browser without AbortController) cannot hold the
     * launcher in its starting state for good. A fetch that settles after
     * its deadline, or after a retry superseded it, opens nothing. */
    var fetched = global.fetch(FRAME_URL, fetchOpts)
      .then(function (res) {
        if (!res.ok) throw new Error('fetch failed: ' + res.status);
        return res.text();
      });
    Promise.race([
      fetched,
      new Promise(function (_resolve, reject) {
        setTimeout(function () { reject(new Error('fetch timed out')); }, FETCH_TIMEOUT_MS);
      })
    ]).then(function (html) {
      if (generation !== startGeneration) return;
      setProgress(true, 'Opening the Yoroxy tab…');
      /* The reuse age runs from when the HTML arrived, not from when the
       * fetch started: time spent fetching is not time the copy has been
       * sitting unused. */
      var fetchedAt = performance.now();
      if (openNewShellTab(html)) cloakOriginalTab();
      else handlePopupBlocked(html, fetchedAt);
    }).catch(function (err) {
      if (generation !== startGeneration) return;
      handleLoadFailure(err);
    }).then(function () {
      clearTimeout(timer);
      if (generation === startGeneration) starting = false;
    });
  }

  /* Register the proxy service worker from this real document, before the
     about:blank shell opens (the registration is shared by the whole origin). */
  Y.sw.register().catch(function () {});

  start();
})(window);
