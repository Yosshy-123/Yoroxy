/*
 * Version page (yoroxy://version): what this Yoroxy is, its
 * version, where its data is kept, and its licence.
 */
(function (global) {
  'use strict';

  var Y = global.Yoroxy;
  var C = Y.config;
  var S = Y.settings;
  var P = Y.internalPage;

  P.initNav('version');
  P.initUndo();

  function render() {
    P.$('about-version').textContent = 'Yoroxy ' + C.APP_VERSION;
    var info = S.storageInfo();
    P.$('storage-info').textContent = info.persistent
      ? 'Settings are saved in this browser, on this site.'
      : 'Settings are kept in memory for this session only and will ' +
        'be lost when the shell closes. The browser would not let ' +
        'this site save them.';
  }

  Y.pages.initDiscordLink(P.$('discord-link'));
  S.onChange(render);
  render();
})(window);
