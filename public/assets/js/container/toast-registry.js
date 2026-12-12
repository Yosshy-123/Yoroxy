/*
 * Toasts are shown by the interface; a toast's action stays here and comes
 * back as a message naming the toast.
 *
 *   var toasts = Y.toastRegistry.create(send);   send(message) -> delivers a 'ui:toast'
 *   toasts.toast({ message, actionLabel?, onAction?, timeout? })
 *   toasts.onAction(id)    runs the action once and forgets it
 *   toasts.onDismiss(id)   forgets the action (the toast is gone: closed, expired)
 *
 * Only the most recent MAX_ACTIONS actions are kept, so toasts that nobody
 * answers cannot pile up. The same toast (message and action label) shown
 * again within DEDUPE_MS is dropped, so a repeated cause - holding a key
 * down against the tab limit, say - does not stack identical toasts. A toast
 * with an action is never dropped this way: its action may differ.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var truncate = Y.text.truncate;

  var MAX_ACTIONS = 8;
  var DEDUPE_MS = 4000;
  /* The interface protocol's caps (ui-messages.js). */
  var MAX_MESSAGE_CHARS = 300;
  var MAX_ACTION_LABEL_CHARS = 60;
  var MAX_TIMEOUT_MS = 60000;

  function create(send) {
    var seq = 0;
    var actions = Object.create(null); // "toast-N" -> function
    var order = [];
    var lastKey = null;
    var lastAt = 0;

    function toast(opts) {
      if (!opts || typeof opts.message !== 'string') return;
      var message = truncate(opts.message, MAX_MESSAGE_CHARS);
      var actionLabel = opts.actionLabel ? truncate(opts.actionLabel, MAX_ACTION_LABEL_CHARS) : null;
      var key = message + '\n' + (actionLabel || '');
      var now = Date.now();
      if (typeof opts.onAction !== 'function' && key === lastKey && now - lastAt < DEDUPE_MS) return;
      lastKey = key;
      lastAt = now;
      var id = 'toast-' + (++seq);
      if (typeof opts.onAction === 'function') {
        actions[id] = opts.onAction;
        order.push(id);
        while (order.length > MAX_ACTIONS) delete actions[order.shift()];
      }
      var timeout = typeof opts.timeout === 'number' && isFinite(opts.timeout)
        ? Math.max(0, Math.min(MAX_TIMEOUT_MS, Math.floor(opts.timeout))) : 0;
      send({
        type: 'ui:toast',
        id: id,
        message: message,
        actionLabel: actionLabel,
        timeout: timeout
      });
    }

    function onAction(id) {
      var action = actions[id];
      delete actions[id];
      var i = order.indexOf(id);
      if (i !== -1) order.splice(i, 1);
      if (action) action();
    }

    function onDismiss(id) {
      delete actions[id];
      var i = order.indexOf(id);
      if (i !== -1) order.splice(i, 1);
    }

    return { toast: toast, onAction: onAction, onDismiss: onDismiss };
  }

  Y.toastRegistry = { create: create };
})(window);
