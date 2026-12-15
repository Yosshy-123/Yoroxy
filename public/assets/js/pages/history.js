/*
 * History page (yoroxy://history): the open tabs' history for
 * this session, the closed-tab list, and the saved session. The
 * session history itself is never stored; the closed-tab list
 * and the saved session are kept only while their features are
 * on in Settings.
 */
(function (global) {
  'use strict';

  var Y = global.Yoroxy;
  var S = Y.settings;
  var P = Y.internalPage;
  var $ = P.$;
  var el = P.el;
  var plural = P.plural;

  P.initNav('history');
  P.initUndo();

  var query = '';
  var getQuery = P.initListSearch('history-search',
    'history-search-clear', function (q) {
      query = q;
      renderSaved();
      renderHistory(true);
    });

  /* ----------------------------------------------------------- history */

  var historyFetchAt = -Infinity;
  var historyLoaded = false;
  var historyTabs = null;

  function renderHistoryList() {
    var list = $('history-list');
    var status = $('history-status');
    list.textContent = '';
    if (!historyTabs) return;
    var shown = 0;
    var total = 0;
    historyTabs.forEach(function (tab) {
      total += tab.entries.length;
      var entries = tab.entries.filter(function (entry) {
        return P.matchesQuery(query,
          [entry.title, entry.url, tab.title, tab.url]);
      });
      if (query && !entries.length) return;
      shown += entries.length;
      var heading = el('h3', 'history-tab-title',
        (tab.title || tab.url) + (tab.active ? ' (active tab)' : ''));
      list.appendChild(heading);
      if (!entries.length) {
        list.appendChild(el('p', 'row-desc', 'No history entries.'));
      }
      entries.slice().reverse().forEach(function (entry) {
        var row = el('div', 'saved-row');
        var main = el('div', 'saved-main');
        var host = '';
        try { host = new URL(entry.url).hostname; } catch (err) { /* shown as-is */ }
        main.appendChild(el('span', 'saved-title',
          entry.current
            ? (entry.title || 'Current page') + ' (current page)'
            : (entry.title || host || entry.url)));
        main.appendChild(el('span', 'saved-url', entry.url));
        if (entry.truncated && !entry.current) {
          main.appendChild(el('span', 'saved-meta',
            'Address too long to jump to from here; use Back / ' +
            'Forward in that tab.'));
        }
        row.appendChild(main);
        var actions = el('span', 'saved-actions');
        if (!entry.current && !entry.truncated) {
          var go = el('button', 'btn btn-small', 'Go');
          go.type = 'button';
          go.setAttribute('aria-label', 'Go to ' + entry.url +
            ' in the tab "' + (tab.title || tab.url) + '"');
          go.addEventListener('click', function () {
            Y.shellClient.openHistory(tab.id, entry.delta);
          });
          actions.appendChild(go);
        }
        var copy = el('button', 'btn btn-small', 'Copy');
        copy.type = 'button';
        copy.setAttribute('aria-label', 'Copy address ' + entry.url);
        copy.addEventListener('click', function () {
          P.copyText(entry.url).then(function (copied) {
            P.showStatus(status, copied
              ? 'Address copied.'
              : 'Copying was refused. The address is shown in the row.');
          });
        });
        actions.appendChild(copy);
        row.appendChild(actions);
        list.appendChild(row);
      });
    });
    if (query && !shown) {
      list.appendChild(el('p', 'row-desc',
        'No history entry matches "' + query + '".'));
    }
    P.showStatus(status, plural(historyTabs.length, 'open tab', 'open tabs') +
      ', ' + plural(total, 'history entry', 'history entries') +
      ' shown (most recent 50 per tab)' +
      (query ? ', ' + shown + ' matching.' : '.'));
  }

  function renderHistory(force) {
    var now = performance.now();
    if (!force && now - historyFetchAt < 1000) return;
    historyFetchAt = now;
    var list = $('history-list');
    var status = $('history-status');
    if (!Y.shellClient || !Y.shellClient.historyList ||
        !Y.shellClient.inShell()) {
      list.textContent = '';
      P.showStatus(status,
        'History is available inside the shell, where the open tabs are.');
      return;
    }
    if (force || !historyLoaded) P.showStatus(status, 'Loading history…');
    Y.shellClient.historyList().then(function (tabs) {
      historyLoaded = true;
      if (!Array.isArray(tabs)) {
        list.textContent = '';
        P.showStatus(status,
          'History could not be read from the shell. Refresh to try again.');
        return;
      }
      historyTabs = tabs;
      if (!tabs.length) {
        list.textContent = '';
        P.showStatus(status, 'No open tabs.');
        return;
      }
      renderHistoryList();
    });
  }
  $('history-refresh').addEventListener('click', function () {
    renderHistory(true);
  });

  /* ------------------------------------------- closed tabs and session */

  function filtered(items) {
    return items.filter(function (item) {
      return P.matchesQuery(query, [item.title, item.url]);
    });
  }

  function renderSaved() {
    query = getQuery();
    var features = S.getFeatures();

    var closed = features.closedTabs ? S.getClosedTabs() : [];
    $('closed-count').textContent = features.closedTabs
      ? plural(closed.length, 'closed tab', 'closed tabs') + ' of ' +
        S.limits.closedTabs + ' kept, newest first.'
      : 'Restoring closed tabs is off; nothing is stored.';
    P.renderSavedList('closed-list', filtered(closed), {
      emptyText: query && closed.length
        ? 'No closed tab matches "' + query + '".'
        : features.closedTabs
          ? 'No closed tabs recorded. Tabs you close from now on appear here.'
          : 'Restoring closed tabs is off. Turn it on to keep the last ' +
            S.limits.closedTabs + ' tabs you close.',
      turnOnFeature: features.closedTabs || query ? null : 'closedTabs',
      onStatus: P.savedStatus('closed-tabs'),
      onDelete: function (item) {
        var index = S.getClosedTabs().findIndex(function (t) {
          return t.url === item.url && t.at === item.at;
        });
        var snapshot = S.snapshotData();
        var kept = S.getClosedTabs().filter(function (t, i) {
          return i !== index;
        });
        S.restoreData({
          settings: snapshot.settings,
          closedTabs: kept
        });
        P.showUndo('Closed tab "' + (item.title || item.url) + '" deleted.',
          function () { S.restoreData(snapshot); });
        P.focusAfterDelete($('closed-list'),
          Math.max(0, index), 'closed-tabs');
      }
    });

    var session = features.sessionRestore ? S.getSession() : null;
    $('session-count').textContent = !features.sessionRestore
      ? 'Session restore is off; no session is stored.'
      : session
        ? plural(session.tabs.length, 'tab', 'tabs') + ' saved' +
          (session.at ? ' on ' + P.formatWhen(session.at) : '') +
          '. Restoring opens them in new tabs; this History tab stays.'
        : 'No saved session yet. Open web tabs are saved as they change.';
    P.renderSavedList('session-list',
      session ? filtered(session.tabs) : [], {
        emptyText: query && session && session.tabs.length
          ? 'No saved session tab matches "' + query + '".'
          : features.sessionRestore
            ? 'No saved session. It is written as web tabs open, close and navigate.'
            : 'Session restore is off. Turn it on to save the open web tabs.',
        turnOnFeature: features.sessionRestore || query
          ? null : 'sessionRestore',
        meta: function (item) {
          if (!session) return '';
          var index = session.tabs.indexOf(item);
          var marks = [];
          if (item.pinned) marks.push('Pinned');
          if (index === session.activeIndex) marks.push('Active when saved');
          return marks.join(' · ');
        },
        onStatus: P.savedStatus('session'),
        onDelete: function (item) {
          var current = S.getSession();
          if (!current) return;
          var index = current.tabs.indexOf(item);
          if (index === -1) {
            index = current.tabs.findIndex(function (t) {
              return t.url === item.url && t.title === item.title;
            });
          }
          if (index === -1) return;
          var snapshot = S.snapshotData();
          var kept = current.tabs.filter(function (t, i) {
            return i !== index;
          });
          var activeIndex = current.activeIndex;
          if (index < activeIndex) activeIndex--;
          if (activeIndex >= kept.length) activeIndex = kept.length - 1;
          S.restoreData({
            settings: snapshot.settings,
            session: kept.length
              ? { tabs: kept, activeIndex: Math.max(0, activeIndex),
                  at: current.at }
              : null
          });
          P.showUndo('Removed "' + (item.title || item.url) +
            '" from the saved session.', function () {
            S.restoreData(snapshot);
          });
          P.focusAfterDelete($('session-list'), index, 'session');
        }
      });
    $('closed-clear').disabled = !closed.length;
    $('closed-clear').textContent = closed.length
      ? 'Delete all closed tabs (' + closed.length + ')'
      : 'Delete all closed tabs';
    $('session-clear').disabled = !session;
    var restoreBtn = $('session-restore');
    restoreBtn.disabled = !session;
    restoreBtn.textContent = session
      ? 'Restore all ' + plural(session.tabs.length, 'tab', 'tabs')
      : 'Restore session';
  }

  $('closed-clear').addEventListener('click', function () {
    var count = S.getClosedTabs().length;
    if (!count) return;
    P.confirmClearAll({
      title: 'Delete all closed tabs?',
      text: 'Delete the list of ' + plural(count, 'closed tab',
        'closed tabs') + '? Open tabs are not affected.',
      confirmLabel: 'Delete all',
      doneText: 'Closed-tab list deleted.',
      sectionId: 'closed-tabs',
      clear: function () { S.clearClosedTabs(); }
    });
  });
  $('session-clear').addEventListener('click', function () {
    var session = S.getSession();
    if (!session) return;
    P.confirmClearAll({
      title: 'Delete the saved session?',
      text: 'Delete the saved session of ' +
        plural(session.tabs.length, 'tab', 'tabs') +
        '? Open tabs are not affected, and the session is saved again ' +
        'as tabs change while session restore is on.',
      confirmLabel: 'Delete saved session',
      doneText: 'Saved session deleted.',
      sectionId: 'session',
      clear: function () { S.clearSession(); }
    });
  });
  $('session-restore').addEventListener('click', function () {
    var session = S.getSession();
    if (!session) return;
    if (Y.shellClient && Y.shellClient.restoreSession(
        session.tabs, session.activeIndex)) {
      P.showStatus($('session-status'),
        'Restoring ' + plural(session.tabs.length, 'tab', 'tabs') +
        ' in new tabs.');
      return;
    }
    P.showStatus($('session-status'),
      'Restoring needs the shell. Open Yoroxy from its start page, ' +
      'then restore the session from the History page there.');
  });

  function scrollToHash() {
    var id = global.location.hash.replace(/^#/, '');
    if (['history', 'closed-tabs', 'session'].indexOf(id) === -1) return;
    var target = $(id);
    if (!target) return;
    target.scrollIntoView({ block: 'start' });
    target.focus({ preventScroll: true });
  }

  function render() {
    renderSaved();
    renderHistory(false);
  }

  S.onChange(render);
  global.addEventListener('hashchange', scrollToHash);
  render();
  scrollToHash();
})(window);
