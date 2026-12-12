/*
 * The message layer between the container (container.html: tabs, state,
 * logic) and the browser interface (shell-ui.html, in a sandboxed iframe with
 * an opaque origin). Both documents load this file.
 *
 * The interface cannot be reached by script from any page of this app's
 * origin, and it cannot reach them: postMessage is the only connection. Both
 * ends therefore treat every message as untrusted input:
 *
 *   - the sender must be the one expected window (the interface frame, or the
 *     parent), and its origin the expected one;
 *   - the message must be a plain object whose `type` is on the allow-list
 *     in ui-messages.js, whose fields are exactly the declared ones, each
 *     of the declared kind and within its length limit;
 *   - the handler receives a fresh copy built from the validated fields, never
 *     the received object.
 *
 * Anything that fails a check is dropped without a reply.
 *
 *   Y.uiChannel.createContainerEnd({ frame, handlers }) -> { send(msg), dispose() }
 *   Y.uiChannel.createUiEnd({ handlers })               -> { send(msg) }
 *
 * The message tables are in ui-messages.js, the checks in validators.js.
 *
 * handlers: { 'ui:type': function (cleanMessage) {} }
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var validate = Y.validators.validate;
  var hasOwn = Y.validators.hasOwn;
  var FROM_UI = Y.uiMessages.FROM_UI;
  var FROM_CONTAINER = Y.uiMessages.FROM_CONTAINER;

  /* Messages held for an interface that has not announced itself yet. */
  var MAX_QUEUE = 100;
  /* Toast ids remembered as outstanding, per end. */
  var MAX_OUTSTANDING_TOASTS = 32;

  /*
   * A toast id names one outstanding toast: a second toast reusing an id
   * that has not been acted on or dismissed yet is rejected, so an action
   * can never be attributed to the wrong toast. The oldest ids are forgotten
   * past the cap, so a toast nobody answers cannot block its id forever.
   */
  function toastTracker() {
    var outstanding = Object.create(null);
    var order = [];
    return {
      claim: function (id) {
        if (outstanding[id]) return false;
        outstanding[id] = true;
        order.push(id);
        while (order.length > MAX_OUTSTANDING_TOASTS) delete outstanding[order.shift()];
        return true;
      },
      release: function (id) {
        delete outstanding[id];
        var i = order.indexOf(id);
        if (i !== -1) order.splice(i, 1);
      }
    };
  }

  function isToastAnswer(msg) {
    return msg.type === 'ui:toastAction' || msg.type === 'ui:toastDismiss';
  }

  /* ---------------------------------------------------------------- ends */

  /*
   * Container side. `frame` is the <iframe> element of the interface. The
   * interface has an opaque origin, so its messages carry the origin "null" and
   * the only way to address it is targetOrigin "*": what is sent is tab
   * state, which any script on the container's origin can read anyway.
   * Messages sent before the interface has said "ui:ready" are held back, in
   * a bounded queue: full tab state supersedes any state queued before it,
   * and past the cap the oldest queued messages are dropped.
   */
  function createContainerEnd(opts) {
    var frame = opts.frame;
    var handlers = opts.handlers;
    var ready = false;
    var queue = [];
    var toasts = toastTracker();

    function post(msg) {
      try {
        frame.contentWindow.postMessage(msg, '*');
      } catch (err) { /* frame gone */ }
    }

    function enqueue(msg) {
      if (msg.type === 'ui:tabs' || msg.type === 'ui:active') {
        queue = queue.filter(function (queued) {
          return queued.type !== 'ui:tabs' && queued.type !== 'ui:active' && queued.type !== 'ui:update';
        });
      } else if (msg.type === 'ui:layout') {
        queue = queue.filter(function (queued) { return queued.type !== 'ui:layout'; });
      }
      while (queue.length >= MAX_QUEUE) {
        /*
         * Drop the most disposable queued message first: one-shot requests,
         * then incremental updates, and only then full tab state or a toast,
         * which nothing re-sends.
         */
        var tiers = [
          ['ui:focusAddress', 'ui:closeDrawer'],
          ['ui:update', 'ui:layout'],
          ['ui:tabs', 'ui:active'],
          ['ui:toast']
        ];
        var dropped = false;
        for (var t = 0; t < tiers.length && !dropped; t++) {
          for (var i = 0; i < queue.length; i++) {
            if (tiers[t].indexOf(queue[i].type) !== -1) {
              queue.splice(i, 1);
              dropped = true;
              break;
            }
          }
        }
        if (!dropped) queue.shift();
      }
      queue.push(msg);
    }

    function onMessage(ev) {
      if (!frame.contentWindow || ev.source !== frame.contentWindow) return;
      if (ev.origin !== 'null') return;
      var msg = validate(FROM_UI, ev.data);
      if (!msg) return;
      if (isToastAnswer(msg)) toasts.release(msg.id);
      if (msg.type === 'ui:ready' && !ready) {
        ready = true;
        var held = queue;
        queue = [];
        held.forEach(post);
      }
      if (hasOwn(handlers, msg.type)) handlers[msg.type](msg);
    }

    global.addEventListener('message', onMessage);

    return {
      send: function (msg) {
        var clean = validate(FROM_CONTAINER, msg);
        if (!clean) throw new Error('ui-channel: invalid container message ' + String(msg && msg.type));
        if (clean.type === 'ui:toast' && !toasts.claim(clean.id)) {
          throw new Error('ui-channel: duplicate toast id ' + clean.id);
        }
        if (ready) post(clean);
        else enqueue(clean);
      },
      dispose: function () { global.removeEventListener('message', onMessage); }
    };
  }

  /*
   * Interface side. The container is the parent window; its origin is the
   * origin of this document's URL (the page is served from the same server),
   * which is also the only targetOrigin used when sending.
   */
  function createUiEnd(opts) {
    var handlers = opts.handlers;
    var containerOrigin = new URL(global.location.href).origin;
    var toasts = toastTracker();

    global.addEventListener('message', function (ev) {
      if (ev.source !== global.parent || ev.origin !== containerOrigin) return;
      var msg = validate(FROM_CONTAINER, ev.data);
      if (!msg) return;
      if (msg.type === 'ui:toast' && !toasts.claim(msg.id)) return;
      if (hasOwn(handlers, msg.type)) handlers[msg.type](msg);
    });

    return {
      send: function (msg) {
        var clean = validate(FROM_UI, msg);
        if (!clean) throw new Error('ui-channel: invalid interface message ' + String(msg && msg.type));
        if (isToastAnswer(clean)) toasts.release(clean.id);
        global.parent.postMessage(clean, containerOrigin);
      }
    };
  }

  Y.uiChannel = {
    createContainerEnd: createContainerEnd,
    createUiEnd: createUiEnd
  };
})(window);
