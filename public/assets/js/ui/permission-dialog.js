/*
 * The site permission prompt of the interface: a site in a tab asks for a
 * powerful feature (camera, location, ...) and the user answers here, in
 * this document, where no page can draw over it, read it or click it.
 *
 *   var prompt = Y.ui.createPermissionDialog({
 *     onDecision(id, decision, features?) })
 *   prompt.request({ id, origin, topOrigin?, features, detail })
 *                                      queue one request
 *   prompt.cancel(id)                          withdraw it, no decision
 *
 * `detail` is the granularity inside the one feature (config.js
 * Y.permissionDetail), or null; the prompt names it, and requests
 * join only when origin, features and detail all match, so one
 * answer never covers a wider form of the feature than was shown.
 *
 * decision is 'allow' (this once), 'always' (remember for this origin),
 * 'block', or 'dismiss' (Escape or a click outside the prompt: no
 * answer, and no block cooldown). With several features, each has a
 * checkbox and an allowing answer names the checked subset in
 * `features`; the unchecked ones are refused. A request that arrives
 * while the queue is full answers 'block'. Nothing is remembered
 * here: an 'always' answer is stored by the container, which owns
 * the settings. When the asking frame is embedded in another site,
 * topOrigin names that top site and the prompt shows both.
 *
 * One prompt is shown at a time. Requests for the same origin and the same
 * features join the prompt already waiting for them and share its answer;
 * different requests queue in arrival order, and the prompt says how
 * many are waiting behind it. While a prompt is shown the tab bar
 * stays usable - switching tabs does not answer or move the prompt,
 * which stays attributed to the tab that asked - so the prompt is
 * not modal: Tab cycles the prompt's controls (the feature
 * checkboxes, then the answer buttons) only while focus is inside
 * it. The prompt states what each answer does: Allow covers this
 * request, Always allow is remembered for 90 days (never saved for
 * an http site), Block refuses and the site cannot ask again for
 * 5 minutes, and a feature left unchecked is refused.
 * Closing the last prompt returns focus to the control that had it
 * when the first one appeared, when focus is still in the prompt.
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
  function displayOrigin(origin) {
    return Y.originDisplay.displayOrigin(origin);
  }

  /* Requests waiting at once, the one on screen included. A site can ask
   * again; a queue nobody can work through only buries the answer. */
  var MAX_PENDING = 8;

  /* How long Allow / Always allow stay unresponsive after a prompt is
   * shown; Block is never held back. */
  var GRANT_GUARD_MS = 750;

  /* What each feature is called in the prompt, as the end of the sentence
   * "<origin> wants to ...". The feature names are the 30 names defined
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
    'persistent-storage': 'store data on this device persistently',
    'gamepad': 'read your gamepads',
    'otp-credentials': 'read a one-time code sent to you',
    'identity-credentials-get': 'sign in with a federated identity',
    'device-enumeration': 'list your media devices'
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
  /* Not aria-modal: the tab bar stays usable while the prompt is
   * shown, so the declaration would not match the behaviour. */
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

  var featureList = el('div', null, 'permission-features');
  dialog.appendChild(featureList);
  var consequences = el('ul', 'permission-consequences',
    'permission-consequences');
  dialog.appendChild(consequences);
  var guardNote = el('p', 'permission-guard', 'permission-guard',
    'Allow becomes available in a moment, so a click or key press ' +
    'already on its way cannot grant access unseen. Block answers ' +
    'at once.');
  guardNote.hidden = true;
  dialog.appendChild(guardNote);
  var queueNote = el('p', 'permission-queue', 'permission-queue');
  queueNote.hidden = true;
  dialog.appendChild(queueNote);
  var actions = el('div', null, 'permission-actions');
  var blockBtn = el('button', 'permission-block', 'permission-btn', 'Block');
  var alwaysBtn = el('button', 'permission-always', 'permission-btn', 'Always allow');
  var allowBtn = el('button', 'permission-allow', 'permission-btn permission-btn-primary', 'Allow');
  [blockBtn, alwaysBtn, allowBtn].forEach(function (btn) {
    btn.type = 'button';
    btn.setAttribute('aria-describedby',
      'permission-consequences permission-guard');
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
    function noneChecked() {
      var entry = queue[0];
      return !!(entry && entry.checkboxes && entry.checkboxes.length &&
        !entry.checkboxes.some(function (box) { return box.checked; }));
    }

    function reflectGuard() {
      var guarded = grantGuarded();
      var empty = noneChecked();
      guardNote.hidden = !guarded;
      [alwaysBtn, allowBtn].forEach(function (btn) {
        if (guarded || empty) btn.setAttribute('aria-disabled', 'true');
        else btn.removeAttribute('aria-disabled');
        btn.classList.toggle('permission-btn-guarded', guarded || empty);
      });
    }

    function reflectQueue() {
      var waiting = Math.max(0, queue.length - 1);
      queueNote.hidden = waiting === 0;
      queueNote.textContent = waiting
        ? waiting + (waiting === 1
          ? ' more request is waiting after this one.'
          : ' more requests are waiting after this one.')
        : '';
    }

    function keyOf(req) {
      return req.origin + '\n' + (req.topOrigin || '') + '\n' +
        req.features.slice().sort().join(',') +
        '\n' + Y.permissionDetail.key(req.detail || null);
    }

    function pendingCount() {
      return queue.reduce(function (n, entry) { return n + entry.ids.length; }, 0);
    }

    function setInert(on) {
      /* The toolbar, context menu and drawer backdrop stay out of
       * the way, but the tab bar remains usable while a prompt is
       * shown: switching tabs neither answers nor moves it. */
      ['toolbar', 'ctxmenu', 'drawer-backdrop'].forEach(function (id) {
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
      if (entry.topOrigin && entry.topOrigin !== entry.origin) {
        notes.push('This request comes from a frame embedded in ' +
          displayOrigin(entry.topOrigin) + '.');
      }
      notes = notes.concat(detailNotes(entry.detail));
      /* One checkbox per feature when several are asked for: an
       * allowing answer covers the checked ones only. A single
       * feature needs no checkbox; Block is its refusal. */
      featureList.textContent = '';
      entry.checkboxes = [];
      if (entry.features.length > 1) {
        entry.features.forEach(function (feature) {
          var label = el('label', null, 'permission-feature-choice');
          var box = document.createElement('input');
          box.type = 'checkbox';
          box.checked = true;
          box.setAttribute('data-feature', feature);
          label.appendChild(box);
          label.appendChild(document.createTextNode(
            ' ' + (FEATURE_PHRASES[feature] || feature)));
          box.addEventListener('change', reflectGuard);
          featureList.appendChild(label);
          entry.checkboxes.push(box);
        });
      }
      var isHttp = entry.origin.indexOf('http://') === 0;
      if (isHttp) {
        notes.push('This site uses http://, so its connection is not ' +
          'encrypted, and Always allow is not saved for it: the answer ' +
          'covers this request only.');
      }
      alwaysBtn.textContent = isHttp
        ? 'Always allow (this time only)'
        : 'Always allow (90 days)';
      consequences.textContent = '';
      var lines = [
        'Allow: this request only.',
        isHttp
          ? 'Always allow: not saved for an http site, so it also ' +
            'covers this request only.'
          : 'Always allow: remembered for this site for 90 days.',
        'Block: refused, and this site cannot ask again for 5 minutes.'
      ];
      if (entry.features.length > 1) {
        lines.push('A feature left unchecked is refused. ' +
          'With none checked, Allow and Always allow are unavailable.');
      }
      lines.forEach(function (line) {
        consequences.appendChild(el('li', null, null, line));
      });
      if (entry.features.some(function (f) {
        return f === 'camera' || f === 'microphone' || f === 'display-capture';
      })) {
        notes.push('Blocking or removing a grant later does not stop a ' +
          'stream that is already running; it applies the next time the ' +
          'site asks.');
      }
      desc.textContent = notes.join(' ');
      reflectQueue();
      reflectGuard();
      announcer.textContent = '';
      announcer.textContent = originEl.textContent + ' wants to ' +
        featureEl.textContent + '. ' + desc.textContent +
        (queueNote.hidden ? '' : ' ' + queueNote.textContent);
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
       * queued: the prompt stays up for a deliberate answer. Block
       * and dismiss grant nothing and answer at once. */
      if ((decision === 'allow' || decision === 'always') &&
          (grantGuarded() || noneChecked())) return;
      var entry = queue.shift();
      if (!entry) return;
      var features = null;
      if ((decision === 'allow' || decision === 'always') &&
          entry.checkboxes && entry.checkboxes.length) {
        features = entry.checkboxes.filter(function (box) {
          return box.checked;
        }).map(function (box) { return box.getAttribute('data-feature'); });
      }
      if (queue.length) show(queue[0]);
      else hide();
      entry.ids.forEach(function (id) { onDecision(id, decision, features); });
    }

    function onKey(ev) {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        decide('dismiss');
        return;
      }
      /* Modified keys are shell shortcuts. Tab switching (Alt+1..9,
       * Alt+T, Alt+W, Alt+PageDown / Alt+PageUp) still runs while
       * the prompt is open - the same list shortcuts.js and the
       * container's forwarded-shortcut gate allow; the rest do not,
       * so a shortcut cannot answer or bypass the prompt. */
      if (ev.altKey || ev.ctrlKey || ev.metaKey) {
        /* Zoom answers no prompt, so it runs while one is open.
         * A find chord is claimed by the shortcut handler and
         * does not run, so the browser's own find stays out. */
        if (Y.zoomShortcutAction && Y.zoomShortcutAction(ev)) return;
        if (Y.findShortcutAction && Y.findShortcutAction(ev)) return;
        if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey &&
            (/^Digit[1-9]$/.test(ev.code) || ev.code === 'KeyT' ||
             ev.code === 'KeyW' || ev.code === 'PageDown' ||
             ev.code === 'PageUp')) {
          return; /* the shortcut handler runs it */
        }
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
        /* Focus outside the prompt (the tab bar, say) keeps its own
         * Tab order; the cycle applies inside the prompt. */
        if (!dialog.contains(document.activeElement)) return;
        ev.preventDefault();
        ev.stopPropagation();
        /* The cycle follows the visual order: the feature
         * checkboxes first, then the answer buttons. */
        var entry = queue[0];
        var buttons = (entry && entry.checkboxes
          ? entry.checkboxes.slice() : [])
          .concat([blockBtn, alwaysBtn, allowBtn]);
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
      if (ev.target === backdrop) decide('dismiss');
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
        var entry = { ids: [req.id], origin: req.origin, topOrigin: req.topOrigin || null, features: req.features.slice(), detail: req.detail || null, key: key, checkboxes: [] };
        queue.push(entry);
        if (queue.length === 1) show(entry);
        else reflectQueue();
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
          } else {
            reflectQueue();
          }
          return;
        }
      }
    };
  }

  Y.ui.createPermissionDialog = createPermissionDialog;
})(window);
