/*
 * New Tab page (yoroxy://newtab).
 *
 * Inside the shell the search box posts its text to the shell (see
 * common/shell-client.js) so that the address bar rules apply. When the page
 * is opened on its own it resolves the input itself and hands the
 * destination to a shell window (#goto=), because a proxied page only works
 * while a shell owns it.
 *
 * Input the shell would refuse (too long) is refused here too, in both
 * cases: inside the shell there is no standalone fallback to run (navigating
 * this frame would replace the tab's page), and on its own the hand-over
 * would drop the destination. The text stays in the box, with an error, so
 * it can be shortened.
 */
(function (global) {
  'use strict';

  var Y = global.Yoroxy;

  var input = document.getElementById('search-input');
  var form = document.getElementById('search-form');
  var error = document.getElementById('search-error');
  Y.pages.initDiscordLink(document.getElementById('discord-link'));
  Y.icons.prepend(document.querySelector('.search-icon'), 'search');

  /* Idempotent: makes sure the proxy service worker exists. */
  Y.sw.register().catch(function () { /* reported when a navigation needs it */ });

  if (!Y.shellClient.inShell()) input.focus();

  function showError(message) {
    error.textContent = message || '';
    error.hidden = !message;
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  input.addEventListener('input', function () {
    if (!error.hidden) showError('');
  });

  /* False when the destination itself is too long to hand over (a search
   * URL grows when the terms are encoded): the caller keeps the input. */
  function standalone(text) {
    var desc = Y.url.resolve(text, Y.settings.load());
    if (desc.kind === 'none') return true;
    if (desc.kind === 'web') {
      if (desc.url.length > Y.shellClient.maxSubmitLength) return false;
      global.location.href = '/container.html#goto=' + encodeURIComponent(desc.url);
    } else if (desc.kind === 'blank') {
      global.location.href = 'about:blank';
    } else {
      global.location.href = Y.url.internalPath(desc);
    }
    return true;
  }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    /* The limit, and what is sent, apply to the trimmed text: surrounding
     * whitespace is not part of the address. */
    var text = input.value.trim();
    if (!text) {
      input.value = '';
      showError('');
      return;
    }
    if (text.length > Y.shellClient.maxSubmitLength) {
      showError('That address is too long to open. Shorten it and try again.');
      input.focus();
      return;
    }
    showError('');
    if (Y.shellClient.inShell()) {
      if (!Y.shellClient.submit(text)) {
        showError('That address could not be opened from here.');
        input.focus();
      }
      return;
    }
    if (!standalone(text)) {
      showError('That address is too long to open. Shorten it and try again.');
      input.focus();
    }
  });
})(window);
