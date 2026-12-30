/*
 * Service worker entry for the Scramjet proxy. Served as /sw.js with a
 * root scope (see static-routes.js). Requests under the proxy prefix are
 * handed to the shell window's controller; everything else is untouched.
 *
 * A proxied request that fails before a response stands - the site
 * cannot be reached, or the controller cannot open it - comes back
 * from the controller as a plain-text 500 naming the internal error
 * ('Internal Service Worker Error: ...', controller.sw.js) and
 * carrying an x-yoroxy-internal-error header. The header is the
 * distinction this worker judges: a site's own 500, even one whose
 * body begins with that same text, carries no such header and
 * stands as the site's answer. The internal text is never what a
 * tab or a page is shown:
 *
 *   - a navigation is redirected to the shell's internal error page
 *     (internal/error.html), which names the destination and offers
 *     reloading it, going back and searching. The destination
 *     travels as the codec-encoded segment of the proxied address
 *     itself, so no plain real address sits in the error page's
 *     address, in its query or anywhere a browser would load or
 *     navigate to it as written;
 *   - any other request gets a network error response, so a fetch
 *     rejects and an image, script or frame load fails the way a
 *     request to an unreachable site fails in a browser, instead of
 *     resolving with the internal error as its body.
 *
 * The failure kind the error page is told is only what the
 * controller's message itself distinguishes: the wisp close
 * reason the transport records for a stream that never opened
 * (a destination Yoroxy blocked, a refused connection, a name
 * that would not resolve or a host that could not be reached, no
 * answer, throttling) and the transport's curl error code (a
 * name that would not resolve, a timeout, a TLS failure, a
 * response that could not be read) each name their kind; a
 * transport failure neither distinguishes is 'network', and the
 * error page says the kind is not known rather than naming one.
 * An aborted request is answered as a network error with no page
 * of its own (stopping a load must not land on an error page),
 * and anything else is a failure on Yoroxy's side
 * ('proxy-failed'). The internal message itself, error code
 * included, goes no further than this worker.
 *
 * There is no HTTP cache behind this worker, so a request whose
 * cache mode is only-if-cached is answered with a network error
 * without reaching the site, as a browser answers it on a cache
 * miss: the page asked for the cache alone, and fetching anyway
 * would both use the network it ruled out and read as a cache
 * hit. Every other cache mode fetches from the site again. The
 * cache modes that tell caches between here and the site to
 * revalidate still say so on the wire, as a browser's network
 * layer writes them when it goes to the network: no-store and
 * reload carry 'Cache-Control: no-cache' and 'Pragma: no-cache',
 * no-cache carries 'Cache-Control: max-age=0', and a header the
 * request already carries stands as written instead of being
 * replaced. Without that, a page asking for a fresh answer could
 * be handed a stored one by an intermediary that never heard
 * the ask. The default and force-cache modes write neither
 * header, as they do not when a browser fetches them itself.
 *
 * A navigation redirect chain is counted per client: the browser
 * gives up on a chain after twenty requests and leaves the tab
 * on its own error document with no way back offered, so the
 * nineteenth redirect answer in a row is replaced with the
 * internal error page ('redirect-loop') instead of being handed
 * on. The cost is a legitimate chain of nineteen or more
 * redirects, which a browser tab would have followed to its end
 * at twenty; it lands on the loop page instead. A non-redirect
 * navigation answer, or a minute without a hop, ends the count.
 *
 * The controller's cookie sync is a broadcast in the vendored
 * worker script: every client matchAll answers is posted the
 * cookies as the site set them, HttpOnly values and the real
 * address each was set for included, and the revive notice on
 * activation goes the same way. The recipients that hold a
 * cookie jar are the controller host and the proxied documents
 * (the /sj/ documents and the srcdoc, blob: and data: children
 * whose inject script registered the sync listener on their
 * real container before the page patch replaced what the page
 * can read). An about:blank child's jar stands as the copy
 * taken when its frame was hooked and the sync never updates
 * it, and in Firefox the child stands as a controlled client,
 * so the unfiltered broadcast would hand
 * the sync to any listener site script puts on that child's
 * real container; a shell or internal page opened on its own
 * would hear it the same way. matchAll therefore answers only
 * the jar-holding clients, which also keeps the sync's
 * acknowledgement wait on exactly the clients posted to. The
 * price is the srcdoc, blob: and data: forms standing in the
 * recipient list by their address form: a document of one of
 * those forms that no proxied page made - a srcdoc child of an
 * internal page, say - is posted the sync as a proxied child
 * is, where the page patch stands in the proxied child and no
 * site script runs in the other.
 *
 * The controller's message handlers likewise take their
 * senders as they come: a controller init replaces the
 * controller standing for its prefix and id, a transport init
 * hands a port to a controller, and a cookie-sync
 * acknowledgement ends the sync's wait. The init's sender is
 * the controller host alone, so an init from any other
 * client, an about:blank child or a standalone internal page
 * naming a live controller's prefix and id included, reaches
 * no handler. A transport init or an acknowledgement also
 * comes from the jar-holding documents and from a frame's
 * initial document - its source address standing empty, or
 * about:blank - which is where a srcdoc, blob: or data:
 * child's transport is handed over before its document
 * commits; those two forms stand for those senders
 * and no other, and a message in no form the controller
 * reads reaches no handler either.
 */
