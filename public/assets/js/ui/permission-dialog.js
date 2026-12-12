/*
 * The site permission prompt of the interface: a site in a tab asks for a
 * powerful feature (camera, location, ...) and the user answers here, in
 * this document, where no page can draw over it, read it or click it.
 *
 *   var prompt = Y.ui.createPermissionDialog({ onDecision(id, decision) })
 *   prompt.request({ id, origin, features, detail })   queue one request
 *   prompt.cancel(id)                          withdraw it, no decision
 *
 * `detail` is the granularity inside the one feature (config.js
 * Y.permissionDetail), or null; the prompt names it, and requests
 * join only when origin, features and detail all match, so one
 * answer never covers a wider form of the feature than was shown.
 *
 * decision is 'allow' (this once), 'always' (remember for this origin) or
 * 'block'. Escape, a click on the backdrop, and a request that arrives
 * while the queue is full all answer 'block'. Nothing is remembered here:
 * an 'always' answer is stored by the container, which owns the settings.
 *
 * One prompt is shown at a time. Requests for the same origin and the same
 * features join the prompt already waiting for them and share its answer;
 * different requests queue in arrival order. While a prompt is shown the
 * rest of the interface is inert and the keyboard belongs to the prompt:
 * Tab cycles its three buttons and shell shortcuts do not run. Closing the
 * last prompt returns focus to the control that had it when the first one
 * appeared.
 *
 * For a short interval after a prompt appears, Allow and Always allow do
 * not answer it (by pointer or by key): a click or a key press that was
 * already on its way to whatever the prompt replaced cannot grant a
 * feature the user has not seen yet. Block answers at once, always.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  Y.ui = Y.ui || {};

  /* Requests waiting at once, the one on screen included. A site can ask
   * again; a queue nobody can work through only buries the answer. */
  var MAX_PENDING = 8;

  /* How long Allow / Always allow stay unresponsive after a prompt is
   * shown; Block is never held back. */
  var GRANT_GUARD_MS = 750;

  /* What each feature is called in the prompt, as the end of the sentence
   * "<origin> wants to ...". The feature names are the 26 names defined
   * in common/config.js (PERMISSION_FEATURES); pages/settings.js labels
   * the same names for the stored-grant list. */
  var FEATURE_PHRASES = {
    'camera': 'use your camera',
    'microphone': 'use your microphone',
    'display-capture': 'share your screen',
    'geolocation': 'know your location',
    'clipboard-read': 'read your clipboard',
    'payment': 'process payments',
    'notifications': 'send you notifications',
    'publickey-credentials-get': 'use a passkey to sign in',
    'publickey-credentials-create': 'create a passkey',
    'credential-management': 'use your saved credentials',
    'midi': 'use your MIDI devices',
    'usb': 'use your USB devices',
    'serial': 'use your serial devices',
    'hid': 'use your HID devices',
    'bluetooth': 'use your Bluetooth devices',
    'idle-detection': 'know when you are idle',
    'device-motion': 'sense device motion',
    'device-orientation': 'sense device orientation',
    'window-management': 'see details of your screens and windows',
    'local-fonts': 'see your locally installed fonts',
    'storage-access': 'access cookies and storage for its site',
    'screen-wake-lock': 'keep your screen awake',
    'xr-spatial-tracking': 'track your position in immersive XR',
    'encrypted-media': 'play protected (DRM) media',
    'speaker-selection': 'choose an audio output device',
    'persistent-storage': 'store data on this device persistently'
  };

  /*
   * What the detail adds to the prompt, as sentences after the
   * standing explanation: the form of the feature being asked for,
   * named whether it is the wider or the narrower one, since an
   * "always" answer is stored for exactly this form.
   */
  function detailNotes(detail) {
    if (!detail) return [];
    var notes = [];
    if ('sysex' in detail) {
      notes.push(detail.sysex
        ? 'This includes MIDI system-exclusive (sysex) messages.'
        : 'This does not include MIDI system-exclusive (sysex) messages.');
    }
    if ('xrMode' in detail) {
      var list = function (items) {
        return items && items.length ? items.join(', ') : 'none';
      };
      notes.push('The XR session mode is ' + detail.xrMode +
        '. Required session features: ' + list(detail.xrRequiredFeatures) +
        '. Optional session features: ' + list(detail.xrOptionalFeatures) + '.');
    }
    if ('storageAccessFor' in detail) {
      notes.push(detail.storageAccessFor
        ? 'The storage access is for ' + displayOrigin(detail.storageAccessFor) + '.'
        : 'The site did not name a valid site for the storage access.');
    }
    if ('all' in detail) {
      notes.push(detail.all
        ? 'This is the form of storage access that covers all sites ' +
          'the page is embedded in.'
        : 'This is the form of storage access for this site only.');
    }
    if ('keyboardLock' in detail) {
      notes.push('This includes locking the keyboard, so system ' +
        'shortcuts go to the page while it is locked.');
    }
    if ('fileSystemAccess' in detail) {
      notes.push(detail.fileSystemAccess === 'readwrite'
        ? 'This is access to a file or folder the site already holds, ' +
          'for reading and writing.'
        : 'This is access to a file or folder the site already holds, ' +
          'for reading only.');
    }
    if ('applePay' in detail) {
      notes.push('This is an Apple Pay payment request.');
    }
    return notes;
  }

  function phraseFor(features) {
    var sorted = features.slice().sort().join(',');
    if (sorted === 'camera,microphone') return 'use your camera and microphone';
    var parts = features.map(function (feature) {
      return FEATURE_PHRASES[feature] || ('use ' + feature);
    });
    if (parts.length < 2) return parts[0] || '';
    return parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
  }

  /*
   * An origin's host is ASCII (internationalised names arrive in punycode,
   * "xn--..."). The prompt shows the decoded name so the site can be
   * recognised, with the exact origin after it, so a look-alike decoded
   * name never stands alone. common/settings/schema.js shows stored
   * grants the same way.
   */
  function punycodeDecode(input) {
    var output = [];
    var n = 128;
    var i = 0;
    var bias = 72;
    var index = input.lastIndexOf('-');
    var pos;
    if (index > 0) {
      for (pos = 0; pos < index; pos++) output.push(input.charCodeAt(pos));
      index++;
    } else {
      index = 0;
    }
    function digitValue(ch) {
      var code = ch.charCodeAt(0);
      if (code >= 48 && code <= 57) return code - 22; // 0-9 -> 26-35
      if (code >= 97 && code <= 122) return code - 97; // a-z -> 0-25
      if (code >= 65 && code <= 90) return code - 65; // A-Z -> 0-25
      return -1;
    }
    function adapt(delta, numPoints, first) {
      delta = first ? Math.floor(delta / 700) : Math.floor(delta / 2);
      delta += Math.floor(delta / numPoints);
      var k = 0;
      while (delta > 455) { // ((36 - 1) * 26) / 2
        delta = Math.floor(delta / 35);
        k += 36;
      }
      return k + Math.floor(36 * delta / (delta + 38));
    }
    while (index < input.length) {
      var oldI = i;
      var w = 1;
      for (var k = 36; ; k += 36) {
        if (index >= input.length) return null;
        var digit = digitValue(input.charAt(index++));
        if (digit < 0) return null;
        i += digit * w;
        if (i > 0x7fffffff) return null;
        var t = k <= bias ? 1 : (k >= bias + 26 ? 26 : k - bias);
        if (digit < t) break;
        w *= 36 - t;
        if (w > 0x7fffffff) return null;
      }
      var outLength = output.length + 1;
      bias = adapt(i - oldI, outLength, oldI === 0);
      n += Math.floor(i / outLength);
      i %= outLength;
      if (n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return null;
      output.splice(i, 0, n);
      i++;
    }
    return String.fromCodePoint.apply(null, output);
  }

  function displayOrigin(origin) {
    var url;
    try { url = new URL(origin); } catch (err) { return origin; }
    if (url.hostname.indexOf('xn--') === -1) return origin;
    var labels = url.hostname.split('.').map(function (label) {
      if (label.indexOf('xn--') !== 0) return label;
      var decoded = punycodeDecode(label.slice(4));
      return decoded === null || decoded === '' ? label : decoded;
    });
    var shown = url.protocol + '//' + labels.join('.') +
      (url.port ? ':' + url.port : '');
    return shown === origin ? origin : shown + ' (' + origin + ')';
  }

  function el(tag, id, className, text) {
    var node = document.createElement(tag);
    if (id) node.id = id;
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  /*
   * The prompt's elements, built once and reused: #permission-backdrop
   * covers the interface and holds #permission-dialog. They exist from
   * load (hidden), so the geometry reporting in shell-ui.js can watch the
   * backdrop's hidden attribute like the context menu's.
   */
  var backdrop = el('div', 'permission-backdrop', 'permission-backdrop');
  backdrop.hidden = true;
  var dialog = el('div', 'permission-dialog', 'permission-dialog');
  dialog.setAttribute('role', 'alertdialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'permission-title');
  dialog.setAttribute('aria-describedby', 'permission-desc');
  dialog.tabIndex = -1;

  var title = el('p', 'permission-title', 'permission-title');
  var originEl = el('span', 'permission-origin', 'permission-origin');
  var featureEl = el('span', 'permission-feature', 'permission-feature');
  title.appendChild(originEl);
  title.appendChild(document.createTextNode(' wants to '));
  title.appendChild(featureEl);
  dialog.appendChild(title);
  var desc = el('p', 'permission-desc', 'permission-desc',
    'Allow this once, always allow it for this site, or block it.');
  dialog.appendChild(desc);
  /* Each prompt, including one that replaces the prompt before it in the
   * queue, is announced through this live region; the title change alone
   * is not reliably read out while focus sits on a button. */
  var announcer = el('p', 'permission-announcer', 'visually-hidden');
  announcer.setAttribute('role', 'status');
  announcer.setAttribute('aria-live', 'polite');
  dialog.appendChild(announcer);

  var actions = el('div', null, 'permission-actions');
  var blockBtn = el('button', 'permission-block', 'permission-btn', 'Block');
  var alwaysBtn = el('button', 'permission-always', 'permission-btn', 'Always allow');
  var allowBtn = el('button', 'permission-allow', 'permission-btn permission-btn-primary', 'Allow');
  [blockBtn, alwaysBtn, allowBtn].forEach(function (btn) {
    btn.type = 'button';
    actions.appendChild(btn);
  });
  dialog.appendChild(actions);
  backdrop.appendChild(dialog);
  document.body.appendChild(backdrop);

  function createPermissionDialog(opts) {
    var onDecision = opts.onDecision;
    var queue = []; // [{ ids: [...], origin, features, detail, key }], [0] is shown
    var returnFocus = null;
    /* When the prompt on screen appeared, on the monotonic clock: a
     * wall-clock step must neither lift the guard early nor hold it
     * past its interval. Before the first prompt (and after the last
     * one hides) it sits a full interval in the past, so nothing is
     * guarded then. */
    var shownAt = -GRANT_GUARD_MS;
    var guardTimer = null;

    function grantGuarded() {
      return performance.now() - shownAt < GRANT_GUARD_MS;
    }

    /* Allow / Always allow read as unavailable while the guard runs. They
     * stay focusable (aria-disabled, not disabled) so the Tab cycle and
     * the button names do not change under the user. */
    function reflectGuard() {
      var guarded = grantGuarded();
      [alwaysBtn, allowBtn].forEach(function (btn) {
        if (guarded) btn.setAttribute('aria-disabled', 'true');
        else btn.removeAttribute('aria-disabled');
        btn.classList.toggle('permission-btn-guarded', guarded);
      });
    }

    function keyOf(req) {
      return req.origin + '\n' + req.features.slice().sort().join(',') +
        '\n' + Y.permissionDetail.key(req.detail || null);
    }

    function pendingCount() {
      return queue.reduce(function (n, entry) { return n + entry.ids.length; }, 0);
    }

    function setInert(on) {
      ['app', 'ctxmenu', 'drawer-backdrop'].forEach(function (id) {
        var node = document.getElementById(id);
        if (!node) return;
        node.inert = on;
        if (on) node.setAttribute('inert', '');
        else node.removeAttribute('inert');
      });
    }

    /* The timer is what lifts the buttons' unavailable reading when
     * the guard interval ends. If it fires while the guard still
     * runs, it re-arms for the remainder: a single early firing must
     * not leave the buttons reading unavailable with nothing left
     * scheduled to lift them. */
    function armGuard() {
      if (guardTimer !== null) clearTimeout(guardTimer);
      var remaining = GRANT_GUARD_MS - (performance.now() - shownAt);
      guardTimer = setTimeout(function () {
        guardTimer = null;
        reflectGuard();
        if (grantGuarded()) armGuard();
      }, Math.max(0, remaining));
    }

    function show(entry) {
      shownAt = performance.now();
      armGuard();
      reflectGuard();
      originEl.textContent = displayOrigin(entry.origin);
      featureEl.textContent = phraseFor(entry.features);
      var notes = ['Allow this once, always allow it for this site, or block it.'];
      notes = notes.concat(detailNotes(entry.detail));
      if (entry.origin.indexOf('http://') === 0) {
        notes.push('This site uses http://, so its connection is not encrypted.');
      }
      if (entry.features.some(function (f) {
        return f === 'camera' || f === 'microphone' || f === 'display-capture';
      })) {
        notes.push('Blocking or removing a grant later does not stop a ' +
          'stream that is already running; it applies the next time the ' +
          'site asks.');
      }
      desc.textContent = notes.join(' ');
      announcer.textContent = '';
      announcer.textContent = originEl.textContent + ' wants to ' +
        featureEl.textContent + '. ' + desc.textContent;
      if (backdrop.hidden) {
        returnFocus = document.activeElement;
        backdrop.hidden = false;
        setInert(true);
        document.addEventListener('keydown', onKey, true);
      }
      /* The safe answer takes the focus, so Enter alone never grants. */
      blockBtn.focus();
    }

    function hide() {
      if (guardTimer !== null) {
        clearTimeout(guardTimer);
        guardTimer = null;
      }
      /* No prompt is shown, so no guard runs: the buttons must not
       * keep reading unavailable from a prompt that was withdrawn
       * inside its guard interval, with its timer now cleared. The
       * next prompt re-applies the guard in show(). */
      shownAt = -GRANT_GUARD_MS;
      reflectGuard();
      announcer.textContent = '';
      backdrop.hidden = true;
      setInert(false);
      document.removeEventListener('keydown', onKey, true);
      var target = returnFocus;
      returnFocus = null;
      if (target && target !== document.body && target.isConnected) {
        try { target.focus(); } catch (err) { /* ignore */ }
      } else if (dialog.contains(document.activeElement)) {
        /* Focus came from outside this document (the page in the tab):
         * drop it rather than leave it on a hidden button. */
        document.activeElement.blur();
      }
    }

    /* Answer the prompt on screen and move to the next one, if any. */
    function decide(decision) {
      /* An answer attempt re-reads the guard, so a guard timer the
       * browser delayed cannot leave the buttons reading unavailable
       * past the interval the attempt itself is judged by. */
      reflectGuard();
      /* A granting answer inside the guard interval is dropped, not
       * queued: the prompt stays up for a deliberate answer. */
      if (decision !== 'block' && grantGuarded()) return;
      var entry = queue.shift();
      if (!entry) return;
      if (queue.length) show(queue[0]);
      else hide();
      entry.ids.forEach(function (id) { onDecision(id, decision); });
    }

    function onKey(ev) {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        decide('block');
        return;
      }
      /* Modified keys are shell shortcuts; none of them run while the
       * prompt is open. */
      if (ev.altKey || ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      if ((ev.key === 'Enter' || ev.key === ' ') && grantGuarded() &&
          (document.activeElement === allowBtn ||
           document.activeElement === alwaysBtn)) {
        /* The click this key would produce is dropped by decide(); keep
         * the key itself from doing anything else either. */
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      if (ev.key === 'Tab') {
        ev.preventDefault();
        ev.stopPropagation();
        var buttons = [blockBtn, alwaysBtn, allowBtn];
        var at = buttons.indexOf(document.activeElement);
        var step = ev.shiftKey ? -1 : 1;
        /* Focus outside the cycle (the dialog itself, say) enters it at
         * the end the direction implies: Shift+Tab lands on the last
         * button, Tab on the first. */
        var next = at === -1
          ? (ev.shiftKey ? buttons.length - 1 : 0)
          : (at + step + buttons.length) % buttons.length;
        buttons[next].focus();
      }
    }

    blockBtn.addEventListener('click', function () { decide('block'); });
    alwaysBtn.addEventListener('click', function () { decide('always'); });
    allowBtn.addEventListener('click', function () { decide('allow'); });
    backdrop.addEventListener('pointerdown', function (ev) {
      if (ev.target === backdrop) decide('block');
    });

    return {
      request: function (req) {
        var key = keyOf(req);
        var i;
        for (i = 0; i < queue.length; i++) {
          if (queue[i].ids.indexOf(req.id) !== -1) return; // already waiting
        }
        for (i = 0; i < queue.length; i++) {
          if (queue[i].key === key && pendingCount() < MAX_PENDING) {
            queue[i].ids.push(req.id);
            return;
          }
        }
        if (pendingCount() >= MAX_PENDING) {
          onDecision(req.id, 'block');
          return;
        }
        var entry = { ids: [req.id], origin: req.origin, features: req.features.slice(), detail: req.detail || null, key: key };
        queue.push(entry);
        if (queue.length === 1) show(entry);
      },
      /* The requester went away: close or dequeue without a decision. */
      cancel: function (id) {
        for (var i = 0; i < queue.length; i++) {
          var at = queue[i].ids.indexOf(id);
          if (at === -1) continue;
          queue[i].ids.splice(at, 1);
          if (queue[i].ids.length) return;
          queue.splice(i, 1);
          if (i === 0) {
            if (queue.length) show(queue[0]);
            else hide();
          }
          return;
        }
      }
    };
  }

  Y.ui.createPermissionDialog = createPermissionDialog;
})(window);
