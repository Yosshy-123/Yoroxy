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
    var prefill = new URLSearchParams(global.location.search).get('q');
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
    input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-expanded', 'false');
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
      var row = document.createElement('div');
      row.id = 'suggestion-' + i;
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
      });
      row.addEventListener('click', function (ev) {
        chooseSuggestion(i, ev.ctrlKey || ev.metaKey || ev.shiftKey);
      });
      suggestionsEl.appendChild(row);
    });
    suggestionsEl.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function chooseSuggestion(index, newTab) {
    var item = suggestionItems[index];
    hideSuggestions();
    if (!item) return;
    input.value = item.url;
    submitInput(!!newTab);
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
    if (suggestionItems.length &&
        (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
      ev.preventDefault();
      var step = ev.key === 'ArrowDown' ? 1 : -1;
      suggestionIndex += step;
      if (suggestionIndex < -1) suggestionIndex = suggestionItems.length - 1;
      if (suggestionIndex >= suggestionItems.length) suggestionIndex = -1;
      Array.prototype.forEach.call(suggestionsEl.children, function (row, i) {
        row.classList.toggle('is-active', i === suggestionIndex);
        row.setAttribute('aria-selected', i === suggestionIndex ? 'true' : 'false');
      });
      if (suggestionIndex >= 0) {
        input.setAttribute('aria-activedescendant',
          'suggestion-' + suggestionIndex);
      } else {
        input.removeAttribute('aria-activedescendant');
      }
      return;
    }
    if (ev.key === 'Escape') {
      /* Escape belongs to the suggestions first, then to the typed
       * text; it does not also reach the shell's Escape layers. */
      if (suggestionItems.length) {
        ev.preventDefault();
        ev.stopPropagation();
        hideSuggestions();
      } else if (input.value) {
        ev.preventDefault();
        ev.stopPropagation();
        input.value = '';
        showError('');
      }
      return;
    }
    if (ev.key === 'Enter') {
      /* The address bar's Enter rules, exactly: Ctrl+Enter completes
       * a single word to www.<word>.com (Shift: .net, Ctrl+Shift:
       * .org), and Alt+Enter opens the result in a new tab. */
      ev.preventDefault();
      if (suggestionIndex >= 0 && suggestionItems.length) {
        chooseSuggestion(suggestionIndex, ev.altKey);
        return;
      }
      var word = input.value.trim();
      if ((ev.ctrlKey || ev.shiftKey) && /^[a-z0-9-]+$/i.test(word)) {
        var suffix = ev.ctrlKey && ev.shiftKey ? '.org'
          : ev.shiftKey ? '.net' : '.com';
        input.value = 'www.' + word + suffix;
      }
      submitInput(ev.altKey);
    }
  });
  input.addEventListener('blur', hideSuggestions);

  /* Bookmarks, closed tabs and the saved session, while those
   * features are on: a way back to a page without typing it. The
   * features are opt-in, so the empty state says they exist and
   * where to turn them on instead of showing nothing. */
  var SAVED_LIMIT = 12;
  function pageLink(name, hash, text) {
    var link = document.createElement('a');
    link.className = 'saved-settings-link';
    link.href = '/internal/' + name + '.html' + (hash || '');
    link.textContent = text;
    link.addEventListener('click', function (ev) {
      ev.preventDefault();
      openInternal(name, hash, ev.ctrlKey || ev.metaKey || ev.shiftKey);
    });
    return link;
  }

  function renderSaved() {
    var host = document.getElementById('saved');
    host.textContent = '';
    var features = Y.settings.getFeatures();
    var groups = [];
    if (features.bookmarks) {
      groups.push({
        label: 'Bookmarks', page: 'bookmarks', hash: '',
        items: Y.settings.getBookmarks(),
        empty: 'No bookmarks yet. Save a page with the star in the toolbar.'
      });
    }
    if (features.closedTabs) {
      groups.push({
        label: 'Recently closed', page: 'history', hash: '#closed-tabs',
        items: Y.settings.getClosedTabs(),
        empty: 'No closed tabs recorded yet.'
      });
    }
    if (features.sessionRestore) {
      var session = Y.settings.getSession();
      groups.push({
        label: 'Saved session', page: 'history', hash: '#session',
        items: session ? session.tabs : [],
        empty: 'No saved session yet. Open web tabs are saved as they change.'
      });
    }
    if (!groups.length) {
      var intro = document.createElement('div');
      intro.className = 'saved-intro';
      var text = document.createElement('p');
      text.textContent = 'Bookmarks, recently closed tabs and session ' +
        'restore are off, so nothing is saved here. Turn any of them ' +
        'on to see saved pages on this page.';
      intro.appendChild(text);
      intro.appendChild(pageLink('settings', '#features',
        'Saved pages settings'));
      host.appendChild(intro);
      return;
    }
    groups.forEach(function (group) {
      var heading = document.createElement('h2');
      heading.className = 'saved-heading';
      heading.textContent = group.label +
        (group.items.length ? ' (' + group.items.length + ')' : '');
      host.appendChild(heading);
      if (!group.items.length) {
        var empty = document.createElement('p');
        empty.className = 'saved-empty';
        empty.textContent = group.empty;
        host.appendChild(empty);
        return;
      }
      var list = document.createElement('div');
      list.className = 'saved-list';
      group.items.slice(0, SAVED_LIMIT).forEach(function (item) {
        var link = document.createElement('a');
        link.className = 'saved-item';
        link.href = item.url;
        link.title = (item.title || item.url) + '\n' + item.url;
        link.setAttribute('aria-label', 'Open ' + (item.title || item.url));
        var title = document.createElement('span');
        title.className = 'saved-item-title';
        title.textContent = item.title || item.url;
        var url = document.createElement('span');
        url.className = 'saved-item-url';
        url.textContent = item.url;
        link.appendChild(title);
        link.appendChild(url);
        link.addEventListener('click', function (ev) {
          ev.preventDefault();
          input.value = item.url;
          submitInput(ev.ctrlKey || ev.metaKey || ev.shiftKey);
        });
        link.addEventListener('auxclick', function (ev) {
          if (ev.button !== 1) return;
          ev.preventDefault();
          input.value = item.url;
          submitInput(true);
        });
        list.appendChild(link);
      });
      host.appendChild(list);
      if (group.items.length > SAVED_LIMIT) {
        var more = document.createElement('p');
        more.className = 'saved-more';
        more.appendChild(document.createTextNode(
          'Showing ' + SAVED_LIMIT + ' of ' + group.items.length + '. '));
        more.appendChild(pageLink(group.page, group.hash,
          'See all'));
        host.appendChild(more);
      }
    });
  }

  function renderEngine() {
    var engine = Y.settings.getDefaultEngine();
    document.getElementById('engine-chip').textContent =
      'Search with ' + engine.name;
  }
  function renderPage() {
    renderSaved();
    renderEngine();
  }
  renderPage();
  Y.settings.onChange(renderPage);

  function openInternal(name, hash, newTab) {
    var text = 'yoroxy://' + name + (hash || '');
    if (Y.shellClient.inShell()) {
      if (!Y.shellClient.submit(text, !!newTab)) {
        showError('That page could not be opened from here.');
      }
      return;
    }
    var path = '/internal/' + name + '.html' + (hash || '');
    if (newTab) global.open(path, '_blank', 'noopener');
    else global.location.href = path;
  }

  document.querySelectorAll('.nav-link').forEach(function (link) {
    link.addEventListener('click', function (ev) {
      ev.preventDefault();
      openInternal(link.getAttribute('data-internal'),
        link.getAttribute('data-hash') || '',
        ev.ctrlKey || ev.metaKey || ev.shiftKey);
    });
  });

  /* False when the destination itself is too long to hand over (a search
   * URL grows when the terms are encoded): the caller keeps the input. */
  function standalone(text, newTab) {
    var desc = Y.url.resolve(text, Y.settings.load());
    if (desc.kind === 'none') return true;
    var target;
    if (desc.kind === 'web') {
      if (desc.url.length > Y.shellClient.maxSubmitLength) return false;
      target = '/container.html#goto=' + encodeURIComponent(desc.url);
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