/* Whether a client address names a jar-holding document, as
 * the header comment states: the controller host, a proxied
 * document under the proxy prefix, or a srcdoc, blob: or data:
 * child. Everything else - the shell, an internal page, an
 * about:blank child - hears no sync. */
function isJarClient(url) {
  if (url === 'about:srcdoc' || url.startsWith('blob:') ||
      url.startsWith('data:')) {
    return true;
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch (err) {
    return false;
  }
  return parsed.pathname === '/internal/controller-host.html' ||
    parsed.pathname.startsWith('/sj/');
}

/* Whether a message's sender may send the form it carries,
 * as the header comment states. An init naming any other
 * form beside it stands judged as the init it is. */
function messageSenderAllowed(event) {
  const data = event.data;
  if (!data || typeof data !== 'object' || !event.source) return false;
  const url = event.source.url;
  if (data.$controller$init) {
    try {
      return new URL(url).pathname ===
        '/internal/controller-host.html';
    } catch (err) {
      return false;
    }
  }
  if (data.$sw$initRemoteTransport || data.$sw$setCookieDone) {
    return url === '' || url === 'about:blank' || isJarClient(url);
  }
  return false;
}

/* The recipient and sender narrowing the header comment
 * states, standing before the controller script registers its
 * handlers and reads its clients: matchAll answers only the
 * jar-holding clients, and a message handler the controller
 * registers is called only for a message whose sender may
 * send its form. This worker's own fetch listener registers
 * through the same addEventListener and stands untouched. */
const nativeMatchAll = self.clients.matchAll.bind(self.clients);
self.clients.matchAll = async (options) =>
  (await nativeMatchAll(options))
    .filter((client) => isJarClient(client.url));
const nativeAddEventListener = self.addEventListener.bind(self);
self.addEventListener = (type, listener, options) => {
  if (type !== 'message' || typeof listener !== 'function') {
    return nativeAddEventListener(type, listener, options);
  }
  return nativeAddEventListener(type, (event) => {
    if (messageSenderAllowed(event)) listener(event);
  }, options);
};

/* The controller worker script, by content hash: this entry script is
 * revalidated on every update check, and the hashed import is immutable
 * until the hash in it changes with the file (scripts/build-assets.mjs
 * checks the two agree). */
importScripts('/scramjet/controller.sw.js?v=5b11489e7170');

const VENDOR_ERROR_PREFIX = 'Internal Service Worker Error: ';

/*
 * The head of a response body, read from a clone so the response
 * itself stays untouched when it turns out to be a site's own 500.
 * Only the vendor error form is being judged, and that form is
 * short, so reading stops once enough of it stands to judge: a
 * site's large error page is not buffered here to be told apart.
 */
async function bodyHead(response) {
  if (!response.body) return '';
  const reader = response.clone().body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (text.length < 1024) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (!VENDOR_ERROR_PREFIX.startsWith(text.slice(0, VENDOR_ERROR_PREFIX.length)) &&
          !text.startsWith(VENDOR_ERROR_PREFIX)) {
        break;
      }
    }
  } catch (err) {
    /* An unreadable clone is not the vendor form; the response
     * itself is handed on as it stands. */
    return '';
  } finally {
    /* Cancelling the clone is started, not awaited: the other
     * branch is the response itself, still to be read by whoever
     * asked for it, and the cancel of one tee branch can wait on
     * that reading. */
    reader.cancel().catch(() => { /* already done */ });
  }
  return text;
}

