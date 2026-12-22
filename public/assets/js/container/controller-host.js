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

  var controller = null;
  var ensuring = null;
  var poisoned = null; // Error once this document can no longer serve
  var frames = new WeakMap(); // tab iframe -> Scramjet frame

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
   * `timeoutMs` passes first. However it settles, the poll and the waiter
   * are removed: a wait that gave up must not keep polling, or stay queued
   * for a load event that may never come.
   */
  function libcurlReady(transport, timeoutMs) {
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
      if (timeoutMs > 0) {
        deadline = setTimeout(function () {
          settle(reject, new Error('libcurl load timed out'));
        }, timeoutMs);
      }
      libcurlWaiters.push(waiter);
    });
  }

  /* Both wasm modules are fetched by their libraries without checking
   * the HTTP status, so an error page would be handed to the compiler
   * and poison the document silently. Fetch them here first and check
   * the status and the wasm magic; the libraries' own fetches then hit
   * the HTTP cache. The fetch carries the ensure budget as its deadline:
   * a stalled response is aborted instead of holding the start open. */
  function checkWasm(path, timeoutMs) {
    var abort = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = null;
    var work = fetch(path, {
      credentials: 'same-origin',
      signal: abort ? abort.signal : undefined
    }).then(function (res) {
      if (!res.ok) throw new Error('Failed to load ' + path + ': HTTP ' + res.status);
      /* Read only the magic, then cancel: downloading the whole module
       * here just to check four bytes doubled the transfer, since the
       * library fetches it again itself. */
      if (!res.body || !res.body.getReader) return res.arrayBuffer();
      var reader = res.body.getReader();
      return reader.read().then(function (chunk) {
        try { reader.cancel(); } catch (err) { /* already closed */ }
        return chunk.value || new Uint8Array(0);
      });
    }).then(function (buf) {
      var head = new Uint8Array(buf.slice(0, 4));
      if (head.length < 4 || head[0] !== 0x00 || head[1] !== 0x61 ||
          head[2] !== 0x73 || head[3] !== 0x6d) {
        throw new Error('Failed to load ' + path + ': not a wasm module');
      }
    });
    if (!(timeoutMs > 0)) return work;
    return Promise.race([
      work,
      new Promise(function (_resolve, reject) {
        timer = setTimeout(function () {
          if (abort) abort.abort();
          reject(new Error('Failed to load ' + path + ': timed out'));
        }, timeoutMs);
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
    if (controller) return Promise.resolve();
    if (ensuring) return ensuring;
    var budget = budgetMs > 0 ? budgetMs : DEFAULT_ENSURE_BUDGET_MS;
    var deadline = performance.now() + budget;
    function remaining() {
      return Math.max(0, deadline - performance.now());
    }
    var transport = null;
    var created = null;
    /* Every stage runs under the one deadline: worker registration, the
     * wasm checks and the controller / transport start. A stage that
     * stalls therefore fails the whole start, and the shell replaces this
     * document, instead of the start hanging past every caller's budget. */
    var work = Promise.all([
      Y.sw.register(),
      checkWasm(new URL('/scramjet/scramjet.wasm', document.baseURI).pathname, budget),
      checkWasm(new URL('/scramjet/libcurl.wasm', document.baseURI).pathname, budget)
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
          scramjetPath: new URL('/scramjet/scramjet.js', document.baseURI).pathname,
          injectPath: new URL('/scramjet/controller.inject.js', document.baseURI).pathname,
          wasmPath: new URL('/scramjet/scramjet.wasm', document.baseURI).pathname
        }
      });
      return Promise.all([created.wait(), libcurlReady(transport, remaining())]);
    });
    var timer = null;
    ensuring = Promise.race([
      work,
      new Promise(function (_resolve, reject) {
        timer = setTimeout(function () {
          reject(new Error('Controller start timed out'));
        }, budget);
      })
    ]).then(function () {
      clearTimeout(timer);
      if (poisoned) throw poisoned;
      controller = created;
      ensuring = null;
    }, function (err) {
      clearTimeout(timer);
      /* No in-place retry: a half-built controller / transport cannot be
       * torn down reliably, so the document is poisoned and the shell
       * replaces the host iframe wholesale. Work still running behind a
       * timeout finds the document poisoned and builds nothing further
       * that could be handed out. */
      ensuring = null;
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

  function navigate(iframe, url, getShell, isValid, budgetMs) {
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
      frameFor(iframe, getShell).go(url);
    });
  }

  function ensureFrame(iframe, getShell) {
    if (!controller || poisoned) return null;
    return frameFor(iframe, getShell).prefix;
  }

  function isPoisoned() {
    return !!poisoned;
  }

  Object.defineProperty(global, '__yoroxyControllerHost', {
    value: Object.freeze({
      ensure: ensure, navigate: navigate, ensureFrame: ensureFrame, isPoisoned: isPoisoned
    }),
    writable: false,
    configurable: false,
    enumerable: false
  });
})(window);
