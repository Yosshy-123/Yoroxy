/*
 * The shell's side of the Scramjet controller. The controller itself lives
 * in a hidden real document (internal/controller-host.html) inside the
 * shell, because the shell may run in an about:blank window, which has no
 * service-worker client for the controller to talk through.
 *
 *   Y.containerScramjet.create({ getShell, onHostLost? }) -> {
 *     registerSW(): Promise<void>      register the worker only; no host
 *                                      document is created
 *     ensure(): Promise<void>          host loaded, worker registered,
 *                                      controller ready
 *     navigate(tab, url, isValid): Promise
 *                                      load a real URL into the tab,
 *                                      unless isValid() has gone false
 *                                      by the time the load would start
 *     ensureFrame(tab): string|null    the tab frame's proxied-URL prefix,
 *                                      synchronously when possible (a POST
 *                                      form target cannot wait)
 *     reconnect(): Promise<void>       discard the current host and
 *                                      build a fresh controller (the
 *                                      transport connection is gone:
 *                                      an idle timeout, a network
 *                                      change); pages already open keep
 *                                      showing and need a reload to use
 *                                      the new controller
 *     connectionState(): string        'ready' when a controller has
 *                                      started, 'none' otherwise
 *   }
 *
 * One budget governs a controller start, wherever it is spent: loading the
 * host document, registering the worker, checking the wasm modules and
 * starting the controller all draw on CONTROLLER_TIMEOUT_MS, and the host
 * is handed what remains of it, so no stage can hang past the caller's
 * deadline. A host that fails - its document did not load, or the start
 * inside it failed or timed out and poisoned it - is discarded wholesale
 * and, while attempts and budget remain, the same call starts over on a
 * fresh host within the same deadline instead of reporting the failure
 * and leaving the retry to the next call. onHostLost, when given, is
 * called when a host whose controller had started is discarded: pages
 * already loaded through it are stranded on a controller that no longer
 * exists, which the shell has to tell the user about.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  /* The whole controller start, host document load included. The tab
   * manager's navigation chain timeout derives from this value. */
  var CONTROLLER_TIMEOUT_MS = 15000;
  /* The host document alone may not spend the whole budget: some of it
   * must remain for the controller start behind it. */
  var HOST_LOAD_TIMEOUT_MS = 10000;
  /* The host is given the budget minus this margin, so it can fail (and
   * poison itself) before the shell's own deadline discards it. */
  var HOST_BUDGET_MARGIN_MS = 1000;
  /* How many hosts one call may go through when the host it waited on is
   * discarded under it. The deadline bounds the total either way. */
  var MAX_HOST_ATTEMPTS = 3;
  /* Loading the transient document registerSW() registers through. */
  var REGISTER_FRAME_TIMEOUT_MS = 10000;

  /*
   * No powerful feature for the shell's own hidden documents (the
   * controller host and the transient registration document): every
   * Permissions-Policy feature the tab delegation names
   * (tab-manager.js TAB_ALLOW) is denied here, spelled out because the
   * injected shell document has no Permissions-Policy header for these
   * frames to inherit.
   */
  var DENY_ALLOW = [
    'accelerometer', 'ambient-light-sensor', 'attribution-reporting',
    'autoplay', 'bluetooth', 'browsing-topics', 'camera',
    'clipboard-read', 'clipboard-write', 'compute-pressure',
    'display-capture', 'encrypted-media', 'fullscreen', 'gamepad',
    'geolocation', 'gyroscope', 'hid', 'identity-credentials-get',
    'idle-detection', 'interest-cohort', 'join-ad-interest-group',
    'keyboard-map', 'local-fonts', 'magnetometer', 'microphone', 'midi',
    'otp-credentials', 'payment', 'picture-in-picture',
    'publickey-credentials-create', 'publickey-credentials-get',
    'run-ad-auction', 'screen-wake-lock', 'serial', 'shared-storage',
    'shared-storage-select-url', 'speaker-selection', 'storage-access',
    'usb', 'web-share', 'window-management', 'xr-spatial-tracking'
  ].map(function (feature) { return feature + " 'none'"; }).join('; ');

  function remaining(deadline) {
    return deadline - performance.now();
  }

  /* `promise`, rejected with `message` once `ms` passes. The timer is
   * cleared however the promise settles. */
  function withTimeout(promise, ms, message) {
    if (!(ms > 0)) return Promise.reject(new Error(message));
    var timer = null;
    return Promise.race([
      promise,
      new Promise(function (_resolve, reject) {
        timer = setTimeout(function () { reject(new Error(message)); }, ms);
      })
    ]).then(function (value) {
      clearTimeout(timer);
      return value;
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  function create(deps) {
    /* The current host: { frame, promise, settled, resolve, reject,
     * discarded, discardError, discard, timer, onLoad, onError }.
     * `promise` settles with { api, frame, state } once the host document
     * has loaded; `discarded` rejects if the host is dropped while a call
     * is waiting on it, so no waiter is left pending on a dead document. */
    var hostState = null;
    var hostGeneration = 0;
    var prefixes = new WeakMap(); // tab -> { prefix, generation }
    var registering = null; // shared registerSW() attempt

    /* The host document is gone or being replaced: every cached prefix
     * belongs to its controller and must not be handed out again. The
     * generation counter binds each cached prefix to its host. Only the
     * current host can be dropped: a stale frame's late failure must not
     * take down the host that replaced it. Waiters on the dropped host
     * are rejected at once instead of being left to their deadlines. */
    function dropHost(frame) {
      if (!hostState || frame !== hostState.frame) return;
      var state = hostState;
      hostState = null;
      hostGeneration++;
      prefixes = new WeakMap();
      clearTimeout(state.timer);
      frame.removeEventListener('load', state.onLoad);
      frame.removeEventListener('error', state.onError);
      if (frame.parentNode) frame.parentNode.removeChild(frame);
      if (!state.settled) {
        state.settled = true;
        state.reject(state.discardError);
      }
      state.discard(state.discardError);
      if (state.controllerReady && !state.deliberateDrop && deps.onHostLost) {
        try { deps.onHostLost(); } catch (err) { /* the notice must not break the drop */ }
      }
    }

    function cachedPrefix(tab) {
      var entry = prefixes.get(tab);
      return entry && entry.generation === hostGeneration ? entry.prefix : null;
    }

    function host(deadline) {
      if (hostState) return hostState.promise;
      var frame = document.createElement('iframe');
      var state = {
        frame: frame,
        settled: false,
        timer: null,
        discardError: new Error('Controller host was discarded')
      };
      state.promise = new Promise(function (resolve, reject) {
        state.resolve = resolve;
        state.reject = reject;
      });
      state.discarded = new Promise(function (_resolve, reject) {
        state.discard = reject;
      });
      /* Waiters race on `discarded` only while they wait; a drop nobody is
       * racing on must not surface as an unhandled rejection. */
      state.discarded.catch(function () {});
      function settle(fn, arg) {
        if (state.settled) return;
        state.settled = true;
        clearTimeout(state.timer);
        /* The load listener stays: a later load means the host document
         * was replaced (see onLoad). dropHost removes it. */
        frame.removeEventListener('error', state.onError);
        fn(arg);
      }
      state.onLoad = function () {
        if (state.settled) {
          /* The host document navigated or reloaded after starting: its
           * controller is gone, so drop it and let the next ensure()
           * build a fresh host. */
          dropHost(frame);
          return;
        }
        try {
          var api = frame.contentWindow.__yoroxyControllerHost;
          if (!api) throw new Error('Controller host did not start');
          settle(state.resolve, { api: api, frame: frame, state: state });
        } catch (err) {
          settle(state.reject, err);
        }
      };
      state.onError = function () {
        settle(state.reject, new Error('Controller host failed to load'));
      };
      var loadBudget = Math.min(HOST_LOAD_TIMEOUT_MS, remaining(deadline));
      state.timer = setTimeout(function () {
        settle(state.reject, new Error('Controller host load timed out'));
      }, Math.max(0, loadBudget));
      frame.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;border:0;visibility:hidden';
      frame.tabIndex = -1;
      frame.title = 'Proxy controller';
      frame.setAttribute('aria-hidden', 'true');
      frame.setAttribute('allow', DENY_ALLOW);
      frame.addEventListener('load', state.onLoad);
      frame.addEventListener('error', state.onError);
      frame.src = Y.url.abs('/internal/controller-host.html');
      hostState = state;
      document.body.appendChild(frame);
      /* A host that failed to load is discarded so the next call builds a
       * fresh one. Only when it is still the current host; a newer host
       * is not this failure's to drop. */
      state.promise.catch(function () { dropHost(frame); });
      return state.promise;
    }

    /*
     * Worker registration alone, for warming up before the first web
     * navigation needs the controller. No host document is created.
     *
     * Registering needs a real document: the injected shell runs in an
     * about:blank document, which has no service-worker client, so a
     * registration attempted from the shell document itself always fails
     * there. The window handed to the registrar is therefore the host
     * document's when a host exists, this document's when the shell is
     * the real container page, and otherwise a transient hidden New Tab
     * document's (a real page whose policy allows registering), removed
     * once the registration settles.
     */
    function registerSW() {
      if (registering) return registering;
      var attempt;
      var hostWin;
      try {
        hostWin = hostState && hostState.frame.contentWindow;
        if (hostWin && !hostWin.__yoroxyControllerHost) hostWin = null;
      } catch (err) {
        hostWin = null;
      }
      if (hostWin) {
        attempt = Y.sw.register(hostWin);
      } else if (global.location.pathname === '/container.html') {
        attempt = Y.sw.register(global);
      } else {
        attempt = registerViaTransientFrame();
      }
      registering = attempt.then(function () {}, function (err) {
        registering = null;
        throw err;
      });
      /* A settled attempt is not shared with later callers: the next call
       * registers again and re-checks the worker, as in sw-register.js. */
      registering.then(function () { registering = null; }, function () {});
      return registering;
    }

    function registerViaTransientFrame() {
      return new Promise(function (resolve, reject) {
        if (!document.body) {
          reject(new Error('No document to register the service worker from'));
          return;
        }
        var frame = document.createElement('iframe');
        var settled = false;
        var timer = setTimeout(function () {
          settle(reject, new Error('Service worker registration document timed out'));
        }, REGISTER_FRAME_TIMEOUT_MS);
        function settle(fn, arg) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          frame.removeEventListener('load', onLoad);
          frame.removeEventListener('error', onError);
          if (frame.parentNode) frame.parentNode.removeChild(frame);
          fn(arg);
        }
        function onLoad() {
          var win = null;
          try { win = frame.contentWindow; } catch (err) { /* settle below */ }
          if (!win) {
            settle(reject, new Error('Service worker registration document failed'));
            return;
          }
          /* The frame stays until the registration settles: removing its
           * document first could take the registration's waiters with it. */
          Y.sw.register(win).then(function () { settle(resolve); }, function (err) {
            settle(reject, err);
          });
        }
        function onError() {
          settle(reject, new Error('Service worker registration document failed to load'));
        }
        frame.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;border:0;visibility:hidden';
        frame.tabIndex = -1;
        frame.title = 'Service worker registration';
        frame.setAttribute('aria-hidden', 'true');
        frame.setAttribute('allow', DENY_ALLOW);
        frame.addEventListener('load', onLoad);
        frame.addEventListener('error', onError);
        frame.src = Y.url.abs('/internal/newtab.html');
        document.body.appendChild(frame);
      });
    }

    /*
     * One attempt at `work(hostRef)` against the current host, under the
     * shared deadline. Every way an attempt can lose its host - discarded
     * under it, replaced, the host document failing to load, or the work
     * itself failing or timing out inside the host (which poisons that
     * document) - discards the host and, while attempts remain and enough
     * of the budget is left to hand a fresh host, starts over on a fresh
     * host within the same deadline. Only when attempts or budget run out
     * is the failure reported. A successful retry is this call's success.
     */
    function attempt(deadline, attemptsLeft, work) {
      return withTimeout(host(deadline), remaining(deadline),
        'Controller host load timed out').then(function (hostRef) {
        if (hostRef.state !== hostState) {
          /* The host this call waited on was already replaced: start over
           * against the current one instead of using a dead document. */
          if (attemptsLeft > 1) return attempt(deadline, attemptsLeft - 1, work);
          throw new Error('Controller host was replaced while starting');
        }
        var budget = remaining(deadline) - HOST_BUDGET_MARGIN_MS;
        if (budget <= 0) {
          dropHost(hostRef.frame);
          throw new Error('Controller start timed out');
        }
        return withTimeout(
          Promise.race([work(hostRef, budget), hostRef.state.discarded]),
          remaining(deadline), 'Controller start timed out'
        ).then(function (value) {
          if (hostRef.state !== hostState) {
            /* Discarded after the work reported success: its controller
             * is gone, so the result cannot be trusted. Retry on the
             * current host within the same deadline. */
            if (attemptsLeft > 1 && remaining(deadline) > HOST_BUDGET_MARGIN_MS) {
              return attempt(deadline, attemptsLeft - 1, work);
            }
            throw new Error('Controller host was replaced while starting');
          }
          hostRef.state.controllerReady = true;
          return value;
        }, function (err) {
          /* A host that failed to start is poisoned (its wasm modules
           * cannot be retried in place), and a start that timed out has
           * poisoned it the same way: discard the whole iframe. Only
           * when it is still the current host; a newer host is not this
           * failure's to drop. With attempts and budget left, the call
           * retries on a fresh host instead of failing. */
          dropHost(hostRef.frame);
          if (attemptsLeft > 1 && remaining(deadline) > HOST_BUDGET_MARGIN_MS) {
            return attempt(deadline, attemptsLeft - 1, work);
          }
          throw err;
        });
      }, function (err) {
        /* The host load itself failed or timed out; host() has already
         * discarded that frame. With attempts and budget left, the call
         * retries on a fresh host within the same deadline. */
        if (attemptsLeft > 1 && remaining(deadline) > HOST_BUDGET_MARGIN_MS) {
          return attempt(deadline, attemptsLeft - 1, work);
        }
        throw err;
      });
    }

    function ensure() {
      var deadline = performance.now() + CONTROLLER_TIMEOUT_MS;
      return attempt(deadline, MAX_HOST_ATTEMPTS, function (hostRef, budget) {
        return hostRef.api.ensure(budget);
      }).then(function () {});
    }

    function navigate(tab, url, isValid) {
      var deadline = performance.now() + CONTROLLER_TIMEOUT_MS;
      return attempt(deadline, MAX_HOST_ATTEMPTS, function (hostRef, budget) {
        var generation = hostGeneration;
        /* A navigation the caller has already superseded does not even
         * wait for the controller, let alone load. */
        if (isValid && !isValid()) return null;
        return hostRef.api.navigate(tab.iframe, url, deps.getShell, isValid, budget)
          .then(function () {
            var prefix = hostRef.api.ensureFrame(tab.iframe, deps.getShell);
            if (prefix && generation === hostGeneration) {
              prefixes.set(tab, { prefix: prefix, generation: generation });
            }
          });
      }).catch(function (err) {
        prefixes.delete(tab);
        throw err;
      });
    }

    function ensureFrame(tab) {
      var known = cachedPrefix(tab);
      var state = hostState;
      if (!state) return null;
      var api;
      try {
        api = state.frame.contentWindow &&
          state.frame.contentWindow.__yoroxyControllerHost;
      } catch (err) {
        api = null;
      }
      if (!api) {
        /* The host document is gone or was replaced without a load event
         * the shell saw: a cached prefix belongs to a dead controller
         * and must not be handed out. Discard the host and report no
         * prefix, so the caller abandons the load it was planning. */
        if (known) dropHost(state.frame);
        return null;
      }
      try {
        if (api.isPoisoned && api.isPoisoned()) {
          /* Poisoned after the prefix was cached (or before any prefix):
           * the cached prefix would route into a dead controller. */
          dropHost(state.frame);
          return null;
        }
        /* Frames are keyed by the iframe element in the host, so a pooled
         * iframe reused for a new tab reuses its existing frame (and the
         * prefix cached here is per tab record, not per element). A
         * cached prefix is verified against the live host on every use,
         * not trusted on its own. */
        var prefix = api.ensureFrame(tab.iframe, deps.getShell);
        if (!prefix) {
          /* No prefix from a host that already produced one means its
           * controller is gone; without a cached prefix the controller
           * may simply not be ready yet, which is not a failure. */
          if (known) dropHost(state.frame);
          return null;
        }
        prefixes.set(tab, { prefix: prefix, generation: hostGeneration });
        return prefix;
      } catch (err) {
        if (known) dropHost(state.frame);
        return null;
      }
    }

    function reconnect() {
      if (hostState) {
        hostState.deliberateDrop = true;
        dropHost(hostState.frame);
      }
      return ensure();
    }

    function connectionState() {
      return hostState && hostState.controllerReady ? 'ready' : 'none';
    }

    return { registerSW: registerSW, ensure: ensure, navigate: navigate, ensureFrame: ensureFrame, reconnect: reconnect, connectionState: connectionState };
  }

  Y.containerScramjet = { create: create, CONTROLLER_TIMEOUT_MS: CONTROLLER_TIMEOUT_MS };
})(window);
