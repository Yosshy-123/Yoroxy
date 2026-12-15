/*
 * The Discord invite link shown on the New Tab and Settings pages.
 *
 *   Y.pages.initDiscordLink(linkElement)   adds the icon
 *
 * The address is written in the page markup, so the link works as a
 * link (hover, copy, open in a new tab) before any script runs; it
 * matches config.js DISCORD_INVITE_URL. Needs common/icons.js. Does
 * nothing without an element.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  Y.pages = Y.pages || {};

  Y.pages.initDiscordLink = function (link) {
    if (!link) return;
    Y.icons.prepend(link, 'discord');
  };
})(window);
