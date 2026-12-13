/*
 * Error page (yoroxy://error): explains why an address could not be opened
 * and offers going back and a new tab, plus a reload when reloading can retry something
 * (the proxy failing to start, with the address that failed). The
 * parameters come from the address bar, so they are only ever written with
 * textContent, and the ones shown are length-capped first.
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
  /* Shown in the detail line, so bounded like the shell bounds them: a name
   * is at most 512 characters and a scheme has a scheme's shape. Anything
   * else is not echoed back at length. */
  var rawName = params.get('name') || '';
  var name = rawName.slice(0, 512);
  if (name.length < rawName.length &&
      name.charCodeAt(name.length - 1) >= 0xd800 &&
      name.charCodeAt(name.length - 1) <= 0xdbff) {
    name = name.slice(0, -1); // never leave half of a surrogate pair
  }
  var rawScheme = (params.get('scheme') || '').toLowerCase();
  var scheme = /^[a-z][a-z0-9+.-]{0,63}$/.test(rawScheme) ? rawScheme : '';

  var pages = {
    'not-found': {
      heading: "This page doesn't exist",
      detail: 'yoroxy://' + name + ' is not a valid internal page.'
    },
    'unsupported-scheme': {
      heading: "This address can't be opened",
      detail: scheme ? 'The "' + scheme + ':" scheme isn\'t supported.'
        : 'That kind of address isn\'t supported.'
    },
    'invalid-address': {
      heading: "That address can't be opened",
      detail: 'The port in that address is out of range. It was not sent to a search engine.'
    },
    'credentials': {
      heading: "This address can't be opened",
      detail: 'It looks like it contains a username and password, but the host part is not a valid address. It was not sent to a search engine.'
    },
    'sw-failed': {
      heading: "Yoroxy couldn't start",
      detail: 'Something Yoroxy needs in order to open pages failed to ' +
        'start. Reload the page and try again.'
    }
  };
  /* Own properties only: "?type=constructor" is an unknown error. */
  var known = type && Object.prototype.hasOwnProperty.call(pages, type);
  var page = known ? pages[type] : {
    heading: 'Something went wrong',
    detail: 'An unknown error occurred.'
  };

  /* textContent only: the parameters come from the address bar */
  /* The code shown is a plain label; internal type names stay internal. */
  document.getElementById('code').textContent =
    known && type !== 'sw-failed' ? type : 'error';
  document.getElementById('heading').textContent = page.heading;
  document.getElementById('detail').textContent = page.detail;

  var actionError = document.getElementById('action-error');
  function showActionError(message) {
    actionError.textContent = message;
    actionError.hidden = false;
  }

  document.getElementById('back').addEventListener('click', function () {
    if (Y.shellClient.back()) return;
    if (Y.shellClient.inShell()) {
      showActionError('Going back is not available from here.');
      return;
    }
    if (global.history.length > 1) global.history.back();
    else location.href = '/internal/newtab.html';
  });
  document.getElementById('new-tab').addEventListener('click', function () {
    if (Y.shellClient.newTab()) return;
    if (Y.shellClient.inShell()) {
      showActionError('A new tab could not be opened from here.');
      return;
    }
    location.href = '/internal/newtab.html';
  });
  /*
   * Reload only exists when it can retry the address that failed. For the
   * other errors there is nothing to retry - the address itself was
   * refused - and reloading this page would only show the same error, so
   * the button is hidden and New tab is the way out.
   */
  var retry = (params.get('url') || '').trim();
  var reloadBtn = document.getElementById('reload');
  var canRetry = type === 'sw-failed' && /^https?:\/\//i.test(retry);
  if (!canRetry) {
    reloadBtn.hidden = true;
    if (type === 'sw-failed') {
      document.getElementById('detail').textContent =
        'Something Yoroxy needs in order to open pages failed to start. ' +
        'Open a new tab and try again.';
    }
  }
  reloadBtn.addEventListener('click', function () {
    if (!canRetry) return;
    if (retry.length > Y.shellClient.maxSubmitLength) {
      showActionError('That address is too long to open.');
      return;
    }
    if (Y.shellClient.submit(retry)) return;
    if (Y.shellClient.inShell()) {
      showActionError('That address could not be opened from here. Open a new tab and enter it there.');
      return;
    }
    location.href = '/container.html#goto=' + encodeURIComponent(retry);
  });
})(window);
