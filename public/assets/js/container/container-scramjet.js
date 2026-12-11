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
 *     navigate(tab, url): Promise      load a real URL into the tab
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
    var prefixes = new WeakMap(); // tab -> frame prefix

    /* The host document is gone or being replaced: every cached prefix
     * belongs to its controller and must not be handed out again. */
    function dropHost(frame) {
      if (frame && frame.parentNode) frame.parentNode.removeChild(frame);
      if (hostFrame === frame) hostFrame = null;
      hostReady = null;
      prefixes = new WeakMap();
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
            frame.removeEventListener('load', onLoad);
            frame.removeEventListener('error', onError);
            fn(arg);
          }
          function onLoad() {
            try {
              var api = frame.contentWindow.__yoroxyControllerHost;
              if (!api) throw new Error('Controller host did not start');
              settle(resolve, api);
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
      return host().then(function (api) {
        return api.ensure();
      }).then(function () {}, function (err) {
        /* A failed controller build is retried with a fresh controller,
         * whose frame prefixes differ: cached ones are stale. */
        prefixes = new WeakMap();
        throw err;
      });
    }

    function navigate(tab, url) {
      return host().then(function (api) {
        return api.navigate(tab.iframe, url, deps.getShell).then(function () {
          var prefix = api.ensureFrame(tab.iframe, deps.getShell);
          if (prefix) prefixes.set(tab, prefix);
        });
      }).catch(function (err) {
        prefixes = new WeakMap();
        throw err;
      });
    }

    function ensureFrame(tab) {
      var known = prefixes.get(tab);
      if (known) return known;
      try {
        var api = hostFrame && hostFrame.contentWindow &&
          hostFrame.contentWindow.__yoroxyControllerHost;
        if (!api) return null;
        /* Frames are keyed by the iframe element in the host, so a pooled
         * iframe reused for a new tab reuses its existing frame (and the
         * prefix cached here is per tab record, not per element). */
        var prefix = api.ensureFrame(tab.iframe, deps.getShell);
        if (prefix) prefixes.set(tab, prefix);
        return prefix;
      } catch (err) {
        return null;
      }
    }

    return { registerSW: registerSW, ensure: ensure, navigate: navigate, ensureFrame: ensureFrame };
  }

  Y.containerScramjet = { create: create };
})(window);
