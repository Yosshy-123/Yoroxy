/*
 * Service worker entry for the Scramjet proxy. Served as /sw.js with a
 * root scope (see static-routes.js). Requests under the proxy prefix are
 * handed to the shell window's controller; everything else is untouched.
 */
importScripts('/scramjet/controller.sw.js');

self.addEventListener('fetch', (event) => {
  if ($scramjetController.shouldRoute(event)) {
    event.respondWith($scramjetController.route(event));
  }
});
