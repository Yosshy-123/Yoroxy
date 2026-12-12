/*
 * Transient notifications (toasts) in the #toasts bar of the interface, at most
 * three at a time. The bar is part of the interface layout (between the toolbar
 * and the page area), not an overlay, so it never covers a page. Message and
 * button text are written with textContent only.
 *
 * A toast goes away when it expires (it waits while the pointer or the focus is
 * on it), when its close button is pressed, on Escape while it has the focus,
 * when its action button is pressed, or when a newer toast pushes it out.
 * The #toasts host is the live region; a toast itself carries no live role,
 * so each message is announced once. A toast never takes focus on its own;
 * if it goes away while it has the focus, focus returns to the element that
 * had it when the toast appeared - resolved through any toast that held it
 * then, since that toast may be gone (pushed out by this one, say) by the
 * time this one goes.
 *
 *   Y.ui.toast({ message, actionLabel?, onAction?, onClose?, timeout? }) -> { dismiss, element } | null
 *
 * onClose is called exactly once, however the toast went away. A toast
 * identical to one already shown (same message and action) is not shown
 * again: the one on screen gets its full time back, and the duplicate's
 * onClose runs at once so its sender can forget it.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  Y.ui = Y.ui || {};

  var MAX_TOASTS = 3;
  var DEFAULT_TIMEOUT = 6000;

  function toast(opts) {
    var host = document.getElementById('toasts');
    if (!host) return null;
    for (var i = 0; i < host.children.length; i++) {
      var shown = host.children[i];
      if (shown.__toastMessage === opts.message &&
          shown.__toastAction === (opts.actionLabel || null) &&
          shown.__refresh) {
        shown.__refresh(opts.timeout || DEFAULT_TIMEOUT);
        if (opts.onClose) opts.onClose();
        return { dismiss: shown.__dismiss, element: shown };
      }
    }
    var el = document.createElement('div');
    el.className = 'toast';
    var returnFocus = document.activeElement;
    /* Focus inside another toast resolves to that toast's own return
     * target, so the chain never points into a toast that has gone. */
    while (returnFocus && returnFocus !== document.body) {
      var holder = returnFocus.closest ? returnFocus.closest('.toast') : null;
      if (!holder || !host.contains(holder) || !holder.__returnFocus) break;
      returnFocus = holder.__returnFocus;
    }
    el.__returnFocus = returnFocus;

    var text = document.createElement('span');
    text.className = 'toast-text';
    text.textContent = opts.message;
    el.appendChild(text);

    var closed = false;
    var timer = null;
    var remaining = opts.timeout || DEFAULT_TIMEOUT;
    var startedAt = 0;

    function stopTimer() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    }

    function startTimer() {
      stopTimer();
      startedAt = performance.now();
      timer = setTimeout(dismiss, remaining);
    }

    function pause() {
      if (timer === null) return;
      /* Never hand time back: a pause near expiry keeps only what is left. */
      remaining = Math.max(0, remaining - (performance.now() - startedAt));
      stopTimer();
    }

    function dismiss() {
      if (closed) return;
      closed = true;
      stopTimer();
      var hadFocus = el.contains(document.activeElement);
      if (el.parentNode) el.parentNode.removeChild(el);
      if (hadFocus) {
        /* A return target that has since left the document falls back to
         * the address bar; focus that was on the body stays there. */
        var target = returnFocus && returnFocus !== document.body
          ? (returnFocus.isConnected ? returnFocus : document.getElementById('address'))
          : null;
        if (target) {
          try { target.focus(); } catch (err) { /* ignore */ }
        }
      }
      if (opts.onClose) opts.onClose();
    }

    if (opts.actionLabel) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = opts.actionLabel;
      btn.addEventListener('click', function () {
        if (opts.onAction) opts.onAction();
        dismiss();
      });
      el.appendChild(btn);
    }

    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.setAttribute('aria-label', 'Dismiss');
    close.title = 'Dismiss';
    close.textContent = '\u00d7';
    close.addEventListener('click', dismiss);
    el.appendChild(close);

    el.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        dismiss();
      }
    });
    el.addEventListener('pointerenter', pause);
    el.addEventListener('pointerleave', function () {
      if (!el.contains(document.activeElement) && timer === null && !closed) startTimer();
    });
    el.addEventListener('focusin', pause);
    el.addEventListener('focusout', function (ev) {
      if (el.contains(ev.relatedTarget)) return;
      if (!el.matches(':hover') && timer === null && !closed) startTimer();
    });

    while (host.children.length >= MAX_TOASTS) {
      var oldest = host.firstChild;
      if (oldest && oldest.__dismiss) oldest.__dismiss();
      else host.removeChild(oldest);
    }
    el.__dismiss = dismiss;
    el.__toastMessage = opts.message;
    el.__toastAction = opts.actionLabel || null;
    /* A duplicate of this toast restarts its clock instead of stacking. */
    el.__refresh = function (timeout) {
      if (closed) return;
      remaining = timeout;
      if (timer !== null) startTimer();
    };
    host.appendChild(el);
    startTimer();
    return { dismiss: dismiss, element: el };
  }

  Y.ui.toast = toast;
})(window);
