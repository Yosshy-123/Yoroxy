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
 *   navigate(iframe, url, getShell)        load a real URL into the tab
 *   ensureFrame(iframe, getShell): string  the tab frame's URL prefix,
 *                                          creating the frame synchronously
 *                                          when the controller exists
 * getShell() returns the shell bridge object (bridge-proxy.js) for the
 * patch plugin; it is called in the shell realm.
 *
 * Frames are keyed by the tab's iframe element: navigating the same
 * element again (a pooled element reused for a new tab) reuses its frame
 * instead of creating another one.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

  var controller = null;
  var ensuring = null;
  var frames = new WeakMap(); // tab iframe -> Scramjet frame

  function wispUrl() {
    var base = new URL('/', document.baseURI);
    base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    base.pathname = C.WISP_PATH;
    return base.href;
  }

  /* Best-effort teardown of a half-built controller / transport after a
   * failed ensure(), so a retry starts clean instead of stacking another
   * transport (and its Wisp connection) on top of the failed one. Neither
   * library exposes a documented close; call one if it exists. */
  function dispose(obj) {
    if (!obj) return;
    ['destroy', 'disconnect', 'close'].forEach(function (name) {
      try {
        if (typeof obj[name] === 'function') obj[name]();
      } catch (err) { /* ignore */ }
    });
  }

  var ENSURE_TIMEOUT_MS = 15000;

  function ensure() {
    if (controller) return Promise.resolve();
    if (ensuring) return ensuring;
    var transport = null;
    var created = null;
    ensuring = Y.sw.register().then(function (registration) {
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
        created.wait(),
        new Promise(function (resolve, reject) {
          setTimeout(function () {
            reject(new Error('Controller start timed out'));
          }, ENSURE_TIMEOUT_MS);
        })
      ]);
    }).then(function () {
      controller = created;
      ensuring = null;
    }, function (err) {
      dispose(created);
      dispose(transport);
      created = null;
      transport = null;
      ensuring = null;
      throw err;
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

  function navigate(iframe, url, getShell) {
    return ensure().then(function () {
      frameFor(iframe, getShell).go(url);
    });
  }

  function ensureFrame(iframe, getShell) {
    if (!controller) return null;
    return frameFor(iframe, getShell).prefix;
  }

  Object.defineProperty(global, '__yoroxyControllerHost', {
    value: Object.freeze({ ensure: ensure, navigate: navigate, ensureFrame: ensureFrame }),
    writable: false,
    configurable: false,
    enumerable: false
  });
})(window);