/*
 * The internal error page for a failed navigation, as a redirect
 * the browser follows in the same history entry: going back from
 * the error page steps to the page before the failed address, and
 * forward returns to the error page. The redirect is not stored,
 * so the same proxied address tried again is judged again.
 */
function errorPageRedirect(request, kind) {
  const params = new URLSearchParams({ type: kind });
  /* The destination is the codec-encoded segment of the proxied
   * address (/sj/<controller>/<frame>/<encoded>), carried as it
   * stands: this worker has no codec of its own, and the error
   * page decodes the segment for its retry. A segment that is not
   * in codec form names no destination the error page may retry,
   * so none is carried. The proxied address's query is not
   * carried: it can hold form values in plain form, and the error
   * page's address is a request this app's server answers. */
  const segment = new URL(request.url).pathname.split('/')[4] || '';
  /* Codec form only: the '~.' marker and the base64url
   * alphabet the codec writes. A segment that merely starts
   * with '~' can spell a plain host name, and carrying it
   * would put that name in the error page's query as written;
   * the charset cannot spell one. The server's own redirect
   * for a navigation that reaches it judges the same form
   * (src/server/static-routes.js). */
  if (/^~\.[A-Za-z0-9_-]+$/.test(segment)) params.set('url', segment);
  /* A submitted form's failure is told apart, so the error page
   * can say reloading opens the address again without resending
   * what was submitted. */
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    params.set('submitted', '1');
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: '/internal/error.html?' + params.toString(),
      'Cache-Control': 'no-store',
    },
  });
}

/* The kind for a controller failure message, as the header
 * comment states: the recorded wisp close reason first (it
 * distinguishes what the curl code cannot), then the curl code,
 * then the undistinguished 'network', and 'proxy-failed' for a
 * message that is no transport failure at all. */
function failureKind(message) {
  const reason = /\(wisp close reason (\d+)\)/.exec(message);
  if (reason) {
    switch (Number(reason[1])) {
      case 0x48: return 'blocked'; // HostBlocked
      case 0x44: return 'refused'; // ConnRefused
      case 0x42: return 'unreachable'; // UnreachableHost
      case 0x43: // NoResponse
      case 0x47: return 'timeout'; // TransferTimeout
      case 0x49: return 'throttled'; // ConnThrottled
      default: break;
    }
  }
  const code = /Request failed with error code (\d+)/.exec(message);
  if (!code) {
    /* The controller converts a response body stream that
     * errors while it is being read for rewriting - a body cut
     * short of its declared length, above all - to this form;
     * the transport's own code for it does not survive. */
    return message === 'TypeError: Failed to fetch'
      ? 'invalid-response' : 'proxy-failed';
  }
  const n = Number(code[1]);
  if (n === 6) return 'dns'; // could not resolve the name
  if (n === 28) return 'timeout';
  // curl's TLS failures: connect, certificate and handshake errors.
  if ([35, 51, 58, 59, 60, 64, 66, 77, 80, 83, 90, 91].includes(n)) {
    return 'tls';
  }
  // A response that could not be read whole: a body cut short, a
  // reset mid-transfer, undecodable content, headers past the
  // transport's size limit.
  if ([18, 56, 61, 100].includes(n)) return 'invalid-response';
  return 'network';
}

