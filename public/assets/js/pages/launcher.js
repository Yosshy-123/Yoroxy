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
  var FRAME_URL = '/container.html';
  var FRAME_FETCH_TIMEOUT_MS = 10000;
  /* Where the original tab is sent once the shell has opened. */
  var CLOAK_REDIRECT_URL = 'https://www.google.com';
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

  /*
   * A share link carries its destination in the URL codec's form
   * (#goto=~..., common/url-codec.js); that is the only form read
   * here or handed to the shell. A plain address in ?goto= or
   * #goto= is not accepted: no link this app generates carries
   * one, and accepting it would keep a real address sitting in
   * this page's query or fragment - and forward it to the shell
   * window - for as long as the link circulates. A plain value is
   * removed from this page's own address at once, so it does not
   * stay in the address bar or this history entry while the
   * launcher waits (a blocked pop-up, say); the query form has
   * already reached the server before this script runs, which
   * removing it here cannot undo.
   */
  function isEncodedGoto(value) {
    /* The codec form alone: '~' (the nonce-less form) or
     * '~.' (the current form) and base64url behind it. A
     * '~' in front of a plain address is not that form, so
     * the address stands plain and is stripped below. */
    return !!value && /^~\.?[A-Za-z0-9_-]+$/.test(value);
  }

  function stripPlainGoto() {
    try {
      var u = new URL(global.location.href);
      var changed = false;
      if (u.searchParams.has('goto') &&
          !isEncodedGoto(u.searchParams.get('goto'))) {
        u.searchParams.delete('goto');
        changed = true;
      }
      if (u.hash.length > 1) {
        var hash = new URLSearchParams(u.hash.slice(1));
        if (hash.has('goto') && !isEncodedGoto(hash.get('goto'))) {
          hash.delete('goto');
          var rest = hash.toString();
          u.hash = rest ? '#' + rest : '';
          changed = true;
        }
      }
      if (changed) global.history.replaceState(null, '', u.href);
    } catch (err) { /* the value stays; it is still not read */ }
  }
  stripPlainGoto();

  /* The encoded destination a share link carries, from the query
   * or the fragment, or null. Read afresh each time: a retry after
   * a blocked pop-up re-reads this page's address. */
  function encodedGoto() {
    try {
      var goto = new URLSearchParams(global.location.search).get('goto');
      if (!goto && global.location.hash.length > 1) {
        goto = new URLSearchParams(global.location.hash.slice(1)).get('goto');
      }
      return isEncodedGoto(goto) ? goto : null;
    } catch (err) {
      return null;
    }
  }

  /* A share link's destination, named before the shell opens so the
   * person following it can see where they are going. The encoded
   * form is decoded with the same codec that wrote it. Any
   * password is left out. */
  function showDestination() {
    var node = doc.getElementById('destination');
    if (!node) return;
    var goto = encodedGoto();
    if (!goto) return;
    var destination = '';
    try {
      var parsed = new URL(Y.urlCodec.decode(goto));
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        parsed.password = '';
        destination = parsed.href;
      }
    } catch (err) { /* no destination to name */ }
    node.textContent = destination;
    node.hidden = !destination;
  }
  showDestination();

  function showNotice(text) {
    /* This notice only ever reports the blocked pop-up. */
    notice.textContent = text;
    notice.classList.add('is-error');
    notice.setAttribute('role', 'alert');
    notice.hidden = false;
  }

  /*
   * Opens the shell in a new tab and injects the frame HTML. Returns true on
   * success. The new tab keeps no opener reference back to this page, and a
   * tab whose document could not be written is closed again rather than left
   * behind as a blank page.
   */
  /* A share link names its destination in this page's fragment
   * (#goto=..., the address in encoded form) or query. The encoded
   * form is handed to the shell window in its fragment, where the
   * container reads and then removes it; the written document
   * keeps that URL. */
  function gotoFragment() {
    var goto = encodedGoto();
    return goto ? '#goto=' + encodeURIComponent(goto) : '';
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
      console.error('openNewShellTab failed: ' + (err && err.name || 'Error'));
      if (tab) {
        try { tab.close(); } catch (closeErr) { /* nothing more to do */ }
      }
      return false;
    }
  }

  function cloakOriginalTab() {
    /* The redirect target is a constant above, checked before it is
     * used: only an https URL without credentials is ever navigated
     * to, so a damaged or substituted value cannot send the original
     * tab somewhere else (a javascript: or data: URL, say). An
     * unusable value leaves the tab where it is; the shell tab has
     * already opened either way. */
    var target = null;
    try {
      var parsed = new URL(CLOAK_REDIRECT_URL);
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
    console.error('Failed to load the shell frame: ' +
        (err && err.name || 'Error'));
    setProgress(false,
      'Yoroxy could not be loaded. Use the button to try again.');
    showButton(function () {
      button.disabled = true;
      notice.hidden = true;
      start();
    });
  }

  var starting = false;

  function start() {
    if (starting) return;
    starting = true;
    setProgress(true, 'Opening Yoroxy…');
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () {
      if (controller) controller.abort();
    }, FRAME_FETCH_TIMEOUT_MS);
    var fetchOpts = { cache: 'no-store' };
    if (controller) fetchOpts.signal = controller.signal;
    /* The deadline is a race as well as an abort, so a fetch that never
     * settles (or a browser without AbortController) cannot hold the
     * launcher in its starting state for good. A fetch that settles after
     * its deadline opens nothing: the race has already rejected. */
    var fetched = global.fetch(FRAME_URL, fetchOpts)
      .then(function (res) {
        if (!res.ok) throw new Error('fetch failed: ' + res.status);
        return res.text();
      });
    Promise.race([
      fetched,
      new Promise(function (_resolve, reject) {
        setTimeout(function () { reject(new Error('fetch timed out')); }, FRAME_FETCH_TIMEOUT_MS);
      })
    ]).then(function (html) {
      setProgress(true, 'Opening the Yoroxy tab…');
      /* The reuse age runs from when the HTML arrived, not from when the
       * fetch started: time spent fetching is not time the copy has been
       * sitting unused. */
      var fetchedAt = performance.now();
      if (openNewShellTab(html)) cloakOriginalTab();
      else handlePopupBlocked(html, fetchedAt);
    }).catch(function (err) {
      handleLoadFailure(err);
    }).then(function () {
      clearTimeout(timer);
      starting = false;
    });
  }

  /* Register the proxy service worker from this real document, before the
     about:blank shell opens (the registration is shared by the whole origin). */
  Y.sw.register().catch(function () {});

  start();
})(window);
