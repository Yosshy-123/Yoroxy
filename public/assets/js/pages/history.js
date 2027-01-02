/*
 * History page (yoroxy://history): the open tabs' history for
 * this session, the closed-tab list, and the saved session. The
 * session history itself is never stored; the saved session is
 * kept only while session restore is on in Settings.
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

  /* The search text the shell receives is capped
   * (shell-client.js): the box is capped the same way, as the
   * find bar's is, so the open-tabs list and the saved lists
   * below are judged by one and the same query instead of the
   * shell matching a prefix the page then filters whole. */
  $('history-search').maxLength = Y.config.MAX_HISTORY_QUERY;

  var query = '';
  var queryText = '';
  var getQuery = P.initListSearch('history-search',
    'history-search-clear', function (q, text) {
      query = q;
      queryText = text;
      renderSaved();
      /* The entries already in hand are re-filtered by the
       * new text at once, as the saved lists are: while the
       * fetch below waits out its throttle second, the
       * open-tabs list must not stand on the previous
       * search's results beside saved lists already answering
       * the new one. Until the shell answers this text, the
       * list shows the matches in hand and says it is
       * searching: no no-match verdict and no shown or
       * omitted count, which would be the previous search's
       * numbers standing as this one's. */
      if (historyTabs) renderHistoryList();
      /* Through the fetch throttle, not past it: typing
       * sends the shell one search a second at most, the
       * owed re-read carrying the latest text, instead of
       * a whole-history search per keystroke. */
      renderHistory();
    });

  /* ----------------------------------------------------------- history */

  var historyFetchAt = -Infinity;
  var historyFetchTimer = null;
  /* The tabs in hand stand only for an answered fetch - an
   * empty answer is answered, with no tabs: a failed answer
   * clears them below, so its terminal status stands on a
   * re-render instead of the previous tabs returning. */
  var historyTabs = null;
  /* The query historyTabs answers. The list is pending
   * while the search text differs from it: the entries in
   * hand are the previous search's window, re-filtered,
   * and its counts do not describe this search. */
  var historyAnsweredQuery = null;
  var historyFetchSeq = 0; // only the newest fetch may render

  /* Clearing the list under the focus hands it to the
   * section, as a rebuild leaving no row does. */
  function clearHistoryList() {
    var list = $('history-list');
    var hadFocus = list.contains(document.activeElement);
    list.textContent = '';
    if (hadFocus) $('history').focus();
  }

  /* The open tabs' history, one group per tab: the tab's
   * name heads its group (marked while it is the active
   * tab), and its entries stand newest first with the page
   * the tab stands on marked "Current page" - so the list
   * reads as what it is, each tab's Back / Forward stack,
   * not as a page of unexplained headings and links. */
  function renderHistoryList() {
    var list = $('history-list');
    var status = $('history-status');
    /* A rebuild (a search, a refetch after a settings change)
     * puts focus back on the same entry's title, by the
     * identity each row carries below, instead of dropping it
     * to the page body. */
    var capturedFocus = P.captureSavedFocus(list);
    list.textContent = '';
    if (!historyTabs) {
      if (capturedFocus) $('history').focus();
      return;
    }
    var pending = query !== historyAnsweredQuery;
    var shown = 0;
    historyTabs.forEach(function (tab) {
      var entries = tab.entries.filter(function (entry) {
        return P.matchesQuery(query,
          [entry.title, entry.url, tab.title, tab.url]);
      });
      /* The shell searched the tab's whole history for the
       * query and sent the most recent matches: a tab with no
       * match in its full history vanishes, and one whose
       * matches were capped still says how many were left out.
       * While the search is pending a tab with no match in
       * hand vanishes either way: whether it matches at all
       * is what the fetch has not answered yet, and an empty
       * group would stand as a verdict. */
      if (query && !entries.length &&
          (pending || (!tab.omittedBefore && !tab.omittedAfter))) return;
      shown += entries.length;
      var group = el('div', 'history-tab');
      var head = el('h3', 'history-tab-title');
      var icon = el('span', 'history-tab-icon');
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = Y.icons.svg('tabs');
      head.appendChild(icon);
      head.appendChild(el('span', 'history-tab-name',
        tab.title || tab.url));
      if (tab.active) {
        head.appendChild(el('span', 'history-chip', 'Active tab'));
      }
      if (entries.length && !pending) {
        /* The count is the entries standing here; while
         * the shell left some out it says so, instead of
         * reading as the tab's whole history. */
        head.appendChild(el('span', 'history-tab-count',
          tab.omittedBefore || tab.omittedAfter
            ? entries.length + ' shown'
            : plural(entries.length, 'page', 'pages')));
      }
      group.appendChild(head);
      if (!entries.length && !query && !pending) {
        group.appendChild(el('p', 'row-desc history-omitted',
          'No history entries.'));
      }
      /* The list runs newest first, so the entries left out
       * after the window stand above it and the ones before it
       * below. Without a search the window always holds the
       * current page; a search's window holds matches, and
       * the current page stands in it only while it matches. */
      if (!pending && tab.omittedAfter) {
        group.appendChild(el('p', 'row-desc history-omitted',
          plural(tab.omittedAfter,
            query ? 'later matching entry' : 'later entry',
            query ? 'later matching entries' : 'later entries') +
          ' not shown.'));
      }
      /* The stack as a timeline, newest first: entries the
       * tab stepped back from stand above the current page
       * under "Forward", the pages Back returns to below it
       * under "Back" - the two directions a browser's own
       * Back / Forward buttons move, named where they stand
       * instead of left for the reader to infer. Each
       * direction heads its own list, so the direction and
       * the order reach assistive technology as they reach
       * the eye; the current page stands between the lists
       * under its chip. While a search hides the current
       * page the directions cannot be told apart, so the
       * matches stand in one list with no heading. The lists
       * carry no reversed or start: their numbers are not
       * shown, the headings and the omitted-entry notes say
       * where the window stands, and a start would spell the
       * entries' internal history index, which names nothing
       * to the reader. */
      var stack = el('div', 'history-entries');
      group.appendChild(stack);
      var currentEntry = entries.filter(function (entry) {
        return entry.current;
      })[0];
      var sectionState = null;
      var entryHost = stack;
      function startSection(state) {
        sectionState = state;
        if (state === 'Forward' || state === 'Back') {
          var heading = el('h4', 'history-direction', state);
          heading.appendChild(el('span', 'visually-hidden',
            state === 'Forward'
              ? ', pages ahead of the current page, newest first'
              : ', pages before the current page, newest first'));
          stack.appendChild(heading);
        }
        if (state === 'Current') {
          entryHost = stack;
        } else {
          entryHost = el('ol', 'history-entry-list');
          stack.appendChild(entryHost);
        }
      }
      entries.slice().reverse().forEach(function (entry) {
        var state = !currentEntry ? ''
          : entry.current ? 'Current'
          : entry.index > currentEntry.index ? 'Forward' : 'Back';
        if (state !== sectionState) startSection(state);
        var rowClass = 'saved-row history-row' +
          (entry.current ? ' is-current' : '');
        var row = state === 'Current'
          ? el('div', rowClass) : el('li', rowClass);
        /* The entry's identity across a rebuild: its tab, its
         * place in that tab's history, and its address - the
         * same name the Go action itself is verified by. */
        row.__savedIdentity = JSON.stringify(
          [tab.id, entry.index, entry.url]);
        var dot = el('span', 'history-dot');
        dot.setAttribute('aria-hidden', 'true');
        row.appendChild(dot);
        var main = el('div', 'saved-main');
        var host = '';
        var port = '';
        try {
          var parsed = new URL(entry.url);
          host = parsed.hostname;
          port = parsed.port;
        } catch (err) { /* shown as-is */ }
        /* The site, named as displayHost names a host: an
         * internationalised host decoded beside its exact
         * punycode, the port standing on both spellings
         * where one stands - two entries on one host at
         * different ports are different sites to the reader
         * too. No scheme: the entry's address stands in the
         * title's tooltip and name, and the row names the
         * site, as a browser's history list does. */
        var shownHost = host
          ? Y.originDisplay.displayHost(host, port) : '';
        /* The title itself opens the entry, as in a
         * browser's history list; the current page's title
         * is plain text, since it stands where it would go,
         * and a chip beside it says so instead of the title
         * carrying "(current page)" as part of its name. */
        var titleText = entry.title || shownHost || entry.url;
        if (!entry.current && !entry.truncated) {
          var titleBtn = el('button', 'saved-title', titleText);
          titleBtn.type = 'button';
          titleBtn.setAttribute('data-focus-control', 'go');
          /* The name starts with the visible title. */
          titleBtn.setAttribute('aria-label', titleText +
            ', go to ' + entry.url + ' in the tab "' +
            (tab.title || tab.url) + '"');
          titleBtn.addEventListener('click', function () {
            /* The entry is named by its place and address: the
             * tab may have moved since the list was fetched, and
             * the shell recomputes the step from where it stands. */
            if (!Y.shellClient.openHistory(tab.id, entry.index,
                entry.url)) {
              P.showStatus($('history-status'),
                'That history entry could not be opened from here.',
                true);
            }
          });
          main.appendChild(titleBtn);
        } else {
          main.appendChild(el('span', 'saved-title', titleText));
        }
        if (entry.current) {
          main.appendChild(el('span', 'history-chip',
            'Current page'));
        }
        /* A web entry names its site, as a browser's history
         * list does; the full address stands in the title
         * tooltip and the button's name. An internal page
         * keeps its yoroxy:// address, which is its name. */
        var shownAddress = /^https?:\/\//.test(entry.url) && host
          ? shownHost : entry.url;
        var address = el('span', 'saved-url', shownAddress);
        if (shownAddress !== entry.url) address.title = entry.url;
        main.appendChild(address);
        if (entry.truncated && !entry.current) {
          main.appendChild(el('span', 'saved-meta',
            'Address too long to jump to from here; use Back / ' +
            'Forward in that tab.'));
        }
        row.appendChild(main);
        entryHost.appendChild(row);
      });
      if (!pending && tab.omittedBefore) {
        group.appendChild(el('p', 'row-desc history-omitted',
          plural(tab.omittedBefore,
            query ? 'earlier matching entry' : 'earlier entry',
            query ? 'earlier matching entries' : 'earlier entries') +
          ' not shown.'));
      }
      list.appendChild(group);
    });
    if (query && historyTabs.length && !shown && !pending) {
      list.appendChild(el('p', 'row-desc',
        'No history entry matches "' + queryText + '".'));
    }
    P.showStatus(status, pending ? 'Searching history…'
      : historyTabs.length ? '' : 'No open tabs.');
    P.restoreSavedFocus(list, capturedFocus);
  }

  function renderHistory() {
    var now = performance.now();
    if (now - historyFetchAt < 1000) {
      /* Throttled, not dropped: the re-read is owed when the
       * second runs out, however the request arrived (the tab
       * brought forward, a settings change). One timer stands
       * for every request in the window. */
      if (historyFetchTimer === null) {
        historyFetchTimer = setTimeout(function () {
          historyFetchTimer = null;
          renderHistory();
        }, 1000 - (now - historyFetchAt));
      }
      return;
    }
    if (historyFetchTimer !== null) {
      clearTimeout(historyFetchTimer);
      historyFetchTimer = null;
    }
    historyFetchAt = now;
    var status = $('history-status');
    if (!Y.shellClient.inShell()) {
      historyTabs = null;
      historyAnsweredQuery = null;
      clearHistoryList();
      P.showStatus(status,
        'History is available inside the shell.', true);
      return;
    }
    if (!historyTabs) P.showStatus(status, 'Loading history…');
    var fetchSeq = ++historyFetchSeq;
    var fetchedQuery = query;
    /* The query goes to the shell, which searches every open
     * tab's whole history: the entries sent back are the most
     * recent matches, not a window searched only here. The
     * answer is recorded against the query it was fetched
     * for, not the text standing when it lands: a search
     * typed while it was in flight is still pending. */
    Y.shellClient.historyList(fetchedQuery).then(function (tabs) {
      if (fetchSeq !== historyFetchSeq) return;
      /* A failed answer is not recorded as answered: it
       * leaves no tabs in hand, so typing or a re-render
       * cannot bring the previous tabs back beside its
       * terminal status. An empty answer is answered, and
       * renderHistoryList states it. The next fetch is owed
       * through the throttle as any other. */
      if (!Array.isArray(tabs)) {
        historyTabs = null;
        historyAnsweredQuery = null;
        clearHistoryList();
        P.showStatus(status,
          'History could not be read from the shell.', true);
        return;
      }
      historyAnsweredQuery = fetchedQuery;
      historyTabs = tabs;
      renderHistoryList();
    });
  }

  /* ------------------------------------------- closed tabs and session */

  /* Opening a closed-tab or saved-session row: an entry closed
   * under sandbox restrictions reopens under them, in a new tab
   * through the shell path that carries them - never by
   * navigating this tab to the address alone, which would
   * drop the isolation and let the page read the site's cookies
   * and storage. It is a single open, not a session restore.
   * Standalone, with no shell to carry them, it does not open
   * at all. An unrestricted entry opens as any saved address
   * does. */
  function openSaved(item, newTab) {
    if (!item.sandboxRestrictions) return P.openAddress(item.url, newTab);
    if (!Y.shellClient.inShell()) return false;
    return Y.shellClient.openSaved(item);
  }

  function filtered(items) {
    return items.filter(function (item) {
      return P.matchesQuery(query, [item.title, item.url]);
    });
  }

  function renderSaved() {
    query = getQuery();
    var sessionRestore = S.load().features.sessionRestore;
    /* The non-row controls this render can hide or replace:
     * the session section's Turn on (rebuilt with its empty
     * list) and each section's clear / restore buttons. The
     * search box is never
     * hidden on this page, so it needs no entry. */
    var capturedControl = P.captureControlFocus([
      [$('closed-clear'), 'closed-tabs'],
      [$('session-list').querySelector('.saved-empty button'),
        'session'],
      [$('session-restore'), 'session'],
      [$('session-clear'), 'session']
    ]);

    var closed = S.getClosedTabs();
    P.renderSavedList('closed-list', filtered(closed), {
      emptyText: query
        ? 'No closed tab matches "' + queryText + '".'
        : 'No closed tabs recorded.',
      onOpen: function (item, _index, newTab) {
        return openSaved(item, newTab);
      },
      onStatus: P.savedStatus('closed-tabs'),
      onOpenFailed: function () {
        P.savedStatus('closed-tabs')(
          'That closed tab could not be opened from here.', true);
      },
      onDelete: function (item, shownIndex) {
        var blocked = P.listBlockedText('closedTabs');
        if (blocked) {
          P.savedStatus('closed-tabs')(blocked, true);
          return;
        }
        var standing = S.getClosedTabs().some(function (t) {
          return t.url === item.url && t.at === item.at;
        });
        if (!standing) {
          P.savedStatus('closed-tabs')(
            'That closed tab was already removed.', false);
          render();
          return;
        }
        var index = S.removeClosedTab(item.url, item.at);
        P.showUndo('Closed tab "' + (item.title || item.url) +
          '" deleted.' + (S.isPersistent() ? '' :
            ' The deletion could not be saved to storage, so ' +
            'it may return when this window closes.'),
          function () {
            var restored = S.restoreClosedTab(item, index);
            if (restored === 'restored-unsaved') {
              P.savedStatus('closed-tabs')(
                'Closed tab restored in this window only: the ' +
                'change could not be saved to storage.', true);
            } else if (!restored) {
              P.savedStatus('closed-tabs')(
                P.listBlockedText('closedTabs') ||
                'Closed tab "' + (item.title || item.url) +
                '" could not be restored.', true);
            }
          });
        P.focusAfterDelete($('closed-list'), shownIndex, 'closed-tabs');
      }
    });

    var session = sessionRestore ? S.getSession() : null;
    /* The rows shown, each with its place in the saved session:
     * identical tabs are told apart by that place (pinned, active),
     * not by value, so deleting a row deletes the tab it showed. */
    var sessionRows = session ? session.tabs.map(function (item, index) {
      return { item: item, index: index };
    }).filter(function (row) {
      return P.matchesQuery(query, [row.item.title, row.item.url]);
    }) : [];
    P.renderSavedList('session-list',
      sessionRows.map(function (row) { return row.item; }), {
        emptyText: query && session && session.tabs.length
          ? 'No saved session tab matches "' + queryText + '".'
          : sessionRestore
            ? 'No saved session.'
            : P.FEATURE_NAMES.sessionRestore + ' is off.',
        turnOnSessionRestore: !sessionRestore && !query,
        meta: function (item, shownIndex) {
          if (!session) return '';
          var marks = [];
          if (item.pinned) marks.push('Pinned');
          if (sessionRows[shownIndex] &&
              sessionRows[shownIndex].index === session.activeIndex) {
            marks.push('Active when saved');
          }
          return marks.join(' · ');
        },
        /* Focus identity by the tab's place in the saved
         * session, not by its value: identical tabs are told
         * apart by place, and a filter or a deletion elsewhere
         * does not rename the row focus stands on. */
        identity: function (item, shownIndex) {
          return 'session:' + sessionRows[shownIndex].index;
        },
        onOpen: function (item, _index, newTab) {
          return openSaved(item, newTab);
        },
        onStatus: P.savedStatus('session'),
        onOpenFailed: function () {
          P.savedStatus('session')(
            'That saved session tab could not be opened from here.',
            true);
        },
        onDelete: function (item, shownIndex) {
          var blocked = P.listBlockedText('sessionRestore');
          if (blocked) {
            P.savedStatus('session')(blocked, true);
            return;
          }
          var current = S.getSession();
          if (!current) {
            P.savedStatus('session')(
              'That saved session tab was already removed.', false);
            render();
            return;
          }
          /* The row's own place first: current holds fresh objects,
           * and identical tabs differ only by place. If the session
           * moved under the page, fall back to the first tab that
           * matches in full, pin included. */
          var rendered = sessionRows[shownIndex];
          var index = rendered ? rendered.index : -1;
          function same(t) {
            return t && t.url === item.url && t.title === item.title &&
              !!t.pinned === !!item.pinned &&
              JSON.stringify(t.sandboxRestrictions || null) ===
                JSON.stringify(item.sandboxRestrictions || null);
          }
          if (!same(current.tabs[index])) {
            index = current.tabs.findIndex(same);
          }
          if (index === -1) {
            P.savedStatus('session')(
              'That saved session tab was already removed.', false);
            render();
            return;
          }
          var wasActive = index === current.activeIndex;
          var removedTab = S.removeSessionTab(index);
          P.showUndo('Removed "' + (item.title || item.url) +
            '" from the saved session.' +
            (removedTab && removedTab.persisted === false
              ? ' The removal could not be saved to storage, ' +
                'so it may return when this window closes.'
              : ''), function () {
            var restored = S.restoreSessionTab(item, index, wasActive);
            if (restored === 'restored-unsaved') {
              P.savedStatus('session')(
                'Saved session tab restored in this window ' +
                'only: the change could not be saved to ' +
                'storage.', true);
            } else if (!restored) {
              P.savedStatus('session')(
                P.listBlockedText('sessionRestore') ||
                '"' + (item.title || item.url) +
                '" could not be restored to the saved session.', true);
            }
          });
          P.focusAfterDelete($('session-list'), shownIndex, 'session');
        }
      });
    $('closed-clear').hidden = !closed.length;
    $('closed-clear').parentElement.hidden = !closed.length;
    $('closed-clear').textContent = closed.length
      ? 'Delete all closed tabs (' + closed.length + ')'
      : 'Delete all closed tabs';
    $('session-clear').hidden = !session;
    $('session-clear').textContent = session
      ? 'Delete saved session (' + session.tabs.length + ')'
      : 'Delete saved session';
    var restoreBtn = $('session-restore');
    restoreBtn.hidden = !session;
    restoreBtn.parentElement.hidden = !session;
    restoreBtn.textContent = session
      ? 'Restore all ' + plural(session.tabs.length, 'tab', 'tabs')
      : 'Restore session';
    P.restoreControlFocus(capturedControl);
  }

  $('closed-clear').addEventListener('click', function () {
    var count = S.getClosedTabs().length;
    if (!count) return;
    P.confirmClearAll({
      title: 'Delete all closed tabs?',
      text: function () {
        return 'Delete the list of ' +
          plural(S.getClosedTabs().length, 'closed tab', 'closed tabs') +
          '? Open tabs are not affected.';
      },
      confirmLabel: 'Delete all',
      doneText: 'Closed-tab list deleted.',
      alreadyText: 'The closed-tab list was already empty.',
      sectionId: 'closed-tabs',
      feature: 'closedTabs',
      clear: function () { return S.clearClosedTabs(); }
    });
  });
  $('session-clear').addEventListener('click', function () {
    var session = S.getSession();
    if (!session) return;
    P.confirmClearAll({
      title: 'Delete the saved session?',
      text: function () {
        var current = S.getSession();
        return 'Delete the saved session of ' +
          plural(current ? current.tabs.length : 0, 'tab', 'tabs') +
          '? Open tabs are not affected, and the session is saved again ' +
          'as tabs change while session restore is on.';
      },
      confirmLabel: 'Delete saved session',
      doneText: 'Saved session deleted.',
      alreadyText: 'The saved session was already deleted.',
      sectionId: 'session',
      feature: 'sessionRestore',
      clear: function () { return S.clearSession(); }
    });
  });
  $('session-restore').addEventListener('click', function () {
    if (!S.getSession()) return;
    P.openConfirm({
      danger: false,
      title: 'Restore the saved session?',
      text: function () {
        var current = S.getSession();
        return current
          ? 'Restore all ' +
            plural(current.tabs.length, 'saved tab', 'saved tabs') +
            '? They open alongside the tabs already open, so a ' +
            'saved tab that is already open opens again as a ' +
            'duplicate; the tab limit may stop some from opening.'
          : 'The saved session is no longer available.';
      },
      confirmLabel: 'Restore all',
      onConfirm: function () {
        /* The session as it stands at confirmation, not as it
         * stood when the dialog was asked for. */
        var session = S.getSession();
        if (!session) {
          P.showStatus($('session-status'),
            'The saved session is no longer available.', true);
          return;
        }
        if (Y.shellClient.restoreSession(
            session.tabs, session.activeIndex)) {
          /* Sent, not restored: the shell reports how many tabs
           * actually opened (the tab limit may stop some). */
          P.showStatus($('session-status'),
            'Restore request sent for ' +
            plural(session.tabs.length, 'tab', 'tabs') + '.');
          return;
        }
        P.showStatus($('session-status'),
          'Restoring needs the shell. Open Yoroxy from its start ' +
          'page, then restore the session from the History page ' +
          'there.', true);
      }
    });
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
    P.renderStorageWarning();
    renderSaved();
    renderHistory();
  }

  S.onChange(render);
  /* Brought forward after other tabs have moved, or another
   * tab landed or closed while this page stands: the open-tabs
   * list is re-read, as it was when the page loaded. */
  Y.shellClient.onReRead(function () { renderHistory(); });
  global.addEventListener('hashchange', scrollToHash);
  render();
  scrollToHash();
})(window);
