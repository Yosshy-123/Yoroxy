/*
 * The find bar: the interface half of find in page. It shows at
 * the top right, under the toolbar, as a bar in the layout (like
 * the toasts, it takes room from the page slot instead of
 * covering the page, so the page stays reachable while it is
 * open). The searching itself is the container's
 * (container/tab-find.js); this module holds what the bar shows
 * and reports what the user does:
 *
 *   var findBar = Y.createFindBar(
 *     { bar, input, count, prev, next, close },
 *     { onOpen(query), onSearch(query, preserve), onStep(delta),
 *       onClose() });
 *   findBar.setActiveTab(id, tabIds)  show that tab's bar state
 *   findBar.open()       show the bar, focus and select the query
 *   findBar.step(delta)  next / previous, opening the bar first
 *                        when it is closed on a query it holds
 *   findBar.close() -> boolean   close it (Escape's layer)
 *   findBar.result(msg)  a 'ui:findResult' from the container
 *
 * The bar's state is per tab: whether it is open, the query and
 * the count belong to the tab they were typed on, switching tabs
 * shows the incoming tab's, and closing the bar keeps the query
 * for the next open on that tab. Typing searches at once; Enter
 * steps to the next match, Shift+Enter to the previous, and
 * Escape closes the bar (the container returns focus to the
 * page - to the address bar on the New Tab page, which takes
 * no keyboard input of its own; the element the page had
 * focused before the bar opened is the page document's to
 * restore, and this document cannot name it). A result for
 * older input is never shown against newer
 * input: the container echoes the query it searched, and only a
 * result naming the query the bar now holds updates the count,
 * apart from a seeded result on open, which names the selection
 * text the container seeded the bar with and is adopted as the
 * query unless the user has already typed over it.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

  function createFindBar(els, handlers) {
    var states = Object.create(null); // tab id -> bar state
    var activeId = null;

    function stateFor(id) {
      var state = states[id];
      if (!state) {
        state = {
          open: false, query: '', current: 0, total: 0, capped: false,
          /* The query an open is waiting to hear back about, so a
           * seeded result can be told from typing that raced it. */
          pendingOpen: null
        };
        states[id] = state;
      }
      return state;
    }

    function activeState() {
      return activeId ? stateFor(activeId) : null;
    }

    function render() {
      var state = activeState();
      var open = !!(state && state.open);
      els.bar.hidden = !open;
      if (!open) return;
      if (els.input.value !== state.query) els.input.value = state.query;
      var noMatch = state.query !== '' && state.total === 0;
      /* The count is a live region: writing the same text again
       * (each keystroke of a query that still matches nothing,
       * say) would announce it again, so it is written only
       * when it changes. */
      var countText = state.query === '' ? ''
        : state.current + '/' + state.total + (state.capped ? '+' : '');
      if (els.count.textContent !== countText) {
        els.count.textContent = countText;
      }
      els.count.classList.toggle('is-none', noMatch);
      els.input.classList.toggle('is-none', noMatch);
      els.input.setAttribute('aria-invalid', noMatch ? 'true' : 'false');
      /* Both step buttons disable together when nothing
       * matches: one disabling under the focus hands it to the
       * query field, as the zoom button hands it to the address
       * bar, instead of dropping it to the body. */
      var stepHadFocus = state.total === 0 &&
        (document.activeElement === els.prev ||
          document.activeElement === els.next);
      els.prev.disabled = state.total === 0;
      els.next.disabled = state.total === 0;
      if (stepHadFocus) focusInput(false);
    }

    function focusInput(select) {
      try {
        els.input.focus();
        if (select) els.input.select();
      } catch (err) { /* the interface is going away */ }
    }

    function open() {
      var state = activeState();
      if (!state) return;
      var wasOpen = state.open;
      var hadFocus = document.activeElement === els.input;
      state.open = true;
      render();
      focusInput(true);
      /* Opening asks the container to search, seeding from the
       * page selection when there is one. Pressing Ctrl+F again
       * with focus already in the bar only re-selects the query,
       * as in a browser; with focus in the page it asks again,
       * so a fresh selection seeds the bar. */
      if (!wasOpen || !hadFocus) {
        state.pendingOpen = state.query;
        handlers.onOpen(state.query);
      }
    }

    function close() {
      var state = activeState();
      if (!state || !state.open) return false;
      state.open = false;
      state.pendingOpen = null;
      render();
      handlers.onClose();
      return true;
    }

    function step(delta) {
      var state = activeState();
      if (!state) return;
      if (!state.open) {
        /* Ctrl+G / F3 with the bar closed: it comes back with
         * its query and steps, or opens empty to type into. */
        state.open = true;
        render();
        if (!state.query) {
          focusInput(true);
          state.pendingOpen = state.query;
          handlers.onOpen(state.query);
          return;
        }
        /* Focus and select as open() does: a bare focus() does
         * not take the keyboard from the page in every engine. */
        focusInput(true);
        handlers.onStep(delta, state.query);
        return;
      }
      handlers.onStep(delta, state.query);
    }

    function setActiveTab(id, tabIds) {
      var changed = id !== activeId;
      activeId = id;
      var open = Object.create(null);
      (tabIds || []).forEach(function (tabId) { open[tabId] = true; });
      Object.keys(states).forEach(function (tabId) {
        if (!open[tabId]) delete states[tabId];
      });
      render();
      var state = activeState();
      if (changed && state && state.open) {
        /* The bar stayed open on this tab while another was in
         * front: its query is searched again on the page as it
         * now stands, keeping the current match's place. Focus
         * is not taken: switching tabs is not opening the bar. */
        handlers.onSearch(state.query, true);
      }
    }

    function result(msg) {
      var state = states[msg.id];
      if (!state) return;
      if (msg.seeded) {
        /* The container seeded the bar from the page selection.
         * Adopt it as the query, unless typing has already
         * replaced what the open asked about; then the typed
         * query is searched instead. */
        if (state.pendingOpen === null ||
            state.query !== state.pendingOpen) {
          state.pendingOpen = null;
          if (msg.id === activeId && state.open) {
            handlers.onSearch(state.query, false);
          }
          return;
        }
        state.query = msg.query;
        state.pendingOpen = null;
        state.current = msg.current;
        state.total = msg.total;
        state.capped = msg.capped;
        render();
        if (msg.id === activeId && state.open &&
            document.activeElement === els.input) {
          focusInput(true);
        }
        return;
      }
      if (msg.query !== state.query) return; // older input's result
      state.pendingOpen = null;
      state.current = msg.current;
      state.total = msg.total;
      state.capped = msg.capped;
      if (msg.id === activeId) render();
    }

    els.input.maxLength = C.MAX_FIND_QUERY;
    els.input.addEventListener('input', function () {
      var state = activeState();
      if (!state) return;
      state.query = els.input.value.slice(0, C.MAX_FIND_QUERY);
      state.pendingOpen = null;
      handlers.onSearch(state.query, false);
      if (state.query === '') {
        state.current = 0;
        state.total = 0;
        state.capped = false;
      }
      render();
    });
    els.input.addEventListener('keydown', function (ev) {
      if (ev.isComposing || ev.keyCode === 229) return;
      /* Enter and Shift+Enter step, plain Escape closes: any
       * other modifier beside them is another chord (Ctrl+Enter
       * in a text field, say), not the find bar's. */
      if (ev.key === 'Enter' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey) {
        ev.preventDefault();
        var state = activeState();
        if (state) handlers.onStep(ev.shiftKey ? -1 : 1, state.query);
      } else if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey && !ev.shiftKey) {
        ev.preventDefault();
        ev.stopPropagation();
        close();
      }
    });
    /* Stepping by button keeps focus in the input, as in a
     * browser: the press is claimed before it can move focus,
     * and the click still steps. */
    [els.prev, els.next].forEach(function (button) {
      button.addEventListener('mousedown', function (ev) {
        ev.preventDefault();
      });
    });
    els.prev.addEventListener('click', function () { step(-1); });
    els.next.addEventListener('click', function () { step(1); });
    els.close.addEventListener('click', function () { close(); });

    render();
    return {
      open: open,
      close: close,
      step: step,
      setActiveTab: setActiveTab,
      result: result
    };
  }

  Y.createFindBar = createFindBar;
})(window);
