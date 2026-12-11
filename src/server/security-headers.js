/*
 * Headers added to every HTTP response (SEC-06), pages and static files
 * alike. The Content-Security-Policy is page-specific and is added by the
 * route that serves a shell page (see static-routes.js); proxied sites
 * are separate documents served by the service worker and never see
 * these headers.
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
  'camera=()',
  'clipboard-read=()',
  'clipboard-write=(self)',
  'display-capture=()',
  'encrypted-media=()',
  'fullscreen=(self)',
  'geolocation=()',
  'gyroscope=()',
  'interest-cohort=()',
  'magnetometer=()',
  'microphone=()',
  'midi=()',
  'payment=()',
  'picture-in-picture=(self)',
  'publickey-credentials-get=()',
  'screen-wake-lock=()',
  'usb=()',
  'xr-spatial-tracking=()',
].join(', ');

export function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
}

export function securityHeaders(_req, res, next) {
  applySecurityHeaders(res);
  next();
}
