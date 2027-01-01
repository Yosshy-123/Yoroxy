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
   *        clear?, error?, warning?, toolbar?, zoom? }
   * handlers: { onBack, onForward, onReload, onStop, onHome, onSettings,
   *             onMenu?, onTabsToggle, onSubmit(text, { newTab }),
   *             maxLength?, onSite?, onBookmark?, onZoom?,
   *             onHistory?(direction), onAddressInput?(text),
   *             onSuggestion?(item, newTab) }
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

    /* The address bar's standing title, as the markup states it:
     * setUrl adds the truncation warning to it, never replaces it. */
    var addressTitle = els.input.title;
    var reloadIcon = els.reload.querySelector('[data-icon]');
    var loadingStatus = document.getElementById('loading-status');

    /* The warning and error bars scroll past their height cap
     * (shell.css), at a high interface zoom in particular.
     * While a bar's text overflows it is a Tab stop, so a
     * keyboard user can land on it and scroll it with the
     * arrow keys, as the permission prompt's scrolling text
     * is; when everything fits it is no stop at all. The
     * judgement is remade when the text is set and when the
     * bar's size changes (a window resize, an interface zoom
     * step), which is when the overflow can start or end. */
    function reflectBarFocusable(bar) {
      if (bar) {
        bar.tabIndex = bar.scrollHeight > bar.clientHeight ? 0 : -1;
      }
    }
    function reflectBarsFocusable() {
      reflectBarFocusable(els.warning);
      reflectBarFocusable(els.error);
    }
    if (global.ResizeObserver) {
      var barObserver = new global.ResizeObserver(reflectBarsFocusable);
      if (els.warning) barObserver.observe(els.warning);
      if (els.error) barObserver.observe(els.error);
    }

    /* Set by a long press that opened the history list: the click
     * that follows the release must not also step. It belongs to
     * that one release: pointerup / pointercancel anywhere
     * schedules its clearing after the click that release
     * produces, so a release off the button (which produces no
     * click on it) cannot leave the next genuine press
     * swallowed; a release that ended in another document,
     * whose pointerup never reached this one, is discarded at
     * the next press on the button instead (below). */
    var suppressStep = { back: false, forward: false };
    var suppressId = { back: null, forward: null };
    ['pointerup', 'pointercancel'].forEach(function (type) {
      document.addEventListener(type, function (ev) {
        /* Only the long-pressing pointer's own release clears its
         * flag: another pointer released first must not let the
         * click that follows this release step as well. */
        ['back', 'forward'].forEach(function (direction) {
          if (!suppressStep[direction] ||
              ev.pointerId !== suppressId[direction]) return;
          var ownerId = ev.pointerId;
          setTimeout(function () {
            if (suppressId[direction] !== ownerId) return;
            suppressStep[direction] = false;
            suppressId[direction] = null;
          }, 0);
        });
      });
    });
    /* Back / Forward are never disabled outright: with nowhere to
     * step they still open the history list (the way to the full
     * history), so they carry aria-disabled instead of disabled. */
    els.back.addEventListener('click', function (ev) {
      if (suppressStep.back) {
        /* Only the long-pressing pointer's own click clears
         * its suppression: another pointer's click is
         * swallowed without clearing it, so the owner's
         * release click still does not step. */
        if (ev.pointerId === suppressId.back) {
          suppressStep.back = false;
          suppressId.back = null;
        }
        return;
      }
      if (els.back.getAttribute('aria-disabled') === 'true') {
        if (handlers.onHistory) handlers.onHistory('back');
        return;
      }
      handlers.onBack();
    });
    els.forward.addEventListener('click', function (ev) {
      if (suppressStep.forward) {
        if (ev.pointerId === suppressId.forward) {
          suppressStep.forward = false;
          suppressId.forward = null;
        }
        return;
      }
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
      var pressId = null;
      var pressX = 0;
      var pressY = 0;
      function cancelPress() {
        if (pressTimer !== null) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
        pressId = null;
      }
      /* Arm the release suppression for the pressing pointer,
       * whichever of the timer and a contextmenu opened the
       * list. */
      function armSuppression(ownerId) {
        suppressStep[direction] = true;
        suppressId[direction] = ownerId;
      }
      btn.addEventListener('contextmenu', function (ev) {
        if (!handlers.onHistory) return;
        ev.preventDefault();
        /* The long-press timer already opened the list, as
         * on a tab, a bookmark item and a menu row: a
         * contextmenu arriving after it must not open it
         * twice (the second press would close it). */
        if (suppressStep[direction]) return;
        /* A press standing behind this event releases onto
         * the button, as the timer's does; a mouse
         * right-click has no press standing and its release
         * produces no click to suppress. */
        if (pressId !== null) armSuppression(pressId);
        cancelPress();
        handlers.onHistory(direction);
      });
      btn.addEventListener('pointerdown', function (ev) {
        /* A suppression left standing by a release that ended
         * in another document is discarded at the next press,
         * as on a tab (ui/tab-bar.js): while the
         * long-pressing pointer may still be held another
         * pointer's press discards nothing, and a press
         * reusing its id proves the old press ended. */
        if (suppressStep[direction] &&
            pressId !== suppressId[direction]) {
          suppressStep[direction] = false;
          suppressId[direction] = null;
        } else if (suppressStep[direction] &&
            ev.pointerId === suppressId[direction]) {
          suppressStep[direction] = false;
          suppressId[direction] = null;
          cancelPress();
        }
        if (!handlers.onHistory || ev.button !== 0) return;
        /* One press at a time, as on a tab: a second pointer
         * neither restarts the timer nor, on release or leaving,
         * cancels the first pointer's press. */
        if (pressId !== null) return;
        pressId = ev.pointerId;
        pressX = ev.clientX;
        pressY = ev.clientY;
        pressTimer = setTimeout(function () {
          pressTimer = null;
          armSuppression(pressId);
          handlers.onHistory(direction);
        }, 500);
      });
      btn.addEventListener('pointermove', function (ev) {
        /* Moving off the press point is not a long press, as
         * on a tab, a bookmark item and a menu row. */
        if (pressTimer !== null && ev.pointerId === pressId &&
            (Math.abs(ev.clientX - pressX) > 10 ||
             Math.abs(ev.clientY - pressY) > 10)) {
          cancelPress();
        }
      });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (type) {
        btn.addEventListener(type, function (ev) {
          if (ev.pointerId === pressId) cancelPress();
        });
      });
      btn.addEventListener('keydown', function (ev) {
        /* Alt+ArrowDown exactly: Ctrl, Meta or Shift beside Alt
         * is another chord, not this list. */
        if (handlers.onHistory && ev.altKey && !ev.ctrlKey &&
            !ev.metaKey && !ev.shiftKey && ev.key === 'ArrowDown') {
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

    /* --- address suggestions (common/address-suggestions.js) --- */
    var suggestions = Y.addressSuggestions.create({
      input: els.input,
      list: els.suggestions,
      onChoose: function (item, newTab) {
        if (handlers.onSuggestion) handlers.onSuggestion(item, newTab);
      }
    });
    var hideSuggestions = suggestions.hide;
    var renderSuggestions = suggestions.render;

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
      reflectBarFocusable(els.error);
      reflectDraft();
    }

    /* A clear button while the bar holds typed text, and
     * data-draft for the Escape layering. */
    function reflectDraft() {
      var isDraft = editing && els.input.value !== currentUrl;
      els.input.setAttribute('data-draft', isDraft ? 'true' : 'false');
      if (els.clear) {
        /* Hiding the clear button under the focus (the value
         * emptied around it) would drop focus to the body: hand
         * it to the address bar, as the zoom button does. */
        var hadFocus = !els.input.value &&
          document.activeElement === els.clear;
        els.clear.hidden = !els.input.value;
        if (hadFocus) els.input.focus();
      }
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
      /* A list answering text the bar no longer holds (the newer
       * answer has not arrived) is not chosen from. */
      suggestions.dropStale();
      suggestions.handleKey(ev, {
        onEscape: function () {
          if (!editing || els.input.value === currentUrl) return false;
          revert();
          els.input.select();
          return true;
        },
        onEnter: function (newTab, completed) {
          if (completed) editing = true;
          submit(newTab);
        }
      });
    });

    /* Dropping text or a link on the address bar opens it, as in a
     * browser, instead of merely inserting the text. Only the first
     * line is an address; the rest of a multi-line drop is not. */
    var internalDrag = false;
    els.input.addEventListener('dragstart', function () { internalDrag = true; });
    els.input.addEventListener('dragend', function () { internalDrag = false; });
    els.input.addEventListener('dragover', function (ev) {
      if (internalDrag) return;
      if (Y.ui.hasDroppedText(ev)) {
        ev.preventDefault();
        ev.dataTransfer.dropEffect = 'copy';
      }
    });
    els.input.addEventListener('drop', function (ev) {
      /* Dragging the address bar's own selection within it moves
       * text; only a drop from elsewhere opens. */
      if (internalDrag || !ev.dataTransfer) return;
      var text = Y.ui.droppedText(ev);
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
    function setUrl(url, force, truncatedAddress) {
      if (force || (url || '') !== currentUrl) hideSuggestions();
      currentUrl = url || '';
      if (force) editing = false;
      if (!editing) setValue(currentUrl);
      reflectDraft();
      /* The site button names the connection: a lock for https, an
       * open lock and a warning label for plain http, a globe for
       * internal pages. A truncated address says so. */
      /* The view says whether the address is the capped form of
       * a longer one; its length and last character cannot - a
       * whole address may end in an ellipsis, and a capped one
       * with its password stripped is shorter than the cap. */
      var truncated = !!truncatedAddress;
      els.input.title = truncated
        ? addressTitle + '; this address is too long to show in full'
        : addressTitle;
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
          reflectBarFocusable(els.warning);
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
    /* The tab view's loadState is the one fact: 'loading' is
     * loading, and how the last load ended otherwise. */
    function setLoading(state, silent) {
      /* A silent sync is a tab switch: the standing status
       * named the outgoing tab's load, so it is emptied
       * rather than left to dedupe the incoming tab's own
       * outcome against the same words. */
      if (silent && loadingStatus) loadingStatus.textContent = '';
      var value = state === 'loading';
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
        /* Written only when it changes: the same outcome
         * reported again (a load state that flips away and
         * back without a load the user asked for) must not be
         * announced a second time. */
        var text = loading ? 'Loading page'
          : state === 'stopped' ? 'Loading stopped'
          : state === 'failed' ? 'Page failed to load'
          : 'Page loaded';
        if (loadingStatus.textContent !== text) {
          loadingStatus.textContent = text;
        }
      }
    }

    /* The star is filled while the active page is bookmarked, and
     * says so; pressing it then opens the bookmark popup. */
    function setBookmarked(value) {
      if (!els.bookmark) return;
      value = !!value;
      els.bookmark.classList.toggle('is-bookmarked', value);
      els.bookmark.setAttribute('aria-pressed', value ? 'true' : 'false');
      var label = value ? 'Edit bookmark' : 'Bookmark this page';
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
      /* Hiding the button under the focus would drop focus to
       * the body: hand it to the address bar instead. */
      var hadFocus = !shown && document.activeElement === els.zoom;
      els.zoom.hidden = !shown;
      if (!shown) {
        /* The name goes back to the level it now stands at, so
         * a hidden button does not keep naming the level it
         * last showed. */
        els.zoom.setAttribute('aria-label', 'Zoom: 100%');
        els.zoom.title = 'Zoom: 100%';
        if (hadFocus) els.input.focus();
        return;
      }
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
      hideSuggestions();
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
