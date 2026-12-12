/*
 * Yoroxy shared constants: values more than one module (or more than one
 * document) must agree on. A bound that only one module uses stays in that
 * module, next to the code it bounds.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  var config = {
    /* tabs */
    MAX_TABS: 30,
    SYNC_ACTIVE_MS: 500,
    SYNC_BACKGROUND_MS: 2000,
    LOADING_TIMEOUT_MS: 45000,
    VERTICAL_TAB_WIDTH: 240,
    MAX_TAB_TITLE: 512, // page titles are untrusted and can be arbitrarily long
    MAX_FAVICON_BYTES: 256 * 1024, // larger icons are not shown (and not downloaded further)

    /* service worker and proxy */
    SW_SCRIPT: '/sw.js',
    SW_SCOPE: '/',
    PROXY_PREFIX: '/sj/',
    WISP_PATH: '/wisp/',
    SW_READY_TIMEOUT_MS: 5000,
    /* controller prewarm: idle time after this delay, forced by the timeout */
    CONTROLLER_PREWARM_DELAY_MS: 1000,
    CONTROLLER_PREWARM_IDLE_TIMEOUT_MS: 5000,

    /* pop-up blocking when navigator.userActivation is unavailable */
    POPUP_RATE_LIMIT: 3,
    POPUP_RATE_WINDOW_MS: 10000,

    /* settings */
    MAX_CUSTOM_ENGINES: 20,
    MAX_ENGINE_NAME: 40,
    MAX_ENGINE_TEMPLATE: 2048,
    SETTINGS_KEY: 'yoroxy:settings',
    /* Stored settings longer than this are not parsed at all, so saving
     * keeps the whole value below it (see settings/schema.js). */
    MAX_SETTINGS_LENGTH: 256 * 1024,

    /* bridge */
    MAX_BRIDGE_URL: 8192,
    /* A tab's window name, as the shell keeps it: longer names are
     * truncated to this wherever the shell stores or compares one. */
    MAX_WINDOW_NAME: 200,

    /* site permissions (the feature list itself is in
     * common/settings/schema.js; these caps are shared by the patch
     * bridge, the protocol validator and the settings schema) */
    MAX_PERMISSION_ORIGIN: 512,
    MAX_PERMISSION_FEATURES: 8,

    /* toasts (protocol/ui-messages.js enforces these on the wire) */
    MAX_TOAST_MESSAGE: 300,
    MAX_TOAST_ACTION_LABEL: 60,
    MAX_TOAST_TIMEOUT_MS: 60000,

    /* launcher: where the original tab is sent once the shell has opened */
    CLOAK_REDIRECT_URL: 'https://www.google.com',

    /* community */
    DISCORD_INVITE_URL: 'https://discord.gg/QcrEzNtgVc'
  };

  /*
   * Derived: the longest data: URL a tab icon may have. The container turns an
   * icon into a data: URL (a blob: URL of its origin cannot be loaded by the
   * sandboxed interface), and base64 inflates by 4/3.
   */
  config.MAX_FAVICON_DATA_URL = Math.ceil((config.MAX_FAVICON_BYTES * 4) / 3) + 256;

  Y.config = Object.freeze(config);
})(window);
