/*
 * Downloads page (yoroxy://downloads): downloads started in
 * Yoroxy, newest first, kept only while the download list is on
 * in Settings. An entry says when a download started and where
 * it came from; the browser's own download progress is not
 * visible to Yoroxy, so no finished state is claimed.
 */
(function (global) {
  'use strict';

  var Y = global.Yoroxy;
  var S = Y.settings;
  var P = Y.internalPage;
  var $ = P.$;
  var el = P.el;
  var plural = P.plural;

  P.initNav('downloads');
  P.initUndo();

  var query = '';
  var getQuery = P.initListSearch('download-search',
    'download-search-clear', function (q) {
      query = q;
      render();
    });

  function status(message) {
    P.showStatus($('downloads-status'), message);
  }

  function downloadRow(item, index) {
    var row = el('div', 'saved-row');
    var main = el('div', 'saved-main');
    main.appendChild(el('span', 'saved-title', item.filename));
    if (item.url) {
      main.appendChild(el('span', 'saved-url', item.url));
    }
    var meta = ['Started ' + P.formatWhen(item.at)];
    if (item.source) meta.push('from ' + item.source);
    if (!item.url) meta.push('page-generated file, no address to fetch again');
    main.appendChild(el('span', 'saved-meta', meta.join(' · ')));
    row.appendChild(main);

    var actions = el('span', 'saved-actions');
    function actionButton(label, ariaLabel, danger, run) {
      var btn = el('button',
        'btn btn-small' + (danger ? ' btn-danger' : ''), label);
      btn.type = 'button';
      btn.setAttribute('aria-label', ariaLabel);
      btn.addEventListener('click', run);
      actions.appendChild(btn);
      return btn;
    }
    if (item.url) {
      actionButton('Download again',
        'Download ' + item.filename + ' again', false, function () {
          if (P.openAddress(item.url, true)) {
            status('Fetching ' + item.filename + ' again in a new tab.');
          } else {
            status('That download could not be started from here.');
          }
        });
      actionButton('Copy address',
        'Copy address of ' + item.filename, false, function () {
          P.copyText(item.url).then(function (copied) {
            status(copied
              ? 'Address copied.'
              : 'Copying was refused. The address is shown in the row.');
          });
        });
    }
    actionButton('Remove', 'Remove ' + item.filename +
      ' from the download list', true, function () {
      var snapshot = S.snapshotData();
      S.removeDownload(item.id);
      P.showUndo('"' + item.filename +
        '" removed from the download list.', function () {
        S.restoreData(snapshot);
      });
      P.focusAfterDelete($('download-list'), index, 'downloads');
    });
    row.appendChild(actions);
    return row;
  }

  function render() {
    query = getQuery();
    var features = S.getFeatures();
    var downloads = features.downloads ? S.getDownloads() : [];
    var shown = downloads.filter(function (item) {
      return P.matchesQuery(query,
        [item.filename, item.url, item.source]);
    });
    $('download-count').textContent = features.downloads
      ? plural(downloads.length, 'download', 'downloads') + ' of ' +
        S.limits.downloads + ' kept, newest first.' +
        (query ? ' Showing ' + shown.length + ' matching.' : '')
      : 'The download list is off; nothing is stored.';

    var listEl = $('download-list');
    listEl.textContent = '';
    if (!shown.length) {
      var empty = el('div', 'saved-empty');
      empty.appendChild(el('p', 'row-desc',
        query && downloads.length
          ? 'No download matches "' + query + '".'
          : features.downloads
            ? 'No downloads yet. Downloads you start appear here.'
            : 'The download list is off. Turn it on to keep a list ' +
              'of downloads you start.'));
      if (!features.downloads && !query) {
        var turnOn = el('button', 'btn btn-small',
          'Turn on ' + P.FEATURE_NAMES.downloads);
        turnOn.type = 'button';
        turnOn.addEventListener('click', function () {
          S.setFeature('downloads', true);
          status(P.FEATURE_NAMES.downloads + ' is on.');
        });
        empty.appendChild(turnOn);
      }
      listEl.appendChild(empty);
    } else {
      shown.forEach(function (item, index) {
        listEl.appendChild(downloadRow(item, index));
      });
    }
    $('download-clear').disabled = !downloads.length;
    $('download-clear').textContent = downloads.length
      ? 'Clear download list (' + downloads.length + ')'
      : 'Clear download list';
  }

  $('download-clear').addEventListener('click', function () {
    var count = S.getDownloads().length;
    if (!count) return;
    P.confirmClearAll({
      title: 'Clear the download list?',
      text: 'Remove all ' + plural(count, 'download', 'downloads') +
        ' from the list? The downloaded files themselves are not ' +
        'deleted.',
      confirmLabel: 'Clear list',
      doneText: 'Download list cleared.',
      sectionId: 'downloads',
      clear: function () { S.clearDownloads(); }
    });
  });

  S.onChange(render);
  render();
})(window);
