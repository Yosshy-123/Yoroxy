/*
 * The site permission prompt of the interface: a site in a tab asks for a
 * powerful feature (camera, location, ...) and the user answers here, in
 * this document, where no page can draw over it, read it or click it.
 *
 *   var prompt = Y.ui.createPermissionDialog({
 *     onDecision(id, decision, features),
 *     onFocusReturn(id) })
 *   prompt.request({ id, origin, topOrigin?, features, detail })
 *                                      show one request
 *   prompt.cancel(id)                          withdraw it, no decision
 *
 * `detail` is the granularity inside the one feature (common/permission-detail.js), or null; the prompt names it, so one
 * answer never covers a wider form of the feature than was shown.
 * The container queues requests and sends one at a time; it hides
 * the prompt (cancel) while its tab is in the background and
 * requests it again when the tab returns, so
 * it never stands over an unrelated tab.
 *
 * decision is 'allow' (this once), 'always' (remember for this origin),
 * 'block', or 'dismiss' (Escape or a click outside the prompt: no
 * answer, and no block cooldown). `features` always names what an
 * allowing answer allows: with several features, each has a
 * checkbox and the checked subset is named, the unchecked ones
 * refused; a single feature is named itself; block and dismiss
 * name none. Nothing is remembered here: an 'always' answer is
 * stored by the container, which owns
 * the settings. When the asking frame is embedded in another site,
 * topOrigin names that top site and the prompt shows both.
 *
 * One prompt is shown at a time. While a prompt is shown the tab bar
 * stays usable - switching tabs does not answer the prompt; it
 * hides while its tab is in the background and returns with it -
 * so the prompt is not modal: Tab cycles the prompt's controls (the
 * scrolling text when it overflows its room, the feature
 * checkboxes, then the answer buttons) only while focus is inside
 * it. The prompt states what each answer does: Allow covers this
 * request, Always allow is remembered for 90 days (never saved for
 * an http site), Block refuses and the site cannot ask again for
 * 5 minutes, and a feature left unchecked is refused.
 * Closing the prompt returns focus to the control that had it
 * when the prompt appeared, when focus is still in the prompt.
 * When that place was not in this document - the page in the tab,
 * whose focused element this document cannot name - onFocusReturn
 * is called with the closing prompt's id instead, and the
 * container returns focus to the element the page had focused
 * when the prompt was shown. It is called before onDecision, so
 * the container knows before it settles the request.
 * For a short interval after a prompt appears, Allow and Always allow do
 * not answer it (by pointer or by key): a click or a key press that was
 * already on its way to whatever the prompt replaced cannot grant a
 * feature the user has not seen yet. Block answers at once, always.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  Y.ui = Y.ui || {};
  var C = Y.config;

  /* What each feature is called in the prompt, as the end of the sentence
   * "<origin> wants to ...". The feature names are the 31 names defined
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
    'file-system-access': 'open a file picker to access your files',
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
        ? 'The storage access is for ' + Y.originDisplay.displayOrigin(detail.storageAccessFor) + '.'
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
    if ('filePickerAccess' in detail) {
      notes.push(detail.filePickerAccess === 'readwrite'
        ? 'The picker can grant reading and writing the file or ' +
          'folder you choose.'
        : 'The picker can grant reading the file or folder you choose.');
    }
    if ('applePay' in detail) {
      notes.push('This is an Apple Pay payment request.');
    }
    if ('paymentMethods' in detail) {
      notes.push('The payment methods are hosted by ' +
        detail.paymentMethods.map(function (origin) {
          return Y.originDisplay.displayOrigin(origin);
        }).join(', ') +
        '. Your browser will contact that host directly to check ' +
        'the payment method.');
    }
    if ('identityProviders' in detail) {
      notes.push(detail.identityProviders.length
        ? 'The identity provider is ' +
          detail.identityProviders.map(function (origin) {
            return Y.originDisplay.displayOrigin(origin);
          }).join(', ') +
          '. Your browser will connect to it directly to sign you in.'
        : 'The site did not name a valid identity provider.');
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

  function elWithId(tag, id, className, text) {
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
   * backdrop's hidden attribute like the context menu's. The dialog
   * carries hidden itself as well as standing in the hidden backdrop,
   * so its non-shown state is the element's own, not only its
   * parent's collapse.
   */
  var backdrop = elWithId('div', 'permission-backdrop', 'permission-backdrop');
  backdrop.hidden = true;
  var dialog = elWithId('div', 'permission-dialog', 'permission-dialog');
  dialog.hidden = true;
  dialog.setAttribute('role', 'alertdialog');
  /* Explicitly not modal: the tab bar stays usable while the
   * prompt is shown (Alt+T and the other tab-switching chords
   * leave it standing, and it returns with its tab), so
   * aria-modal="true" would not match the behaviour. Tab
   * cycles the prompt's controls only while focus is inside
   * it; the description says the tab bar stays usable, so the
   * non-modal reading is not left to the attribute alone. */
  dialog.setAttribute('aria-modal', 'false');
  dialog.setAttribute('aria-labelledby', 'permission-title');
  dialog.setAttribute('aria-describedby', 'permission-desc');
  dialog.tabIndex = -1;

  /* The text scrolls in its own region, named for where a
   * screen reader lands on it; the answer row below it stands
   * in at most the backdrop's height less the text's 44px
   * minimum and scrolls itself past that, so a high
   * interface zoom cannot push the answers off screen. While the text overflows, the scrolling region
   * itself is a Tab stop (reflectScrollFocusable), so a
   * keyboard user can land on it and scroll it with the arrow
   * keys before answering; when everything fits it is no stop
   * at all. The dialog is
   * named and described by the title and description
   * (aria-labelledby / aria-describedby above), and focus moves
   * into it when it appears, so that naming is also its one
   * announcement: no live region repeats it. */
  var scroll = elWithId('div', null, 'permission-scroll');
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', 'Permission request details');
  dialog.appendChild(scroll);
  var title = elWithId('p', 'permission-title', 'permission-title');
  var originEl = elWithId('span', 'permission-origin', 'permission-origin');
  var featureEl = elWithId('span', 'permission-feature', 'permission-feature');
  title.appendChild(originEl);
  title.appendChild(document.createTextNode(' wants to '));
  title.appendChild(featureEl);
  scroll.appendChild(title);
  var desc = elWithId('p', 'permission-desc', 'permission-desc',
    'Allow this once, always allow it for this site, or block it.');
  scroll.appendChild(desc);

  var featureList = elWithId('div', null, 'permission-features');
  scroll.appendChild(featureList);
  var consequences = elWithId('ul', 'permission-consequences',
    'permission-consequences');
  scroll.appendChild(consequences);
  var guardNote = elWithId('p', 'permission-guard', 'permission-guard',
    'Allow becomes available in a moment, so a click or key press ' +
    'already on its way cannot grant access unseen. Block answers ' +
    'at once.');
  guardNote.hidden = true;
  scroll.appendChild(guardNote);
  var actions = elWithId('div', null, 'permission-actions');
  /* The answer row scrolls past its cap; named, as
   * the scrolling text is, so the Tab stop it becomes while
   * it overflows (reflectScrollFocusable) says what it holds. */
  actions.setAttribute('role', 'region');
  actions.setAttribute('aria-label', 'Permission answers');
  var blockBtn = elWithId('button', 'permission-block', 'permission-btn', 'Block');
  var alwaysBtn = elWithId('button', 'permission-always', 'permission-btn', 'Always allow');
  var allowBtn = elWithId('button', 'permission-allow', 'permission-btn permission-btn-primary', 'Allow');
  [blockBtn, alwaysBtn, allowBtn].forEach(function (btn) {
    btn.type = 'button';
    /* The guard note joins Allow / Always allow's description
     * only while the guard runs (reflectGuard); Block answers
     * at once, so it never carries the guard note. */
    btn.setAttribute('aria-describedby', 'permission-consequences');
    actions.appendChild(btn);
  });
  dialog.appendChild(actions);
  backdrop.appendChild(dialog);
  document.body.appendChild(backdrop);

  function createPermissionDialog(opts) {
    var onDecision = opts.onDecision;
    var onFocusReturn = opts.onFocusReturn || null;
    var current = null; // { id, origin, topOrigin, features, detail, checkboxes }
    var returnFocus = null;
    /* The address bar holds focus only as hide()'s landing place,
     * not as a place the user chose: a queued prompt shown next
     * must not capture it as its return place, or its close
     * would return there instead of letting the container
     * return focus to the page element it captured. Any key or
     * press while no prompt stands is the user taking the focus
     * as their own, and clears the mark. */
    var fallbackFocus = false;
    document.addEventListener('keydown', function () {
      if (!current) fallbackFocus = false;
    }, true);
    document.addEventListener('pointerdown', function () {
      if (!current) fallbackFocus = false;
    }, true);
    /* When the prompt on screen appeared, on the monotonic clock: a
     * wall-clock step must neither lift the guard early nor hold it
     * past its interval. Before the first prompt (and after the last
     * one hides) it sits a full interval in the past, so nothing is
     * guarded then. */
    var shownAt = -C.ACTIVATION_GUARD_MS;
    var guardTimer = null;

    function grantGuarded() {
      return performance.now() - shownAt < C.ACTIVATION_GUARD_MS;
    }

    /* Allow / Always allow read as unavailable while the guard runs. They
     * stay focusable (aria-disabled, not disabled) so the Tab cycle and
     * the button names do not change under the user. */
    function noneChecked() {
      var entry = current;
      return !!(entry && entry.checkboxes && entry.checkboxes.length &&
        !entry.checkboxes.some(function (box) { return box.checked; }));
    }

    /* The scrolling text and the answer row are Tab stops
     * only while they overflow: at a height where everything
     * stands in view an extra stop on text that cannot scroll
     * is one Tab press spent on nothing, and on a low screen
     * a region no key can reach leaves the consequences
     * below the fold unread before a grant. Judged when the
     * prompt is shown, when the guard note leaves, at each
     * Tab, and whenever either region's size changes, so a
     * resize or an interface-zoom step while the prompt
     * stands is picked up at once, not at the next Tab. */
    function reflectScrollFocusable() {
      scroll.tabIndex = scroll.scrollHeight > scroll.clientHeight ? 0 : -1;
      actions.tabIndex =
        actions.scrollHeight > actions.clientHeight ? 0 : -1;
    }
    if (global.ResizeObserver) {
      var scrollObserver = new global.ResizeObserver(reflectScrollFocusable);
      scrollObserver.observe(scroll);
      scrollObserver.observe(actions);
    }

    function reflectGuard() {
      var guarded = grantGuarded();
      var empty = noneChecked();
      guardNote.hidden = !guarded;
      [alwaysBtn, allowBtn].forEach(function (btn) {
        btn.setAttribute('aria-describedby', guarded
          ? 'permission-consequences permission-guard'
          : 'permission-consequences');
        if (guarded || empty) btn.setAttribute('aria-disabled', 'true');
        else btn.removeAttribute('aria-disabled');
        btn.classList.toggle('permission-btn-guarded', guarded || empty);
      });
      /* The guard note is part of the scrolling text: its
       * leaving can end the overflow. */
      if (!dialog.hidden) reflectScrollFocusable();
    }

    function setInert(on) {
      /* The toolbar, bookmarks bar and its edit form, context
       * menu, drawer backdrop, find bar, suggestions, site
       * panel and toasts stay out of the way,
       * but the tab bar remains usable while a prompt is shown:
       * switching tabs neither answers it nor leaves it standing
       * over the tab switched to. The parts
       * of #main are named one by one, not #main itself: the
       * drawer owns #main's inert state while it is open. */
      ['toolbar', 'bookmark-bar', 'bookmark-edit',
        'bookmark-folder-edit', 'bookmark-popup',
        'bookmark-panels', 'ctxmenu',
        'drawer-backdrop', 'find-bar', 'suggestions',
        'site-panel', 'toasts'].forEach(function (id) {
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
      var remaining = C.ACTIVATION_GUARD_MS - (performance.now() - shownAt);
      guardTimer = setTimeout(function () {
        guardTimer = null;
        reflectGuard();
        if (grantGuarded()) armGuard();
      }, Math.max(0, remaining));
    }

    /* The timer above is throttled while this document is hidden or
     * its window is in the background, so it can fire long after the
     * interval it was armed for: coming back to the shell re-reads
     * the guard at once, instead of leaving Allow / Always allow
     * reading unavailable (and the guard note standing) until the
     * throttled timer wakes. The guard itself is judged by the
     * clock in decide(), so this only brings the reading in line
     * with it. */
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) reflectGuard();
    });
    global.addEventListener('focus', reflectGuard);

    function show(entry) {
      shownAt = performance.now();
      armGuard();
      reflectGuard();
      originEl.textContent = Y.originDisplay.displayOrigin(entry.origin);
      featureEl.textContent = phraseFor(entry.features);
      var notes = ['Allow this once, always allow it for this site, or block it.',
        'You can switch tabs while this is shown; it comes back with this tab.'];
      if (entry.topOrigin && entry.topOrigin !== entry.origin) {
        notes.push('This request comes from a frame embedded in ' +
          Y.originDisplay.displayOrigin(entry.topOrigin) + '.');
      }
      notes = notes.concat(detailNotes(entry.detail));
      /* One checkbox per feature when several are asked for: an
       * allowing answer covers the checked ones only. A single
       * feature needs no checkbox; Block is its refusal. */
      featureList.textContent = '';
      entry.checkboxes = [];
      if (entry.features.length > 1) {
        entry.features.forEach(function (feature) {
          var label = elWithId('label', null, 'permission-feature-choice');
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
      /* The parenthetical is its own span so a low, narrow
       * screen can drop it from the label (shell.css); the
       * consequences list states the same term in full. */
      alwaysBtn.textContent = 'Always allow ';
      alwaysBtn.appendChild(elWithId('span', null,
        'permission-always-note',
        isHttp ? '(this time only)' : '(90 days)'));
      consequences.textContent = '';
      var lines = [
        'Allow: this request only. Your browser may also ask, ' +
          'and its answer decides whether the request runs.',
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
        consequences.appendChild(elWithId('li', null, null, line));
      });
      if (entry.features.some(function (f) {
        return f === 'camera' || f === 'microphone' || f === 'display-capture';
      })) {
        notes.push('Blocking or removing a grant later does not stop a ' +
          'stream that is already running; it applies the next time the ' +
          'site asks.');
      }
      desc.textContent = notes.join(' ');
      reflectGuard();
      returnFocus = fallbackFocus &&
          document.activeElement === document.getElementById('address')
        ? null : document.activeElement;
      fallbackFocus = false;
      backdrop.hidden = false;
      dialog.hidden = false;
      setInert(true);
      document.addEventListener('keydown', onKey, true);
      /* Focus starts at the top of the visual order - the first
       * feature checkbox when there are checkboxes, else the
       * safe answer - so Tab walks the prompt as it is laid
       * out, and Enter alone never grants either way. The
       * dialog itself starts scrolled to its title, and the
       * initial focus does not scroll it away: on a low screen
       * the prompt scrolls, and what is being asked must be
       * the first thing seen, not the answer buttons. The
       * answer row stands below the scrolling text, on screen;
       * where the answers are taller than their half of the
       * dialog they scroll inside the row, and Tab focus
       * scrolls each answer into view. */
      scroll.scrollTop = 0;
      reflectScrollFocusable();
      if (entry.checkboxes.length) {
        entry.checkboxes[0].focus({ preventScroll: true });
      } else {
        blockBtn.focus({ preventScroll: true });
      }
    }

    /* focusReturnId names the prompt that just closed, for the
     * onFocusReturn call below. */
    function hide(focusReturnId) {
      if (guardTimer !== null) {
        clearTimeout(guardTimer);
        guardTimer = null;
      }
      /* No prompt is shown, so no guard runs: the buttons must not
       * keep reading unavailable from a prompt that was withdrawn
       * inside its guard interval, with its timer now cleared. The
       * next prompt re-applies the guard in show(). */
      shownAt = -C.ACTIVATION_GUARD_MS;
      reflectGuard();
      backdrop.hidden = true;
      setInert(false);
      document.removeEventListener('keydown', onKey, true);
      var target = returnFocus;
      returnFocus = null;
      /* Focus returns only when it is still in the prompt: a user
       * who moved on to the tab bar while it was shown keeps
       * their place, and closing the prompt must not pull them
       * back to a control from before it appeared. A target since
       * disabled, or hidden by a [hidden] on itself or an
       * ancestor, cannot take it either and falls through to the
       * landing below. (Hiding by CSS alone, with no [hidden], is
       * not seen here.) */
      if (dialog.contains(document.activeElement) &&
          target && target !== document.body && target.isConnected &&
          !target.disabled &&
          !(target.closest && target.closest('[hidden]'))) {
        try { target.focus(); } catch (err) { /* ignore */ }
      } else if (dialog.contains(document.activeElement)) {
        /* Focus came from outside this document (the page in the
         * tab), or its place here is gone: land on the address
         * bar, as a toast whose return place is gone does,
         * rather than drop to the body, and let the container
         * return it to the page element that had it - that
         * return, when it applies, stands after this landing
         * and takes the focus on into the page. */
        var address = document.getElementById('address');
        if (address) {
          fallbackFocus = true;
          try { address.focus(); } catch (err) { /* ignore */ }
        } else {
          document.activeElement.blur();
        }
        if (onFocusReturn && focusReturnId) onFocusReturn(focusReturnId);
      }
      /* After the focus handling above, which reads where focus
       * stands in the prompt: hiding the dialog first could drop
       * that focus before it is read. */
      dialog.hidden = true;
    }

    /* Answer the prompt on screen. */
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
      var entry = current;
      if (!entry) return;
      current = null;
      var features = [];
      if (decision === 'allow' || decision === 'always') {
        features = entry.checkboxes && entry.checkboxes.length
          ? entry.checkboxes.filter(function (box) {
              return box.checked;
            }).map(function (box) {
              return box.getAttribute('data-feature');
            })
          : entry.features.slice();
      }
      hide(entry.id);
      onDecision(entry.id, decision, features);
    }

    function onKey(ev) {
      if (ev.isComposing || ev.keyCode === 229) return;
      /* Plain Escape only: a modified Escape does not dismiss
       * (and so does not answer) the prompt. */
      if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey &&
          !ev.metaKey && !ev.shiftKey) {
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
        /* Zoom answers no prompt, so it runs while one is open;
         * interface zoom enlarges the prompt itself. A find
         * chord is claimed by the shortcut handler and does not
         * run, so the browser's own find stays out. */
        if (Y.zoomShortcutAction(ev)) return;
        if (Y.interfaceZoomShortcutAction(ev)) return;
        if (Y.findShortcutAction(ev)) return;
        var alt = Y.shortcutKeys.altAction(ev);
        if (alt && ['newTab', 'closeActive', 'nextTab', 'prevTab',
          'activateAt'].indexOf(alt.action) !== -1) {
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
        /* The cycle follows the visual order: the scrolling
         * text first while it overflows, then the feature
         * checkboxes, then the answer row while it overflows,
         * then the answer buttons. Overflow is
         * judged again here, so a resize since the prompt
         * appeared counts at this Tab. */
        reflectScrollFocusable();
        var entry = current;
        var stops = (scroll.tabIndex === 0 ? [scroll] : [])
          .concat(entry && entry.checkboxes
            ? entry.checkboxes.slice() : [])
          .concat(actions.tabIndex === 0 ? [actions] : [])
          .concat([blockBtn, alwaysBtn, allowBtn]);
        var at = stops.indexOf(document.activeElement);
        var step = ev.shiftKey ? -1 : 1;
        /* Focus outside the cycle (the dialog itself, say) enters it at
         * the end the direction implies: Shift+Tab lands on the last
         * stop, Tab on the first. */
        var next = at === -1
          ? (ev.shiftKey ? stops.length - 1 : 0)
          : (at + step + stops.length) % stops.length;
        stops[next].focus();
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
        if (current && current.id === req.id) return; // already shown
        if (current) {
          /* The container sends one request at a time, so a second
           * distinct request has no prompt to stand in: it is
           * blocked rather than queued here. */
          onDecision(req.id, 'block', []);
          return;
        }
        current = { id: req.id, origin: req.origin, topOrigin: req.topOrigin || null, features: req.features.slice(), detail: req.detail || null, checkboxes: [] };
        show(current);
      },
      /* The requester went away: close without a decision. */
      cancel: function (id) {
        if (!current || current.id !== id) return;
        current = null;
        hide(id);
      }
    };
  }

  Y.ui.createPermissionDialog = createPermissionDialog;
})(window);
