/*
 * Toolbar: Back / Forward / Reload(Stop) / Home / address bar /
 * bookmark star / Settings / main menu.
 *
 * The address bar shows the *real* URL of the active tab (decoded from the
 * proxy path) and only overwrites what the user typed when they are not
 * editing. Typed text is a draft: it survives losing focus (Escape
 * reverts it, submitting clears it), and the shell keeps one draft per
 * tab through draft() / restoreDraft().
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  /*
   * els: { back, forward, reload, home, settings, menu?, tabs, form,
   *        input, tabCount, main, site?, bookmark?, suggestions? }
   * handlers: { onBack, onForward, onReload, onStop, onHome, onSettings,
   *             onMenu?, onTabsToggle, onSubmit(text, { newTab }),
   *             maxLength?, onSite?, onBookmark?,
   *             onHistory?(direction), onAddressInput?(text),
   *             onSuggestion?(item) }
   * onSubmit may return false to reject the text (for example when it is too
   * long); the typed text and the editing state are then kept, so it can be
   * fixed and resent. An empty submission is not sent at all: the bar goes
   * back to showing the current URL instead of staying blank and unedited.
   */
  function createToolbar(els, handlers) {
    var currentUrl = '';
    var editing = false;
    var loading = false;
    var maxLength = handlers.maxLength || 0;

    var reloadIcon = els.reload.querySelector('[data-icon]');
    var loadingStatus = document.getElementById('loading-status');

    /* Set by a long press that opened the history list: the click
     * that follows the release must not also step. */
    var suppressStep = { back: false, forward: false };
    els.back.addEventListener('click', function () {
      if (suppressStep.back) { suppressStep.back = false; return; }
      handlers.onBack();
    });
    els.forward.addEventListener('click', function () {
      if (suppressStep.forward) { suppressStep.forward = false; return; }
      handlers.onForward();
    });
    els.reload.addEventListener('click', function () {
      if (loading) handlers.onStop();
      else handlers.onReload();
    });
    els.home.addEventListener('click', function () { handlers.onHome(); });
    els.settings.addEventListener('click', function () { handlers.onSettings(); });
    if (els.menu && handlers.onMenu) {
      els.menu.addEventListener('click', function () { handlers.onMenu(); });
    }
    els.tabs.addEventListener('click', function () { handlers.onTabsToggle(); });
    if (els.site && handlers.onSite) {
      els.site.addEventListener('click', function () { handlers.onSite(); });
    }
    if (els.bookmark && handlers.onBookmark) {
      els.bookmark.addEventListener('click', function () { handlers.onBookmark(); });
    }
    /* Right-clicking, long-pressing or Alt+ArrowDown on Back /
     * Forward opens that direction's history list instead of
     * stepping, as in a browser. A long press that opened the list
     * must not also step when the pointer is released. */
    [['back', els.back], ['forward', els.forward]].forEach(function (pair) {
      var direction = pair[0];
      var btn = pair[1];
      var pressTimer = null;
      function cancelPress() {
        if (pressTimer !== null) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
      }
      btn.addEventListener('contextmenu', function (ev) {
        if (!handlers.onHistory) return;
        ev.preventDefault();
        cancelPress();
        handlers.onHistory(direction);
      });
      btn.addEventListener('pointerdown', function (ev) {
        if (!handlers.onHistory || ev.button !== 0) return;
        cancelPress();
        pressTimer = setTimeout(function () {
          pressTimer = null;
          suppressStep[direction] = true;
          handlers.onHistory(direction);
        }, 500);
      });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (type) {
        btn.addEventListener(type, cancelPress);
      });
      btn.addEventListener('keydown', function (ev) {
        if (handlers.onHistory && ev.altKey && ev.key === 'ArrowDown') {
          ev.preventDefault();
          handlers.onHistory(direction);
        }
      });
    });

    /* --- address suggestions --- */
    var suggestionItems = [];
    var suggestionIndex = -1;

    function hideSuggestions() {
      suggestionItems = [];
      suggestionIndex = -1;
      if (els.suggestions) {
        els.suggestions.hidden = true;
        els.suggestions.textContent = '';
      }
      els.input.removeAttribute('aria-activedescendant');
    }

    function renderSuggestions(items) {
      if (!els.suggestions) return;
      suggestionItems = Array.isArray(items) ? items.slice(0, 8) : [];
      suggestionIndex = -1;
      els.suggestions.textContent = '';
      if (!suggestionItems.length) {
        els.suggestions.hidden = true;
        return;
      }
      suggestionItems.forEach(function (item, i) {
        var row = document.createElement('button');
        row.type = 'button';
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
          /* Keep the address bar's focus and draft handling: the
           * choice is made on mousedown, before blur. */
          ev.preventDefault();
          chooseSuggestion(i);
        });
        els.suggestions.appendChild(row);
      });
      els.suggestions.hidden = false;
    }

    function highlightSuggestion(index) {
      suggestionIndex = index;
      if (!els.suggestions) return;
      Array.prototype.forEach.call(els.suggestions.children, function (row, i) {
        row.classList.toggle('is-active', i === index);
        row.setAttribute('aria-selected', i === index ? 'true' : 'false');
      });
      if (index >= 0) els.input.setAttribute('aria-activedescendant', 'suggestion-' + index);
      else els.input.removeAttribute('aria-activedescendant');
    }

    function chooseSuggestion(index) {
      var item = suggestionItems[index];
      hideSuggestions();
      if (item && handlers.onSuggestion) handlers.onSuggestion(item);
    }

    /* --- address bar --- */
    var downX = null;
    els.input.addEventListener('focus', function () {
      /* A draft being resumed keeps its text unselected, caret at the
       * end, so typing continues it instead of replacing it. */
      if (editing && els.input.value !== currentUrl) {
        try {
          els.input.setSelectionRange(els.input.value.length,
            els.input.value.length);
        } catch (err) { /* ignore */ }
        return;
      }
      els.input.select();
    });
    /* Keep the select-all from focus when the focusing click is released,
     * unless the pointer moved enough to be a drag selection of part of
     * the text, which the user then keeps. */
    els.input.addEventListener('mouseup', function (ev) {
      if (els.input.getAttribute('data-just-focused') === '1') {
        els.input.removeAttribute('data-just-focused');
        if (downX === null || Math.abs(ev.clientX - downX) <= 4) ev.preventDefault();
      }
      downX = null;
    });
    els.input.addEventListener('mousedown', function (ev) {
      downX = ev.clientX;
      if (document.activeElement !== els.input) els.input.setAttribute('data-just-focused', '1');
      else els.input.removeAttribute('data-just-focused');
    });
    /* The flag belongs to one press: a release outside the input (a drag
     * that ends elsewhere) must not leave it set for the next click, which
     * would then keep a select-all the user did not ask for. This runs
     * after the input's own mouseup handler when the release is on it. */
    document.addEventListener('mouseup', function () {
      els.input.removeAttribute('data-just-focused');
      downX = null;
    });

    function markValidity() {
      /* The limit applies to the trimmed text: surrounding whitespace is
       * not part of the address that gets opened. */
      if (maxLength && els.input.value.trim().length > maxLength) {
        els.input.setAttribute('aria-invalid', 'true');
      } else {
        els.input.removeAttribute('aria-invalid');
      }
    }

    els.input.addEventListener('input', function () {
      editing = true;
      markValidity();
      if (handlers.onAddressInput) handlers.onAddressInput(els.input.value);
    });

    function submit(newTab) {
      hideSuggestions();
      if (!els.input.value.trim()) {
        revert();
        return;
      }
      var accepted;
      try {
        accepted = handlers.onSubmit(els.input.value, { newTab: newTab });
      } catch (err) {
        /* A failed send keeps the typed text editable, like a rejection. */
        editing = true;
        markValidity();
        throw err;
      }
      editing = accepted === false;
      markValidity();
    }

    els.input.addEventListener('keydown', function (ev) {
      /* Keys that confirm or cancel an IME composition belong to the
       * composition: Enter must not navigate and Escape must not revert
       * while text is being composed. */
      if (ev.isComposing || ev.keyCode === 229) return;
      if (suggestionItems.length &&
          (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
        ev.preventDefault();
        var step = ev.key === 'ArrowDown' ? 1 : -1;
        var next = suggestionIndex + step;
        if (next < 0) next = suggestionItems.length - 1;
        if (next >= suggestionItems.length) next = 0;
        highlightSuggestion(next);
        return;
      }
      if (suggestionItems.length && ev.key === 'Enter' && suggestionIndex >= 0) {
        ev.preventDefault();
        chooseSuggestion(suggestionIndex);
        return;
      }
      if (ev.key === 'Escape' && suggestionItems.length) {
        ev.preventDefault();
        hideSuggestions();
        return;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        revert();
        els.input.select();
      } else if (ev.key === 'Enter') {
        /* Take full manual control of Enter rather than relying on the
         * input's native "submit the form" default action: Chromium does
         * not perform that default action while Alt is held, so Alt+Enter
         * would otherwise silently do nothing. Plain Enter is handled here
         * too, for one consistent code path. Ctrl+Enter completes a
         * single word to www.<word>.com (Shift: .net, Ctrl+Shift:
         * .org), as in a browser's address bar; Alt still opens the
         * result in a new tab. */
        ev.preventDefault();
        var word = els.input.value.trim();
        if ((ev.ctrlKey || ev.shiftKey) && /^[a-z0-9-]+$/i.test(word)) {
          var suffix = ev.ctrlKey && ev.shiftKey ? '.org'
            : ev.shiftKey ? '.net' : '.com';
          els.input.value = 'www.' + word + suffix;
          editing = true;
        }
        submit(ev.altKey);
      }
    });

    /* Dropping text or a link on the address bar opens it, as in a
     * browser, instead of merely inserting the text. Only the first
     * line is an address; the rest of a multi-line drop is not. */
    var internalDrag = false;
    els.input.addEventListener('dragstart', function () { internalDrag = true; });
    els.input.addEventListener('dragend', function () { internalDrag = false; });
    els.input.addEventListener('dragover', function (ev) {
      if (internalDrag) return;
      var types = ev.dataTransfer ? ev.dataTransfer.types : [];
      if (types && (types.indexOf('text/uri-list') !== -1 ||
          types.indexOf('text/plain') !== -1)) {
        ev.preventDefault();
        ev.dataTransfer.dropEffect = 'copy';
      }
    });
    els.input.addEventListener('drop', function (ev) {
      /* Dragging the address bar's own selection within it moves
       * text; only a drop from elsewhere opens. */
      if (internalDrag || !ev.dataTransfer) return;
      var text = ev.dataTransfer.getData('text/uri-list') ||
        ev.dataTransfer.getData('text/plain');
      text = String(text || '').split(/\r?\n/).filter(function (line) {
        return line && line.charAt(0) !== '#';
      })[0] || '';
      if (!text.trim()) return;
      ev.preventDefault();
      els.input.value = text.trim();
      editing = true;
      submit(false);
    });

    els.input.addEventListener('blur', function () {
      hideSuggestions();
      els.input.removeAttribute('data-just-focused');
      downX = null;
      /* The draft stays: blur is not a decision to discard typed text.
       * Escape reverts it and a tab switch swaps in that tab's draft. */
      if (editing && els.input.value === currentUrl) editing = false;
    });

    /* Fallback for submissions that don't go through the keydown handler
     * above (e.g. a mobile virtual keyboard's "Go" action firing `submit`
     * directly without a synthesized Enter keydown). No Alt information is
     * available on this path, so it's always treated as a plain Enter. */
    els.form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      submit(false);
    });

    function revert() {
      editing = false;
      setValue(currentUrl);
    }

    /* Write a value without losing the selection: a full selection stays a
     * full selection, any other range is kept, clamped to the new length. */
    function setValue(value) {
      if (els.input.value === value) return;
      var focused = document.activeElement === els.input;
      var start = focused ? els.input.selectionStart : null;
      var end = focused ? els.input.selectionEnd : null;
      var all = start === 0 && end === els.input.value.length && end > 0;
      els.input.value = value;
      markValidity();
      if (!focused || start === null) return;
      try {
        if (all) els.input.select();
        else els.input.setSelectionRange(Math.min(start, value.length), Math.min(end, value.length));
      } catch (err) { /* ignore */ }
    }

    /* --- state setters --- */
    function setUrl(url, force) {
      currentUrl = url || '';
      if (force) editing = false;
      if (!editing) setValue(currentUrl);
      /* The site button names the connection: a lock for https, an
       * open lock and a warning label for plain http, a globe for
       * internal pages. A truncated address says so. */
      var truncated = currentUrl.length >= maxLength && maxLength > 0 &&
        currentUrl.charAt(currentUrl.length - 1) === '\u2026';
      els.input.title = truncated
        ? 'This address is too long to show in full'
        : '';
      if (els.site) {
        var icon = 'globe';
        var label = 'Site information';
        if (/^https:\/\//i.test(currentUrl)) {
          icon = 'lock';
          label = 'Site information (secure connection)';
        } else if (/^http:\/\//i.test(currentUrl)) {
          icon = 'unlock';
          label = 'Site information (not secure: this site uses http)';
        }
        /* The fragment stands readable in the proxied address,
         * unlike the rest of it: the button carries a marker and
         * the label says so while the address has one. */
        var hasFragment = /^https?:\/\/[^#]*#.+/i.test(currentUrl);
        if (hasFragment) {
          label += '; the part of the address after # is readable ' +
            'in the proxied address';
        }
        els.site.setAttribute('aria-label', label);
        els.site.title = label;
        els.site.classList.toggle('is-http', icon === 'unlock');
        els.site.classList.toggle('has-fragment', hasFragment);
        var slot = els.site.querySelector('[data-icon]');
        if (slot && slot.getAttribute('data-icon') !== icon) {
          slot.setAttribute('data-icon', icon);
          slot.innerHTML = Y.icons.svg(icon);
        }
      }
    }

    function setNav(state) {
      var back = !state.canGoBack;
      var forward = !state.canGoForward;
      /* Disabling the focused button drops focus to the document body;
       * hand it to the address bar so keyboard use continues from a
       * known place. */
      var rescue = (back && document.activeElement === els.back) ||
        (forward && document.activeElement === els.forward);
      if (els.back.disabled !== back) els.back.disabled = back;
      if (els.forward.disabled !== forward) els.forward.disabled = forward;
      if (rescue) els.input.focus();
    }

    function setLoading(value) {
      value = !!value;
      if (value === loading) return;
      loading = value;
      els.main.setAttribute('data-loading', loading ? 'true' : 'false');
      var label = loading ? 'Stop' : 'Reload';
      els.reload.setAttribute('aria-label', label);
      els.reload.title = label;
      reloadIcon.setAttribute('data-icon', loading ? 'close' : 'reload'); /* "stop" is the same cross as "close" */
      reloadIcon.innerHTML = Y.icons.svg(loading ? 'close' : 'reload');
      /* The load bar is visual only; the same transitions are announced. */
      if (loadingStatus) {
        loadingStatus.textContent = loading ? 'Loading page' : 'Page loaded';
      }
    }

    /* The star is filled while the active page is bookmarked, and
     * says so; pressing it then removes the bookmark. */
    function setBookmarked(value) {
      if (!els.bookmark) return;
      value = !!value;
      els.bookmark.classList.toggle('is-bookmarked', value);
      els.bookmark.setAttribute('aria-pressed', value ? 'true' : 'false');
      var label = value ? 'Edit bookmark' : 'Bookmark this page';
      els.bookmark.title = label + ' (Alt+B lists bookmarks)';
      els.bookmark.setAttribute('aria-label', label);
    }

    function setTabCount(n) {
      var text = String(n);
      if (els.tabCount.textContent !== text) els.tabCount.textContent = text;
      /* The badge itself is decorative; the count is part of the button's
       * name so it is announced with the control. */
      var label = 'Tabs, ' + n + (n === 1 ? ' tab open' : ' tabs open');
      if (els.tabs.getAttribute('aria-label') !== label) els.tabs.setAttribute('aria-label', label);
    }

    function focusAddress() {
      els.input.focus();
      if (!editing) els.input.select();
    }

    /* The unsaved draft, or null when the bar shows the tab's address. */
    function draft() {
      return editing && els.input.value !== currentUrl ? els.input.value : null;
    }

    /* Show a tab's saved draft (or its address, for null) without taking
     * focus: the caller decides where focus goes after a tab switch. */
    function restoreDraft(text) {
      if (text === null || text === undefined || text === currentUrl) {
        editing = false;
        setValue(currentUrl);
      } else {
        editing = true;
        setValue(text);
      }
      markValidity();
    }

    return {
      setUrl: setUrl,
      setNav: setNav,
      setLoading: setLoading,
      setBookmarked: setBookmarked,
      setTabCount: setTabCount,
      focusAddress: focusAddress,
      draft: draft,
      restoreDraft: restoreDraft,
      renderSuggestions: renderSuggestions,
      hideSuggestions: hideSuggestions
    };
  }

  Y.createToolbar = createToolbar;
})(window);
