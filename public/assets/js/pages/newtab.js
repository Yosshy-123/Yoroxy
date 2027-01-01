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

  try {
    /* Handed over in session storage by the error page, so the text
     * does not sit in this page's request address; a ?q= typed by
     * hand is still read. */
    var prefill = sessionStorage.getItem('yoroxy:newtab-prefill');
    if (prefill) sessionStorage.removeItem('yoroxy:newtab-prefill');
    if (!prefill) {
      prefill = new URLSearchParams(global.location.search).get('q');
    }
    if (prefill) input.value = prefill.slice(0, Y.shellClient.maxSubmitLength);
  } catch (err) { /* no prefill */ }
  if (!Y.shellClient.inShell()) input.focus();

  function showError(message) {
    error.textContent = message || '';
    error.hidden = !message;
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  input.addEventListener('input', function () {
    if (!error.hidden) showError('');
    requestSuggestions();
  });

  /*
   * Address suggestions from the shell (common/address-suggestions.js).
   * A request still in flight belongs to the text that was
   * showing: hiding (blur, Escape, submit) retires it through
   * suggestionSeq, so its late answer cannot reopen the list.
   */
  var suggestionSeq = 0;
  var suggestions = Y.addressSuggestions.create({
    input: input,
    list: document.getElementById('suggestions'),
    onChoose: function (item, newTab) {
      input.value = item.url;
      submitInput(newTab);
    },
    onHide: function () { suggestionSeq++; }
  });

  function hideSuggestions() {
    suggestionSeq++;
    suggestions.hide();
  }

  function requestSuggestions() {
    var text = input.value.trim();
    var seq = ++suggestionSeq;
    if (!text) {
      hideSuggestions();
      return;
    }
    Y.shellClient.suggestions(text).then(function (items) {
      if (seq !== suggestionSeq) return; /* a newer keystroke won */
      suggestions.render(items);
    });
  }

  input.addEventListener('keydown', function (ev) {
    if (ev.isComposing || ev.keyCode === 229) return;
    suggestions.handleKey(ev, {
      onEscape: function () {
        if (!input.value) return false;
        input.value = '';
        showError('');
        return true;
      },
      onEnter: function (newTab) { submitInput(newTab); }
    });
  });
  input.addEventListener('blur', hideSuggestions);

  /* False when the destination itself is too long to hand over (a search
   * URL grows when the terms are encoded): the caller keeps the input. */
  function standalone(text, newTab) {
    var desc = Y.url.resolve(text, Y.settings.load());
    if (desc.kind === 'none') return true;
    var target;
    if (desc.kind === 'web') {
      if (desc.url.length > Y.shellClient.maxSubmitLength) return false;
      target = Y.urlCodec.gotoTarget(desc.url);
    } else if (desc.kind === 'blank') {
      target = 'about:blank';
    } else {
      target = Y.url.internalPath(desc);
    }
    if (newTab) {
      if (!global.open(target, '_blank', 'noopener')) {
        showError('The new tab was blocked. Allow pop-ups for this site, or press Enter without Alt.');
        return true;
      }
    } else {
      global.location.href = target;
    }
    return true;
  }

  function submitInput(newTab) {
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
    hideSuggestions();
    if (Y.shellClient.inShell()) {
      if (!Y.shellClient.submit(text, !!newTab)) {
        showError('That address could not be opened from here.');
        input.focus();
      }
      return;
    }
    if (!standalone(text, !!newTab)) {
      showError('That address is too long to open. Shorten it and try again.');
      input.focus();
    }
  }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    submitInput(false);
  });
})(window);
