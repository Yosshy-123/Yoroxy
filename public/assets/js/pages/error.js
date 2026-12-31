/*
 * Error page (yoroxy://error): explains why an address could not be opened
 * and offers going back and a new tab, plus a reload when reloading can retry something
 * (the proxy failing to start, a site that could not be reached in
 * one of the ways the failure distinguishes, a redirect loop, or
 * the proxy failing to open the address, each with the address that
 * failed; a destination this server blocks gets no reload, since a
 * retry meets the same refusal). The parameters come from the address bar, so they are only
 * ever written with textContent, and the ones shown are length-capped
 * first.
 *
 * Inside the shell the buttons ask the shell (common/shell-client.js) and
 * never fall back to navigating this frame, which would replace the tab's
 * page; a request the shell cannot take is reported on the page instead.
 * Opened on its own, the page navigates itself. Embedded in a page
 * (a failed frame inside a site), it offers no action of its own:
 * the frame's owner controls what the frame does next, and neither
 * the shell nor a standalone navigation is this page's to start
 * from there. The destination and its copy button still stand.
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
      detail: 'That is not a Yoroxy page.'
    },
    'unsupported-scheme': {
      heading: "This address can't be opened here",
      detail: scheme
        ? 'Addresses starting with "' + scheme + ':" belong to another ' +
          'app or to the browser itself, so Yoroxy cannot open them. ' +
          'It was not sent to a search engine.'
        : 'That kind of address belongs to another app or to the ' +
          'browser itself, so Yoroxy cannot open it.'
    },
    'invalid-address': {
      heading: "That address can't be opened",
      detail: 'The address is not valid (a bad host or port, for ' +
        'example), so nothing was opened. It was not sent to a ' +
        'search engine. Check it and try again below.'
    },
    'credentials': {
      heading: "This address can't be opened",
      detail: 'It looks like it contains a username and password, but ' +
        'the host part is not a valid address. It was not sent to a ' +
        'search engine, so the password stayed on this device.'
    },
    'sw-failed': {
      heading: "Yoroxy couldn't start",
      detail: 'Something Yoroxy needs in order to open pages failed to ' +
        'start. Reload to try the same address again.'
    },
    /* The details of the navigation failures are finished below,
     * where the destination is known: each kind names the failure
     * the service worker could distinguish (sw.js failureKind),
     * and 'network' - the kind for a failure that distinguishes
     * itself no further - says plainly that which failure it was
     * is not something the failure itself tells Yoroxy, rather
     * than naming one of them. */
    'network': {
      heading: "This site can't be reached",
      detail: 'The connection to that site failed.'
    },
    'blocked': {
      heading: 'This address is blocked',
      detail: 'Yoroxy does not connect to that destination.'
    },
    'refused': {
      heading: "This site can't be reached",
      detail: 'The connection to that site was refused.'
    },
    'unreachable': {
      heading: "This site can't be reached",
      detail: 'That site could not be resolved or reached.'
    },
    'dns': {
      heading: "This site can't be reached",
      detail: 'That name could not be resolved.'
    },
    'timeout': {
      heading: 'This site took too long to respond',
      detail: 'That site did not answer in time.'
    },
    'tls': {
      heading: 'The secure connection failed',
      detail: 'The TLS connection to that site failed.'
    },
    'invalid-response': {
      heading: "This site sent a response Yoroxy couldn't read",
      detail: 'The response from that site could not be read whole.'
    },
    'throttled': {
      heading: 'Too many requests',
      detail: 'This server is handling too many requests right now.'
    },
    'redirect-loop': {
      heading: "This page isn't redirecting properly",
      detail: 'That address redirected too many times.'
    },
    'proxy-failed': {
      heading: "Yoroxy couldn't open this page",
      detail: 'Something in Yoroxy failed while opening this ' +
        'address. Reload to try the same address again.'
    }
  };
  /* Own properties only: "?type=constructor" is an unknown error.
   * No type at all is the bare yoroxy://error address: the page
   * itself, with no error to show. */
  var known = type && Object.prototype.hasOwnProperty.call(pages, type);
  var page = known ? pages[type] : !type ? {
    heading: 'No error to show',
    detail: 'This is Yoroxy\u2019s error page. It explains why an ' +
      'address could not be opened when one fails; nothing has ' +
      'failed here.'
  } : {
    heading: 'Something went wrong',
    detail: 'An unknown error occurred.'
  };

  /* textContent only: the parameters come from the address bar */
  var heading = document.getElementById('heading');
  heading.textContent = page.heading;
  document.title = page.heading + ' - Yoroxy';
  document.getElementById('detail').textContent = page.detail;
  heading.focus();

  var actionError = document.getElementById('action-error');
  function showActionError(message) {
    actionError.setAttribute('role', 'alert');
    actionError.classList.remove('is-success');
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
  /* The address that failed arrives encoded (url-utils.js
   * internalPath, and the service worker's redirect for a failed
   * navigation); a plain one is read as written, for an address
   * typed or bookmarked by hand. */
  var retry = (params.get('url') || '').trim();
  if (retry.charAt(0) === '~') {
    try { retry = Y.urlCodec.decode(retry); } catch (err) { retry = ''; }
  }
  /* A password in the failed address is neither shown nor carried
   * further: the retry address drops it, and this page's own
   * address is rewritten to the encoded form of the address
   * without it, so the entry the shell records for this page does
   * not hold the credential either. */
  var retryHost = '';
  try {
    var parsedRetry = new URL(retry);
    if (parsedRetry.protocol === 'http:' ||
        parsedRetry.protocol === 'https:') {
      retryHost = parsedRetry.host;
      if (parsedRetry.password) {
        parsedRetry.password = '';
        retry = parsedRetry.href;
        params.set('url', Y.urlCodec.encode(retry));
        try {
          global.history.replaceState(null, '',
            location.pathname + '?' + params.toString() + location.hash);
        } catch (err) { /* the address as it stands is still shown stripped */ }
      }
    }
  } catch (err) { /* no destination to name */ }
  /* Embedded in a page, with no shell around it: no action of its
   * own (see the header). */
  var embedded = global.parent !== global && !Y.shellClient.inShell();
  var reloadBtn = document.getElementById('reload');
  /* Reloading retries the address, so it is offered for every
   * navigation failure a retry could get past. A blocked
   * destination is refused by this server's own policy and a
   * retry meets the same refusal, so it gets no reload; its
   * destination still stands below, to be checked and copied. */
  var retryable = type === 'sw-failed' || type === 'network' ||
    type === 'proxy-failed' || type === 'refused' ||
    type === 'unreachable' || type === 'dns' || type === 'timeout' ||
    type === 'tls' || type === 'invalid-response' ||
    type === 'throttled' || type === 'redirect-loop';
  var canRetry = retryable && /^https?:\/\//i.test(retry);
  var hasDestination = (retryable || type === 'blocked') &&
    /^https?:\/\//i.test(retry);
  var detail = document.getElementById('detail');
  var host = retryHost || 'that site';
  var retryAdvice = embedded ? ''
    : canRetry ? ' Check the address and reload to try again.'
    : ' Open a new tab and enter the address there.';
  if (type === 'network') {
    detail.textContent = 'The connection to ' + host +
      ' failed. The site may be down or moved, or the address ' +
      'may be wrong. Yoroxy cannot tell which from the failure ' +
      'it received.' + retryAdvice;
  } else if (type === 'blocked') {
    detail.textContent = 'Yoroxy does not connect to ' + host +
      ': that destination is on a blocked port, or at an ' +
      'address outside the ranges this server may reach. ' +
      'Reloading would meet the same refusal.' +
      (embedded ? '' : ' Open a new tab and enter another address there.');
  } else if (type === 'refused') {
    detail.textContent = 'The connection to ' + host +
      ' was refused. The site may be down, or nothing may be ' +
      'listening at that address and port.' + retryAdvice;
  } else if (type === 'unreachable') {
    detail.textContent = host + ' could not be reached: the ' +
      'name may not resolve, or the host may be unreachable ' +
      'from this server.' + retryAdvice;
  } else if (type === 'dns') {
    detail.textContent = 'The name in that address could not ' +
      'be resolved, so ' + host + ' could not be reached. The ' +
      'address may be wrong, or the name may no longer exist.' +
      retryAdvice;
  } else if (type === 'timeout') {
    detail.textContent = host + ' did not answer in time. The ' +
      'site may be overloaded, or the connection may have ' +
      'stalled before any response arrived.' + retryAdvice;
  } else if (type === 'tls') {
    detail.textContent = 'The secure (TLS) connection to ' +
      host + ' failed: the handshake or the site\u2019s ' +
      'certificate could not be verified. The site may be ' +
      'misconfigured, or that port may not serve HTTPS.' +
      retryAdvice;
  } else if (type === 'invalid-response') {
    detail.textContent = 'The response from ' + host +
      ' could not be read whole: it may have been cut short, ' +
      'sent in an encoding Yoroxy could not decode, or carried ' +
      'headers too large to accept.' + retryAdvice;
  } else if (type === 'throttled') {
    detail.textContent = 'This server refused the request to ' +
      host + ' because it is handling too many requests right ' +
      'now.' + (embedded ? ''
        : canRetry ? ' Wait a moment and reload to try again.'
        : ' Open a new tab and enter the address there.');
  } else if (type === 'redirect-loop') {
    detail.textContent = host + ' redirected too many times, ' +
      'so Yoroxy stopped instead of following the chain ' +
      'further. The site may be redirecting in a loop, or its ' +
      'cookies may not be accepted.' + retryAdvice;
  } else if (!canRetry && type === 'sw-failed') {
    detail.textContent =
      'Something Yoroxy needs in order to open pages failed to start. ' +
      'Open a new tab and enter the address there.';
  } else if (!canRetry && type === 'proxy-failed') {
    detail.textContent =
      'Something in Yoroxy failed while opening that address. ' +
      'Open a new tab and enter the address there.';
  }
  if (canRetry && !embedded && params.get('submitted') === '1' &&
      type !== 'sw-failed') {
    detail.textContent += ' Reloading opens the address again; ' +
      'it does not resend what the page submitted.';
  }
  if (!canRetry || embedded) reloadBtn.hidden = true;
  if (embedded) {
    document.getElementById('back').hidden = true;
    document.getElementById('new-tab').hidden = true;
    document.getElementById('search-form').hidden = true;
  }
  /* The destination, when this page was told it: shown so it can be
   * checked and copied, with any password left out. An address that
   * was refused for its credentials is never echoed back. */
  var destination = '';
  if (type === 'not-found' && name) destination = 'yoroxy://' + name;
  else if (type === 'unsupported-scheme' && scheme) {
    destination = scheme + ':';
  } else if (hasDestination) {
    try {
      var retryUrl = new URL(retry);
      retryUrl.password = '';
      destination = retryUrl.href;
    } catch (err) { /* no destination to show */ }
  }
  if (destination) {
    document.getElementById('destination-box').hidden = false;
    document.getElementById('destination').textContent = destination;
  }
  document.getElementById('copy-destination')
    .addEventListener('click', function () {
      /* A copied address is a status in the success colour, not
       * an alert in the danger colour; a refused copy is both. */
      var done = function (message, copied) {
        actionError.setAttribute('role', copied ? 'status' : 'alert');
        actionError.classList.toggle('is-success', !!copied);
        actionError.textContent = message;
        actionError.hidden = false;
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(destination).then(function () {
          done('Address copied.', true);
        }, function () {
          done('Copying was refused. Select the address above ' +
            'and press Ctrl+C (or Cmd+C) to copy it.');
        });
      } else {
        done('Copying is not available here. Select the address ' +
          'above and press Ctrl+C (or Cmd+C) to copy it.');
      }
    });

  /* The main way out, by situation: retry the address that failed,
   * otherwise a fresh tab (the refused address cannot be retried).
   * Embedded, there is no way out of this page's own to mark. */
  if (!embedded) {
    var primary = canRetry ? reloadBtn : document.getElementById('new-tab');
    primary.classList.add('primary');
  }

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
      /* The text is handed over in session storage, not in the
       * request address. */
      try { sessionStorage.setItem('yoroxy:newtab-prefill', text); }
      catch (err) { /* the new tab opens empty */ }
      location.href = '/internal/newtab.html';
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
    location.href = Y.urlCodec.gotoTarget(retry);
  });
})(window);
