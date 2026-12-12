/*
 * Headers added to the HTTP responses this server sends itself. The
 * Content-Security-Policy is page-specific and is added by the route that
 * serves a shell page (see static-routes.js); proxied sites are separate
 * documents served by the service worker and never see these headers.
 *
 * Two sets, by what the response is:
 *
 *   - documents (the shell and internal HTML pages) get the full set:
 *     Permissions-Policy, Referrer-Policy and Cross-Origin-Opener-Policy
 *     only mean anything on a document, and the Permissions-Policy value
 *     alone is several hundred bytes, so it is not repeated on every
 *     script, stylesheet and error body;
 *   - everything else (static assets, JSON errors, and the bare-socket
 *     refusals in wisp-gateway.js and error-handlers.js) gets
 *     X-Content-Type-Options and Cross-Origin-Resource-Policy, the two
 *     that apply to a subresource response.
 *
 * Cross-Origin-Opener-Policy keeps this origin's windows out of other
 * sites' window graphs. same-origin-allow-popups, not same-origin: the
 * launcher opens the shell in an about:blank popup and writes into it,
 * which needs the opener relationship to survive.
 *
 * Cross-Origin-Resource-Policy same-origin keeps other sites from
 * embedding these resources. The one exception is CSS: the interface
 * document runs sandboxed with an opaque origin, and its stylesheet
 * fetch is cross-origin by construction, so same-origin would refuse
 * the shell its own styles. Stylesheets carry no secrets; every other
 * resource type keeps the restriction. applyAssetHeaders takes the
 * resource kind so the static route can make that one exception.
 *
 * Permissions-Policy denies the powerful features the shell and its
 * internal pages never use, so a script that somehow ran there could not
 * reach for a camera, microphone, location or payment handler either.
 * Clipboard write and fullscreen stay available to this origin: copying
 * a link and fullscreening the shell are ordinary shell actions.
 */
const PERMISSIONS_POLICY = [
  'accelerometer=()',
  'autoplay=()',
  'bluetooth=()',
  'browsing-topics=()',
  'camera=()',
  'clipboard-read=()',
  'clipboard-write=(self)',
  'display-capture=()',
  'encrypted-media=()',
  'fullscreen=(self)',
  'geolocation=()',
  'gyroscope=()',
  'hid=()',
  'idle-detection=()',
  'interest-cohort=()',
  'local-fonts=()',
  'magnetometer=()',
  'microphone=()',
  'midi=()',
  'payment=()',
  'picture-in-picture=(self)',
  'publickey-credentials-get=()',
  'screen-wake-lock=()',
  'serial=()',
  'storage-access=()',
  'usb=()',
  'window-management=()',
  'xr-spatial-tracking=()',
].join(', ');

/** The full set, for an HTML document response. */
export function applyPageHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

/** The subresource set, for a static asset or an error body. */
export function applyAssetHeaders(res, { stylesheet = false } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', stylesheet ? 'cross-origin' : 'same-origin');
}

/** The subresource set as raw lines, for responses written to a bare socket. */
export function securityHeaderLines() {
  return [
    'X-Content-Type-Options: nosniff',
    'Cross-Origin-Resource-Policy: same-origin',
  ];
}
