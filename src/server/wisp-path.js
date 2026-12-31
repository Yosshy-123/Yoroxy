/*
 * The one path Wisp upgrades arrive on. Shared by create-server.js
 * (which decides whether an upgrade is worth loading the gateway for,
 * without importing it), wisp-gateway.js (whose check is
 * authoritative) and wisp/server/http.js (which re-checks it where
 * the connection is created).
 */
export const WISP_PATH = '/wisp/';
