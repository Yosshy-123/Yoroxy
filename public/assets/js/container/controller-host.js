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
 *   ensure(): Promise<void>                register the worker, build the
 *                                          controller and transport, once
 *   navigate(iframe, url, getShell, isValid)
 *                                          load a real URL into the tab,
 *                                          unless isValid() has gone false
 *                                          by the time the load would start
 *   ensureFrame(iframe, getShell): string  the tab frame's URL prefix,
 *                                          creating the frame synchronously
 *                                          when the controller exists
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
 * document sound. ensure() then rejects, and the shell discards the whole
 * host iframe and builds a fresh one (container-scramjet.js).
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

  /* Resolves once the libcurl module is ready, rejects if it aborted. */
  function libcurlReady(transport) {
    if (poisoned) return Promise.reject(poisoned);
    if (global.__yoroxyLibcurlState === 'loaded' || (transport && transport.ready)) {
      return Promise.resolve();
    }
    if (global.__yoroxyLibcurlState === 'aborted') {
      return Promise.reject(poison(new Error('libcurl failed to load')));
    }
    return new Promise(function (resolve, reject) {
      var timer = setInterval(function () {
        if (global.__yoroxyLibcurlState === 'loaded' || (transport && transport.ready)) {
          clearInterval(timer);
          resolve();
        } else if (global.__yoroxyLibcurlState === 'aborted') {
          clearInterval(timer);
          reject(poison(new Error('libcurl failed to load')));
        }
      }, 50);
      libcurlWaiters.push({
        resolve: function () { clearInterval(timer); resolve(); },
        reject: function (err) { clearInterval(timer); reject(err); }
      });
    });
  }

  /* Both wasm modules are fetched by their libraries without checking
   * the HTTP status, so an error page would be handed to the compiler
   * and poison the document silently. Fetch them here first and check
   * the status and the wasm magic; the libraries' own fetches then hit
   * the HTTP cache. */
  function checkWasm(path) {
    return fetch(path, { credentials: 'same-origin' }).then(function (res) {
      if (!res.ok) throw new Error('Failed to load ' + path + ': HTTP ' + res.status);
      return res.arrayBuffer();
    }).then(function (buf) {
      var head = new Uint8Array(buf.slice(0, 4));
      if (head.length < 4 || head[0] !== 0x00 || head[1] !== 0x61 ||
          head[2] !== 0x73 || head[3] !== 0x6d) {
        throw new Error('Failed to load ' + path + ': not a wasm module');
      }
    });
  }

  var ENSURE_TIMEOUT_MS = 15000;

  function ensure() {
    if (poisoned) return Promise.reject(poisoned);
    if (controller) return Promise.resolve();
    if (ensuring) return ensuring;
    var transport = null;
    var created = null;
    ensuring = Promise.all([
      Y.sw.register(),
      checkWasm(new URL('/scramjet/scramjet.wasm', document.baseURI).pathname),
      checkWasm(new URL('/scramjet/libcurl.wasm', document.baseURI).pathname)
    ]).then(function (results) {
      var registration = results[0];
      var worker = registration && (registration.active || registration.waiting || registration.installing);
      if (!worker) throw new Error('No service worker instance');
      transport = new global.LibcurlTransport.LibcurlClient({ wisp: wispUrl() });
      created = new global.$scramjetController.Controller({
        serviceworker: worker,
        transport: transport,
        config: {
          prefix: C.PROXY_PREFIX,
          scramjetPath: new URL('/scramjet/scramjet.js', document.baseURI).pathname,
          injectPath: new URL('/scramjet/controller.inject.js', document.baseURI).pathname,
          wasmPath: new URL('/scramjet/scramjet.wasm', document.baseURI).pathname
        }
      });
      return Promise.race([
        Promise.all([created.wait(), libcurlReady(transport)]),
        new Promise(function (resolve, reject) {
          setTimeout(function () {
            reject(new Error('Controller start timed out'));
          }, ENSURE_TIMEOUT_MS);
        })
      ]);
    }).then(function () {
      if (poisoned) throw poisoned;
      controller = created;
      ensuring = null;
    }, function (err) {
      /* No in-place retry: a half-built controller / transport cannot be
       * torn down reliably, so the document is poisoned and the shell
       * replaces the host iframe wholesale. */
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

  function navigate(iframe, url, getShell, isValid) {
    return ensure().then(function () {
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

  Object.defineProperty(global, '__yoroxyControllerHost', {
    value: Object.freeze({ ensure: ensure, navigate: navigate, ensureFrame: ensureFrame }),
    writable: false,
    configurable: false,
    enumerable: false
  });
})(window);
