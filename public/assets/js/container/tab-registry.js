/*
 * The list of open tabs and the lookups on it: by id, by window name, by
 * internal page, by the window a script runs in. It holds data only: it
 * creates no iframes and emits no events (tab-manager.js does both).
 *
 *   var registry = Y.tabRegistry.create();
 *   registry.list()               the live array, in tab-bar order
 *   registry.indexOf(id) / find(id) / findByName(name, groupId) /
 *   findInternal(name)
 *   A window name only resolves inside the opener group that created it:
 *   an unrelated site guessing the name cannot reuse the tab.
 *   registry.tabForWindow(win)    the tab whose iframe contains `win`
 *   registry.insert(tab, opts)    at opts.index, after the opener's tabs, or last
 *   registry.claimName(tab)       claim the tab's standing name in its group
 *   registry.remove(id)           -> the index it had, or -1
 *   registry.move(id, toIndex)    -> true when the tab exists
 *   registry.setPinned(id, pinned) -> true when the state changed
 *   registry.pinnedCount()        how many pinned tabs lead the list
 *
 * Pinned tabs always lead the list: insert and move clamp their
 * position to the pinned region for a pinned tab and to the rest
 * for an unpinned one, so no caller can interleave the two.
 *   Y.tabRegistry.frameWindow(tab) the tab's window, or null when it is gone
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  function frameWindow(tab) {
    try { return tab.iframe.contentWindow; } catch (err) { return null; }
  }

  /* The shell's own frame walks read the real windows and
   * documents: the vendor traps answer a page the judged window
   * (a facade, or null for a cross-origin or sandboxed child),
   * so a walk that must reach every document in a tab - find,
   * audio, focus, permission currency - reads through the
   * native getters of this realm, which answer for any frame
   * element or window in the tab. */
  function nativeGetter(obj, prop) {
    var desc = obj && Object.getOwnPropertyDescriptor(obj, prop);
    return desc && desc.get ? desc.get : null;
  }
  var nativeParentGetter = nativeGetter(global, 'parent');
  var nativeFrameElementGetter = nativeGetter(global, 'frameElement');
  var nativeContentGetters = {};
  ['HTMLIFrameElement', 'HTMLFrameElement', 'HTMLObjectElement',
   'HTMLEmbedElement'].forEach(function (name) {
    var ctor = global[name];
    if (!ctor) return;
    var windowDesc = Object.getOwnPropertyDescriptor(
      ctor.prototype, 'contentWindow');
    var documentDesc = Object.getOwnPropertyDescriptor(
      ctor.prototype, 'contentDocument');
    nativeContentGetters[name] = {
      window: windowDesc ? windowDesc.get : null,
      document: documentDesc ? documentDesc.get : null
    };
  });
  function contentGetter(el, kind) {
    var getters = el && el.constructor &&
      nativeContentGetters[el.constructor.name];
    return getters ? getters[kind] : null;
  }
  Y.frameAccess = {
    parent: function (win) {
      try {
        return nativeParentGetter ? nativeParentGetter.call(win) : win.parent;
      } catch (err) { return win; }
    },
    frameElement: function (win) {
      try {
        return nativeFrameElementGetter
          ? nativeFrameElementGetter.call(win) : win.frameElement;
      } catch (err) { return null; }
    },
    contentWindow: function (el) {
      var get = contentGetter(el, 'window');
      try { return get ? get.call(el) : null; }
      catch (err) { return null; }
    },
    contentDocument: function (el) {
      var get = contentGetter(el, 'document');
      try { return get ? get.call(el) : null; }
      catch (err) { return null; }
    }
  };

  function create() {
    var tabs = [];
    var names = Object.create(null); // groupId + '\0' + window-name -> tab id
    var nameSeq = 0; // claim order of a name, for promotion (below)

    function nameKey(name, groupId) {
      return (groupId || '') + '\0' + name;
    }

    function indexOf(id) {
      for (var i = 0; i < tabs.length; i++) if (tabs[i].id === id) return i;
      return -1;
    }
    function find(id) {
      var i = indexOf(id);
      return i === -1 ? null : tabs[i];
    }
    function findByName(name, groupId) {
      if (!name || !groupId) return null;
      var id = names[nameKey(name, groupId)];
      var tab = id ? find(id) : null;
      if (tab && !tab.closed) return tab;
      if (id) {
        /* The mapping outlived its tab: drop it and let another bearer
         * of the name in the group take it over. */
        delete names[nameKey(name, groupId)];
        promoteName(name, groupId);
        var next = names[nameKey(name, groupId)];
        return next ? find(next) : null;
      }
      return null;
    }
    function findInternal(name) {
      for (var i = 0; i < tabs.length; i++) {
        /* The page a tab is heading to counts, and the page it is
         * leaving does not: two quick requests for one internal
         * page must find the tab already on its way there, and a
         * tab navigating away from it must not be reused as if it
         * were still showing it. */
        var effective = tabs[i].pending ? tabs[i].pendingInternal
          : (tabs[i].kind === 'internal' ? tabs[i].internalName : null);
        if (effective === name) return tabs[i];
      }
      return null;
    }

    /* The tab whose iframe contains `win` (also for nested frames). */
    function tabForWindow(win) {
      var w = win;
      for (var depth = 0; w && depth < 32; depth++) {
        for (var i = 0; i < tabs.length; i++) {
          try {
            if (tabs[i].iframe.contentWindow === w) return tabs[i];
          } catch (err) { /* ignore */ }
        }
        var p = Y.frameAccess.parent(w);
        if (!p || p === w) break;
        w = p;
      }
      return null;
    }

    function pinnedCount() {
      var n = 0;
      while (n < tabs.length && tabs[n].pinned) n++;
      return n;
    }

    /* The position a tab may take, clamped to its region: pinned
     * tabs stay within [0, pinnedCount], unpinned tabs within
     * [pinnedCount, length]. `excludeId` is the tab being moved,
     * already out of the list when this runs for it. */
    function clampIndex(tab, index) {
      var pins = pinnedCount();
      var lo = tab.pinned ? 0 : pins;
      var hi = tab.pinned ? pins : tabs.length;
      return Math.max(lo, Math.min(index, hi));
    }

    function insertIndex(tab, o) {
      var index;
      if (typeof o.index === 'number') index = o.index;
      else if (o.openerId && indexOf(o.openerId) !== -1) {
        /* right after the opener and after the tabs it already spawned */
        var i = indexOf(o.openerId) + 1;
        while (i < tabs.length && tabs[i].openerId === o.openerId) i++;
        index = i;
      } else index = tabs.length;
      return clampIndex(tab, Math.max(0, Math.min(index, tabs.length)));
    }

    /* Claims the scoped name mapping for a live tab in the registry
     * when it is free, or when the tab it points at is gone or closed.
     * A name already taken by a live tab in the group keeps pointing at
     * that first tab; the later bearer takes over only when the first
     * gives the name up (promoteName). */
    function claimName(tab) {
      if (!tab.name || !tab.groupId || tab.closed || find(tab.id) !== tab) return;
      var holderId = names[nameKey(tab.name, tab.groupId)];
      var holder = holderId ? find(holderId) : null;
      if (holder && !holder.closed && holder !== tab) return;
      if (holder && holder !== tab) delete names[nameKey(tab.name, tab.groupId)];
      /* A free name goes to the earliest bearer still waiting for
       * it, not to whichever tab happens to claim next: a later
       * bearer must not jump the queue when the holder went away
       * without the promotion running. */
      promoteName(tab.name, tab.groupId);
    }

    /* o: { index, openerId, groupId } as given to createTab */
    function insert(tab, o) {
      o = o || {};
      if (o.groupId) tab.groupId = o.groupId;
      if (tab.name && !tab.nameClaimSeq) tab.nameClaimSeq = ++nameSeq;
      tabs.splice(insertIndex(tab, o), 0, tab);
      claimName(tab);
    }

    /* After the tab holding a name gives it up (renamed away or closed),
     * another live tab in the group carrying the same name takes the
     * mapping over instead of the name going dead while a bearer remains. */
    function promoteName(name, groupId) {
      if (!name || !groupId || names[nameKey(name, groupId)]) return;
      /* The earliest claim wins, wherever the tabs now sit in the
       * bar: moving a tab must not change whose name it is. */
      var best = null;
      for (var i = 0; i < tabs.length; i++) {
        if (tabs[i].name === name && tabs[i].groupId === groupId && !tabs[i].closed) {
          if (!best || (tabs[i].nameClaimSeq || 0) < (best.nameClaimSeq || 0)) {
            best = tabs[i];
          }
        }
      }
      if (best) names[nameKey(name, groupId)] = best.id;
    }

    /* The tab's window name changed (w.name = ...): keep the scoped
     * mapping in step. A name already taken in the group keeps pointing
     * at its first tab. Names are capped at config MAX_WINDOW_NAME, the
     * same cap the bridge applies to window.open / target names. A tab that is
     * closed or no longer in the registry cannot rename: claiming a
     * name for it would leave the mapping pointing at a dead tab. */
    function rename(tab, name) {
      if (!tab || tab.closed || find(tab.id) !== tab) return;
      var oldName = tab.name;
      var groupId = tab.groupId;
      if (oldName && groupId && names[nameKey(oldName, groupId)] === tab.id) {
        delete names[nameKey(oldName, groupId)];
      }
      var cap = Y.config.MAX_WINDOW_NAME;
      tab.name = name ? String(name).slice(0, cap) : null;
      if (tab.name && tab.name !== oldName) tab.nameClaimSeq = ++nameSeq;
      /* The name given up is promoted before the new one is
       * claimed, so a waiting bearer of the old name is settled
       * first and the claim order of the two names never mixes. */
      if (oldName && oldName !== tab.name) promoteName(oldName, groupId);
      claimName(tab);
    }

    function remove(id) {
      var i = indexOf(id);
      if (i === -1) return -1;
      var tab = tabs.splice(i, 1)[0];
      if (tab.name && tab.groupId && names[nameKey(tab.name, tab.groupId)] === id) {
        delete names[nameKey(tab.name, tab.groupId)];
        promoteName(tab.name, tab.groupId);
      }
      return i;
    }

    function move(id, toIndex) {
      var from = indexOf(id);
      if (from === -1) return false;
      var tab = tabs.splice(from, 1)[0];
      tabs.splice(clampIndex(tab, toIndex), 0, tab);
      return true;
    }

    /* Pinning puts the tab at the end of the pinned region;
     * unpinning puts it at the start of the unpinned region, so it
     * stays as close to where it was as the region rule allows. */
    function setPinned(id, pinned) {
      var from = indexOf(id);
      if (from === -1 || !!tabs[from].pinned === !!pinned) return false;
      var tab = tabs.splice(from, 1)[0];
      tab.pinned = !!pinned;
      tabs.splice(pinnedCount(), 0, tab);
      return true;
    }

    return {
      list: function () { return tabs; },
      indexOf: indexOf,
      find: find,
      findByName: findByName,
      findInternal: findInternal,
      tabForWindow: tabForWindow,
      insert: insert,
      rename: rename,
      claimName: claimName,
      remove: remove,
      move: move,
      setPinned: setPinned,
      pinnedCount: pinnedCount
    };
  }

  Y.tabRegistry = { create: create, frameWindow: frameWindow };
})(window);
