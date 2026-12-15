/*
 * Settings page: search-engine list rendering (rows and the inline edit
 * form) plus the small DOM helpers the page shares with it.
 *
 *   Y.settingsEngineView.showError / setInvalid        DOM helpers
 *   Y.settingsEngineView.create(opts)                  -> { render(settings), stopEditing() }
 *     opts = { listEl, showNotice(message), rerender(), onDeleted?, onTest? }
 *
 * Rendering rebuilds the list, so it carries over what a rebuild would
 * otherwise lose: the focused control (by its data-focus-key, with the text
 * selection), and the edit form's unsaved values and errors (kept in a
 * draft, not read back from the saved engine). A settings change from
 * another tab therefore never eats typing or drops focus to the page body.
 */
(function (global) {
  'use strict';

  var Y = global.Yoroxy;
  var C = Y.config;
  var S = Y.settings;

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      var value = attrs[key];
      if (value === false || value == null) return;
      if (key === 'text') node.textContent = value;
      else if (key === 'class') node.className = value;
      else node.setAttribute(key, value === true ? '' : value);
    });
    (children || []).forEach(function (child) { node.appendChild(child); });
    return node;
  }

  function showError(node, message) {
    node.textContent = message || '';
    node.hidden = !message;
  }

  function setInvalid(input, invalid) {
    if (invalid) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  function create(opts) {
    var editingId = null;
    /* Unsaved edit-form state: { id, name, template, errors } or null. */
    var draft = null;
    /* The next render is the one that opens the edit form: focus its first
     * field then, and only then (later renders keep the user's focus). */
    var focusEditOnRender = false;

    function stopEditing() {
      editingId = null;
      draft = null;
      focusEditOnRender = false;
    }

    function warningLine(template) {
      var warning = S.templateWarning(template);
      if (!warning) return null;
      return el('span', { class: 'engine-warning', text: 'Warning: ' + warning });
    }

    function renderEngineRow(engine, settings) {
      var isDefault = settings.search.defaultEngineId === engine.id;

      if (editingId === engine.id) return renderEditRow(engine);

      /* The label wraps the name, pills, URL and any warning, so the
       * radio's accessible name is stated outright instead of being read
       * off all of that. */
      var radio = el('input', {
        type: 'radio', name: 'default-engine', value: engine.id,
        'aria-label': 'Use ' + engine.name + ' as the default search engine',
        'data-focus-key': 'default:' + engine.id
      });
      radio.checked = isDefault;
      radio.addEventListener('change', function () {
        if (radio.checked) {
          opts.showNotice('');
          S.setDefaultEngine(engine.id);
        }
      });

      var nameLine = el('span', { class: 'engine-name' }, [el('span', { text: engine.name })]);
      if (engine.builtin) nameLine.appendChild(el('span', { class: 'pill', text: 'Built-in' }));
      if (isDefault) nameLine.appendChild(el('span', { class: 'pill pill-default', text: 'Default' }));

      var urlLine = el('span', { class: 'engine-url', text: engine.template });
      var warning = warningLine(engine.template);
      if (warning) urlLine.appendChild(warning);
      var row = el('div', { class: 'engine', 'data-id': engine.id }, [
        el('label', { class: 'engine-main' }, [radio, nameLine, urlLine])
      ]);

      var actions = el('span', { class: 'engine-actions' });
      if (opts.onTest) {
        var test = el('button', {
          type: 'button', class: 'btn btn-small', text: 'Test',
          'aria-label': 'Test search with ' + engine.name,
          'data-focus-key': 'test:' + engine.id
        });
        test.addEventListener('click', function () { opts.onTest(engine); });
        actions.appendChild(test);
      }
      if (!engine.builtin) {
        var custom = settings.search.customEngines;
        var customIndex = -1;
        custom.forEach(function (e, i) { if (e.id === engine.id) customIndex = i; });
        [['Move up', -1, 'up'], ['Move down', 1, 'down']].forEach(function (move) {
          var btn = el('button', {
            type: 'button', class: 'btn btn-small', text: move[0].replace('Move ', ''),
            'aria-label': move[0] + ': ' + engine.name,
            'data-focus-key': move[2] + ':' + engine.id
          });
          btn.disabled = customIndex === -1 ||
            customIndex + move[1] < 0 || customIndex + move[1] >= custom.length;
          btn.addEventListener('click', function () {
            if (S.moveEngine(engine.id, move[1])) opts.rerender();
          });
          actions.appendChild(btn);
        });
        var edit = el('button', {
          type: 'button', class: 'btn btn-small', text: 'Edit',
          'aria-label': 'Edit ' + engine.name, 'data-focus-key': 'edit:' + engine.id
        });
        edit.addEventListener('click', function () {
          editingId = engine.id;
          draft = { id: engine.id, name: engine.name, template: engine.template, errors: {} };
          focusEditOnRender = true;
          opts.rerender();
        });
        var del = el('button', {
          type: 'button', class: 'btn btn-small btn-danger', text: 'Delete',
          'aria-label': 'Delete ' + engine.name, 'data-focus-key': 'delete:' + engine.id
        });
        del.addEventListener('click', function () {
          var wasDefault = S.load().search.defaultEngineId === engine.id;
          var res = S.deleteEngine(engine.id);
          if (res.ok && opts.onDeleted) opts.onDeleted(engine, wasDefault);
          var notice = '';
          if (res.resetDefault) {
            /* Name the engine that is default now, from the saved settings. */
            var current = S.load();
            var fallback = S.getEngines(current).filter(function (e) {
              return e.id === current.search.defaultEngineId;
            })[0];
            notice = 'The default search engine was reset to ' + (fallback ? fallback.name : 'the default') + '.';
          }
          opts.showNotice(notice);
        });
        actions.appendChild(edit);
        actions.appendChild(del);
      }
      row.appendChild(actions);
      return row;
    }

    function focusEditButton(id) {
      var row = opts.listEl.querySelector('[data-id="' + id + '"]');
      var button = row && row.querySelector('.engine-actions button');
      if (button) button.focus();
    }

    function renderEditRow(engine) {
      if (!draft || draft.id !== engine.id) {
        draft = { id: engine.id, name: engine.name, template: engine.template, errors: {} };
      }
      var nameInput = el('input', { type: 'text', id: 'edit-name', value: draft.name, maxlength: String(C.MAX_ENGINE_NAME), autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'edit-name-error', 'data-focus-key': 'edit-name' });
      var urlInput = el('input', { type: 'text', id: 'edit-url', value: draft.template, maxlength: String(C.MAX_ENGINE_TEMPLATE), autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'edit-url-help edit-url-warning edit-url-error', 'data-focus-key': 'edit-url' });
      var nameError = el('p', { class: 'field-error', id: 'edit-name-error', role: 'alert', hidden: true });
      var urlError = el('p', { class: 'field-error', id: 'edit-url-error', role: 'alert', hidden: true });
      var urlWarning = el('p', { class: 'field-warning', id: 'edit-url-warning', role: 'status', hidden: true });
      var generalError = el('p', { class: 'field-error', role: 'alert', tabindex: '-1', hidden: true, 'data-focus-key': 'edit-general' });

      function refreshWarning() {
        var warning = S.templateWarning(urlInput.value);
        urlWarning.textContent = warning ? 'Warning: ' + warning : '';
        urlWarning.hidden = !warning;
      }
      nameInput.addEventListener('input', function () { draft.name = nameInput.value; });
      urlInput.addEventListener('input', function () {
        draft.template = urlInput.value;
        refreshWarning();
      });
      function applyErrors() {
        showError(nameError, draft.errors.name);
        showError(urlError, draft.errors.template);
        showError(generalError, draft.errors.general);
        setInvalid(nameInput, !!draft.errors.name);
        setInvalid(urlInput, !!draft.errors.template);
      }
      applyErrors();
      refreshWarning();

      var form = el('form', { class: 'engine-edit', novalidate: true }, [
        el('div', { class: 'field' }, [el('label', { for: 'edit-name', text: 'Name' }), nameInput, nameError]),
        el('div', { class: 'field' }, [
          el('label', { for: 'edit-url', text: 'Search URL' }),
          urlInput,
          el('p', { class: 'field-help', id: 'edit-url-help', text: 'Use %s where the search terms should go. Example: https://example.com/search?q=%s' }),
          urlWarning,
          urlError
        ]),
        generalError,
        el('div', { class: 'actions' }, [
          el('button', { type: 'submit', class: 'btn btn-primary btn-small', text: 'Save', 'data-focus-key': 'edit-save' }),
          el('button', { type: 'button', class: 'btn btn-small', text: 'Cancel', 'data-action': 'cancel', 'data-focus-key': 'edit-cancel' })
        ])
      ]);

      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var res = S.updateEngine(engine.id, { name: nameInput.value, template: urlInput.value });
        if (res.ok) {
          stopEditing();
          opts.rerender();
          focusEditButton(engine.id);
          return;
        }
        draft.errors = res.errors || {};
        applyErrors();
        if (draft.errors.name) nameInput.focus();
        else if (draft.errors.template) urlInput.focus();
        else generalError.focus();
      });
      form.querySelector('[data-action="cancel"]').addEventListener('click', function () {
        stopEditing();
        opts.rerender();
        focusEditButton(engine.id);
      });

      return el('div', { class: 'engine', 'data-id': engine.id }, [form]);
    }

    /*
     * Where focus is inside the list, as a data-focus-key plus the text
     * selection, or null when focus is elsewhere (a rebuild must not steal
     * it). `index` is the control's place among controls of the same kind,
     * so a control that vanished (its engine was deleted) can hand focus to
     * the nearest surviving control of that kind instead of the page body.
     */
    function captureFocus() {
      var active = document.activeElement;
      if (!active || !opts.listEl.contains(active)) return null;
      var key = active.getAttribute && active.getAttribute('data-focus-key');
      if (!key) return null;
      var kind = key.split(':')[0];
      var sameKind = opts.listEl.querySelectorAll('[data-focus-key^="' + kind + ':"]');
      var index = Array.prototype.indexOf.call(sameKind, active);
      var all = opts.listEl.querySelectorAll('[data-focus-key]');
      var allIndex = Array.prototype.indexOf.call(all, active);
      var selection = null;
      try {
        if (typeof active.selectionStart === 'number') {
          selection = [active.selectionStart, active.selectionEnd,
            active.selectionDirection];
        }
      } catch (err) { /* not a text field */ }
      return { key: key, kind: kind, index: index, allIndex: allIndex, selection: selection };
    }

    function restoreFocus(captured) {
      if (!captured) return;
      var target = opts.listEl.querySelector('[data-focus-key="' + captured.key + '"]');
      if (!target && captured.index >= 0 &&
          (captured.kind === 'default' || captured.kind === 'edit' || captured.kind === 'delete' ||
          captured.kind === 'test' || captured.kind === 'up' || captured.kind === 'down')) {
        var sameKind = opts.listEl.querySelectorAll('[data-focus-key^="' + captured.kind + ':"]');
        target = sameKind[Math.min(captured.index, sameKind.length - 1)] || null;
      }
      /* The control itself is gone (the engine being edited was deleted
       * elsewhere, say): hand focus to the nearest surviving control in
       * the list rather than dropping it to the page body. */
      if (!target && captured.allIndex >= 0) {
        var all = opts.listEl.querySelectorAll('[data-focus-key]');
        target = all[Math.min(captured.allIndex, all.length - 1)] || null;
      }
      if (!target) return;
      target.focus();
      if (captured.selection) {
        try {
          target.setSelectionRange(captured.selection[0], captured.selection[1],
            captured.selection[2]);
        } catch (err) { /* not a text field any more */ }
      }
    }

    function renderEngines(settings) {
      var engines = S.getEngines(settings);
      /* The engine being edited is gone (deleted elsewhere): end the edit
       * rather than keep a draft nothing can save. */
      if (editingId && !engines.some(function (e) { return e.id === editingId; })) stopEditing();
      var captured = captureFocus();
      var fragment = document.createDocumentFragment();
      engines.forEach(function (engine) {
        fragment.appendChild(renderEngineRow(engine, settings));
      });
      opts.listEl.textContent = '';
      opts.listEl.appendChild(fragment);
      if (focusEditOnRender) {
        focusEditOnRender = false;
        /* Focus the new form's first field now that it is in the document,
         * in this same render: a later render cannot detach it first. */
        var first = opts.listEl.querySelector('[data-focus-key="edit-name"]');
        if (first) first.focus();
        else restoreFocus(captured);
      } else {
        restoreFocus(captured);
      }
    }

    return {
      render: renderEngines,
      stopEditing: stopEditing
    };
  }

  Y.settingsEngineView = { showError: showError, setInvalid: setInvalid, create: create };
})(window);
