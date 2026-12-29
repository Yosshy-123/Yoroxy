/*
 * Version page (yoroxy://version).
 */
(function (global) {
  'use strict';

  var Y = global.Yoroxy;
  var P = Y.internalPage;

  P.initNav('version');
  P.$('about-version').textContent = Y.config.APP_VERSION;
  Y.pages.initDiscordLink(P.$('discord-link'));
})(window);
