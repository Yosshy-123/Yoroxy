/*
 * The shell's side of the Scramjet controller. The controller itself lives
 * in a hidden real document (internal/controller-host.html) inside the
 * shell, because the shell may run in an about:blank window, which has no
 * service-worker client for the controller to talk through.
 *
 *   Y.containerScramjet.create({ getShell }) -> {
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

  function create(deps) {
    var hostFrame = null;
    var hostReady = null;
    var prefixes = new WeakMap(); // tab -> frame prefix

    function host() {
      if (!hostReady) {
        hostReady = new Promise(function (resolve, reject) {
          hostFrame = document.createElement('iframe');
          hostFrame.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;border:0;visibility:hidden';
          hostFrame.tabIndex = -1;
          hostFrame.setAttribute('aria-hidden', 'true');
          hostFrame.addEventListener('load', function () {
            try {
              var api = hostFrame.contentWindow.__yoroxyControllerHost;
              if (!api) throw new Error('Controller host did not start');
              resolve(api);
            } catch (err) {
              reject(err);
            }
          }, { once: true });
          hostFrame.addEventListener('error', function () {
            reject(new Error('Controller host failed to load'));
          }, { once: true });
          hostFrame.src = Y.url.abs('/internal/controller-host.html');
          document.body.appendChild(hostFrame);
        }).then(function (api) { return api; }, function (err) {
          hostReady = null;
          throw err;
        });
      }
      return hostReady;
    }

    function ensure() {
      return host().then(function (api) { return api.ensure(); });
    }

    function navigate(tab, url) {
      return host().then(function (api) {
        return api.navigate(tab.iframe, url, deps.getShell).then(function () {
          var prefix = api.ensureFrame(tab.iframe, deps.getShell);
          if (prefix) prefixes.set(tab, prefix);
        });
      });
    }

    function ensureFrame(tab) {
      var known = prefixes.get(tab);
      if (known) return known;
      try {
        var api = hostFrame && hostFrame.contentWindow &&
          hostFrame.contentWindow.__yoroxyControllerHost;
        if (!api) return null;
        var prefix = api.ensureFrame(tab.iframe, deps.getShell);
        if (prefix) prefixes.set(tab, prefix);
        return prefix;
      } catch (err) {
        return null;
      }
    }

    return { ensure: ensure, navigate: navigate, ensureFrame: ensureFrame };
  }

  Y.containerScramjet = { create: create };
})(window);
