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
  function openNewShellTab(frameHtml) {
    var tab = null;
    try {
      tab = global.open('about:blank', '_blank');
      if (!tab) return false;
      try { tab.opener = null; } catch (err) { /* the write below still decides */ }
      var base = '<base href="' + global.location.origin + '">';
      var withBase = frameHtml.replace(/<head\b[^>]*>/i, function (open) { return open + base; });
      tab.document.open();
      tab.document.write(withBase);
      tab.document.close();
      if (!tab.document.getElementById('ui')) throw new Error('shell document was not written');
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
    global.location.replace(C.CLOAK_REDIRECT_URL);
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
    message.textContent = 'Popup was blocked. Please click the button to open the new tab.';
    showButton(function () {
      button.disabled = true;
      if (Date.now() - fetchedAt > FRAME_HTML_TTL_MS) {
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
    message.textContent = 'Failed to load content. Click the button to try again.';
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
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller
      ? setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS)
      : null;
    var fetchedAt = Date.now();
    var fetchOpts = { cache: 'no-store' };
    if (controller) fetchOpts.signal = controller.signal;
    global.fetch(FRAME_URL, fetchOpts)
      .then(function (res) {
        if (!res.ok) throw new Error('fetch failed: ' + res.status);
        return res.text();
      })
      .then(function (html) {
        if (openNewShellTab(html)) cloakOriginalTab();
        else handlePopupBlocked(html, fetchedAt);
      })
      .catch(handleLoadFailure)
      .then(function () {
        clearTimeout(timer);
        starting = false;
      });
  }

  /* Register the proxy service worker from this real document, before the
     about:blank shell opens (the registration is shared by the whole origin). */
  Y.sw.register().catch(function () {});

  start();
})(window);
