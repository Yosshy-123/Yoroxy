/*
 * Transient notifications (toasts) in the #toasts bar of the interface, at most
 * three at a time. The bar is part of the interface layout (between the toolbar
 * and the page area), not an overlay, so it never covers a page. Message and
 * button text are written with textContent only.
 *
 * A toast goes away when it expires (it waits while the pointer or the focus is
 * on it), when its close button is pressed, on Escape while it has the focus,
 * when its action button is pressed, or when a newer toast pushes it out.
 * The #toasts host is not a live region; each toast carries its own
 * live role (status, or alert for an error), so each message is
 * announced once. A toast never takes focus on its own;
 * if it goes away while it has the focus, focus returns to the element that
 * had it when the toast appeared - resolved through any toast that held it
 * then, since that toast may be gone (pushed out by this one, say) by the
 * time this one goes.
 *
 *   Y.ui.toast({ message, actionLabel?, onAction?, onClose?, timeout?,
 *                kind? }) -> { dismiss, element } | null
 * kind is 'info' (default), 'warning' or 'error': it is
 * labelled in the toast, and an error is read assertively. Alt+Z
 * uses the newest toast's action. A warning or an error - a
 * download that failed, say - is not pushed out by plainer
 * toasts; a toast with an action is not pushed out by a plainer
 * one either.
 *
 * onClose is called exactly once, however the toast went away.
 * Repetitions are the sender's to fold (the container's toast
 * registry dedupes by message or by a caller-named key): two toasts
 * with the same text may carry different actions, and both are shown
 * here, each with its own action and its own onClose. A plain
 * repetition - same message and kind, no action on either - is
 * folded here instead: the standing toast's time starts again
 * and no second copy stacks or is announced. The folded call
 * returns the standing toast's handle, and its onClose runs
 * when that toast goes away, not at once: the showing it names
 * is still on screen, so a dismissal reported now would end
 * the sender's dedupe window (and any dismissal callback)
 * against a toast the user can still see. (The shell's own
 * warnings, a dropped file say, reach here without passing the
 * container's registry.)
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  Y.ui = Y.ui || {};

  /* The close button's accessible name is cut with
   * common/text.js truncate, so a ZWJ sequence or a flag in a
   * message is never named halved. */
  var truncateText = Y.text.truncate;

  var MAX_TOASTS = 3;
  var DEFAULT_TIMEOUT = 6000;
  var KIND_LABELS = {
    info: 'Info', warning: 'Warning', error: 'Error'
  };
  var KIND_ICONS = {
    info: 'info', warning: 'warning', error: 'warning'
  };

  /* Alt+Z uses the newest toast action, so an Undo does not need
   * the pointer or a Tab walk to reach in time. It does not run
   * while a menu, a permission prompt or the tab drawer owns the
   * keyboard (the toasts bar is inert under the drawer). The
   * same action arrives forwarded from a tab's page (a proxied or
   * internal page) as a shell shortcut, so Alt+Z works wherever
   * focus is; both entrances run this. */
  function useNewestToastAction() {
    if (Y.ui.contextMenuOpen() || Y.ui.permissionPromptOpen() ||
        Y.ui.drawerOpen()) {
      return false;
    }
    var host = document.getElementById('toasts');
    if (!host) return false;
    for (var i = host.children.length - 1; i >= 0; i--) {
      var action = host.children[i].querySelector('.toast-action');
      if (action) {
        action.click();
        return true;
      }
    }
    return false;
  }

  /* Only the newest action toast carries the Alt+Z marking: the
   * chord runs that one, so an older action's title and
   * aria-keyshortcuts must not claim it. Re-marked whenever a
   * toast arrives or goes away (dismissal, expiry, push-out). */
  function syncToastShortcut(host) {
    var actions = host.querySelectorAll('.toast-action');
    for (var i = 0; i < actions.length; i++) {
      var newest = i === actions.length - 1;
      actions[i].title = actions[i].__actionLabel +
        (newest ? ' (Alt+Z)' : '');
      if (newest) actions[i].setAttribute('aria-keyshortcuts', 'Alt+Z');
      else actions[i].removeAttribute('aria-keyshortcuts');
    }
  }

  document.addEventListener('keydown', function (ev) {
    if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey ||
        ev.code !== 'KeyZ' || ev.repeat || ev.isComposing) return;
    if (useNewestToastAction()) ev.preventDefault();
  });

  function toast(opts) {
    var host = document.getElementById('toasts');
    if (!host) return null;
    var kind = KIND_LABELS[opts.kind] ? opts.kind : 'info';
    if (!opts.actionLabel) {
      for (var j = 0; j < host.children.length; j++) {
        var standing = host.children[j];
        if (!standing.__hasAction && standing.__kind === kind &&
            standing.__message === opts.message && standing.__restart) {
          standing.__restart(opts.timeout || DEFAULT_TIMEOUT);
          if (opts.onClose) standing.__closers.push(opts.onClose);
          return { dismiss: standing.__dismiss, element: standing };
        }
      }
    }
    var el = document.createElement('div');
    el.className = 'toast toast-' + kind;
    el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    el.__kind = kind;
    el.__hasAction = !!opts.actionLabel;
    el.__message = opts.message;
    var chip = document.createElement('span');
    chip.className = 'toast-kind';
    if (Y.icons) {
      var chipIcon = document.createElement('span');
      chipIcon.className = 'toast-kind-icon';
      chipIcon.setAttribute('aria-hidden', 'true');
      chipIcon.innerHTML = Y.icons.svg(KIND_ICONS[kind]);
      chip.appendChild(chipIcon);
    }
    chip.appendChild(document.createTextNode(KIND_LABELS[kind]));
    el.appendChild(chip);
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
    /* Every showing folded into this toast (above) names its
     * own onClose; all of them run when this toast goes. */
    el.__closers = opts.onClose ? [opts.onClose] : [];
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

    /* A plain repetition of this toast (above) starts its time
     * again instead of stacking: a paused toast (pointer or
     * focus on it) keeps the new span for when it resumes. */
    el.__restart = function (ms) {
      remaining = ms;
      if (timer !== null && !closed) startTimer();
    };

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
      syncToastShortcut(host);
      if (hadFocus) {
        /* A return target that has since left the document, been
         * disabled, or been hidden by a [hidden] on itself or an
         * ancestor falls back to the address bar; focus that was
         * on the body stays there. (Hiding by CSS alone, with no
         * [hidden], is not seen here.) */
        var target = returnFocus && returnFocus !== document.body
          ? (returnFocus.isConnected && !returnFocus.disabled &&
              !(returnFocus.closest && returnFocus.closest('[hidden]'))
              ? returnFocus : document.getElementById('address'))
          : null;
        if (target) {
          try { target.focus(); } catch (err) { /* ignore */ }
        }
      }
      el.__closers.forEach(function (onClose) { onClose(); });
    }

    if (opts.actionLabel) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = opts.actionLabel;
      btn.__actionLabel = opts.actionLabel;
      btn.title = opts.actionLabel;
      btn.addEventListener('click', function () {
        if (opts.onAction) opts.onAction();
        dismiss();
      });
      el.appendChild(btn);
    }

    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    /* The name starts with the visible ×, so it contains the
     * label a voice-control user sees. */
    var dismissLabel = '\u00d7 Dismiss notification: ' +
      truncateText(String(opts.message || ''), 80);
    close.setAttribute('aria-label', dismissLabel);
    close.title = 'Dismiss';
    close.textContent = '\u00d7';
    close.addEventListener('click', dismiss);
    el.appendChild(close);

    el.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey && !ev.shiftKey) {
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

    /* Room is made by pushing out the plainest toast first: an
     * error stays over a warning, a warning over a toast carrying
     * an action (an Undo, a View downloads), and that over a plain
     * one, so a failure is never pushed out by the plainer
     * toasts around it; a plainer toast arriving over three more
     * important ones is dropped rather than displacing one. */
    function importance(node) {
      return (node.__kind === 'error' ? 4
        : node.__kind === 'warning' ? 2 : 0) +
        (node.__hasAction ? 1 : 0);
    }
    while (host.children.length >= MAX_TOASTS) {
      var victim = null;
      for (var i = 0; i < host.children.length; i++) {
        if (!victim || importance(host.children[i]) < importance(victim)) {
          victim = host.children[i];
        }
      }
      if (victim && importance(el) < importance(victim)) {
        if (opts.onClose) opts.onClose();
        return null;
      }
      if (victim && victim.__dismiss) victim.__dismiss();
      else if (victim) host.removeChild(victim);
      else break;
    }
    el.__dismiss = dismiss;
    host.appendChild(el);
    /* The bar is capped and scrolls; a new toast stands at its
     * end, so without this its action can arrive below the
     * visible part of the bar and expire unseen. */
    host.scrollTop = host.scrollHeight;
    syncToastShortcut(host);
    startTimer();
    return { dismiss: dismiss, element: el };
  }

  Y.ui.toast = toast;
  Y.ui.useNewestToastAction = useNewestToastAction;
})(window);
