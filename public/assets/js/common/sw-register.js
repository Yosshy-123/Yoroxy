/*
 * Service worker registration for the Scramjet proxy.
 *
 * Idempotent and safe to call from several documents (the launcher, the
 * shell and the New Tab page all do): the registration itself is shared, and
 * every caller simply waits for the worker to become active. Concurrent
 * calls in one document share a single registration attempt; a settled
 * attempt is not cached, so a later call registers again and re-checks that
 * a worker is actually active then, instead of trusting an earlier success
 * for the life of the document.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  /* The server serves the worker script at /sw.js (static-routes.js);
   * its scope is the whole origin, so it can intercept the proxied
   * paths. TIMEOUT bounds the wait for an activated worker. */
  var SCRIPT = '/sw.js';
  var TIMEOUT = 5000;

  function scope() {
    return '/';
  }

  /*
   * Resolves once the registration has an activated worker. An already
   * active worker counts at once, even while a newer one is installing or
   * waiting. A worker that becomes redundant is replaced by whichever
   * worker the registration offers next (including one that appears through
   * updatefound); only when none is left does the wait fail.
   */
  function whenActivated(registration) {
    return new Promise(function (resolve, reject) {
      var worker = null;
      var timer = null;

      function cleanup() {
        clearTimeout(timer);
        if (worker) worker.removeEventListener('statechange', onStateChange);
        registration.removeEventListener('updatefound', onUpdateFound);
      }
      function settle(fn, arg) {
        cleanup();
        fn(arg);
      }
      function candidate() {
        var next = registration.installing || registration.waiting || registration.active;
        return next && next !== worker && next.state !== 'redundant' ? next : null;
      }
      function watch(next) {
        if (worker) worker.removeEventListener('statechange', onStateChange);
        worker = next;
        if (!worker) {
          settle(reject, new Error('Service worker became redundant'));
          return;
        }
        if (worker.state === 'activated') {
          settle(resolve, registration);
          return;
        }
        worker.addEventListener('statechange', onStateChange);
      }
      function onStateChange() {
        if (worker.state === 'activated') settle(resolve, registration);
        else if (worker.state === 'redundant') watch(candidate());
      }
      function onUpdateFound() {
        if (!worker || worker.state === 'redundant') watch(candidate());
      }

      if (registration.active && registration.active.state === 'activated') {
        resolve(registration);
        return;
      }
      timer = setTimeout(function () {
        settle(reject, new Error('Service worker activation timed out'));
      }, TIMEOUT);
      registration.addEventListener('updatefound', onUpdateFound);
      watch(candidate());
    });
  }

  var attempts = new WeakMap();

  /*
   * Resolves once an active worker controls the proxy scope. `win` is the
   * window whose navigator.serviceWorker does the registering (default: this
   * one). The shell passes a hidden real document's window when it runs inside
   * about:blank, where registering is unreliable; the registration itself is
   * shared by the whole origin.
   */
  function register(win) {
    win = win || global;
    if (!win.navigator || !win.navigator.serviceWorker) {
      return Promise.reject(new Error('Service workers are not available in this document'));
    }
    var pending = attempts.get(win);
    if (pending) return pending;
    var base = win.document.baseURI;
    /* The whole attempt is time-bounded, registration included: a register()
     * call that never settles must not block every later caller behind the
     * shared attempt. */
    var timer = null;
    var attempt = Promise.race([
      win.navigator.serviceWorker
        .register(new URL(SCRIPT, base).href, { scope: new URL(scope(), base).href })
        .then(whenActivated),
      new Promise(function (_resolve, reject) {
        timer = setTimeout(function () {
          reject(new Error('Service worker registration timed out'));
        }, TIMEOUT);
      })
    ]);
    attempts.set(win, attempt);
    /* A settled attempt is not cached (see the note at the top): the next
     * caller registers again, whether this attempt succeeded or failed. */
    function forget() {
      clearTimeout(timer);
      if (attempts.get(win) === attempt) attempts.delete(win);
    }
    attempt.then(forget, forget);
    return attempt;
  }

  Y.sw = { register: register };
})(window);