const REDIRECT_CHAIN_LIMIT = 19;
const redirectChains = new Map(); // client id -> { count, at }

/* Whether this navigation answer is the nineteenth redirect in
 * a row for its client, counted as the header comment states.
 * The count is this worker's memory only: a worker restart
 * mid-chain starts it again, and the browser's own limit is
 * then what ends the chain. */
function isRedirectLoop(event, response) {
  if (event.request.mode !== 'navigate') return false;
  const key = event.resultingClientId || event.clientId;
  if (!key) return false;
  const isRedirect = [301, 302, 303, 307, 308].includes(response.status) &&
    response.headers.get('location');
  if (!isRedirect) {
    redirectChains.delete(key);
    return false;
  }
  const now = Date.now();
  let chain = redirectChains.get(key);
  if (!chain || now - chain.at > 60000) chain = { count: 0, at: now };
  chain.count += 1;
  chain.at = now;
  redirectChains.delete(key);
  redirectChains.set(key, chain);
  while (redirectChains.size > 256) {
    redirectChains.delete(redirectChains.keys().next().value);
  }
  if (chain.count >= REDIRECT_CHAIN_LIMIT) {
    redirectChains.delete(key);
    return true;
  }
  return false;
}

/*
 * The event with the cache-mode headers the header comment
 * states written into its request, or the event itself when the
 * mode writes none or both headers already stand. The headers
 * are written into a copy of the header list, and the request
 * the controller reads is the browser's own with that list
 * standing in for its headers: a Request copied from it would
 * lose the destination and mode a navigation carries, its
 * referrer, and the headers a page may not set (Origin among
 * them), and the load would be judged as another kind than it
 * is - a form submission into a frame, whose cache mode is
 * no-cache, would reach the site as a plain fetch. The
 * controller's route reads only the request and the two client
 * ids off the event, so the copy carries those three.
 */
function withCacheModeHeaders(event) {
  const mode = event.request.cache;
  const cacheControl = mode === 'no-cache' ? 'max-age=0'
    : mode === 'no-store' || mode === 'reload' ? 'no-cache' : null;
  if (!cacheControl) return event;
  const headers = new Headers(event.request.headers);
  let changed = false;
  if (!headers.has('cache-control')) {
    headers.set('cache-control', cacheControl);
    changed = true;
  }
  if (mode !== 'no-cache' && !headers.has('pragma')) {
    headers.set('pragma', 'no-cache');
    changed = true;
  }
  if (!changed) return event;
  const request = event.request;
  return {
    request: new Proxy(request, {
      get(target, property) {
        if (property === 'headers') return headers;
        const value = Reflect.get(target, property, target);
        return typeof value === 'function'
          ? value.bind(target) : value;
      },
    }),
    clientId: event.clientId,
    resultingClientId: event.resultingClientId,
  };
}

async function routeWithErrorPage(event) {
  if (event.request.cache === 'only-if-cached') return Response.error();
  const response = await $scramjetController.route(
    withCacheModeHeaders(event));
  if (isRedirectLoop(event, response)) {
    return errorPageRedirect(event.request, 'redirect-loop');
  }
  /* Only the controller's own failure form is replaced, judged
   * by its marker header: a 500 a site answered itself, in
   * whatever form, is the site's page or body and stands. */
  if (response.status !== 500 ||
      response.headers.get('x-yoroxy-internal-error') !== '1') {
    return response;
  }
  const head = await bodyHead(response);
  const message = head.startsWith(VENDOR_ERROR_PREFIX)
    ? head.slice(VENDOR_ERROR_PREFIX.length) : head;
  if (message.includes('The operation was aborted.')) {
    return Response.error();
  }
  if (event.request.mode !== 'navigate') return Response.error();
  return errorPageRedirect(event.request, failureKind(message));
}

self.addEventListener('fetch', (event) => {
  if ($scramjetController.shouldRoute(event)) {
    event.respondWith(routeWithErrorPage(event));
  }
});
