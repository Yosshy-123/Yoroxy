/*
 * Which parts of public/ are static files, and which of those are
 * served. One definition, shared by the page registry (an HTML file
 * under a static root would be served without its CSP, so it is a
 * start-up error) and the static routes (which preload and serve the
 * served directories only).
 *
 * The asset sources (assets/js/, assets/css/) are not served: pages
 * reference the bundles under assets/dist/, so the sources stay
 * unpublished and are not even read into memory.
 */
import crypto from 'node:crypto';

/* Roots under public/ that hold static files, never pages. */
const STATIC_ROOTS = Object.freeze(['assets', 'scramjet']);

/* Directories actually served, as [directory under public/, URL prefix]. */
export const SERVED_DIRS = Object.freeze([
  Object.freeze(['assets/dist', '/assets/dist']),
  Object.freeze(['scramjet', '/scramjet']),
]);

/** True when a public/-relative path lies under a static root. */
export function isUnderStaticRoot(rel) {
  return STATIC_ROOTS.some((root) => rel.startsWith(root + '/'));
}

/*
 * The content-hash version a servable body is referenced by: the first
 * 12 hex digits of its SHA-256, written as `?v=<hash>` into the pages
 * and the generated vendored-URL source by scripts/build-assets.mjs.
 * Only a request whose `v` equals this
 * hash may pin the body in a cache for a year (see static-routes.js),
 * so the two sides must compute it the same way.
 */
export const VERSION_HASH_LENGTH = 12;

export function versionHashOf(body) {
  return crypto.createHash('sha256').update(body).digest('hex').slice(0, VERSION_HASH_LENGTH);
}
