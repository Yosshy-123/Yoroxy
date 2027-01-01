/*
 * The tab bar.
 *
 * It is a single element. Horizontal / vertical is purely a CSS matter
 * (html[data-tab-layout]); the content iframes live elsewhere so a layout
 * change never reloads a tab.
 *
 * Tab titles and URLs come from web pages and are therefore untrusted: they
 * are only ever written with textContent / attributes.
 *
 * Tabs are reordered by dragging, by Alt+Arrow keys on the focused tab, or
 * from the tab's context menu (right-click, or a touch / pen long
 * press). The focused tab closes with Delete (the
 * close button is pointer-only; see buildTab), as well as Alt+W for the
 * active tab and the context menu's "Close tab".
 *
 * A pinned tab leads the strip, icon-only, with no close button:
 * Delete and middle-click do not close it (the context menu's
 * "Close tab" does), and dragging or Alt+Arrow never moves a tab
 * across the pinned/unpinned boundary - the container clamps the
 * same rule, so the two cannot disagree. A tab playing sound, or
 * muted, carries a speaker button that toggles the site's mute;
 * the context menu's "Mute site" / "Unmute site" is the keyboard
 * path to the same action.
 *
 * The empty strip behaves as a browser's does: double-click or
 * middle-click opens a new tab, right-click or a touch / pen
 * long press offers the strip menu,
 * the wheel scrolls an overflowing horizontal strip, and dropping
 * text or a link opens it (on a tab, in that tab; on the empty
 * strip, in a new one).
 *
 * While the narrow drawer is open (handlers.isDrawerOpen), arrow
 * keys move focus between tabs without activating them; Enter or
 * Space activates the focused tab. Elsewhere arrows activate as
 * they move, as in a browser's tab strip.
 *
 *   Y.ui.createTabBar(listEl, handlers)
 *     -> { render, updateTab, setLayout, setMenuOpen, hitElement }
 *   Y.ui.droppedText(ev) / Y.ui.hasDroppedText(ev)
 *     the text a drop carries (first non-comment line), and whether
 *     a drag carries any: the one reading the strip, the address
 *     bar and the shell's empty areas share.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  Y.ui = Y.ui || {};

  function droppedText(ev) {
    if (!ev.dataTransfer) return '';
    var text = ev.dataTransfer.getData('text/uri-list') ||
      ev.dataTransfer.getData('text/plain');
    return String(text || '').split(/\r?\n/).filter(function (line) {
      return line && line.charAt(0) !== '#';
    })[0] || '';
  }

  function hasDroppedText(ev) {
    var types = ev.dataTransfer ? ev.dataTransfer.types : null;
    return !!types && (types.indexOf('text/uri-list') !== -1 ||
      types.indexOf('text/plain') !== -1);
  }

  Y.ui.droppedText = droppedText;
  Y.ui.hasDroppedText = hasDroppedText;

  /*
   * handlers: { onActivate(id), onClose(id), onMove(id, index),
   *             onContext(id, x, y), onNewTab(), onEmptyContext(x, y),
   *             onDropText(text, tabIdOrNull), onToggleMute(id, muted),
   *             isDrawerOpen?() }
   */
  function createTabBar(listEl, handlers) {
    /* Null-prototype maps: tab ids are arbitrary strings, and a plain {}
     * would answer lookups like "constructor" or "toString" with inherited
     * values instead of "no such tab". */
    var elements = Object.create(null); // tab id -> element
    /* Long-press click suppression, cleared as the toolbar's
     * is (ui/toolbar.js): the pressing pointer's release
     * anywhere schedules the clearing after the click that
     * release produces, so a pen dragged off the tab before
     * release cannot leave the flag standing over the next
     * genuine click. Keyed by pointer. */
    var suppressClear = Object.create(null);
    ['pointerup', 'pointercancel'].forEach(function (type) {
      document.addEventListener(type, function (ev) {
        var clear = suppressClear[ev.pointerId];
        if (!clear) return;
        delete suppressClear[ev.pointerId];
        setTimeout(clear, 0);
      });
    });
    var layout = 'horizontal';
    var dragId = null;
    var lastScrolledId = null;
    var menuOpenId = null;
    /* The tab holding the roving tabindex while the drawer is
     * open: the focused one, not the active one (arrows move
     * focus there without activating). Outside the drawer the
     * active tab is the entry point, as render keeps it. */
    var rovingId = null;
    var dropMark = null; // { el, cls } currently shown drop indicator
    var rectCache = Object.create(null); // tab id -> rect, during a drag

    function isInView(el) {
      var r = el.getBoundingClientRect();
      var box = listEl.getBoundingClientRect();
      return r.right > box.left && r.left < box.right &&
        r.bottom > box.top && r.top < box.bottom;
    }

    function buildTab(tab) {
      var el = document.createElement('div');
      el.className = 'tab';
      /* role="presentation" here is required, not decorative: without it,
       * #tablist (role="tablist") would see this element - not the real
       * role="tab" one level down - as its direct child, and ARIA requires
       * a tablist's children to expose role="tab". A presentational wrapper
       * is explicitly "seen through" for that purposes. */
      el.setAttribute('role', 'presentation');
      el.setAttribute('data-id', tab.id);
      el.draggable = true;

      /* The actual role="tab" element is this inner wrapper, not `el`
       * itself: a real <button> (the close control below) must never be a
       * DOM descendant of an element exposing an interactive ARIA role —
       * accessibility tools flag that as "nested interactive" regardless
       * of tabindex/aria-hidden on the button. Keeping the button as a
       * *sibling* of `hit`, both under the plain, non-interactive `el`,
       * avoids the nesting entirely while keeping the exact same visual
       * layout (el is still the flex row painting favicon+title+close). */
      var hit = document.createElement('div');
      hit.className = 'tab-hit';
      hit.setAttribute('role', 'tab');
      hit.id = tab.id + '-hit';
      /* Every tab controls the one content slot, which is the tabpanel;
       * the slot names the active tab back (shell-ui.js). */
      hit.setAttribute('aria-controls', 'content');
      hit.setAttribute('aria-haspopup', 'menu');
      hit.setAttribute('aria-expanded', 'false');
      hit.setAttribute('aria-keyshortcuts', moveKeys(tab.pinned));
      el.appendChild(hit);

      var fav = document.createElement('span');
      fav.className = 'tab-favicon';
      fav.setAttribute('aria-hidden', 'true');
      hit.appendChild(fav);

      var title = document.createElement('span');
      title.className = 'tab-title';
      hit.appendChild(title);

      /* A permission request held for a background tab: the count is
       * in the tab's accessible name; the badge itself is decorative. */
      var badge = document.createElement('span');
      badge.className = 'tab-permission-badge';
      badge.setAttribute('aria-hidden', 'true');
      badge.hidden = true;
      hit.appendChild(badge);

      /* The speaker: shown while the tab is audible or muted.
       * Like the close button it is a sibling of `hit`, pointer-only
       * and out of the accessibility tree; the tab's accessible name
       * states the sound state and the context menu toggles it by
       * keyboard. */
      var audio = document.createElement('button');
      audio.type = 'button';
      audio.className = 'tab-audio';
      audio.tabIndex = -1;
      audio.setAttribute('aria-hidden', 'true');
      audio.hidden = true;
      el.appendChild(audio);
      audio.addEventListener('click', function (ev) {
        ev.stopPropagation();
        /* The release of a long press on the speaker itself
         * (below) opens the tab menu and must not also toggle
         * the mute. */
        if (releaseClickSuppressed(ev)) return;
        if (handlers.onToggleMute) {
          handlers.onToggleMute(tab.id, !el.tabMuted);
        }
      });
      audio.addEventListener('mousedown', function (ev) {
        ev.stopPropagation();
        ev.preventDefault();
      });

      var close = document.createElement('button');
      close.type = 'button';
      close.className = 'tab-close';
      /* Kept out of normal Tab order on purpose: the tablist uses a roving
       * tabindex (one stop per tab, arrow-key navigated), and adding a
       * second independently-tabbable control per tab would break that.
       * It's a completely ordinary, un-nested button now, so this is just
       * an authoring choice, not a workaround: closing by keyboard works
       * via Delete on the focused tab, Alt+W, or the "Close tab"
       * context-menu item. */
      close.tabIndex = -1;
      /* aria-hidden removes it from the accessibility tree entirely: with
       * role="presentation" on `el` (needed so #tablist sees `hit`, not
       * `el`, as its child - see the comment above), an *unhidden* sibling
       * button would itself get "seen through" onto #tablist too, and a
       * bare <button> isn't a child role tablist allows. It stays fully
       * mouse/click operable, with a title naming its tab for pointer
       * users; keyboard/AT users close a tab via Delete, Alt+W or the
       * "Close tab" context-menu item instead. */
      close.setAttribute('aria-hidden', 'true');
      close.title = 'Close tab (Delete closes the focused tab)';
      close.innerHTML = Y.icons.svg('close');
      el.appendChild(close);

      close.addEventListener('click', function (ev) {
        ev.stopPropagation();
        /* The release of a long press on the close button
         * itself (below) opens the tab menu and must not also
         * close the tab. */
        if (releaseClickSuppressed(ev)) return;
        handlers.onClose(tab.id);
      });
      /* preventDefault as well: an aria-hidden control must not take focus. */
      close.addEventListener('mousedown', function (ev) {
        ev.stopPropagation();
        ev.preventDefault();
      });

      /* A touch or pen long press opens the tab menu, as a long
       * press on Back / Forward opens the history list: the
       * contextmenu event alone is not fired by every touch
       * browser. The mouse keeps right-click and drag reorder,
       * so it gets no timer. The press may stand on the tab,
       * its close button or its speaker button alike - each
       * answers a right-click with the tab menu, so each
       * answers a long press with it too. A press that opens
       * the menu must not also activate the tab, close it or
       * toggle its mute on release, and a contextmenu arriving
       * after the timer must not open the menu twice; a
       * contextmenu arriving first cancels the timer and arms
       * the same release suppression, the press still standing
       * behind it. */
      var pressTimer = null;
      var pressId = null;
      var pressX = 0;
      var pressY = 0;
      /* The pointer whose long press stands, or null: only
       * its own release (through suppressClear) or its own
       * click clears the suppression, as the toolbar's
       * suppressId names its pointer (ui/toolbar.js). Another
       * pointer's click while it stands is swallowed without
       * clearing it, so the owner's release click is still
       * the one suppressed. */
      var longPressedId = null;
      function cancelPress() {
        if (pressTimer !== null) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
        pressId = null;
      }
      /* Arm the release suppression for the pressing pointer,
       * whichever of the timer and a contextmenu opened the
       * menu. */
      function armSuppression(ownerId) {
        longPressedId = ownerId;
        suppressClear[ownerId] = function () {
          if (longPressedId === ownerId) longPressedId = null;
        };
      }
      /* Whether this click is the long press's release (or
       * another pointer's click while that release is still
       * to come, swallowed without clearing it). */
      function releaseClickSuppressed(ev) {
        if (longPressedId === null) return false;
        if (ev.pointerId === longPressedId) longPressedId = null;
        return true;
      }
      el.addEventListener('pointerdown', function (ev) {
        /* A suppression left standing by a release that ended
         * in another document - no pointerup reached this
         * one to clear it - is discarded at the next press,
         * a mouse press included, so it cannot swallow that
         * press's click. While the long-pressing pointer may
         * still be held (its press stands) another pointer's
         * press discards nothing; a press reusing its id
         * proves the old press ended, and discards it. */
        if (longPressedId !== null && pressId !== longPressedId) {
          delete suppressClear[longPressedId];
          longPressedId = null;
        } else if (longPressedId !== null &&
            ev.pointerId === longPressedId) {
          delete suppressClear[longPressedId];
          longPressedId = null;
          cancelPress();
        }
        if (ev.pointerType === 'mouse' || ev.button !== 0) return;
        /* One press at a time: a second pointer neither restarts
         * the timer at its own point nor, on release, cancels the
         * first pointer's press. */
        if (pressId !== null) return;
        pressId = ev.pointerId;
        pressX = ev.clientX;
        pressY = ev.clientY;
        pressTimer = setTimeout(function () {
          pressTimer = null;
          armSuppression(pressId);
          handlers.onContext(tab.id, pressX, pressY);
        }, 500);
      });
      el.addEventListener('pointermove', function (ev) {
        /* Moving off the press point is a scroll of the strip,
         * not a long press. */
        if (pressTimer !== null && ev.pointerId === pressId &&
            (Math.abs(ev.clientX - pressX) > 10 ||
             Math.abs(ev.clientY - pressY) > 10)) {
          cancelPress();
        }
      });
      /* A pen that leaves the tab while pressed is no longer
       * pressing it (a touch pointer is captured, so its leave
       * comes with its release). */
      el.addEventListener('pointerleave', function (ev) {
        if (ev.pointerId === pressId) cancelPress();
      });
      ['pointerup', 'pointercancel'].forEach(function (type) {
        el.addEventListener(type, function (ev) {
          if (ev.pointerId === pressId) cancelPress();
        });
      });
      el.addEventListener('click', function (ev) {
        if (releaseClickSuppressed(ev)) return;
        /* A click focuses the tab it activates, so keyboard use
         * continues from the tab the pointer chose. */
        hit.focus();
        handlers.onActivate(tab.id);
      });
      el.addEventListener('auxclick', function (ev) {
        if (ev.button === 1) {
          ev.preventDefault();
          /* Middle-click does not close a pinned tab. */
          if (!el.tabPinned) handlers.onClose(tab.id);
        }
      });
      el.addEventListener('mousedown', function (ev) {
        if (ev.button === 1) ev.preventDefault(); /* no autoscroll */
      });
      el.addEventListener('contextmenu', function (ev) {
        ev.preventDefault();
        /* The long-press timer already opened this menu. */
        if (longPressedId !== null) return;
        /* A touch or pen press standing behind this event
         * releases onto the tab (or its close or speaker
         * button), as the timer's does; a mouse right-click
         * has no press standing and its release produces no
         * click to suppress. */
        if (pressId !== null) armSuppression(pressId);
        cancelPress();
        /* Keyboard invocation (Shift+F10 / Menu key) reports no pointer
         * position in some browsers; anchor the menu to the tab then. */
        if (ev.clientX || ev.clientY) {
          handlers.onContext(tab.id, ev.clientX, ev.clientY);
        } else {
          var r = hit.getBoundingClientRect();
          handlers.onContext(tab.id, r.left, r.bottom);
        }
      });
      hit.addEventListener('keydown', function (ev) { onTabKey(ev, tab.id); });
      hit.addEventListener('focus', function () {
        rovingId = tab.id;
        if (handlers.isDrawerOpen && handlers.isDrawerOpen()) {
          Object.keys(elements).forEach(function (key) {
            elements[key].tabHit.tabIndex = key === rovingId ? 0 : -1;
          });
        }
      });

      el.addEventListener('dragstart', function (ev) {
        cancelPress();
        dragId = tab.id;
        rectCache = Object.create(null);
        ev.dataTransfer.effectAllowed = 'move';
        /* A custom type, not text/plain: a tab dragged out of the
         * shell must not hand its internal id to whatever receives
         * the drop, and the shell's own text drop targets must not
         * read a tab drag as dropped text. The reorder itself runs
         * on dragId above, never on the drag data. */
        try {
          ev.dataTransfer.setData('application/x-yoroxy-tab', tab.id);
        } catch (err) { /* ignore */ }
        el.classList.add('dragging');
      });
      el.addEventListener('dragend', function () {
        endDrag();
      });
      /* direct references, so updates never query the subtree */
      el.tabHit = hit;
      el.tabTitle = title;
      el.tabBadge = badge;
      el.tabFavicon = fav;
      el.tabClose = close;
      el.tabAudio = audio;
      el.tabPinned = false;
      el.tabMuted = false;
      el.tabAudioIcon = null;
      el.tabSig = null;
      return el;
    }

    function faviconNode(tab) {
      if (tab.loadState === 'loading') {
        var s = document.createElement('span');
        s.className = 'spin';
        s.innerHTML = Y.icons.svg('spinner');
        return s;
      }
      if (tab.favicon) {
        var img = document.createElement('img');
        img.alt = '';
        img.decoding = 'async';
        img.src = tab.favicon;
        img.addEventListener('error', function () {
          img.replaceWith(globeNode());
          /* Forget the signature so the next update of this tab tries the
           * icon again instead of leaving the fallback in place. */
          var owner = img.closest ? img.closest('.tab') : null;
          if (owner) owner.tabSig = null;
        });
        return img;
      }
      return globeNode();
    }

    function globeNode() {
      var g = document.createElement('span');
      g.innerHTML = Y.icons.svg('globe');
      return g;
    }

    function updateTab(tab, activeId) {
      var el = elements[tab.id];
      if (!el) return;
      var hit = el.tabHit;
      var active = tab.id === activeId;
      el.tabPinned = !!tab.pinned;
      el.tabMuted = !!tab.muted;
      /* Delete does not close a pinned tab, so it is not one of
       * its shortcuts; pinning or unpinning re-marks it. */
      hit.setAttribute('aria-keyshortcuts', moveKeys(tab.pinned));
      el.classList.toggle('is-active', active);
      el.classList.toggle('is-pinned', !!tab.pinned);
      el.classList.toggle('has-audio', !!tab.muted || !!tab.audible);
      hit.setAttribute('aria-selected', active ? 'true' : 'false');
      if (handlers.isDrawerOpen && handlers.isDrawerOpen() && !rovingId) {
        rovingId = activeId || tab.id;
      }
      /* In the drawer the focused tab keeps the one tab stop; an
       * update naming the active tab must not take it back. */
      hit.tabIndex = handlers.isDrawerOpen && handlers.isDrawerOpen()
        ? (tab.id === rovingId ? 0 : -1)
        : (active ? 0 : -1);
      var name = tab.title && tab.title.trim() ? tab.title : 'Untitled';
      /* The accessible name is stated outright on every update, not read
       * off the visible title: the title is truncated, may be replaced by
       * the loading spinner's tab, and says nothing about loading. */
      var waiting = tab.permissionWaiting || 0;
      var label = name + (tab.pinned ? ' (pinned)' : '') +
        (tab.loadState === 'loading' ? ' (loading)' : '') +
        (tab.muted ? ' (muted)' : tab.audible ? ' (playing audio)'
          : tab.audibleUnknown ? ' (audio state unknown)' : '') +
        (waiting ? ' (' + waiting + ' permission request' +
          (waiting === 1 ? '' : 's') + ' waiting)' : '');
      if (hit.getAttribute('aria-label') !== label) {
        hit.setAttribute('aria-label', label);
      }
      var tip = name + (tab.url && tab.url !== 'yoroxy://newtab' ? '\n' + tab.url : '') +
        (tab.pinned
          ? '\nPinned tab. Drag to reorder among pinned tabs; ' +
            'right-click for the tab menu.'
          : '\nDrag to reorder. Delete closes the focused tab; ' +
            'Alt+Arrow moves it; right-click for the tab menu.');
      if (el.title !== tip) el.title = tip;
      if (el.tabTitle.textContent !== name) el.tabTitle.textContent = name;
      el.tabBadge.hidden = !waiting;
      el.tabBadge.textContent = waiting ? String(waiting) : '';
      el.tabBadge.title = waiting
        ? waiting + ' permission request' + (waiting === 1 ? '' : 's') +
          ' waiting for this tab'
        : '';
      /* The speaker names the action it takes. */
      var showAudio = !!tab.muted || !!tab.audible;
      el.tabAudio.hidden = !showAudio;
      if (showAudio) {
        var audioIcon = tab.muted ? 'volume-muted' : 'volume';
        if (el.tabAudioIcon !== audioIcon) {
          el.tabAudioIcon = audioIcon;
          el.tabAudio.innerHTML = Y.icons.svg(audioIcon);
        }
        var audioLabel = (tab.muted ? 'Unmute site: ' : 'Mute site: ') + name;
        if (el.tabAudio.title !== audioLabel) el.tabAudio.title = audioLabel;
      }
      /* The pointer label names the tab it closes. */
      var closeLabel = 'Close tab: ' + name +
        ' (Delete closes the focused tab)';
      if (el.tabClose.title !== closeLabel) el.tabClose.title = closeLabel;

      /* The signature covers whether the icon data is actually present,
       * not only its id: a view can carry an id whose data has not arrived
       * (the fallback shows), and the same id with data must then replace
       * the fallback. */
      var sig = tab.loadState === 'loading' ? 'spin'
        : tab.faviconId ? (tab.favicon ? 'icon:' + tab.faviconId : 'missing:' + tab.faviconId)
        : 'globe';
      if (el.tabSig !== sig) {
        el.tabSig = sig;
        el.tabFavicon.textContent = '';
        el.tabFavicon.appendChild(faviconNode(tab));
      }
    }

    function render(tabs, activeId) {
      var seen = Object.create(null);
      if (handlers.isDrawerOpen && handlers.isDrawerOpen()) {
        if (!tabs.some(function (tab) { return tab.id === rovingId; })) {
          rovingId = tabs.some(function (tab) { return tab.id === activeId; })
            ? activeId : (tabs.length ? tabs[0].id : null);
        }
      } else {
        rovingId = activeId;
      }
      /* Remember a focused tab so reordering or removing tabs does not
       * drop focus to the document body. */
      var focusedId = null;
      var focusedIndex = -1;
      if (listEl.contains(document.activeElement)) {
        var owner = document.activeElement.closest
          ? document.activeElement.closest('.tab') : null;
        if (owner) {
          focusedId = owner.getAttribute('data-id');
          focusedIndex = Array.prototype.indexOf.call(listEl.children, owner);
        }
      }
      tabs.forEach(function (tab, index) {
        seen[tab.id] = true;
        var el = elements[tab.id];
        if (!el) {
          el = buildTab(tab);
          elements[tab.id] = el;
        }
        updateTab(tab, activeId);
        el.tabHit.setAttribute('aria-posinset', String(index + 1));
        el.tabHit.setAttribute('aria-setsize', String(tabs.length));
        if (listEl.children[index] !== el) listEl.insertBefore(el, listEl.children[index] || null);
      });
      Object.keys(elements).forEach(function (id) {
        if (!seen[id]) {
          if (elements[id].parentNode) elements[id].parentNode.removeChild(elements[id]);
          delete elements[id];
          if (dragId === id) endDrag();
          if (menuOpenId === id) menuOpenId = null;
          if (dropMark && dropMark.el.getAttribute('data-id') === id) dropMark = null;
        }
      });
      /* With no active tab, the first tab is the tablist's entry point so
       * it stays reachable by keyboard. In the drawer rovingId
       * already names that tab (seeded above). */
      if (!(handlers.isDrawerOpen && handlers.isDrawerOpen()) &&
          !elements[activeId] && listEl.children.length) {
        listEl.children[0].tabHit.tabIndex = 0;
      }
      if (focusedId !== null && !listEl.contains(document.activeElement)) {
        var target = elements[focusedId] ||
          listEl.children[Math.min(focusedIndex, listEl.children.length - 1)];
        if (target && target.tabHit) target.tabHit.focus();
      }
      /* Scroll only when the active tab changed or is out of view, not on
       * every render (title updates re-render the list). */
      if (!activeId) lastScrolledId = null;
      var active = elements[activeId];
      if (active && active.scrollIntoView &&
          (activeId !== lastScrolledId || !isInView(active))) {
        lastScrolledId = activeId;
        active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      updateOverflow();
    }

    /* Fades at the strip's edges while more tabs lie that way, so
     * an overflowing strip reads as scrollable. */
    function updateOverflow() {
      var bar = listEl.parentNode;
      if (!bar || !bar.classList) return;
      var horizontal = layout === 'horizontal';
      var before = horizontal && listEl.scrollLeft > 1;
      var after = horizontal &&
        listEl.scrollLeft + listEl.clientWidth < listEl.scrollWidth - 1;
      bar.classList.toggle('has-overflow-before', !!before);
      bar.classList.toggle('has-overflow-after', !!after);
    }

    function moveKeys(pinned) {
      var move = layout === 'vertical' ? 'Alt+ArrowUp Alt+ArrowDown' : 'Alt+ArrowLeft Alt+ArrowRight';
      return move + (pinned ? '' : ' Delete') + ' Shift+F10';
    }

    /* --- keyboard navigation (roving tabindex) --- */
    function onTabKey(ev, id) {
      if (ev.isComposing || ev.keyCode === 229) return;
      var ids = Array.prototype.map.call(listEl.children, function (c) { return c.getAttribute('data-id'); });
      var i = ids.indexOf(id);
      if (i === -1) return;
      var vertical = layout === 'vertical';
      /* Delete closes the focused tab: the keyboard counterpart of its
       * pointer-only close button. */
      if (ev.key === 'Delete' &&
          !ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
        ev.preventDefault();
        ev.stopPropagation();
        /* Delete does not close a pinned tab. */
        if (!elements[id].tabPinned) handlers.onClose(id);
        return;
      }
      /* Shift+F10 with Shift alone, and the Menu key with no
       * modifier: a chord carrying Alt / Ctrl / Cmd (or Shift
       * with the Menu key) is some other command, not this. */
      if ((ev.shiftKey && !ev.altKey && !ev.ctrlKey && !ev.metaKey &&
            ev.key === 'F10') ||
          (!ev.shiftKey && !ev.altKey && !ev.ctrlKey && !ev.metaKey &&
            ev.key === 'ContextMenu')) {
        ev.preventDefault();
        ev.stopPropagation();
        var r = elements[id].tabHit.getBoundingClientRect();
        handlers.onContext(id, r.left, r.bottom);
        return;
      }
      /* Alt+Arrow moves the tab itself, the keyboard counterpart of
       * dragging it. The DOM order is updated at once so repeated presses
       * keep moving the same tab; the next render reconciles it. */
      if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
        var delta = ev.key === (vertical ? 'ArrowDown' : 'ArrowRight') ? 1
          : ev.key === (vertical ? 'ArrowUp' : 'ArrowLeft') ? -1 : 0;
        if (!delta) return;
        /* The chord moves the tab here; it must not also reach the
         * shell shortcuts, where Alt+Left / Alt+Right step through
         * history. */
        ev.preventDefault();
        ev.stopPropagation();
        var to = i + delta;
        if (to < 0 || to >= ids.length) return;
        /* The move never crosses the pinned/unpinned boundary. */
        if (!!elements[ids[to]].tabPinned !== !!elements[id].tabPinned) return;
        var movedEl = elements[id];
        var ref = delta > 0 ? listEl.children[to].nextSibling : listEl.children[to];
        listEl.insertBefore(movedEl, ref);
        if (movedEl.tabHit && document.activeElement !== movedEl.tabHit) movedEl.tabHit.focus();
        handlers.onMove(id, to);
        return;
      }
      /* Plain movement and activation are unmodified keys only:
       * a modified arrow / Home / End / Enter / Space is a shell
       * or browser chord, not tab-strip navigation. */
      if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
      var next = null;
      if (ev.key === (vertical ? 'ArrowDown' : 'ArrowRight')) next = ids[(i + 1) % ids.length];
      else if (ev.key === (vertical ? 'ArrowUp' : 'ArrowLeft')) next = ids[(i - 1 + ids.length) % ids.length];
      else if (ev.key === 'Home') next = ids[0];
      else if (ev.key === 'End') next = ids[ids.length - 1];
      else if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        ev.stopPropagation();
        handlers.onActivate(id);
        return;
      }
      if (next) {
        ev.preventDefault();
        ev.stopPropagation();
        var el = elements[next];
        /* In the drawer the arrows only move focus; Enter or Space
         * chooses. Elsewhere moving activates, as in a browser. */
        if (!(handlers.isDrawerOpen && handlers.isDrawerOpen())) {
          handlers.onActivate(next);
        }
        if (el && el.tabHit) el.tabHit.focus();
      }
    }

    /* --- drag & drop reordering --- */

    /* Only the one marked element is touched when the indicator moves;
     * tab rectangles are read once per drag (and after a scroll), not on
     * every dragover. */
    function clearDropMarks() {
      if (dropMark) {
        dropMark.el.classList.remove(dropMark.cls);
        dropMark = null;
      }
    }

    function markDrop(el, before) {
      var cls = before ? 'drop-before' : 'drop-after';
      if (dropMark && dropMark.el === el && dropMark.cls === cls) return;
      clearDropMarks();
      el.classList.add(cls);
      dropMark = { el: el, cls: cls };
    }

    function endDrag() {
      var dragged = dragId ? elements[dragId] : null;
      dragId = null;
      rectCache = Object.create(null);
      clearDropMarks();
      if (dragged) dragged.classList.remove('dragging');
    }

    function rectOfTab(el) {
      var id = el.getAttribute('data-id');
      if (!rectCache[id]) rectCache[id] = el.getBoundingClientRect();
      return rectCache[id];
    }

    function dropPosition(ev, el) {
      var r = rectOfTab(el);
      return layout === 'vertical'
        ? ev.clientY < r.top + r.height / 2
        : ev.clientX < r.left + r.width / 2;
    }

    function dragTarget(ev) {
      var el = ev.target.closest ? ev.target.closest('.tab') : null;
      if (!el || el.getAttribute('data-id') === dragId) return null;
      return el;
    }

    function domIds() {
      return Array.prototype.map.call(listEl.children, function (c) {
        return c.getAttribute('data-id');
      });
    }

    /* The final index a drop would give the dragged tab, clamped
     * to its region: a pinned tab lands among the pinned tabs, an
     * unpinned tab after them, wherever the pointer is. */
    function clampedDropIndex(to) {
      var ids = domIds();
      var pins = 0;
      while (pins < ids.length && elements[ids[pins]].tabPinned) pins++;
      var dragged = elements[dragId];
      var lo = dragged && dragged.tabPinned ? 0 : pins;
      var hi = dragged && dragged.tabPinned ? pins - 1 : ids.length - 1;
      return Math.max(lo, Math.min(to, hi));
    }

    function dropIndexAt(ev, el) {
      var ids = domIds();
      var from = ids.indexOf(dragId);
      var to = ids.indexOf(el.getAttribute('data-id')) +
        (dropPosition(ev, el) ? 0 : 1);
      if (from < to) to -= 1;
      return clampedDropIndex(to);
    }

    listEl.addEventListener('dragover', function (ev) {
      if (!dragId) {
        /* Dropped text does not navigate while a permission
         * prompt is shown (shell-ui.js dropText refuses it too):
         * the tab bar stays usable for switching tabs, not for
         * sending the asking tab somewhere else. Reordering a
         * tab by dragging it, below, is not navigation and
         * still runs. */
        if (hasDroppedText(ev)) {
          if (handlers.onDropText && !Y.ui.permissionPromptOpen()) {
            ev.preventDefault();
            ev.dataTransfer.dropEffect = 'copy';
          } else {
            ev.dataTransfer.dropEffect = 'none';
          }
        }
        return;
      }
      var el = dragTarget(ev);
      if (!el) {
        clearDropMarks();
        return;
      }
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      /* The indicator shows where the tab would actually land,
       * clamped at the pinned boundary, and nothing when that is
       * where it already is. */
      var ids = domIds();
      var from = ids.indexOf(dragId);
      var to = dropIndexAt(ev, el);
      if (to === from) clearDropMarks();
      else if (to < from) markDrop(listEl.children[to], true);
      else markDrop(listEl.children[to], false);
    });

    listEl.addEventListener('dragleave', function (ev) {
      if (dragId && !listEl.contains(ev.relatedTarget)) clearDropMarks();
    });

    /* Scrolling moves every tab, so cached rectangles no longer apply. */
    listEl.addEventListener('scroll', function () {
      rectCache = Object.create(null);
      updateOverflow();
    }, true);
    if (global.ResizeObserver) {
      new global.ResizeObserver(updateOverflow).observe(listEl);
    }

    /* --- the empty strip and dropped text --- */

    listEl.addEventListener('dblclick', function (ev) {
      if (ev.target === listEl && handlers.onNewTab) handlers.onNewTab();
    });
    listEl.addEventListener('auxclick', function (ev) {
      if (ev.button === 1 && ev.target === listEl && handlers.onNewTab) {
        ev.preventDefault();
        handlers.onNewTab();
      }
    });
    listEl.addEventListener('mousedown', function (ev) {
      if (ev.button === 1 && ev.target === listEl) ev.preventDefault();
    });
    /* A touch or pen long press on the empty strip opens its
     * menu, as a long press on a tab opens the tab menu: the
     * contextmenu event alone is not fired by every touch
     * browser. The release click on the empty strip runs
     * nothing, so no release suppression stands; the flag
     * only keeps a contextmenu arriving after the timer from
     * opening the menu twice, and a contextmenu arriving
     * first cancels the timer. */
    var stripPressTimer = null;
    var stripPressId = null;
    var stripPressX = 0;
    var stripPressY = 0;
    var stripLongPressedId = null;
    function cancelStripPress() {
      if (stripPressTimer !== null) {
        clearTimeout(stripPressTimer);
        stripPressTimer = null;
      }
      stripPressId = null;
    }
    listEl.addEventListener('pointerdown', function (ev) {
      if (ev.target !== listEl || !handlers.onEmptyContext ||
          ev.pointerType === 'mouse' || ev.button !== 0) return;
      if (stripPressId !== null) return;
      stripLongPressedId = null;
      stripPressId = ev.pointerId;
      stripPressX = ev.clientX;
      stripPressY = ev.clientY;
      stripPressTimer = setTimeout(function () {
        stripPressTimer = null;
        stripLongPressedId = stripPressId;
        handlers.onEmptyContext(stripPressX, stripPressY);
      }, 500);
    });
    listEl.addEventListener('pointermove', function (ev) {
      if (stripPressTimer !== null && ev.pointerId === stripPressId &&
          (Math.abs(ev.clientX - stripPressX) > 10 ||
           Math.abs(ev.clientY - stripPressY) > 10)) {
        cancelStripPress();
      }
    });
    listEl.addEventListener('pointerleave', function (ev) {
      if (ev.pointerId === stripPressId) cancelStripPress();
    });
    ['pointerup', 'pointercancel'].forEach(function (type) {
      listEl.addEventListener(type, function (ev) {
        if (ev.pointerId !== stripPressId) return;
        var ownerId = stripPressId;
        cancelStripPress();
        if (stripLongPressedId === ownerId) {
          /* After a contextmenu this release may still
           * produce, as a tab's suppression clears. */
          setTimeout(function () {
            if (stripLongPressedId === ownerId) {
              stripLongPressedId = null;
            }
          }, 0);
        }
      });
    });
    listEl.addEventListener('contextmenu', function (ev) {
      if (ev.target === listEl && handlers.onEmptyContext) {
        ev.preventDefault();
        if (stripLongPressedId !== null) return;
        cancelStripPress();
        handlers.onEmptyContext(ev.clientX, ev.clientY);
      }
    });
    /* A wheel over an overflowing horizontal strip scrolls the strip,
     * not the page behind it; a vertical strip scrolls natively. */
    listEl.addEventListener('wheel', function (ev) {
      if (layout !== 'horizontal') return;
      if (listEl.scrollWidth <= listEl.clientWidth) return;
      var delta = Math.abs(ev.deltaX) > Math.abs(ev.deltaY)
        ? ev.deltaX : ev.deltaY;
      if (!delta) return;
      ev.preventDefault();
      /* Wheel deltas arrive in pixels, lines or pages depending on
       * the browser and device; lines and pages are scaled to the
       * pixels scrollLeft counts. */
      if (ev.deltaMode === 1) delta *= 16;
      else if (ev.deltaMode === 2) delta *= listEl.clientWidth;
      listEl.scrollLeft += delta;
    }, { passive: false });

    listEl.addEventListener('drop', function (ev) {
      if (!dragId) {
        var text = droppedText(ev);
        if (text.trim() && handlers.onDropText) {
          ev.preventDefault();
          var target = ev.target.closest ? ev.target.closest('.tab') : null;
          handlers.onDropText(text.trim(),
            target ? target.getAttribute('data-id') : null);
        }
        return;
      }
      var el = dragTarget(ev);
      var moved = dragId;
      var to = -1;
      var from = -1;
      if (el) {
        ev.preventDefault();
        from = domIds().indexOf(moved);
        to = dropIndexAt(ev, el);
      }
      endDrag();
      if (from !== -1 && to !== from) handlers.onMove(moved, to);
    });

    return {
      render: render,
      updateTab: updateTab,
      setLayout: function (value) {
        layout = value;
        updateOverflow();
        rectCache = Object.create(null);
        Object.keys(elements).forEach(function (key) {
          elements[key].tabHit.setAttribute('aria-keyshortcuts', moveKeys(elements[key].tabPinned));
        });
      },
      /* aria-expanded on the tab whose context menu is open (or null). */
      setMenuOpen: function (id) {
        menuOpenId = id;
        Object.keys(elements).forEach(function (key) {
          elements[key].tabHit.setAttribute('aria-expanded', key === id ? 'true' : 'false');
        });
      },
      hitElement: function (id) {
        return elements[id] ? elements[id].tabHit : null;
      }
    };
  }

  Y.ui.createTabBar = createTabBar;
})(window);
