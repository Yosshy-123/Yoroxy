/*
 * Error page (yoroxy://error): explains why an address could not be opened
 * and offers a new tab or a reload. The parameters come from the address
 * bar, so they are only ever written with textContent.
 *
 * Inside the shell the buttons ask the shell (common/shell-client.js) and
 * never fall back to navigating this frame, which would replace the tab's
 * page; a request the shell cannot take is reported on the page instead.
 * Opened on its own, the page navigates itself.
 */
(function (global) {
  'use strict';

  /* Taken at load time: the global is removed once the page has started. */
  var Y = global.Yoroxy;

  var params = new URLSearchParams(location.search);
  var type = params.get('type');
  var name = params.get('name') || '';
  var scheme = params.get('scheme') || '';

  var pages = {
    'not-found': {
      heading: "This page doesn't exist",
      detail: 'yoroxy://' + name + ' is not a valid internal page.'
    },
    'unsupported-scheme': {
      heading: "This address can't be opened",
      detail: 'The "' + scheme + ':" scheme isn\'t supported.'
    },
    'credentials': {
      heading: "This address can't be opened",
      detail: 'It looks like it contains a username and password, but the host part is not a valid address. It was not sent to a search engine.'
    },
    'sw-failed': {
      heading: "The proxy couldn't start",
      detail: 'The service worker failed to start. Reload the page and try again.'
    }
  };
  /* Own properties only: "?type=constructor" is an unknown error. */
  var known = type && Object.prototype.hasOwnProperty.call(pages, type);
  var page = known ? pages[type] : {
    heading: 'Something went wrong',
    detail: 'An unknown error occurred.'
  };

  /* textContent only: the parameters come from the address bar */
  document.getElementById('code').textContent = known ? type : 'error';
  document.getElementById('heading').textContent = page.heading;
  document.getElementById('detail').textContent = page.detail;

  var actionError = document.getElementById('action-error');
  function showActionError(message) {
    actionError.textContent = message;
    actionError.hidden = false;
  }

  document.getElementById('new-tab').addEventListener('click', function () {
    if (Y.shellClient.newTab()) return;
    if (Y.shellClient.inShell()) {
      showActionError('A new tab could not be opened from here.');
      return;
    }
    location.href = '/internal/newtab.html';
  });
  document.getElementById('reload').addEventListener('click', function () {
    /* sw-failed: start the worker again and retry the address that failed */
    var retry = params.get('url');
    if (type === 'sw-failed' && retry && /^https?:\/\//i.test(retry)) {
      if (retry.length > Y.shellClient.maxSubmitLength) {
        showActionError('That address is too long to open.');
        return;
      }
      if (Y.shellClient.submit(retry)) return;
      if (Y.shellClient.inShell()) {
        showActionError('That address could not be opened from here. Open a new tab and enter it there.');
        return;
      }
      location.href = '/container.html?goto=' + encodeURIComponent(retry);
      return;
    }
    location.reload();
  });
})(window);
