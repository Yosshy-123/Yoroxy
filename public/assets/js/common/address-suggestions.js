/*
 * The address suggestion list, shared by the shell's address bar
 * (ui/toolbar.js) and the New Tab search box (pages/newtab.js):
 * bookmarks, closed tabs and open tabs' history, matched on this
 * device. Nothing typed is sent to a search engine for
 * suggestions. The list's styling is assets/css/suggestions.css,
 * with each page's container shape in its own stylesheet.
 *
 *   var suggestions = Y.addressSuggestions.create({
 *     input, list, onChoose(item, newTab), onHide? })
 *     onHide runs when Escape closes the list, for a caller
 *     retiring more than the list itself then
 *   suggestions.render(items, forText?)  show a list; forText is
 *                                        the input it answers
 *   suggestions.hide()
 *   suggestions.isOpen()
 *   suggestions.dropStale()              hide a list answering
 *                                        text the input no longer
 *                                        holds
 *   suggestions.handleKey(ev, { onEnter, onEscape })
 *                                        the list's keys and the
 *                                        address bar's Enter and
 *                                        Escape rules, the same
 *                                        in both inputs; true
 *                                        when the key was taken.
 *                                        onEnter(newTab,
 *                                        completed) submits the
 *                                        typed text, completed
 *                                        saying a word completion
 *                                        rewrote it; onEscape()
 *                                        answers a plain Escape
 *                                        with the list closed and
 *                                        says whether it acted.
 *                                        IME composition keys
 *                                        are the caller's to pass
 *                                        over first
 *
 * Items are { url, title, source }; the real address stands as
 * the row's text and title, never as a link or other destination
 * the browser would load.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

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

  function create(opts) {
    var input = opts.input;
    var list = opts.list || null;
    var items = [];
    var index = -1;
    var text = null; // the input the shown list answers
    var generation = 0;

    function queryText() {
      return input.value.slice(0, C.MAX_SUGGESTION_QUERY);
    }

    function hide() {
      items = [];
      index = -1;
      text = null;
      generation++;
      if (list) {
        list.hidden = true;
        list.textContent = '';
      }
      input.removeAttribute('aria-activedescendant');
      input.setAttribute('aria-expanded', 'false');
    }

    function choose(at, newTab) {
      var item = items[at];
      hide();
      if (item) opts.onChoose(item, !!newTab);
    }

    function render(nextItems, forText) {
      if (!list) return;
      /* A list answering older input, or arriving after focus left
       * the input, is not shown against the current text; and a
       * list already shown for older text comes down with it,
       * rather than standing against text it does not answer
       * while the newer answer is still on its way. */
      if (forText !== undefined &&
          (queryText() !== forText ||
           document.activeElement !== input)) {
        if (text !== null && text !== queryText()) hide();
        return;
      }
      text = forText === undefined ? queryText() : forText;
      var gen = ++generation;
      items = Array.isArray(nextItems)
        ? nextItems.slice(0, C.MAX_SUGGESTIONS) : [];
      index = -1;
      list.textContent = '';
      input.removeAttribute('aria-activedescendant');
      if (!items.length) {
        list.hidden = true;
        input.setAttribute('aria-expanded', 'false');
        return;
      }
      items.forEach(function (item, i) {
        var row = document.createElement('div');
        row.id = 'suggestion-' + i;
        row.className = 'suggestion';
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', 'false');
        row.title = item.url;
        var textEl = document.createElement('span');
        textEl.className = 'suggestion-text';
        var title = document.createElement('span');
        title.className = 'suggestion-title';
        title.textContent = item.title || displayAddress(item.url);
        var url = document.createElement('span');
        url.className = 'suggestion-url';
        url.textContent = displayAddress(item.url);
        textEl.appendChild(title);
        textEl.appendChild(url);
        var source = document.createElement('span');
        source.className = 'suggestion-source';
        if (SOURCE_ICONS[item.source]) {
          var sourceIcon = document.createElement('span');
          sourceIcon.className = 'suggestion-source-icon';
          sourceIcon.setAttribute('aria-hidden', 'true');
          sourceIcon.innerHTML = Y.icons.svg(SOURCE_ICONS[item.source]);
          source.appendChild(sourceIcon);
        }
        source.appendChild(document.createTextNode(item.source || ''));
        row.appendChild(textEl);
        row.appendChild(source);
        row.addEventListener('mousedown', function (ev) {
          /* Keep the input's focus and draft handling; the choice
           * itself is the click that follows, so touch and
           * assistive-technology activation choose the same way. */
          ev.preventDefault();
        });
        row.addEventListener('click', function (ev) {
          /* The row names its own item and list: a click landing
           * after the list was replaced must not choose whatever
           * now sits at this row's index. Ctrl / Cmd / Shift open
           * it in a new tab. */
          if (gen === generation) {
            choose(i, ev.ctrlKey || ev.metaKey || ev.shiftKey);
          }
        });
        list.appendChild(row);
      });
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    }

    /* The cycle includes the typed text itself (-1), so the user
     * can always arrow back to what they typed. */
    function move(step) {
      index += step;
      if (index < -1) index = items.length - 1;
      if (index >= items.length) index = -1;
      if (list) {
        Array.prototype.forEach.call(list.children, function (row, i) {
          row.classList.toggle('is-active', i === index);
          row.setAttribute('aria-selected', i === index ? 'true' : 'false');
        });
      }
      if (index >= 0) {
        input.setAttribute('aria-activedescendant', 'suggestion-' + index);
      } else {
        input.removeAttribute('aria-activedescendant');
      }
    }

    /* Home / End land on the first / last row and PageUp /
     * PageDown move ten rows, clamped to the list instead of
     * cycling past it into the typed text: a jump names a row,
     * where the arrows cycle through the typed text as well.
     * With no row chosen, PageDown counts from the first row
     * and PageUp from the last, the ends they move away from. */
    function jump(key) {
      if (!items.length) return;
      var last = items.length - 1;
      var target = key === 'Home' ? 0
        : key === 'End' ? last
        : key === 'PageDown'
          ? Math.min(last, (index < 0 ? 0 : index) + 10)
          : Math.max(0, (index < 0 ? last : index) - 10);
      move(target - index);
    }

    /* Suggestion keys take exactly their modifiers: plain
     * ArrowUp / ArrowDown move through the list (a modified
     * arrow is the text field's or the shell's), plain Home /
     * End / PageUp / PageDown jump the chosen row instead of
     * moving the caret or the page behind, plain Escape
     * closes the list or is the caller's, and Enter is plain
     * or Alt for a chosen suggestion, Ctrl / Shift (with Alt
     * for a new tab) for completing a single word to
     * www.<word>.com (Shift: .net, Ctrl+Shift: .org), as in
     * a browser's address bar, never Meta. Ctrl / Shift+Enter
     * completes the typed word instead of silently dropping
     * its modifier on the suggestion. Enter is taken here
     * rather than left to the form's native submit, which
     * Chromium does not perform while Alt is held. */
    function handleKey(ev, handlers) {
      var plain = !ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey;
      if (items.length && plain &&
          (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
        ev.preventDefault();
        move(ev.key === 'ArrowDown' ? 1 : -1);
        return true;
      }
      if (items.length && plain &&
          ['Home', 'End', 'PageUp', 'PageDown'].indexOf(ev.key) !== -1) {
        ev.preventDefault();
        jump(ev.key);
        return true;
      }
      if (ev.key === 'Escape' && plain) {
        /* Escape belongs to the list first, then to the
         * caller's draft; it does not also reach the shell's
         * Escape layers when either acted. */
        if (items.length) {
          ev.preventDefault();
          ev.stopPropagation();
          hide();
          if (opts.onHide) opts.onHide();
        } else if (handlers.onEscape()) {
          ev.preventDefault();
          ev.stopPropagation();
        }
        return true;
      }
      if (ev.key === 'Enter' && !ev.metaKey) {
        ev.preventDefault();
        if (items.length && index >= 0 && !ev.ctrlKey && !ev.shiftKey) {
          choose(index, ev.altKey);
          return true;
        }
        var word = input.value.trim();
        var completed = (ev.ctrlKey || ev.shiftKey) &&
          /^[a-z0-9-]+$/i.test(word);
        if (completed) {
          var suffix = ev.ctrlKey && ev.shiftKey ? '.org'
            : ev.shiftKey ? '.net' : '.com';
          input.value = 'www.' + word + suffix;
        }
        handlers.onEnter(ev.altKey, completed);
        return true;
      }
      return false;
    }

    return {
      render: render,
      hide: hide,
      handleKey: handleKey,
      isOpen: function () { return items.length > 0; },
      dropStale: function () {
        if (items.length && text !== null && text !== queryText()) hide();
      }
    };
  }

  Y.addressSuggestions = Object.freeze({ create: create });
})(window);
