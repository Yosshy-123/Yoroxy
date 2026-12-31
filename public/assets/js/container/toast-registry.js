/*
 * Toasts are shown by the interface; a toast's action stays here and comes
 * back as a message naming the toast.
 *
 *   var toasts = Y.toastRegistry.create(send);   send(message) -> delivers a 'ui:toast'
 *   toasts.toast({ message, actionLabel?, onAction?, onDismiss?,
 *                  timeout?, dedupeKey?, kind? }) -> id | null
 *                  kind is 'info' (default), 'success', 'warning'
 *                  or 'error'; the interface labels it and reads
 *                  errors assertively
 *                  onDismiss runs when the toast goes away without
 *                  its action being taken (closed, expired, pushed
 *                  out, or the interface replaced)
 *                  null when the toast was dropped as a repetition
 *                  and nothing was shown
 *   toasts.onAction(id)    runs the action once and forgets it
 *   toasts.onDismiss(id)   forgets the action, running onDismiss
 *                          (the toast is gone: closed, expired, or
 *                          dropped from a held queue)
 *   toasts.isPending(id)   an action or dismissal is still held
 *                          for this toast
 *   toasts.clear()         forgets every action (the interface was replaced)
 *
 * Only the most recent MAX_ACTIONS actions are kept, so toasts that nobody
 * answers cannot pile up; one pushed out that way is taken down in
 * the interface too ('ui:toastDismiss'), not left showing a button
 * whose action is gone. The same toast shown again within DEDUPE_MS is
 * dropped while the first is still up, so a repeated cause - holding a key
 * down against the tab limit, say - does not stack identical toasts; once
 * that toast is dismissed or acted on, the next occurrence shows again.
 * Identity is the message and action
 * label, except that a toast with an action is only dropped when the caller
 * names the repetition with dedupeKey: two action toasts with the same text
 * may do different things, and only the caller knows when they are the same
 * event happening again (a site retrying the same blocked pop-up).
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var truncate = Y.text.truncate;

  var MAX_ACTIONS = 8;
  var DEDUPE_MS = 4000;
  var MAX_DEDUPE_KEYS = 64;

  function create(send) {
    var seq = 0;
    var actions = Object.create(null); // "toast-N" -> function
    var dismissals = Object.create(null); // "toast-N" -> function
    var order = [];
    var recent = Object.create(null); // dedupe key -> { at, id } of its latest showing
    var recentOrder = [];
    var keyById = Object.create(null); // "toast-N" -> its dedupe key
    var keyOrder = []; // ids in keyById, oldest first, bounded like recent

    /* Identity is the whole caller key, kept whole: two keys
     * agreeing on a long prefix and differing after it are
     * different events, not one, and no hash stands in for the
     * part not kept (a collision would drop a distinct toast).
     * The cost is bounded by MAX_DEDUPE_KEYS entries; caller keys
     * name bridge-capped values (a pop-up target, say), so one
     * key is at most that cap. */
    function callerKey(text) {
      return 'key\n' + text;
    }

    function toast(opts) {
      if (!opts || typeof opts.message !== 'string') return null;
      var message = truncate(opts.message, C.MAX_TOAST_MESSAGE);
      var actionLabel = opts.actionLabel ? truncate(opts.actionLabel, C.MAX_TOAST_ACTION_LABEL) : null;
      var key = typeof opts.dedupeKey === 'string' && opts.dedupeKey
        ? callerKey(opts.dedupeKey)
        : (typeof opts.onAction === 'function'
          ? null
          : 'text\n' + message + '\n' + (actionLabel || ''));
      var now = performance.now();
      if (key !== null && recent[key] && now - recent[key].at < DEDUPE_MS) {
        return null;
      }
      var id = 'toast-' + (++seq);
      if (key !== null) {
        /* The dedupe entry names the showing that owns it: an
         * older toast with the same key, dismissed late, must not
         * end the window of the newer one still on screen. */
        if (!recent[key]) recentOrder.push(key);
        recent[key] = { at: now, id: id };
        while (recentOrder.length > MAX_DEDUPE_KEYS) {
          var evictedKey = recentOrder.shift();
          var evictedOwner = recent[evictedKey] && recent[evictedKey].id;
          delete recent[evictedKey];
          if (evictedOwner && keyById[evictedOwner] === evictedKey) {
            delete keyById[evictedOwner];
            var at = keyOrder.indexOf(evictedOwner);
            if (at !== -1) keyOrder.splice(at, 1);
          }
        }
        keyById[id] = key;
        keyOrder.push(id);
        /* A toast whose dismissal never arrives (dropped from a
         * held queue, say) must not pin its key for the session. */
        while (keyOrder.length > MAX_DEDUPE_KEYS) {
          delete keyById[keyOrder.shift()];
        }
      }
      if (typeof opts.onAction === 'function' ||
          typeof opts.onDismiss === 'function') {
        if (typeof opts.onAction === 'function') actions[id] = opts.onAction;
        if (typeof opts.onDismiss === 'function') {
          dismissals[id] = opts.onDismiss;
        }
        order.push(id);
      }
      /* No timeout asked for (or none of at least a millisecond) is
       * null on the wire: the interface's default. */
      var floored = typeof opts.timeout === 'number' && isFinite(opts.timeout)
        ? Math.floor(opts.timeout) : 0;
      var timeout = floored >= 1
        ? Math.min(C.MAX_TOAST_TIMEOUT_MS, floored) : null;
      var kind = ['success', 'warning', 'error'].indexOf(opts.kind) !== -1
        ? opts.kind : 'info';
      try {
        send({
          type: 'ui:toast',
          id: id,
          message: message,
          actionLabel: actionLabel,
          timeout: timeout,
          kind: kind
        });
      } catch (err) {
        /* A toast that never went out holds no action and does
         * not dedupe the next occurrence. */
        forget(id);
        throw err;
      }
      /* Past the kept-actions cap the oldest go, taken down in
       * the interface as they are forgotten here. This runs
       * after the new toast is sent, not before: a dismissal
       * that raises a toast of its own (re-entry) can then only
       * evict toasts already sent, so no 'ui:toastDismiss' ever
       * precedes the 'ui:toast' it dismisses, and a send that
       * failed above evicted nothing for a toast nobody saw. */
      while (order.length > MAX_ACTIONS) {
        var evicted = order.shift();
        var onEvict = dismissals[evicted];
        forget(evicted);
        try {
          send({ type: 'ui:toastDismiss', id: evicted });
        } catch (err) { /* the interface is gone; the toast is forgotten */ }
        if (onEvict) onEvict();
      }
      return id;
    }

    /* The toast is gone, so its dedupe window ends with it: the same
     * event happening again after a dismissal is a new occurrence and
     * shows again, instead of being dropped against a toast nobody can
     * see any more. */
    function forget(id) {
      delete actions[id];
      delete dismissals[id];
      var i = order.indexOf(id);
      if (i !== -1) order.splice(i, 1);
      var key = keyById[id];
      if (key !== undefined) {
        delete keyById[id];
        var k = keyOrder.indexOf(id);
        if (k !== -1) keyOrder.splice(k, 1);
        /* Only the showing that owns the dedupe entry ends it. */
        if (recent[key] && recent[key].id === id) {
          delete recent[key];
          var j = recentOrder.indexOf(key);
          if (j !== -1) recentOrder.splice(j, 1);
        }
      }
    }

    function onAction(id) {
      var action = actions[id];
      forget(id);
      if (action) action();
    }

    function onDismiss(id) {
      var dismissal = dismissals[id];
      forget(id);
      if (dismissal) dismissal();
    }

    function clear() {
      var pending = dismissals;
      actions = Object.create(null);
      dismissals = Object.create(null);
      order = [];
      keyById = Object.create(null);
      keyOrder = [];
      recent = Object.create(null);
      recentOrder = [];
      Object.keys(pending).forEach(function (id) { pending[id](); });
    }

    function isPending(id) {
      return order.indexOf(id) !== -1;
    }

    return {
      toast: toast, onAction: onAction, onDismiss: onDismiss,
      isPending: isPending, clear: clear
    };
  }

  Y.toastRegistry = { create: create };
})(window);
