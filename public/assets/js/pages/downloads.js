/*
 * Downloads page (yoroxy://downloads): downloads started in
 * Yoroxy, newest first. An entry says when a download started
 * and where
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
  var queryText = '';
  var getQuery = P.initListSearch('download-search',
    'download-search-clear', function (q, text) {
      query = q;
      queryText = text;
      render();
    });

  function status(message, failed) {
    P.showStatus($('downloads-status'), message, failed);
  }

  function downloadRow(item, index) {
    var row = el('div', 'saved-row');
    row.__savedIdentity = item.id;
    var main = el('div', 'saved-main');
    main.appendChild(el('span', 'saved-title', item.filename));
    if (item.url) {
      main.appendChild(el('span', 'saved-url', item.url));
    }
    var started = P.formatWhen(item.at);
    var meta = started ? ['Started ' + started] : [];
    if (item.source) meta.push('from ' + item.source);
    if (!item.url) meta.push('page-generated file, no address to fetch again');
    main.appendChild(el('span', 'saved-meta', meta.join(' · ')));
    row.appendChild(main);

    var actions = el('span', 'saved-actions');
    if (item.url) {
      /* The name starts with the visible label, so it contains
       * the text a voice-control user sees. */
      P.actionButton(actions, 'Download again',
        'Download again: ' + item.filename, false, function () {
          if (P.openAddress(item.url, true)) {
            status('Fetching ' + item.filename + ' again in a new tab.');
          } else {
            status('That download could not be started from here.', true);
          }
        });
    }
    P.actionButton(actions, 'Remove', 'Remove ' + item.filename +
      ' from the download list', true, function () {
      var blocked = P.listBlockedText('downloads');
      if (blocked) {
        status(blocked, true);
        return;
      }
      var at = S.getDownloads().findIndex(function (d) {
        return d.id === item.id;
      });
      if (at === -1) {
        status('That download was already removed from the list.',
          false);
        render();
        return;
      }
      var removed = S.removeDownload(item.id);
      P.showUndo('"' + item.filename +
        '" removed from the download list.' + (removed ? '' :
          ' The removal could not be saved to storage, so it ' +
          'may return when this window closes.'), function () {
        var restored = S.restoreDownload(item, at);
        if (restored === 'restored-unsaved') {
          status('Download restored in this window only: the ' +
            'change could not be saved to storage.', true);
        } else if (!restored) {
          status(P.listBlockedText('downloads') ||
            '"' + item.filename +
            '" could not be restored to the download list.', true);
        }
      });
      P.focusAfterDelete($('download-list'), index, 'downloads');
    });
    row.appendChild(actions);
    return row;
  }

  function render() {
    P.renderStorageWarning();
    query = getQuery();
    var downloads = S.getDownloads();
    var shown = downloads.filter(function (item) {
      return P.matchesQuery(query,
        [item.filename, item.url, item.source]);
    });

    var listEl = $('download-list');
    var capturedFocus = P.captureSavedFocus(listEl);
    /* The non-row controls this render can hide or replace:
     * Clear and the search box. */
    var capturedControl = P.captureControlFocus([
      [$('download-clear'), 'downloads'],
      [document.querySelector('.settings-search'), 'downloads']
    ]);
    listEl.textContent = '';
    if (!shown.length) {
      var empty = el('div', 'saved-empty');
      empty.appendChild(el('p', 'row-desc',
        query
          ? 'No download matches "' + queryText + '".'
          : 'No downloads yet.'));
      listEl.appendChild(empty);
    } else {
      shown.forEach(function (item, index) {
        listEl.appendChild(downloadRow(item, index));
      });
    }
    P.restoreSavedFocus(listEl, capturedFocus);
    $('download-clear').hidden = !downloads.length;
    $('download-clear').parentElement.hidden = !downloads.length;
    document.querySelector('.settings-search').hidden =
      !downloads.length && !query;
    $('download-clear').textContent = downloads.length
      ? 'Clear download list (' + downloads.length + ')'
      : 'Clear download list';
    P.restoreControlFocus(capturedControl);
  }

  $('download-clear').addEventListener('click', function () {
    var count = S.getDownloads().length;
    if (!count) return;
    P.confirmClearAll({
      title: 'Clear the download list?',
      text: function () {
        return 'Remove all ' +
          plural(S.getDownloads().length, 'download', 'downloads') +
          ' from the list? The downloaded files themselves are not ' +
          'deleted.';
      },
      confirmLabel: 'Clear list',
      doneText: 'Download list cleared.',
      alreadyText: 'The download list was already empty.',
      sectionId: 'downloads',
      feature: 'downloads',
      clear: function () { return S.clearDownloads(); }
    });
  });

  S.onChange(render);
  render();
})(window);
