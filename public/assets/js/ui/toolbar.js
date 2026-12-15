/*
 * Toolbar: Back / Forward / Reload(Stop) / Home / address bar /
 * zoom button (shown while the page zoom is not 100%) / bookmark
 * star / Settings / main menu.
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
   *        input, tabCount, main, site?, bookmark?, suggestions?,
   *        clear?, draft?, error?, warning?, toolbar?, zoom? }
   * handlers: { onBack, onForward, onReload, onStop, onHome, onSettings,
   *             onMenu?, onTabsToggle, onSubmit(text, { newTab }),
   *             maxLength?, onSite?, onBookmark?, onZoom?,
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
    /* Back / Forward are never disabled outright: with nowhere to
     * step they still open the history list (the way to the full
     * history), so they carry aria-disabled instead of disabled. */
    els.back.addEventListener('click', function () {
      if (suppressStep.back) { suppressStep.back = false; return; }
      if (els.back.getAttribute('aria-disabled') === 'true') {
        if (handlers.onHistory) handlers.onHistory('back');
        return;
      }
      handlers.onBack();
    });
    els.forward.addEventListener('click', function () {
      if (suppressStep.forward) { suppressStep.forward = false; return; }
      if (els.forward.getAttribute('aria-disabled') === 'true') {
        if (handlers.onHistory) handlers.onHistory('forward');
        return;
      }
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
    if (els.zoom && handlers.onZoom) {
      els.zoom.addEventListener('click', function () { handlers.onZoom(); });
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
          ev.stopPropagation();
          handlers.onHistory(direction);
        }
      });
    });

    /* Left / Right move between the toolbar's buttons (Home / End
     * to its ends) while focus is on one of them; the address bar
     * keeps its own arrow keys for the text and the suggestions. */
    if (els.toolbar) {
      els.toolbar.addEventListener('keydown', function (ev) {
        if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
        if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(ev.key) === -1) return;
        var target = ev.target;
        if (!target || target.tagName !== 'BUTTON') return;
        var buttons = Array.prototype.filter.call(
          els.toolbar.querySelectorAll('button'),
          function (b) {
            return !b.hidden && b.offsetParent !== null;
          });
        var at = buttons.indexOf(target);
        if (at === -1 || !buttons.length) return;
        ev.preventDefault();
        var next = ev.key === 'Home' ? 0
          : ev.key === 'End' ? buttons.length - 1
          : (at + (ev.key === 'ArrowRight' ? 1 : -1) + buttons.length) %
            buttons.length;
        buttons[next].focus();
      });
    }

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
      els.input.setAttribute('aria-expanded', 'false');
    }

    var SOURCE_ICONS = {
      'Bookmark': 'star',
      'Open tab history': 'clock',
      'Closed tab': 'tabs'
    };

    /* The address as read at a glance: host first, then the path,
     * so a long address truncates at its tail, not its host. */
    function displayAddress(url) {
      try {
        var u = new URL(url);
        return u.host + (u.pathname === '/' ? '' : u.pathname) +
          u.search + u.hash;
      } catch (err) {
        return url;
      }
    }

    function renderSuggestions(items, forText) {
      if (!els.suggestions) return;
      /* A list answering older input, or arriving after focus left
       * the address bar, is not shown against the current text. */
      if (forText !== undefined &&
          (els.input.value.slice(0, 512) !== forText ||
           document.activeElement !== els.input)) return;
      suggestionItems = Array.isArray(items) ? items.slice(0, 8) : [];
      suggestionIndex = -1;
      els.suggestions.textContent = '';
      els.input.removeAttribute('aria-activedescendant');
      if (!suggestionItems.length) {
        els.suggestions.hidden = true;
        els.input.setAttribute('aria-expanded', 'false');
        return;
      }
      suggestionItems.forEach(function (item, i) {
        var row = document.createElement('div');
        row.id = 'suggestion-' + i;
        row.className = 'suggestion';
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', 'false');
        row.title = item.url;
        var text = document.createElement('span');
        text.className = 'suggestion-text';
        var title = document.createElement('span');
        title.className = 'suggestion-title';
        title.textContent = item.title || displayAddress(item.url);
        var url = document.createElement('span');
        url.className = 'suggestion-url';
        url.textContent = displayAddress(item.url);
        text.appendChild(title);
        text.appendChild(url);
        var source = document.createElement('span');
        source.className = 'suggestion-source';
        if (Y.icons && SOURCE_ICONS[item.source]) {
          var sourceIcon = document.createElement('span');
          sourceIcon.className = 'suggestion-source-icon';
          sourceIcon.setAttribute('aria-hidden', 'true');
          sourceIcon.innerHTML = Y.icons.svg(SOURCE_ICONS[item.source]);
          source.appendChild(sourceIcon);
        }
        source.appendChild(document.createTextNode(item.source || ''));
        row.appendChild(text);
        row.appendChild(source);
        row.addEventListener('mousedown', function (ev) {
          /* Keep the address bar's focus and draft handling; the
           * choice itself is the click that follows, so touch and
           * assistive-technology activation choose the same way. */
          ev.preventDefault();
        });
        row.addEventListener('click', function () {
          chooseSuggestion(i);
        });
        els.suggestions.appendChild(row);
      });
      els.suggestions.hidden = false;
      els.input.setAttribute('aria-expanded', 'true');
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
      var length = els.input.value.trim().length;
      var tooLong = !!(maxLength && length > maxLength);
      if (tooLong) {
        els.input.setAttribute('aria-invalid', 'true');
        if (els.error) {
          els.error.textContent = 'This address is too long to open (' +
            length + ' characters; the limit is ' + maxLength +
            '). Shorten it and try again.';
          els.error.hidden = false;
          els.input.setAttribute('aria-describedby', els.error.id);
        }
      } else {
        els.input.removeAttribute('aria-invalid');
        els.input.removeAttribute('aria-describedby');
        if (els.error) {
          els.error.hidden = true;
          els.error.textContent = '';
        }
      }
      reflectDraft();
    }

    /* The draft state is visible: an Edited marker and a clear
     * button while the bar holds typed text that is not the tab's
     * address, and data-draft for the Escape layering. */
    function reflectDraft() {
      var isDraft = editing && els.input.value !== currentUrl;
      els.input.setAttribute('data-draft', isDraft ? 'true' : 'false');
      if (els.draft) els.draft.hidden = !isDraft;
      if (els.clear) els.clear.hidden = !els.input.value;
    }

    if (els.clear) {
      els.clear.addEventListener('mousedown', function (ev) {
        ev.preventDefault(); /* keep the address bar's focus */
      });
      els.clear.addEventListener('click', function () {
        els.input.value = '';
        editing = true;
        markValidity();
        hideSuggestions();
        if (handlers.onAddressInput) handlers.onAddressInput('');
        els.input.focus();
      });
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
        /* The cycle includes the typed text itself (-1), so the
         * user can always arrow back to what they typed. */
        var next = suggestionIndex + step;
        if (next < -1) next = suggestionItems.length - 1;
        if (next >= suggestionItems.length) next = -1;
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
        ev.stopPropagation();
        hideSuggestions();
        return;
      }
      if (ev.key === 'Escape' && editing && els.input.value !== currentUrl) {
        ev.preventDefault();
        ev.stopPropagation();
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
      reflectDraft();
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
      reflectDraft();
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
      reflectDraft();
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
        /* The warning is text, not only colour and a dot: a bar
         * under the toolbar names it while it applies. */
        if (els.warning) {
          var warnings = [];
          if (icon === 'unlock') {
            warnings.push('Not secure: this site uses http://, so ' +
              'what you send and receive is not encrypted on its ' +
              'way through the proxy.');
          }
          if (hasFragment) {
            warnings.push('The part of this address after # is ' +
              'readable in the proxied address.');
          }
          els.warning.textContent = warnings.join(' ');
          els.warning.hidden = !warnings.length;
        }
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
      /* aria-disabled, not disabled: the button stays reachable
       * and opens the history list when there is nowhere to step,
       * so the full history is never behind a dead control. */
      els.back.setAttribute('aria-disabled',
        state.canGoBack ? 'false' : 'true');
      els.back.classList.toggle('is-disabled', !state.canGoBack);
      els.forward.setAttribute('aria-disabled',
        state.canGoForward ? 'false' : 'true');
      els.forward.classList.toggle('is-disabled', !state.canGoForward);
    }

    var lastLoadState = 'idle';
    function setLoading(value, loadState, silent) {
      value = !!value;
      var state = value ? 'loading' : (loadState || 'loaded');
      if (value === loading && state === lastLoadState) return;
      var wasLoading = loading;
      loading = value;
      lastLoadState = state;
      els.main.setAttribute('data-loading', loading ? 'true' : 'false');
      var label = loading ? 'Stop' : 'Reload';
      els.reload.setAttribute('aria-label', label);
      els.reload.title = loading
        ? 'Stop (Escape)' : 'Reload (Alt+R or F5)';
      els.reload.setAttribute('aria-keyshortcuts',
        loading ? 'Escape' : 'Alt+R F5');
      reloadIcon.setAttribute('data-icon', loading ? 'close' : 'reload'); /* "stop" is the same cross as "close" */
      reloadIcon.innerHTML = Y.icons.svg(loading ? 'close' : 'reload');
      /* The load bar is visual only; the same transitions are
       * announced, telling a finished load from a stopped or a
       * failed one. A silent sync (a tab switch) only re-labels. */
      if (loadingStatus && !silent &&
          (loading || wasLoading || state === 'failed')) {
        loadingStatus.textContent = loading ? 'Loading page'
          : state === 'stopped' ? 'Loading stopped'
          : state === 'failed' ? 'Page failed to load'
          : 'Page loaded';
      }
    }

    /* The star is filled while the active page is bookmarked, and
     * says so; pressing it then removes the bookmark. */
    function setBookmarked(value) {
      if (!els.bookmark) return;
      value = !!value;
      els.bookmark.classList.toggle('is-bookmarked', value);
      els.bookmark.setAttribute('aria-pressed', value ? 'true' : 'false');
      var label = value ? 'Remove bookmark' : 'Bookmark this page';
      els.bookmark.title = label +
        ' (Alt+Shift+B; Alt+B lists bookmarks)';
      els.bookmark.setAttribute('aria-label', label);
    }

    /* The zoom button stands in the address bar while the page
     * zoom is not 100%, naming the level; its icon points the way
     * the level sits from 100%. Pressing it opens the zoom popup
     * (the shell's, through onZoom). */
    function setZoom(percent) {
      if (!els.zoom) return;
      var shown = percent !== 100;
      els.zoom.hidden = !shown;
      if (!shown) return;
      var label = 'Zoom: ' + percent + '%';
      els.zoom.setAttribute('aria-label', label);
      els.zoom.title = label;
      var icon = percent > 100 ? 'zoom-in' : 'zoom-out';
      var slot = els.zoom.querySelector('[data-icon]');
      if (slot && slot.getAttribute('data-icon') !== icon) {
        slot.setAttribute('data-icon', icon);
        slot.innerHTML = Y.icons.svg(icon);
      }
    }

    function setTabCount(n) {
      var text = n > 99 ? '99+' : String(n);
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
      reflectDraft();
    }

    return {
      setUrl: setUrl,
      setNav: setNav,
      setLoading: setLoading,
      setBookmarked: setBookmarked,
      setZoom: setZoom,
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
