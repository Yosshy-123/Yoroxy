/*
 * Toasts are shown by the interface; a toast's action stays here and comes
 * back as a message naming the toast.
 *
 *   var toasts = Y.toastRegistry.create(send);   send(message) -> delivers a 'ui:toast'
 *   toasts.toast({ message, actionLabel?, onAction?, onDismiss?,
 *                  timeout?, dedupeKey?, kind? })
 *                  kind is 'info' (default), 'success', 'warning'
 *                  or 'error'; the interface labels it and reads
 *                  errors assertively
 *                  onDismiss runs when the toast goes away without
 *                  its action being taken (closed, expired, pushed
 *                  out, or the interface replaced)
 *   toasts.onAction(id)    runs the action once and forgets it
 *   toasts.onDismiss(id)   forgets the action (the toast is gone: closed, expired)
 *   toasts.clear()         forgets every action (the interface was replaced)
 *
 * Only the most recent MAX_ACTIONS actions are kept, so toasts that nobody
 * answers cannot pile up. The same toast shown again within DEDUPE_MS is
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
    var recent = Object.create(null); // dedupe key -> when it was shown
    var recentOrder = [];
    var keyById = Object.create(null); // "toast-N" -> its dedupe key

    function toast(opts) {
      if (!opts || typeof opts.message !== 'string') return;
      var message = truncate(opts.message, C.MAX_TOAST_MESSAGE);
      var actionLabel = opts.actionLabel ? truncate(opts.actionLabel, C.MAX_TOAST_ACTION_LABEL) : null;
      var key = typeof opts.dedupeKey === 'string' && opts.dedupeKey
        ? 'key\n' + opts.dedupeKey.slice(0, 512)
        : (typeof opts.onAction === 'function'
          ? null
          : 'text\n' + message + '\n' + (actionLabel || ''));
      var now = performance.now();
      if (key !== null) {
        if (recent[key] && now - recent[key] < DEDUPE_MS) return;
        if (!recent[key]) recentOrder.push(key);
        recent[key] = now;
        while (recentOrder.length > MAX_DEDUPE_KEYS) delete recent[recentOrder.shift()];
      }
      var id = 'toast-' + (++seq);
      if (key !== null) keyById[id] = key;
      if (typeof opts.onAction === 'function' ||
          typeof opts.onDismiss === 'function') {
        if (typeof opts.onAction === 'function') actions[id] = opts.onAction;
        if (typeof opts.onDismiss === 'function') {
          dismissals[id] = opts.onDismiss;
        }
        order.push(id);
        while (order.length > MAX_ACTIONS) {
          var evicted = order.shift();
          delete actions[evicted];
          var onEvict = dismissals[evicted];
          delete dismissals[evicted];
          if (onEvict) onEvict();
        }
      }
      var timeout = typeof opts.timeout === 'number' && isFinite(opts.timeout)
        ? Math.max(0, Math.min(C.MAX_TOAST_TIMEOUT_MS, Math.floor(opts.timeout))) : 0;
      var kind = ['success', 'warning', 'error'].indexOf(opts.kind) !== -1
        ? opts.kind : 'info';
      send({
        type: 'ui:toast',
        id: id,
        message: message,
        actionLabel: actionLabel,
        timeout: timeout,
        kind: kind
      });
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
        delete recent[key];
        var j = recentOrder.indexOf(key);
        if (j !== -1) recentOrder.splice(j, 1);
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
      recent = Object.create(null);
      recentOrder = [];
      Object.keys(pending).forEach(function (id) { pending[id](); });
    }

    return { toast: toast, onAction: onAction, onDismiss: onDismiss, clear: clear };
  }

  Y.toastRegistry = { create: create };
})(window);
