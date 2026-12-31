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
 * HSTS is in neither set by kind: it rides on every response this
 * server sends itself, document or not, when the request arrived
 * over HTTPS (directly, or through a trusted proxy that says so) -
 * except the three answers no caller here can put it on: the
 * successful WebSocket upgrade (101), which the ws library writes;
 * a parser-level client error, answered before any request was
 * parsed to judge the scheme from, on a socket this plain-HTTP
 * server knows is not encrypted; and Node's bare 503 for a
 * complete request dropped past the per-socket request cap,
 * which Node queues itself.
 * This server itself speaks plain HTTP, browsers ignore the header
 * there, and pinning a host that was only ever reached over HTTP
 * would be a promise the deployment may not keep. No
 * includeSubDomains: this origin does not speak for its subdomains.
 * Each caller passes the secure judgement it already makes
 * (request-guard.js isSecureRequest); a bare refusal with no parsed
 * request behind it can claim only an encrypted socket.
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
 * Permissions-Policy. On every document but the container it denies the
 * powerful features outright: the shell's internal pages and the
 * interface never use a camera, microphone, location or payment
 * handler, so a script that somehow ran there could not reach for one
 * either. Clipboard write, fullscreen and picture-in-picture stay
 * available to this origin on those pages: copying a link and
 * fullscreening are ordinary shell actions.
 *
 * The container is the exception. Its tab frames hold proxied pages,
 * and a feature the container document denies cannot be delegated to a
 * frame at all. The container therefore allows this origin the
 * features the tab delegation names (tab-manager.js spells the same
 * list out on each frame), and whether a given site may use one is
 * decided per request by the shell's permission prompt, which the
 * Scramjet patch asks before the page's API runs. Features with no
 * intercepted request API to prompt on stay denied on the container
 * too. On the launcher route the
 * shell document is injected and carries no header; the frame
 * delegation alone governs there, and it names the same features.
 */
/*
 * Denied on every document, container included. The sensor and
 * topics features have no intercepted request API to prompt on.
 * The rest are features a page could otherwise reach without any
 * prompt of ours: none of them is used by the shell or needed by a
 * proxied page to render, and a feature left unlisted defaults to
 * this origin, so the inventory is spelled out rather than assumed.
 */
const DENIED_FEATURES = [
  'accelerometer',
  'ambient-light-sensor',
  'aria-notify',
  'attribution-reporting',
  'battery',
  'browsing-topics',
  'captured-surface-control',
  'ch-device-memory',
  'ch-downlink',
  'ch-dpr',
  'ch-ect',
  'ch-prefers-color-scheme',
  'ch-prefers-reduced-motion',
  'ch-prefers-reduced-transparency',
  'ch-rtt',
  'ch-save-data',
  'ch-ua',
  'ch-ua-arch',
  'ch-ua-bitness',
  'ch-ua-form-factors',
  'ch-ua-full-version',
  'ch-ua-full-version-list',
  'ch-ua-high-entropy-values',
  'ch-ua-mobile',
  'ch-ua-model',
  'ch-ua-platform',
  'ch-ua-platform-version',
  'ch-ua-wow64',
  'ch-viewport-height',
  'ch-viewport-width',
  'ch-width',
  'compute-pressure',
  'cross-origin-isolated',
  'deferred-fetch',
  'deferred-fetch-minimal',
  'digital-credentials-create',
  'digital-credentials-get',
  'document-domain',
  'focus-without-user-activation',
  'gyroscope',
  'interest-cohort',
  'join-ad-interest-group',
  'keyboard-map',
  'language-detector',
  'language-model',
  'local-network',
  'local-network-access',
  'loopback-network',
  'magnetometer',
  'navigation-override',
  'on-device-speech-recognition',
  'private-aggregation',
  'private-state-token-issuance',
  'private-state-token-redemption',
  'proofreader',
  'rewriter',
  'run-ad-auction',
  'shared-autofill',
  'shared-storage',
  'shared-storage-select-url',
  'summarizer',
  'sync-xhr',
  'translator',
  'unload',
  'vertical-scroll',
  'web-app-installation',
  'writer',
];

/* Features a tab frame may be delegated, for the container document. */
const DELEGATED_FEATURES = [
  'autoplay',
  'bluetooth',
  'camera',
  'clipboard-read',
  'clipboard-write',
  'display-capture',
  'encrypted-media',
  'fullscreen',
  'gamepad',
  'geolocation',
  'hid',
  'identity-credentials-get',
  'idle-detection',
  'local-fonts',
  'media-playback-while-not-visible',
  'microphone',
  'midi',
  'otp-credentials',
  'payment',
  'picture-in-picture',
  'publickey-credentials-create',
  'publickey-credentials-get',
  'screen-wake-lock',
  'serial',
  'speaker-selection',
  'storage-access',
  'usb',
  'web-share',
  'window-management',
  'xr-spatial-tracking',
];

const CONTAINER_PERMISSIONS_POLICY = [
  ...DENIED_FEATURES.map((feature) => `${feature}=()`),
  ...DELEGATED_FEATURES.map((feature) => `${feature}=(self)`),
].sort().join(', ');

const PAGE_PERMISSIONS_POLICY = [
  ...DENIED_FEATURES,
  ...DELEGATED_FEATURES.filter(
    (feature) => !['clipboard-write', 'fullscreen', 'picture-in-picture'].includes(feature),
  ),
].map((feature) => `${feature}=()`)
  .concat(['clipboard-write=(self)', 'fullscreen=(self)', 'picture-in-picture=(self)'])
  .sort().join(', ');

const HSTS_VALUE = 'max-age=31536000';

/* The full set, for an HTML document response. */
export function applyPageHeaders(res, { container = false, secure = false } = {}) {
  if (secure) res.setHeader('Strict-Transport-Security', HSTS_VALUE);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Permissions-Policy',
    container ? CONTAINER_PERMISSIONS_POLICY : PAGE_PERMISSIONS_POLICY,
  );
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

/** The subresource set, for a static asset or an error body. */
export function applyAssetHeaders(res, { stylesheet = false, secure = false } = {}) {
  if (secure) res.setHeader('Strict-Transport-Security', HSTS_VALUE);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', stylesheet ? 'cross-origin' : 'same-origin');
}

/** The subresource set as raw lines, for responses written to a bare socket. */
export function securityHeaderLines({ stylesheet = false, secure = false } = {}) {
  return [
    ...(secure ? [`Strict-Transport-Security: ${HSTS_VALUE}`] : []),
    'X-Content-Type-Options: nosniff',
    `Cross-Origin-Resource-Policy: ${stylesheet ? 'cross-origin' : 'same-origin'}`,
  ];
}
