/*
 * The one path Wisp upgrades arrive on. Shared by create-server.js
 * (which decides whether an upgrade is worth loading the gateway for,
 * without importing it) and wisp-gateway.js (whose check is
 * authoritative).
 */
export const WISP_PATH = '/wisp/';
