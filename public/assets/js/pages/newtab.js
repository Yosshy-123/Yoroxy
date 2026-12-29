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

  /* Bookmarks, closed tabs and the saved session, while those
   * features are on: a way back to a page without typing it.
   * With every feature off, nothing is shown here. */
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
    link.addEventListener('auxclick', function (ev) {
      if (ev.button !== 1) return;
      ev.preventDefault();
      openInternal(name, hash, true);
    });
    return link;
  }

  /* Where focus stands in the saved lists, by the identity each
   * link carries (data-focus-key: its group and address, told
   * apart by occurrence among equals; a saved-session tab by
   * its place in the session), so a rebuild after a
   * settings change puts it back on the same link instead of
   * dropping it to the page body. Null when focus is elsewhere:
   * a rebuild must not steal it. */
  function captureSavedLinkFocus(host) {
    var active = document.activeElement;
    if (!active || !host.contains(active)) return null;
    var key = active.getAttribute &&
      active.getAttribute('data-focus-key');
    if (!key) return null;
    var all = host.querySelectorAll('[data-focus-key]');
    return { key: key, index: Array.prototype.indexOf.call(all, active) };
  }

  function restoreSavedLinkFocus(host, captured) {
    if (!captured) return;
    var all = host.querySelectorAll('[data-focus-key]');
    for (var i = 0; i < all.length; i++) {
      if (all[i].getAttribute('data-focus-key') === captured.key) {
        all[i].focus();
        return;
      }
    }
    /* The link itself is gone: the one that took its place. */
    if (all.length) {
      all[Math.min(Math.max(captured.index, 0), all.length - 1)].focus();
      return;
    }
    /* Every group is empty now: focus lands in the search box,
     * this page's one standing control, not on the page body. */
    input.focus();
  }

  function renderSaved() {
    var host = document.getElementById('saved');
    var capturedFocus = captureSavedLinkFocus(host);
    host.textContent = '';
    var features = Y.settings.getFeatures();
    var groups = [];
    if (features.bookmarks) {
      groups.push({
        label: 'Bookmarks', page: 'bookmarks', hash: '',
        items: Y.settings.getBookmarks()
      });
    }
    if (features.closedTabs) {
      groups.push({
        label: 'Closed tabs', page: 'history', hash: '#closed-tabs',
        items: Y.settings.getClosedTabs()
      });
    }
    if (features.sessionRestore) {
      var session = Y.settings.getSession();
      groups.push({
        label: 'Saved session', page: 'history', hash: '#session',
        items: session ? session.tabs : [],
        /* Identical session tabs are told apart by their place
         * in the saved session, not by value and occurrence:
         * deleting or filtering a neighbour does not rename
         * the row focus stands on. */
        placeIdentity: true
      });
    }
    groups = groups.filter(function (group) { return group.items.length; });
    if (!groups.length) {
      restoreSavedLinkFocus(host, capturedFocus);
      return;
    }
    groups.forEach(function (group) {
      var heading = document.createElement('h2');
      heading.className = 'saved-heading';
      heading.textContent = group.label;
      host.appendChild(heading);
      var list = document.createElement('div');
      list.className = 'saved-list';
      var seenIdentities = Object.create(null);
      group.items.slice(0, SAVED_LIMIT).forEach(function (item, index) {
        var link = document.createElement('a');
        link.className = 'saved-item';
        var identity = group.placeIdentity
          ? 'session:' + index
          : group.page + (group.hash || '') + ':' + item.url;
        var occurrence = seenIdentities[identity] || 0;
        seenIdentities[identity] = occurrence + 1;
        link.setAttribute('data-focus-key',
          identity + '#' + occurrence);
        /* The href is the goto hand-off, never the real address
         * (common/url-codec.js gotoTarget); the real address
         * stands as the item's text and title. */
        link.href = Y.urlCodec.gotoTarget(item.url);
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
        var seeAll = pageLink(group.page, group.hash, 'See all');
        seeAll.setAttribute('data-focus-key',
          'more:' + group.page + (group.hash || ''));
        more.appendChild(seeAll);
        host.appendChild(more);
      }
    });
    restoreSavedLinkFocus(host, capturedFocus);
  }

  renderSaved();
  Y.settings.onChange(renderSaved);

  function openInternal(name, hash, newTab) {
    var text = 'yoroxy://' + name + (hash || '');
    if (Y.shellClient.inShell()) {
      if (!Y.shellClient.submit(text, !!newTab)) {
        showError('That page could not be opened from here.');
      }
      return;
    }
    var path = '/internal/' + name + '.html' + (hash || '');
    if (newTab) {
      if (!global.open(path, '_blank', 'noopener')) {
        showError('The new tab was blocked. Allow pop-ups for ' +
          'this site, or open the page without a modifier.');
      }
    } else global.location.href = path;
  }

  document.querySelectorAll('.nav-link').forEach(function (link) {
    link.addEventListener('click', function (ev) {
      ev.preventDefault();
      openInternal(link.getAttribute('data-internal'),
        link.getAttribute('data-hash') || '',
        ev.ctrlKey || ev.metaKey || ev.shiftKey);
    });
    /* Middle click: auxclick, not click (see internal-common.js). */
    link.addEventListener('auxclick', function (ev) {
      if (ev.button !== 1) return;
      ev.preventDefault();
      openInternal(link.getAttribute('data-internal'),
        link.getAttribute('data-hash') || '', true);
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
