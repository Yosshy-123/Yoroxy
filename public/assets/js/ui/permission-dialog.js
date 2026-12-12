/*
 * The site permission prompt of the interface: a site in a tab asks for a
 * powerful feature (camera, location, ...) and the user answers here, in
 * this document, where no page can draw over it, read it or click it.
 *
 *   var prompt = Y.ui.createPermissionDialog({ onDecision(id, decision) })
 *   prompt.request({ id, origin, features })   queue one request
 *   prompt.cancel(id)                          withdraw it, no decision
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
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  Y.ui = Y.ui || {};

  /* Requests waiting at once, the one on screen included. A site can ask
   * again; a queue nobody can work through only buries the answer. */
  var MAX_PENDING = 8;

  /* What each feature is called in the prompt, as the end of the sentence
   * "<origin> wants to ...". The names are protocol/ui-messages.js's. */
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
  dialog.appendChild(el('p', 'permission-desc', 'permission-desc',
    'Allow this once, always allow it for this site, or block it.'));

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
    var queue = []; // [{ ids: [...], origin, features, key }], [0] is shown
    var returnFocus = null;

    function keyOf(req) {
      return req.origin + '\n' + req.features.slice().sort().join(',');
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

    function show(entry) {
      originEl.textContent = entry.origin;
      featureEl.textContent = phraseFor(entry.features);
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
      if (ev.key === 'Tab') {
        ev.preventDefault();
        ev.stopPropagation();
        var buttons = [blockBtn, alwaysBtn, allowBtn];
        var at = buttons.indexOf(document.activeElement);
        var step = ev.shiftKey ? -1 : 1;
        buttons[(at + step + buttons.length) % buttons.length].focus();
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
        var entry = { ids: [req.id], origin: req.origin, features: req.features.slice(), key: key };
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
      },
      isOpen: function () { return queue.length > 0; }
    };
  }

  Y.ui.createPermissionDialog = createPermissionDialog;
})(window);
