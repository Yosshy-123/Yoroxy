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
      code: 'Page not found',
      heading: "This page doesn't exist",
      detail: 'yoroxy://' + name + ' is not a Yoroxy page. Check the ' +
        'spelling, or go to the New Tab page or Settings below.'
    },
    'unsupported-scheme': {
      code: 'Unsupported address',
      heading: "This address can't be opened here",
      detail: scheme
        ? 'Addresses starting with "' + scheme + ':" belong to another ' +
          'app or to the browser itself, so Yoroxy cannot open them. ' +
          'It was not sent to a search engine.'
        : 'That kind of address belongs to another app or to the ' +
          'browser itself, so Yoroxy cannot open it.'
    },
    'invalid-address': {
      code: 'Invalid address',
      heading: "That address can't be opened",
      detail: 'The address is not valid (a bad host or port, for ' +
        'example), so nothing was opened. It was not sent to a ' +
        'search engine. Check it and try again below.'
    },
    'credentials': {
      code: 'Invalid address',
      heading: "This address can't be opened",
      detail: 'It looks like it contains a username and password, but ' +
        'the host part is not a valid address. It was not sent to a ' +
        'search engine, so the password stayed on this device.'
    },
    'sw-failed': {
      code: 'Yoroxy could not start',
      heading: "Yoroxy couldn't start",
      detail: 'Something Yoroxy needs in order to open pages failed to ' +
        'start. Reload to try the same address again.'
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
    known ? page.code : 'Something went wrong';
  var heading = document.getElementById('heading');
  heading.textContent = page.heading;
  document.title = page.heading + ' - Yoroxy';
  document.getElementById('detail').textContent = page.detail;
  heading.focus();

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
        'Open a new tab and enter the address there.';
    }
  }
  /* The destination, when this page was told it: shown so it can be
   * checked and copied, with any password left out. An address that
   * was refused for its credentials is never echoed back. */
  var destination = '';
  if (type === 'not-found' && name) destination = 'yoroxy://' + name;
  else if (type === 'unsupported-scheme' && scheme) {
    destination = scheme + ':';
  } else if (canRetry) {
    try {
      var retryUrl = new URL(retry);
      retryUrl.password = '';
      destination = retryUrl.href;
    } catch (err) { /* no destination to show */ }
  }
  if (destination) {
    document.getElementById('destination-box').hidden = false;
    document.getElementById('destination').textContent = destination;
    document.getElementById('destination-label').textContent =
      type === 'unsupported-scheme' ? 'Address type' : 'Address';
  }
  document.getElementById('copy-destination')
    .addEventListener('click', function () {
      var done = function (message) {
        var node = document.getElementById('action-error');
        node.textContent = message;
        node.hidden = false;
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(destination).then(function () {
          done('Address copied.');
        }, function () {
          done('Copying was refused. The address is shown above.');
        });
      } else {
        done('Copying is not available here. The address is shown above.');
      }
    });

  /* The main way out, by situation: retry what failed to start,
   * otherwise a fresh tab (the refused address cannot be retried). */
  var primary = canRetry ? reloadBtn : document.getElementById('new-tab');
  primary.classList.add('primary');

  function goInternal(name) {
    if (Y.shellClient.submit('yoroxy://' + name)) return true;
    if (Y.shellClient.inShell()) {
      showActionError('That page could not be opened from here.');
      return false;
    }
    location.href = '/internal/' + name + '.html';
    return true;
  }
  document.getElementById('home-link')
    .addEventListener('click', function (ev) {
      ev.preventDefault();
      goInternal('newtab');
    });
  document.getElementById('prefs-link')
    .addEventListener('click', function (ev) {
      ev.preventDefault();
      goInternal('settings');
    });
  document.getElementById('search-form')
    .addEventListener('submit', function (ev) {
      ev.preventDefault();
      var text = document.getElementById('search-input').value.trim();
      if (!text) return;
      if (text.length > Y.shellClient.maxSubmitLength) {
        showActionError('That address is too long to open. Shorten it and try again.');
        return;
      }
      if (Y.shellClient.submit(text)) return;
      if (Y.shellClient.inShell()) {
        showActionError('That address could not be opened from here.');
        return;
      }
      location.href = '/internal/newtab.html?q=' + encodeURIComponent(text);
    });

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
