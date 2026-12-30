/*
 * The Scramjet controller, hosted in internal/controller-host.html.
 *
 * One controller per shell window, one frame per tab iframe. Proxied
 * requests are routed by the service worker back to this document's
 * controller, which fetches them through the libcurl transport over the
 * Wisp WebSocket (/wisp/). A proxied page therefore only works while the
 * shell window (and this host inside it) is alive.
 *
 * The shell calls window.__yoroxyControllerHost same-origin:
 *   ensure(budgetMs): Promise<void>        register the worker, build the
 *                                          controller and transport, once,
 *                                          within the caller's budget
 *   navigate(iframe, url, getShell, isValid, budgetMs)
 *                                          load a real URL into the tab,
 *                                          unless isValid() has gone false
 *                                          by the time the load would start
 *   ensureFrame(iframe, getShell): string  the tab frame's URL prefix,
 *                                          creating the frame synchronously
 *                                          when the controller exists
 *   fetchProxied(path, signal): Promise  fetch a proxied address from
 *                                          this document, which the
 *                                          worker controls
 *   deleteCookies(host): Promise<number>   delete the host's cookies
 *                                          from the controller, or
 *                                          every site's with no host;
 *                                          the controller is started
 *                                          first when it has not, so
 *                                          the deletion propagates to
 *                                          open pages and other shell
 *                                          windows either way; the
 *                                          host's interacted origins
 *                                          (the autoplay allowance)
 *                                          are forgotten with them
 *   dumpState(): object|null               the cookie jar and the
 *                                          interacted origins, for the
 *                                          shell to hand to the next
 *                                          host document when this one
 *                                          is discarded; the seeded
 *                                          state while no controller
 *                                          has started, null with
 *                                          neither
 *   seedState(state)                       take a previous host's
 *                                          dumped state: applied to
 *                                          the controller as it is
 *                                          built, before ensure()
 *                                          answers, or at once when
 *                                          it already stands
 *   isPoisoned(): boolean                  this document can no longer serve
 * getShell() returns the shell bridge object (bridge-proxy.js) for the
 * patch plugin; it is called in the shell realm.
 *
 * Frames are keyed by the tab's iframe element: navigating the same
 * element again (a pooled element reused for a new tab) reuses its frame
 * instead of creating another one.
 *
 * A failed wasm load poisons this document: the libcurl module starts
 * loading with its script and cannot be retried in place, and neither
 * library offers a teardown that would make a second attempt in the same
 * document sound. ensure() then rejects - as it does when the caller's
 * budget runs out mid-start, which poisons the document the same way -
 * and the shell discards the whole host iframe and, while its attempts
 * and budget remain, retries the same call on a fresh host document
 * (container-scramjet.js). Nothing in this document is retried in place.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  /* The vendored files' content-hash URLs (vendored-urls.js, generated
   * by the asset build): every load below - the check, the controller's
   * own fetches, the scripts injected into proxied pages - names the
   * same hashed URL, so the server answers each immutable and a repeat
   * load is a cache hit with no revalidation request. */
  var V = Y.vendoredUrls;

  var controller = null;
  var ensuring = null;
  /* The shared start's deadline, on the monotonic clock: a later
   * caller with more budget left extends it (see ensure). */
  var ensuringDeadline = 0;
  var poisoned = null; // Error once this document can no longer serve
  var frames = new WeakMap(); // tab iframe -> Scramjet frame
  /* A previous host document's cookie jar and interacted
   * origins, seeded by the shell as this document loads and
   * applied to the controller as it is built (see dumpState /
   * seedState in the header). */
  var seededState = null;

  function applyState(state) {
    try {
      if (typeof state.cookies === 'string') {
        controller.cookieJar.load(state.cookies);
      }
    } catch (err) { /* the jar stands as it was */ }
    try {
      if (Y.seedInteractedOrigins) {
        Y.seedInteractedOrigins(state.interactedOrigins);
      }
    } catch (err) { /* the allowance stands as it was */ }
  }

  function dumpState() {
    if (controller) {
      return {
        cookies: controller.cookieJar.dump(),
        interactedOrigins: Y.dumpInteractedOrigins
          ? Y.dumpInteractedOrigins() : []
      };
    }
    return seededState;
  }

  function seedState(state) {
    if (!state || typeof state !== 'object') return;
    if (controller) applyState(state);
    else seededState = state;
  }

  function wispUrl() {
    var base = new URL('/', document.baseURI);
    base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    base.pathname = C.WISP_PATH;
    return base.href;
  }

  function poison(err) {
    if (!poisoned) {
      poisoned = err instanceof Error ? err : new Error(String(err || 'Controller host failed'));
    }
    return poisoned;
  }

  /* The libcurl module reports a failed wasm load (fetch, compile or
   * instantiation) as a libcurl_abort event on the document; its client
   * init() only ever waits for success, so without this the failure would
   * surface as a bare timeout and every retry would wait on a module that
   * will never load. */
  var libcurlWaiters = [];
  /* The module starts loading with its script, well before ensure()
   * runs, and the load event can fire before this script registers its
   * listener (the browser may yield between the two script tags), so
   * the event alone is not a reliable signal. The module also records
   * its state on __yoroxyLibcurlState (see the libcurl patch in
   * vendor/scramjet/UPSTREAM.md), which libcurlReady() checks and
   * polls. (transport.ready is no substitute: it only turns true when
   * the transport's init() runs, on first fetch.) */
  document.addEventListener('libcurl_abort', function (ev) {
    var err = poison(new Error('libcurl failed to load: ' + (ev && ev.detail)));
    libcurlWaiters.splice(0).forEach(function (w) { w.reject(err); });
  });
  document.addEventListener('libcurl_load', function () {
    libcurlWaiters.splice(0).forEach(function (w) { w.resolve(); });
  });

  /*
   * Resolves once the libcurl module is ready, rejects if it aborted or
   * the ensure deadline passes first (`remaining` reads it, so a
   * caller extending the shared start extends this wait too).
   * However it settles, the poll and the waiter are removed: a wait
   * that gave up must not keep polling, or stay queued for a load
   * event that may never come.
   */
  function libcurlReady(transport, remaining) {
    if (poisoned) return Promise.reject(poisoned);
    if (global.__yoroxyLibcurlState === 'loaded' || (transport && transport.ready)) {
      return Promise.resolve();
    }
    if (global.__yoroxyLibcurlState === 'aborted') {
      return Promise.reject(poison(new Error('libcurl failed to load')));
    }
    return new Promise(function (resolve, reject) {
      var settled = false;
      var poll = null;
      var deadline = null;
      var waiter = {
        resolve: function () { settle(resolve); },
        reject: function (err) { settle(reject, err); }
      };
      function settle(fn, arg) {
        if (settled) return;
        settled = true;
        clearInterval(poll);
        clearTimeout(deadline);
        var at = libcurlWaiters.indexOf(waiter);
        if (at !== -1) libcurlWaiters.splice(at, 1);
        fn(arg);
      }
      poll = setInterval(function () {
        if (global.__yoroxyLibcurlState === 'loaded' || (transport && transport.ready)) {
          settle(resolve);
        } else if (global.__yoroxyLibcurlState === 'aborted') {
          settle(reject, poison(new Error('libcurl failed to load')));
        }
      }, 50);
      (function armDeadline() {
        var ms = remaining();
        deadline = setTimeout(function () {
          if (remaining() > 0) { armDeadline(); return; }
          settle(reject, new Error('libcurl load timed out'));
        }, Math.max(0, ms));
      })();
      libcurlWaiters.push(waiter);
    });
  }

  /* The Scramjet wasm module is fetched by the controller without
   * checking the HTTP status, so an error page would be handed to it
   * as the module and poison the document silently. Fetch it here
   * first and check the status and the wasm magic; the controller's
   * own fetches of the same hashed URL then hit the HTTP cache. The
   * libcurl module needs no such check: it starts loading with its
   * script, before ensure() runs, and its failure is the abort event
   * and state libcurlReady() already judges - a check here would only
   * fetch the module a second time. The fetch carries the ensure
   * budget as its deadline: a stalled response is aborted instead of
   * holding the start open. */
  function checkWasm(path, remaining) {
    var abort = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = null;
    var work = fetch(path, {
      credentials: 'same-origin',
      signal: abort ? abort.signal : undefined
    }).then(function (res) {
      if (!res.ok) throw new Error('Failed to load ' + path + ': HTTP ' + res.status);
      return res.arrayBuffer();
    }).then(function (buf) {
      var head = new Uint8Array(buf.slice(0, 4));
      if (head.length < 4 || head[0] !== 0x00 || head[1] !== 0x61 ||
          head[2] !== 0x73 || head[3] !== 0x6d) {
        throw new Error('Failed to load ' + path + ': not a wasm module');
      }
    });
    return Promise.race([
      work,
      new Promise(function (_resolve, reject) {
        (function armDeadline() {
          timer = setTimeout(function () {
            if (remaining() > 0) { armDeadline(); return; }
            if (abort) abort.abort();
            reject(new Error('Failed to load ' + path + ': timed out'));
          }, Math.max(0, remaining()));
        })();
      })
    ]).then(function (value) {
      clearTimeout(timer);
      return value;
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  /*
   * The budget ensure() runs under when the shell passes none (a direct
   * call). The shell owns the budget in normal use and passes what remains
   * of it (container-scramjet.js), so the two sides share one deadline
   * instead of stacking independent timeouts.
   */
  var DEFAULT_ENSURE_BUDGET_MS = 14000;

  function ensure(budgetMs) {
    if (poisoned) return Promise.reject(poisoned);
    if (controller) {
      /* The worker can be gone from under a started controller
       * (unregistered, its registration cleared): proxied loads
       * then reach the server unintercepted and land on the
       * error page, whose retry would loop through this same
       * ensure() without ever re-registering. Checking the
       * registration here, and poisoning this document when it
       * is gone, makes the shell discard the host and start a
       * fresh one, which registers the worker again. A
       * registration still holding a worker - installing,
       * waiting or active - stands. */
      var sw = global.navigator && global.navigator.serviceWorker;
      if (!sw || !sw.getRegistration) {
        return Promise.reject(poison(
          new Error('Service workers are not available')));
      }
      return sw.getRegistration(new URL('/', document.baseURI).href)
        .then(function (registration) {
          if (poisoned) throw poisoned;
          if (registration && (registration.active ||
              registration.waiting || registration.installing)) {
            return undefined;
          }
          throw poison(new Error('Service worker registration is gone'));
        }, function (err) {
          throw poison(err);
        });
    }
    var budget = budgetMs > 0 ? budgetMs : DEFAULT_ENSURE_BUDGET_MS;
    var callerDeadline = performance.now() + budget;
    if (ensuring) {
      /* One start is shared, but each caller's budget still
       * binds that caller: a caller with more left extends the
       * shared deadline (the stages read it as they run), and a
       * caller with less is answered at its own deadline without
       * poisoning the start the other callers are waiting on. */
      if (callerDeadline > ensuringDeadline) {
        ensuringDeadline = callerDeadline;
      }
      if (callerDeadline >= ensuringDeadline) return ensuring;
      return Promise.race([
        ensuring,
        new Promise(function (_resolve, reject) {
          setTimeout(function () {
            reject(new Error('Controller start timed out'));
          }, Math.max(0, callerDeadline - performance.now()));
        })
      ]);
    }
    ensuringDeadline = callerDeadline;
    function remaining() {
      return Math.max(0, ensuringDeadline - performance.now());
    }
    var transport = null;
    var created = null;
    /* Every stage runs under the one deadline: worker registration, the
     * wasm checks and the controller / transport start. A stage that
     * stalls therefore fails the whole start, and the shell replaces this
     * document, instead of the start hanging past every caller's budget. */
    var work = Promise.all([
      Y.sw.register(),
      checkWasm(V.scramjetWasm, remaining)
    ]).then(function (results) {
      if (poisoned) throw poisoned;
      var registration = results[0];
      var worker = registration && (registration.active || registration.waiting || registration.installing);
      if (!worker) throw new Error('No service worker instance');
      transport = new global.LibcurlTransport.LibcurlClient({ wisp: wispUrl() });
      created = new global.$scramjetController.Controller({
        serviceworker: worker,
        transport: transport,
        config: {
          prefix: C.PROXY_PREFIX,
          codec: Y.urlCodec,
          scramjetPath: V.scramjet,
          injectPath: V.inject,
          wasmPath: V.scramjetWasm,
          virtualWasmPath: V.virtualWasm
        },
        /* The injected scripts' names as a proxied page would see them
         * in performance entries and stack traces, hashed query and
         * all: the controller's own masked-files list names the
         * unhashed forms, which no longer suffix-match. Every script
         * the inject list loads into the page is named, the Scramjet
         * bundle itself included, so none of them stands in the
         * page's resource timing or stack traces. cleanErrors makes
         * a stack trace name the real address of a page script and
         * drop the injected scripts' frames, instead of naming the
         * proxied address with this shell's controller and frame
         * ids in it, which two sites in one tab could correlate. */
        scramjetConfig: {
          maskedfiles: [V.scramjet, V.inject, V.virtualWasm],
          flags: { cleanErrors: true }
        }
      });
      return Promise.all([created.wait(), libcurlReady(transport, remaining)])
        .then(function () {
          /* The transport's session is built now, in the prewarm's
           * idle time, instead of inside the first proxied fetch:
           * init() opens no connection (the Wisp WebSocket is
           * created by the first stream), so an unused shell holds
           * no socket and a stopped server changes nothing here.
           * A failure is not this start's failure: it is swallowed
           * and the first fetch retries init() exactly as it does
           * when no prewarm ran, instead of poisoning this
           * document for a stage the fetch path can retry. */
          if (transport.ready) return undefined;
          return transport.init().catch(function () { /* retried on first fetch */ });
        });
    });
    var timer = null;
    ensuring = Promise.race([
      work,
      new Promise(function (_resolve, reject) {
        (function armDeadline() {
          timer = setTimeout(function () {
            if (remaining() > 0) { armDeadline(); return; }
            reject(new Error('Controller start timed out'));
          }, Math.max(0, remaining()));
        })();
      })
    ]).then(function () {
      clearTimeout(timer);
      if (poisoned) throw poisoned;
      controller = created;
      /* The previous host's cookies and interacted origins,
       * in place before ensure() answers: the first load or
       * deletion through this controller already sees them. */
      if (seededState) {
        var carried = seededState;
        seededState = null;
        applyState(carried);
      }
      ensuring = null;
      ensuringDeadline = 0;
    }, function (err) {
      clearTimeout(timer);
      /* No in-place retry: a half-built controller / transport cannot be
       * torn down reliably, so the document is poisoned and the shell
       * replaces the host iframe wholesale. Work still running behind a
       * timeout finds the document poisoned and builds nothing further
       * that could be handed out. */
      ensuring = null;
      ensuringDeadline = 0;
      throw poison(err);
    });
    return ensuring;
  }

  function frameFor(iframe, getShell) {
    var frame = frames.get(iframe);
    if (!frame) {
      frame = controller.createFrame(iframe, {
        plugins: [Y.createScramjetPatchPlugin(getShell)]
      });
      frames.set(iframe, frame);
    }
    return frame;
  }

  function navigate(iframe, url, getShell, isValid, budgetMs, initiatorOrigin, referrer, onFrame) {
    return ensure(budgetMs).then(function () {
      /* The document may have been poisoned after the controller started
       * (the transport module aborting): loading through it would strand
       * the tab on a dead controller, so fail and let the shell replace
       * this host instead. */
      if (poisoned) throw poisoned;
      /* The caller may have moved on while the controller started (Stop,
       * Reload, a newer navigation, the tab closing): a stale load must
       * not overwrite whatever replaced it. */
      if (isValid && !isValid()) return;
      var frame = frameFor(iframe, getShell);
      /* The shell moves the tab's session storage into this
       * frame's namespace before the load starts under it
       * (container-scramjet.js adoptSession). */
      if (onFrame) {
        try { onFrame(frame.prefix); } catch (err) { /* the load stands */ }
      }
      frame.go(url, initiatorOrigin, referrer);
    });
  }

  function ensureFrame(iframe, getShell) {
    if (!controller || poisoned) return null;
    return frameFor(iframe, getShell).prefix;
  }

  function deleteCookies(host) {
    /* Started first when it has not: a deletion that only ran
     * when this window's controller happened to be up left the
     * cookies standing in open pages and other shell windows,
     * and reported 0 for it. Starting it makes the propagation
     * reach them either way; a start that fails rejects, and
     * the caller reports the failure instead of zero. */
    return ensure().then(function () {
      /* The autoplay allowance the shell remembers for the site
       * is site data too: left standing, it would say the user
       * had visited a site whose data was just deleted. */
      if (Y.forgetInteractedOrigins) Y.forgetInteractedOrigins(host);
      return host ? controller.deleteCookiesForHost(host)
        : controller.deleteAllCookies();
    });
  }

  /* Fetches a proxied address from this document, which the
   * worker controls, for the shell's favicon fetch: the shell
   * document in the launcher's about:blank window is not
   * controlled, so its own fetch of a proxied address is answered
   * by the server instead of the worker. Only proxied addresses
   * are fetched, never a plain one. */
  function fetchProxied(path, signal, credentials) {
    if (poisoned || typeof path !== 'string' ||
        path.indexOf(C.PROXY_PREFIX) !== 0) {
      return Promise.reject(new Error('not a proxied address'));
    }
    return global.fetch(path, {
      signal: signal || undefined,
      credentials: credentials === 'include' ? 'include' : undefined
    });
  }

  function isPoisoned() {
    return !!poisoned;
  }

  Object.defineProperty(global, '__yoroxyControllerHost', {
    value: Object.freeze({
      ensure: ensure, navigate: navigate, ensureFrame: ensureFrame,
      fetchProxied: fetchProxied,
      deleteCookies: deleteCookies, isPoisoned: isPoisoned,
      dumpState: dumpState, seedState: seedState
    }),
    writable: false,
    configurable: false,
    enumerable: false
  });
})(window);
