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
    requestSuggestions();
  });

  /*
   * Address suggestions from the shell: bookmarks, closed tabs and
   * open tabs' history, matched on this device. Nothing typed here
   * is sent to a search engine for suggestions.
   */
  var suggestionsEl = document.getElementById('suggestions');
  var suggestionItems = [];
  var suggestionIndex = -1;
  var suggestionSeq = 0;

  function hideSuggestions() {
    suggestionItems = [];
    suggestionIndex = -1;
    suggestionsEl.hidden = true;
    suggestionsEl.textContent = '';
  }

  function renderSuggestions(items) {
    suggestionItems = Array.isArray(items) ? items.slice(0, 8) : [];
    suggestionIndex = -1;
    suggestionsEl.textContent = '';
    if (!suggestionItems.length) {
      suggestionsEl.hidden = true;
      return;
    }
    suggestionItems.forEach(function (item, i) {
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'suggestion';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      var title = document.createElement('span');
      title.className = 'suggestion-title';
      title.textContent = item.title || item.url;
      var url = document.createElement('span');
      url.className = 'suggestion-url';
      url.textContent = item.url;
      var source = document.createElement('span');
      source.className = 'suggestion-source';
      source.textContent = item.source || '';
      row.appendChild(title);
      row.appendChild(url);
      row.appendChild(source);
      row.addEventListener('mousedown', function (ev) {
        ev.preventDefault();
        chooseSuggestion(i);
      });
      suggestionsEl.appendChild(row);
    });
    suggestionsEl.hidden = false;
  }

  function chooseSuggestion(index) {
    var item = suggestionItems[index];
    hideSuggestions();
    if (!item) return;
    input.value = item.url;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
  }

  function requestSuggestions() {
    var text = input.value.trim();
    var seq = ++suggestionSeq;
    if (!text || !Y.shellClient.suggestions) {
      hideSuggestions();
      return;
    }
    Y.shellClient.suggestions(text).then(function (items) {
      if (seq !== suggestionSeq) return; /* a newer keystroke won */
      renderSuggestions(items);
    });
  }

  input.addEventListener('keydown', function (ev) {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (!suggestionItems.length) return;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      var step = ev.key === 'ArrowDown' ? 1 : -1;
      suggestionIndex += step;
      if (suggestionIndex < 0) suggestionIndex = suggestionItems.length - 1;
      if (suggestionIndex >= suggestionItems.length) suggestionIndex = 0;
      Array.prototype.forEach.call(suggestionsEl.children, function (row, i) {
        row.classList.toggle('is-active', i === suggestionIndex);
        row.setAttribute('aria-selected', i === suggestionIndex ? 'true' : 'false');
      });
    } else if (ev.key === 'Enter' && suggestionIndex >= 0) {
      ev.preventDefault();
      chooseSuggestion(suggestionIndex);
    } else if (ev.key === 'Escape') {
      hideSuggestions();
    }
  });
  input.addEventListener('blur', hideSuggestions);

  /* Bookmarks, closed tabs and the saved session, while those
   * features are on: a way back to a page without typing it. */
  function renderSaved() {
    var host = document.getElementById('saved');
    host.textContent = '';
    var features = Y.settings.getFeatures();
    var groups = [];
    if (features.bookmarks) {
      groups.push({ label: 'Bookmarks', items: Y.settings.getBookmarks() });
    }
    if (features.closedTabs) {
      groups.push({ label: 'Recently closed', items: Y.settings.getClosedTabs() });
    }
    if (features.sessionRestore) {
      var session = Y.settings.getSession();
      if (session) groups.push({ label: 'Saved session', items: session.tabs });
    }
    groups.forEach(function (group) {
      if (!group.items.length) return;
      var heading = document.createElement('h2');
      heading.className = 'saved-heading';
      heading.textContent = group.label;
      host.appendChild(heading);
      var list = document.createElement('div');
      list.className = 'saved-list';
      group.items.slice(0, 12).forEach(function (item) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'saved-item';
        var title = document.createElement('span');
        title.className = 'saved-item-title';
        title.textContent = item.title || item.url;
        var url = document.createElement('span');
        url.className = 'saved-item-url';
        url.textContent = item.url;
        btn.appendChild(title);
        btn.appendChild(url);
        btn.addEventListener('click', function () {
          input.value = item.url;
          form.dispatchEvent(new Event('submit', { cancelable: true }));
        });
        list.appendChild(btn);
      });
      host.appendChild(list);
    });
  }
  renderSaved();
  Y.settings.onChange(renderSaved);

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
