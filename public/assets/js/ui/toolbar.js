/*
 * Toolbar: Back / Forward / Reload(Stop) / Home / address bar / Settings.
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
   * els: { back, forward, reload, home, settings, tabs, form, input, tabCount, main }
   * handlers: { onBack, onForward, onReload, onStop, onHome, onSettings,
   *             onTabsToggle, onSubmit(text, { newTab }), maxLength? }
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

    els.back.addEventListener('click', function () { handlers.onBack(); });
    els.forward.addEventListener('click', function () { handlers.onForward(); });
    els.reload.addEventListener('click', function () {
      if (loading) handlers.onStop();
      else handlers.onReload();
    });
    els.home.addEventListener('click', function () { handlers.onHome(); });
    els.settings.addEventListener('click', function () { handlers.onSettings(); });
    els.tabs.addEventListener('click', function () { handlers.onTabsToggle(); });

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
    });

    function submit(newTab) {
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
      if (ev.key === 'Escape') {
        ev.preventDefault();
        revert();
        els.input.select();
      } else if (ev.key === 'Enter') {
        /* Take full manual control of Enter rather than relying on the
         * input's native "submit the form" default action: Chromium does
         * not perform that default action while Alt is held, so Alt+Enter
         * would otherwise silently do nothing. Plain Enter is handled here
         * too, for one consistent code path. */
        ev.preventDefault();
        submit(ev.altKey);
      }
    });

    els.input.addEventListener('blur', function () {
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
      setTabCount: setTabCount,
      focusAddress: focusAddress,
      draft: draft,
      restoreDraft: restoreDraft
    };
  }

  Y.createToolbar = createToolbar;
})(window);
