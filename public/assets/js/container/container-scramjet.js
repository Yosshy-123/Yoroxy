/*
 * The shell's side of the Scramjet controller. The controller itself lives
 * in a hidden real document (internal/controller-host.html) inside the
 * shell, because the shell may run in an about:blank window, which has no
 * service-worker client for the controller to talk through.
 *
 *   Y.containerScramjet.create({ getShell }) -> {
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
 *   }
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var HOST_LOAD_TIMEOUT_MS = 10000;

  function create(deps) {
    var hostFrame = null;
    var hostReady = null;
    var hostGeneration = 0;
    var prefixes = new WeakMap(); // tab -> { prefix, generation }

    /* The host document is gone or being replaced: every cached prefix
     * belongs to its controller and must not be handed out again. The
     * generation counter binds each cached prefix to its host. Only the
     * current host can be dropped: a stale frame's late failure must not
     * take down the host that replaced it. */
    function dropHost(frame) {
      if (!frame || frame !== hostFrame) return;
      if (frame.parentNode) frame.parentNode.removeChild(frame);
      hostFrame = null;
      hostReady = null;
      hostGeneration++;
      prefixes = new WeakMap();
    }

    function cachedPrefix(tab) {
      var entry = prefixes.get(tab);
      return entry && entry.generation === hostGeneration ? entry.prefix : null;
    }

    function host() {
      if (!hostReady) {
        var frame = document.createElement('iframe');
        hostFrame = frame;
        hostReady = new Promise(function (resolve, reject) {
          var settled = false;
          function settle(fn, arg) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            /* The load listener stays: a later load means the host
             * document was replaced (see onLoad). */
            frame.removeEventListener('error', onError);
            fn(arg);
          }
          function onLoad() {
            if (settled) {
              /* The host document navigated or reloaded after starting:
               * its controller is gone, so drop it and let the next
               * ensure() build a fresh host. */
              dropHost(frame);
              return;
            }
            try {
              var api = frame.contentWindow.__yoroxyControllerHost;
              if (!api) throw new Error('Controller host did not start');
              settle(resolve, { api: api, frame: frame });
            } catch (err) {
              settle(reject, err);
            }
          }
          function onError() {
            settle(reject, new Error('Controller host failed to load'));
          }
          var timer = setTimeout(function () {
            settle(reject, new Error('Controller host load timed out'));
          }, HOST_LOAD_TIMEOUT_MS);
          frame.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;border:0;visibility:hidden';
          frame.tabIndex = -1;
          frame.setAttribute('aria-hidden', 'true');
          frame.addEventListener('load', onLoad);
          frame.addEventListener('error', onError);
          frame.src = Y.url.abs('/internal/controller-host.html');
          document.body.appendChild(frame);
        }).catch(function (err) {
          dropHost(frame);
          throw err;
        });
      }
      return hostReady;
    }

    /* Worker registration alone, for warming up before the first web
     * navigation needs the controller. */
    function registerSW() {
      return Y.sw.register().then(function () {});
    }

    function ensure() {
      var frame = null;
      return host().then(function (hostRef) {
        frame = hostRef.frame;
        /* The host this call waited on was already replaced: start over
         * against the current one instead of ensuring a dead document. */
        if (frame !== hostFrame) return ensure();
        return Promise.race([
          hostRef.api.ensure(),
          new Promise(function (resolve, reject) {
            setTimeout(function () {
              reject(new Error('Controller ensure timed out'));
            }, HOST_LOAD_TIMEOUT_MS + 15000);
          })
        ]);
      }).then(function () {
        if (frame !== hostFrame) {
          throw new Error('Controller host was replaced while starting');
        }
      }, function (err) {
        /* A host that failed to start is poisoned (its wasm modules
         * cannot be retried in place): discard the whole iframe so the
         * next ensure() builds a fresh host. Only when it is still the
         * current host; a newer host is not this failure's to drop. */
        dropHost(frame);
        throw err;
      });
    }

    function navigate(tab, url, isValid) {
      var frame = null;
      return host().then(function (hostRef) {
        frame = hostRef.frame;
        var generation = hostGeneration;
        /* The host this call waited on was already replaced: load through
         * the current one instead of a dead document's controller. */
        if (frame !== hostFrame) return navigate(tab, url, isValid);
        /* A navigation the caller has already superseded does not even
         * wait for the controller, let alone load. */
        if (isValid && !isValid()) return null;
        return hostRef.api.navigate(tab.iframe, url, deps.getShell, isValid).then(function () {
          var prefix = hostRef.api.ensureFrame(tab.iframe, deps.getShell);
          if (prefix && generation === hostGeneration) {
            prefixes.set(tab, { prefix: prefix, generation: generation });
          }
        });
      }).catch(function (err) {
        /* The host failed under this navigation (a poisoned controller
         * or transport): discard it so the next navigation rebuilds,
         * unless a newer host has already replaced it. */
        prefixes.delete(tab);
        dropHost(frame);
        throw err;
      });
    }

    function ensureFrame(tab) {
      var known = cachedPrefix(tab);
      if (known) return known;
      try {
        var api = hostFrame && hostFrame.contentWindow &&
          hostFrame.contentWindow.__yoroxyControllerHost;
        if (!api) return null;
        /* Frames are keyed by the iframe element in the host, so a pooled
         * iframe reused for a new tab reuses its existing frame (and the
         * prefix cached here is per tab record, not per element). */
        var prefix = api.ensureFrame(tab.iframe, deps.getShell);
        if (prefix) prefixes.set(tab, { prefix: prefix, generation: hostGeneration });
        return prefix;
      } catch (err) {
        return null;
      }
    }

    return { registerSW: registerSW, ensure: ensure, navigate: navigate, ensureFrame: ensureFrame };
  }

  Y.containerScramjet = { create: create };
})(window);
