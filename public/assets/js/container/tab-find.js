/*
 * Find in page for one tab: searching its documents, highlighting
 * the matches and stepping through them.
 *
 * The container can reach every document in a tab (the proxied
 * page and its nested frames are same-origin documents of this
 * shell), so this walks them directly, as tab-audio.js walks them
 * for media: no patch hook and no message from the page is
 * involved, the query never crosses to page code, and nothing
 * here trusts the page. A page that has tampered with its own DOM
 * prototypes can make its own search lie or fail; it cannot reach
 * the shell through this, because nothing of the shell's realm is
 * handed to the page: ranges come from the document itself, the
 * Highlight objects and the highlight stylesheet are built with
 * the page document's own constructors, and the only writes are
 * the document's highlight registry, its adopted stylesheets and,
 * where the CSS Highlight API is missing, its selection. The
 * page's DOM is never rewritten (no <mark> elements), so page
 * scripts see their document as they left it; the highlights do
 * live in the document, so a page that inspects its highlight
 * registry or adopted stylesheets can tell that a search is
 * running and which of its text matched, and can remove the
 * highlights (the next step, search or page change puts them
 * back).
 *
 *   var find = Y.tabFind.create({ onResult(tab, result),
 *                                 isActive(tab) });
 *   find.search(tab, query, { preserve, scroll }) -> result
 *   find.step(tab, query, delta)                  -> result
 *   find.selectionText(tab) -> string   the page selection, for
 *                                       seeding the bar on open
 *   find.close(tab) / find.closeAll()   clear a tab's highlights
 *   find.refresh(tab)                   the tab changed (a load,
 *                                       a navigation): re-search
 *                                       an open bar on its new
 *                                       document
 *   find.setActive(tab)                 only the active tab's
 *                                       page is watched for changes
 *   find.prune(tabs)                    forget closed tabs
 *   result: { query, current, total, capped, seeded }
 *     current is 1-based, 0 when there are no matches; capped
 *     says the count is a lower bound (the match cap, or a scan
 *     bound below, stopped the search).
 *
 * State is per tab and held here for as long as the bar is open
 * on that tab: the query, the matches and which one is current
 * survive switching away and back. Closing the bar clears the
 * highlights and the state. Nothing is stored.
 *
 * What is searched: the rendered text of the tab's top document
 * and of every nested frame the shell can reach, in document
 * order, open shadow trees included (a slot's assigned nodes
 * where they render). Matching is case-insensitive, runs of
 * whitespace match as one space, and a match may span inline
 * elements and text nodes. Hidden text (display:none, visibility
 * hidden, a closed <details> but for its summary, script / style
 * / template and the like) is not matched. What is not searched:
 * closed shadow trees, the values of form fields (input,
 * textarea, select), canvas and other replaced content, image
 * alt text and other attributes, and frames the shell cannot
 * reach. A page that changes under an open bar is re-searched
 * (debounced) while its tab is active, keeping the current
 * match's place; a navigation or reload re-searches the new
 * document and scrolls to a match.
 *
 * Bounds, so a huge page cannot freeze the shell: at most
 * MAX_FIND_MATCHES matches (common/config.js), and one search
 * scans at most MAX_TEXT characters of text, MAX_NODES nodes and
 * MAX_FIND_DOCUMENTS documents. Past a bound the count is reported
 * capped, as a lower bound.
 *
 * Highlighting uses the CSS Highlight API where the browser has
 * it: every match in one highlight, the current match in another,
 * painted by a constructed stylesheet adopted into each searched
 * document. Where it does not (the build floor is below the API
 * on some engines), only the current match is shown, as the
 * document's selection, and stepping moves it; the count is the
 * same either way.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

  var MAX_TEXT = 1000000;
  var MAX_NODES = 100000;
  var MAX_FIND_DOCUMENTS = 32;
  var MAX_DEPTH = 32; // frame and shadow nesting, together
  var MUTATION_DEBOUNCE_MS = 300;
  /* The least time between two mutation-driven re-searches. The
   * debounce alone lets a page that churns a watched attribute
   * (a class or style flipped by an animation, say) re-search
   * every debounce interval for as long as the bar is open; the
   * floor bounds that to one search per interval, at the price
   * of matches lagging a changing page by up to the interval.
   * A design choice, like the debounce itself. */
  var MUTATION_MIN_INTERVAL_MS = 1000;

  /* Subtrees that never render as page text. A frame's fallback
   * content is in this list too: the frame document is searched
   * instead. */
  var SKIP_TAGS = Object.create(null);
  ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE',
    'TEXTAREA', 'SELECT', 'OPTION', 'OPTGROUP', 'CANVAS', 'OBJECT',
    'EMBED', 'APPLET', 'IFRAME', 'FRAME', 'FRAMESET', 'IMG', 'VIDEO',
    'AUDIO', 'INPUT', 'KEYGEN', 'MAP', 'AREA', 'LINK', 'META', 'BASE']
    .forEach(function (tag) { SKIP_TAGS[tag] = true; });

  /* Elements that put a word boundary around their text whatever
   * their computed display says; a block-ish computed display
   * does the same for the rest. */
  var BLOCK_TAGS = Object.create(null);
  ['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIV',
    'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN',
    'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TD', 'TH', 'TR', 'UL',
    'SUMMARY', 'CAPTION', 'LEGEND', 'BUTTON']
    .forEach(function (tag) { BLOCK_TAGS[tag] = true; });
  var BLOCK_DISPLAY = /^(block|list-item|table|table-row|table-cell|table-caption|flex|grid|flow-root|inline-block|inline-flex|inline-grid)$/;

  function isSpace(ch) {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' ||
      ch === '\f' || ch === '\v' || ch === '\u00a0' || ch === '\u202f' ||
      ch === '\u3000';
  }

  /* One character folded for comparison. A fold that changes the
   * length (a few characters lower-case to two) keeps the
   * character itself, on both sides, so offsets never shift. */
  function fold(ch) {
    var lower = ch.toLowerCase();
    return lower.length === 1 ? lower : ch;
  }

  /* The query as the text stream holds it: folded, whitespace
   * runs collapsed to one space. Nothing is trimmed: a trailing
   * space typed on the way to the next word is part of the
   * search, as in a browser. */
  function normalizeQuery(query) {
    var out = '';
    for (var i = 0; i < query.length; i++) {
      var ch = query.charAt(i);
      if (isSpace(ch)) {
        if (out.charAt(out.length - 1) !== ' ') out += ' ';
      } else {
        out += fold(ch);
      }
    }
    return out;
  }

  function create(opts) {
    var onResult = (opts && opts.onResult) || function () {};
    var isActive = (opts && opts.isActive) || function () { return true; };
    var states = Object.create(null); // tab id -> state, while its bar is open

    /* The highlight names carry a per-shell suffix, so a page's
     * own highlights of a like name are never replaced, and ours
     * are not the name a page would guess first. */
    var suffix;
    try {
      var bytes = new Uint8Array(4);
      global.crypto.getRandomValues(bytes);
      suffix = Array.prototype.map.call(bytes, function (b) {
        return ('0' + b.toString(16)).slice(-2);
      }).join('');
    } catch (err) {
      suffix = Math.floor(Math.random() * 0xffffffff).toString(16);
    }
    var NAME_ALL = 'yoroxy-find-' + suffix;
    var NAME_CURRENT = 'yoroxy-find-current-' + suffix;
    var HIGHLIGHT_CSS =
      '::highlight(' + NAME_ALL + ') { background-color: #ffeb3b; color: #000; }' +
      '::highlight(' + NAME_CURRENT + ') { background-color: #ff9632; color: #000; }';

    /* document -> the constructed stylesheet adopted into it */
    var sheets = new WeakMap();

    function topDocument(tab) {
      try {
        return tab.iframe.contentDocument || null;
      } catch (err) {
        return null;
      }
    }

    function resultOf(state, seeded) {
      return {
        query: state.query,
        current: state.matches.length ? state.current + 1 : 0,
        total: state.matches.length,
        capped: state.capped,
        seeded: !!seeded
      };
    }

    /* ---------------------------------------------------- highlights */

    function sheetFor(doc) {
      var sheet = sheets.get(doc);
      if (sheet) return sheet;
      var win = doc.defaultView;
      if (!win || typeof win.CSSStyleSheet !== 'function') return null;
      try {
        sheet = new win.CSSStyleSheet();
        sheet.replaceSync(HIGHLIGHT_CSS);
      } catch (err) {
        return null;
      }
      sheets.set(doc, sheet);
      return sheet;
    }

    function adoptSheet(doc) {
      var sheet = sheetFor(doc);
      if (!sheet) return false;
      try {
        var adopted = doc.adoptedStyleSheets;
        for (var i = 0; i < adopted.length; i++) {
          if (adopted[i] === sheet) return true;
        }
        doc.adoptedStyleSheets = Array.prototype.concat.call([], adopted, [sheet]);
        return true;
      } catch (err) {
        return false;
      }
    }

    function dropSheet(doc) {
      var sheet = sheets.get(doc);
      if (!sheet) return;
      try {
        doc.adoptedStyleSheets = Array.prototype.filter.call(
          doc.adoptedStyleSheets, function (s) { return s !== sheet; });
      } catch (err) { /* the document is going away */ }
    }

    function highlightApi(doc) {
      try {
        var win = doc.defaultView;
        return !!(win && typeof win.Highlight === 'function' &&
          win.CSS && win.CSS.highlights &&
          typeof win.CSS.highlights.set === 'function');
      } catch (err) {
        return false;
      }
    }

    /* Paints the state's matches: the Highlight API where the
     * document has it, else the selection on the current match. */
    function paint(state) {
      var byDoc = new Map();
      state.matches.forEach(function (match, index) {
        var group = byDoc.get(match.doc);
        if (!group) {
          group = { all: [], current: null };
          byDoc.set(match.doc, group);
        }
        if (index === state.current) group.current = match;
        else group.all.push(match);
      });
      /* Documents the last search painted but this one did not
       * reach (a frame that went away) are cleared too. */
      state.paintedDocs.forEach(function (doc) {
        if (!byDoc.has(doc)) clearDoc(state, doc);
      });
      clearSelection(state);
      var painted = [];
      byDoc.forEach(function (group, doc) {
        painted.push(doc);
        if (highlightApi(doc) && adoptSheet(doc)) {
          var win = doc.defaultView;
          try {
            var all = group.all.concat(group.current ? [group.current] : [])
              .map(function (m) { return m.range; });
            win.CSS.highlights.set(NAME_ALL,
              new win.Highlight(...all));
            if (group.current) {
              var currentHighlight = new win.Highlight(group.current.range);
              /* Painted over the all-matches highlight where the
               * browser orders highlights by priority. */
              try { currentHighlight.priority = 1; } catch (err) { /* no priority */ }
              win.CSS.highlights.set(NAME_CURRENT, currentHighlight);
            } else {
              win.CSS.highlights.delete(NAME_CURRENT);
            }
            return;
          } catch (err) { /* fall through to the selection */ }
        }
        if (group.current) paintSelection(state, group.current);
      });
      state.paintedDocs = painted;
    }

    function paintSelection(state, match) {
      if (!match) return;
      try {
        var selection = match.win.getSelection();
        if (!selection) return;
        selection.removeAllRanges();
        selection.addRange(match.range);
        state.fallbackSelection = { doc: match.doc, range: match.range };
      } catch (err) { /* the document is going away */ }
    }

    function clearSelection(state) {
      var held = state.fallbackSelection;
      state.fallbackSelection = null;
      if (!held) return;
      try {
        var selection = held.doc.defaultView.getSelection();
        /* Only the selection this search set is taken back; one
         * the user has since made is theirs. */
        if (selection && selection.rangeCount === 1 &&
            selection.getRangeAt(0) === held.range) {
          selection.removeAllRanges();
        }
      } catch (err) { /* the document is going away */ }
    }

    function clearDoc(state, doc) {
      try {
        var win = doc.defaultView;
        if (win && win.CSS && win.CSS.highlights) {
          win.CSS.highlights.delete(NAME_ALL);
          win.CSS.highlights.delete(NAME_CURRENT);
        }
      } catch (err) { /* the document is going away */ }
      dropSheet(doc);
      if (state.fallbackSelection && state.fallbackSelection.doc === doc) {
        clearSelection(state);
      }
    }

    function clearPaint(state) {
      state.paintedDocs.forEach(function (doc) { clearDoc(state, doc); });
      state.paintedDocs = [];
      clearSelection(state);
    }

    /* -------------------------------------------------------- search */

    /*
     * Collects the tab's rendered text as one stream. Every
     * character of the stream knows the text node and offset it
     * came from (a separator space between blocks knows neither
     * and borrows its neighbours' when a range is built), so a
     * match in the stream becomes a Range in the page.
     */
    function collect(tab) {
      var chars = [];
      var startNode = [];
      var startOffset = [];
      var endNode = [];
      var endOffset = [];
      var docs = [];
      var seenDocs = new Set();
      var truncated = false;
      /* Children cut by the node budget: the count is capped, but
       * the nodes already queued are still searched - cutting a
       * wide child list must not stop the walk before them. */
      var cut = false;
      var nodeCount = 0;
      var queued = 0; // node entries waiting on the stack
      var styleCache = new Map();

      function pushSpace(node, offset) {
        if (chars.length && chars[chars.length - 1] === ' ') {
          /* A run of whitespace is one space; its end follows
           * the run, so a match ending on it covers the run. */
          if (node) {
            endNode[endNode.length - 1] = node;
            endOffset[endOffset.length - 1] = offset;
          }
          return;
        }
        chars.push(' ');
        startNode.push(node);
        startOffset.push(offset === null ? 0 : offset - 1);
        endNode.push(node);
        endOffset.push(offset === null ? 0 : offset);
      }

      function pushText(node) {
        var text = node.data;
        for (var i = 0; i < text.length; i++) {
          if (chars.length >= MAX_TEXT) {
            truncated = true;
            return;
          }
          var ch = text.charAt(i);
          if (isSpace(ch)) pushSpace(node, i + 1);
          else {
            chars.push(fold(ch));
            startNode.push(node);
            startOffset.push(i);
            endNode.push(node);
            endOffset.push(i + 1);
          }
        }
      }

      function computed(el) {
        var style = styleCache.get(el);
        if (style === undefined) {
          style = null;
          try {
            var win = el.ownerDocument.defaultView;
            style = win.getComputedStyle(el);
          } catch (err) { /* no style: read as visible inline */ }
          styleCache.set(el, style);
        }
        return style;
      }

      /*
       * The walk is an explicit stack (a page may nest deeper
       * than the call stack): entries are { node, hidden, depth }
       * to visit, or { separator: true } for a block boundary.
       * hidden carries visibility:hidden inheritance; a descendant
       * that sets visibility:visible renders again.
       */
      var stack = [];
      var top = topDocument(tab);
      var topRoot;
      try { topRoot = top && top.documentElement; } catch (err) { topRoot = null; }
      if (topRoot) {
        seenDocs.add(top);
        docs.push(top);
        stack.push({ node: topRoot, hidden: false, depth: 0 });
        queued++;
      }

      /* One node of the walk. It runs under a catch in the loop
       * below: a page that has tampered with its own DOM
       * prototypes can make reading a node throw, and that costs
       * the node, not the search or the shell. */
      function visit(entry) {
        var node = entry.node;
        if (++nodeCount > MAX_NODES) {
          truncated = true;
          return;
        }
        if (node.nodeType === 3) { // text
          if (!entry.hidden) pushText(node);
          return;
        }
        if (node.nodeType !== 1 && node.nodeType !== 11) return;
        var el = node.nodeType === 1 ? node : null;
        var tag = el ? el.tagName : '';
        if (el && SKIP_TAGS[tag] && tag !== 'IFRAME' && tag !== 'FRAME') {
          return;
        }
        var hidden = entry.hidden;
        var block = false;
        if (el) {
          var style = computed(el);
          if (style) {
            if (style.display === 'none') return;
            if (style.visibility === 'hidden' ||
                style.visibility === 'collapse') hidden = true;
            else if (style.visibility === 'visible') hidden = false;
            block = BLOCK_DISPLAY.test(style.display || '');
          }
          if (BLOCK_TAGS[tag]) block = true;
          if (tag === 'BR' || tag === 'HR') {
            pushSpace(null, null);
            return;
          }
        }
        /* A frame: its document is searched where it sits, its
         * fallback content never. A frame the shell cannot reach
         * (an opaque-origin sandbox, say) is skipped. */
        if (tag === 'IFRAME' || tag === 'FRAME') {
          var frameDoc = Y.frameAccess.contentDocument(el);
          if (frameDoc && frameDoc.documentElement &&
              !seenDocs.has(frameDoc) && entry.depth < MAX_DEPTH &&
              docs.length < MAX_FIND_DOCUMENTS) {
            seenDocs.add(frameDoc);
            docs.push(frameDoc);
            stack.push({ separator: true });
            stack.push({ node: frameDoc.documentElement, hidden: hidden, depth: entry.depth + 1 });
            queued++;
            stack.push({ separator: true });
          } else if (frameDoc && !seenDocs.has(frameDoc)) {
            truncated = true;
          }
          return;
        }
        /* Children, in order, between block separators. An open
         * shadow tree replaces the light DOM (its slots pull the
         * assigned nodes in where they render); a closed
         * <details> shows only its summary. */
        var children = [];
        var childDepth = entry.depth;
        /* The node budget is spent before children are queued, not
         * as they are visited: a node with a million children must
         * not queue a million stack entries first. Only the first
         * `budget` children (in order) are taken, from whichever
         * tree they render from - light DOM, shadow tree, or a
         * slot's assigned nodes. */
        var budget = Math.max(0, MAX_NODES - nodeCount - queued);
        function take(list) {
          var n = Math.min(list.length, budget);
          if (list.length > n) cut = true;
          for (var t = 0; t < n; t++) children.push(list[t]);
        }
        try {
          if (el && el.shadowRoot) {
            childDepth = entry.depth + 1;
            if (childDepth > MAX_DEPTH) {
              if (el.shadowRoot.childNodes.length) cut = true;
            } else {
              take(el.shadowRoot.childNodes);
            }
          } else if (tag === 'SLOT' && el.assignedNodes) {
            take(el.assignedNodes({ flatten: true }));
          } else if (tag === 'DETAILS' && !el.open) {
            var scanned = Math.min(node.childNodes.length, budget);
            if (node.childNodes.length > scanned) cut = true;
            for (var d = 0; d < scanned; d++) {
              if (node.childNodes[d].tagName === 'SUMMARY') {
                children.push(node.childNodes[d]);
              }
            }
          } else {
            take(node.childNodes);
          }
        } catch (err) {
          children = [];
        }
        if (block) stack.push({ separator: true });
        for (var i = children.length - 1; i >= 0; i--) {
          stack.push({ node: children[i], hidden: hidden, depth: childDepth });
          queued++;
        }
        if (block) stack.push({ separator: true });
      }

      while (stack.length) {
        if (truncated) break;
        var entry = stack.pop();
        if (entry.separator) {
          pushSpace(null, null);
          continue;
        }
        queued--;
        try { visit(entry); } catch (err) { /* the node's subtree is skipped */ }
      }

      return {
        text: chars.join(''),
        startNode: startNode,
        startOffset: startOffset,
        endNode: endNode,
        endOffset: endOffset,
        docs: docs,
        truncated: truncated || cut
      };
    }

    function rangeFor(stream, from, to) {
      /* The first and last characters with a node of their own:
       * a separator at either end borrows its neighbour. */
      var first = from;
      while (first < to && !stream.startNode[first]) first++;
      var last = to - 1;
      while (last > from && !stream.endNode[last]) last--;
      var start = stream.startNode[first] ? first : null;
      var end = stream.endNode[last] ? last : null;
      if (start === null && end === null) return null;
      var doc = (stream.startNode[start] || stream.endNode[end]).ownerDocument;
      var range = doc.createRange();
      if (start !== null) {
        range.setStart(stream.startNode[start], stream.startOffset[start]);
      } else {
        range.setStart(stream.endNode[end], stream.endOffset[end]);
      }
      if (end !== null) {
        try {
          range.setEnd(stream.endNode[end], stream.endOffset[end]);
        } catch (err) {
          /* A match spanning a shadow boundary: the end is in
           * another tree. The start's portion still highlights
           * and scrolls to the match. */
          range.setEnd(stream.startNode[start], stream.startOffset[start] + 1);
        }
      } else {
        range.setEnd(stream.startNode[start], stream.startOffset[start]);
      }
      return { range: range, doc: doc, win: doc.defaultView };
    }

    function runSearch(state, tab) {
      var query = normalizeQuery(state.query);
      state.matches = [];
      state.current = -1;
      state.capped = false;
      state.topDoc = topDocument(tab);
      state.dirty = false;
      if (!query) {
        state.docs = state.topDoc ? [state.topDoc] : [];
        paint(state);
        watch(state, tab);
        return;
      }
      var stream = collect(tab);
      state.docs = stream.docs;
      state.capped = stream.truncated;
      var at = 0;
      for (;;) {
        var found = stream.text.indexOf(query, at);
        if (found === -1) break;
        if (state.matches.length >= C.MAX_FIND_MATCHES) {
          state.capped = true;
          break;
        }
        var made = null;
        try {
          made = rangeFor(stream, found, found + query.length);
        } catch (err) { /* a node went away mid-search */ }
        if (made) {
          made.startIndex = found;
          state.matches.push(made);
        }
        at = found + Math.max(1, query.length);
      }
      paint(state);
      watch(state, tab);
    }

    /* -------------------------------------------------- page watching */

    function unwatch(state) {
      state.watchGeneration = (state.watchGeneration || 0) + 1;
      state.observers.forEach(function (observer) {
        try { observer.disconnect(); } catch (err) { /* ignore */ }
      });
      state.observers = [];
      state.loaders.forEach(function (loader) {
        try {
          loader.doc.removeEventListener('load', loader.handler, true);
        } catch (err) { /* ignore */ }
      });
      state.loaders = [];
      if (state.timer !== null) {
        clearTimeout(state.timer);
        state.timer = null;
      }
    }

    /* While the bar is open on the active tab, a page that
     * rewrites itself is re-searched, debounced, keeping the
     * current match's place and without scrolling. A frame
     * finishing its load counts as a rewrite: the search that
     * ran at navigation time cannot see a nested frame that
     * had not loaded yet, and its load mutates nothing in the
     * documents already searched. Only the active tab is
     * watched; switching back re-searches. */
    function watch(state, tab) {
      unwatch(state);
      if (!isActive(tab) || tab.closed) return;
      /* Each watch is a generation: a callback queued by an
       * earlier one (a load event already dispatching when its
       * listener was removed, say) must not schedule a search
       * against the state a newer search left. */
      var generation = (state.watchGeneration || 0) + 1;
      state.watchGeneration = generation;
      function schedule() {
        if (state.watchGeneration !== generation) return;
        if (state.timer !== null) return;
        var sinceSearch = performance.now() -
          (state.lastMutationSearchAt || 0);
        var delay = Math.max(MUTATION_DEBOUNCE_MS,
          MUTATION_MIN_INTERVAL_MS - sinceSearch);
        state.timer = setTimeout(function () {
          state.timer = null;
          state.lastMutationSearchAt = performance.now();
          if (state.watchGeneration !== generation ||
              states[tab.id] !== state || tab.closed ||
              !isActive(tab)) return;
          var keep = state.current;
          runSearch(state, tab);
          if (!state.matches.length) {
            state.current = -1;
          } else if (keep < 0) {
            /* The search that opened the bar found nothing
             * because the page had not arrived; land on a match
             * as a fresh search does. */
            state.current = firstFromViewport(state);
            paint(state);
            scrollToMatch(tab, state.matches[state.current]);
            onResult(tab, resultOf(state));
            return;
          } else {
            state.current = Math.min(keep, state.matches.length - 1);
          }
          paint(state);
          onResult(tab, resultOf(state));
        }, delay);
      }
      state.docs.forEach(function (doc) {
        try {
          var observer = new MutationObserver(schedule);
          /* Attributes that change what renders - a class or style
           * hiding or showing text, hidden, a details opening -
           * re-search too; other attributes do not change the
           * rendered text and are not watched. */
          observer.observe(doc, {
            childList: true, subtree: true, characterData: true,
            attributes: true,
            attributeFilter: ['class', 'style', 'hidden', 'open']
          });
          state.observers.push(observer);
        } catch (err) { /* a document going away */ }
        try {
          doc.addEventListener('load', schedule, true);
          state.loaders.push({ doc: doc, handler: schedule });
        } catch (err) { /* a document going away */ }
      });
    }

    /* ------------------------------------------------------ scrolling */

    /* A match's rectangle in the top document's viewport, through
     * however many frames it sits in. The frame element's box
     * scales the inner rectangle (a frame the page zoomed with
     * CSS, say); the tab's own zoom is the browser's viewport
     * scaling and needs no factor here. */
    function viewportRect(match, stopWin) {
      var rect = match.range.getBoundingClientRect();
      var out = {
        top: rect.top, left: rect.left,
        width: rect.width, height: rect.height
      };
      var win = match.win;
      var guard = 0;
      while (win && win !== stopWin &&
             Y.frameAccess.frameElement(win) &&
             guard++ < MAX_DEPTH) {
        var frameEl = Y.frameAccess.frameElement(win);
        var frameRect = frameEl.getBoundingClientRect();
        var scaleX = frameEl.offsetWidth
          ? frameRect.width / frameEl.offsetWidth : 1;
        var scaleY = frameEl.offsetHeight
          ? frameRect.height / frameEl.offsetHeight : 1;
        out = {
          top: frameRect.top + frameEl.clientTop * scaleY + out.top * scaleY,
          left: frameRect.left + frameEl.clientLeft * scaleX + out.left * scaleX,
          width: out.width * scaleX,
          height: out.height * scaleY
        };
        win = frameEl.ownerDocument.defaultView;
      }
      return out;
    }

    /* Scrolls one window or scrollable element so the rectangle
     * (in its viewport) is in view: not at all when it already
     * is, centred when it is not. */
    function revealIn(scroller, rect, viewWidth, viewHeight) {
      var dy = 0;
      var dx = 0;
      if (rect.top < 0 || rect.top + rect.height > viewHeight) {
        dy = rect.top + rect.height / 2 - viewHeight / 2;
      }
      if (rect.left < 0 || rect.left + rect.width > viewWidth) {
        dx = rect.left + rect.width / 2 - viewWidth / 2;
      }
      if (!dx && !dy) return;
      try {
        if (scroller === scroller.window) scroller.scrollBy(dx, dy);
        else {
          scroller.scrollLeft += dx;
          scroller.scrollTop += dy;
        }
      } catch (err) { /* the page is going away */ }
    }

    function scrollToMatch(tab, match) {
      if (!match) return;
      try {
        /* Scrollable ancestors inside the match's document,
         * innermost first, crossing shadow hosts. */
        var node = match.range.startContainer;
        var el = node.nodeType === 1 ? node : node.parentElement;
        var guard = 0;
        while (el && guard++ < 200) {
          if (el.scrollHeight > el.clientHeight ||
              el.scrollWidth > el.clientWidth) {
            var style = null;
            try {
              style = el.ownerDocument.defaultView.getComputedStyle(el);
            } catch (err) { /* read as not scrollable */ }
            if (style && /auto|scroll/.test(style.overflowY + ' ' + style.overflowX)) {
              var box = el.getBoundingClientRect();
              var rect = match.range.getBoundingClientRect();
              revealIn(el, {
                top: rect.top - box.top - el.clientTop,
                left: rect.left - box.left - el.clientLeft,
                width: rect.width, height: rect.height
              }, el.clientWidth, el.clientHeight);
            }
          }
          var parent = el.parentElement;
          if (!parent && el.parentNode && el.parentNode.host) {
            parent = el.parentNode.host;
          }
          el = parent;
        }
        /* Then each frame up to the tab's top document. */
        var win = match.win;
        guard = 0;
        while (win && guard++ < MAX_DEPTH) {
          var inner = match.range.getBoundingClientRect();
          if (win === match.win) {
            revealIn(win, inner, win.innerWidth, win.innerHeight);
          } else {
            revealIn(win, viewportRect(match, win), win.innerWidth, win.innerHeight);
          }
          var winFrameEl = Y.frameAccess.frameElement(win);
          win = winFrameEl
            ? winFrameEl.ownerDocument.defaultView : null;
        }
      } catch (err) { /* the page is going away */ }
    }

    /* The match a fresh search lands on: the first at or below
     * the top of the viewport, wrapping to the first overall.
     * Rectangles are read until one qualifies, so a page whose
     * matches are all below costs one read. */
    function firstFromViewport(state) {
      for (var i = 0; i < state.matches.length; i++) {
        try {
          var rect = viewportRect(state.matches[i]);
          if (rect.top + rect.height > 0) return i;
        } catch (err) { /* a match that went away */ }
      }
      return 0;
    }

    /* --------------------------------------------------------- public */

    function stateFor(tab) {
      var state = states[tab.id];
      if (!state || state.tab !== tab) {
        state = {
          tab: tab, query: '', matches: [], current: -1, capped: false,
          docs: [], paintedDocs: [], observers: [], loaders: [], timer: null,
          topDoc: null, dirty: false, needsScroll: false,
          fallbackSelection: null
        };
        states[tab.id] = state;
      }
      return state;
    }

    function search(tab, query, opts) {
      opts = opts || {};
      var state = stateFor(tab);
      var previousQuery = state.query;
      var previous = state.current >= 0 ? state.matches[state.current] : null;
      var previousIndex = previous ? previous.startIndex : null;
      var keepIndex = state.current;
      state.query = String(query || '').slice(0, C.MAX_FIND_QUERY);
      var sameQuery = previousQuery === state.query && !state.dirty;
      runSearch(state, tab);
      if (state.matches.length) {
        if (opts.preserve && sameQuery) {
          state.current = Math.min(Math.max(keepIndex, 0),
            state.matches.length - 1);
        } else if (previousIndex !== null && !sameQuery &&
            previousQuery &&
            (normalizeQuery(state.query).indexOf(
              normalizeQuery(previousQuery)) === 0 ||
             normalizeQuery(previousQuery).indexOf(
              normalizeQuery(state.query)) === 0)) {
          /* Typing on (or backspacing): stay at the match the
           * user was on, or the first one after it, rather than
           * jumping to the top. A query replaced wholesale is a
           * fresh search and lands from the viewport. */
          state.current = state.matches.length - 1;
          for (var i = 0; i < state.matches.length; i++) {
            if (state.matches[i].startIndex >= previousIndex) {
              state.current = i;
              break;
            }
          }
        } else {
          state.current = firstFromViewport(state);
        }
        paint(state);
        if (opts.scroll || state.needsScroll) {
          scrollToMatch(tab, state.matches[state.current]);
        }
      }
      state.needsScroll = false;
      return resultOf(state, opts.seeded);
    }

    function step(tab, query, delta) {
      var state = states[tab.id];
      if (!state || state.tab !== tab || state.query !== query ||
          state.dirty || state.topDoc !== topDocument(tab)) {
        var result = search(tab, query, { scroll: false });
        if (!result.total) return result;
        state = states[tab.id];
        /* The search just landed on a match; stepping from the
         * bar moves one past it only when the bar already held
         * this query. A step that had to search first (the page
         * navigated under the bar) lands where the search did. */
        scrollToMatch(tab, state.matches[state.current]);
        return resultOf(state);
      }
      if (!state.matches.length) return resultOf(state);
      var count = state.matches.length;
      state.current = ((state.current + delta) % count + count) % count;
      paint(state);
      scrollToMatch(tab, state.matches[state.current]);
      return resultOf(state);
    }

    /* The text selected in the tab, for seeding the bar: the
     * first non-empty selection among its documents, whitespace
     * collapsed, within the query cap. Read here, from the
     * documents themselves; nothing the page reports is used. */
    function selectionText(tab) {
      var docs = [];
      var top = topDocument(tab);
      if (top) docs.push(top);
      /* Nested frames, breadth-first, within the document cap. */
      for (var i = 0; i < docs.length && docs.length < MAX_FIND_DOCUMENTS; i++) {
        try {
          var frames = docs[i].querySelectorAll('iframe, frame');
          for (var f = 0; f < frames.length &&
               docs.length < MAX_FIND_DOCUMENTS; f++) {
            var doc = Y.frameAccess.contentDocument(frames[f]);
            if (doc && docs.indexOf(doc) === -1) docs.push(doc);
          }
        } catch (err) { /* a document going away */ }
      }
      for (var d = 0; d < docs.length; d++) {
        try {
          var selection = docs[d].defaultView.getSelection();
          if (!selection || selection.isCollapsed) continue;
          var text = String(selection.toString())
            .replace(/\s+/g, ' ').trim()
            .slice(0, C.MAX_FIND_QUERY);
          if (text) return text;
        } catch (err) { /* a document going away */ }
      }
      return '';
    }

    function close(tab) {
      var state = states[tab.id];
      if (!state || state.tab !== tab) return;
      delete states[tab.id];
      unwatch(state);
      clearPaint(state);
    }

    function closeAll() {
      Object.keys(states).forEach(function (id) { close(states[id].tab); });
    }

    function prune(tabs) {
      var open = Object.create(null);
      tabs.forEach(function (tab) { open[tab.id] = tab; });
      Object.keys(states).forEach(function (id) {
        if (open[id] !== states[id].tab) close(states[id].tab);
      });
    }

    /* The tab changed under an open bar. A new top document (a
     * navigation, a reload) is re-searched at once on the active
     * tab, landing on a match; on a background tab it is marked
     * dirty and re-searched, with a scroll, when the user comes
     * back to it. The same document needs nothing: its own
     * changes are the mutation watch's. */
    function refresh(tab) {
      var state = states[tab.id];
      if (!state || state.tab !== tab || tab.closed) return;
      if (state.topDoc === topDocument(tab)) return;
      if (!isActive(tab)) {
        unwatch(state);
        clearPaint(state);
        state.matches = [];
        state.current = -1;
        state.dirty = true;
        state.needsScroll = true;
        state.topDoc = topDocument(tab);
        return;
      }
      state.dirty = true;
      var result = search(tab, state.query, { scroll: true });
      onResult(tab, result);
    }

    function setActive(tab) {
      Object.keys(states).forEach(function (id) {
        var state = states[id];
        if (state.tab === tab) watch(state, state.tab);
        else unwatch(state);
      });
    }

    return {
      search: search,
      step: step,
      selectionText: selectionText,
      close: close,
      closeAll: closeAll,
      prune: prune,
      refresh: refresh,
      setActive: setActive
    };
  }

  Y.tabFind = { create: create };
})(window);
