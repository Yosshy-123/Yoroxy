/*
 * Settings page: search-engine list rendering (rows and the inline edit
 * form) plus the small DOM helpers the page shares with it.
 *
 *   Y.settingsEngineView.showError / setInvalid        DOM helpers
 *   Y.settingsEngineView.create(opts)                  -> { render(settings), stopEditing() }
 *     opts = { listEl, showNotice(message), rerender(),
 *              applyChange(apply), onDeleted? }
 * applyChange runs a setting change through the page's
 * confirmation when the saved settings cannot be read.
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

  function elWithAttrs(tag, attrs, children) {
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
    /* Unsaved edit-form state: { id, name, template, errors,
     * original } or null. original is the engine as the form
     * opened, so an untouched field is told from a typed one. */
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
      return elWithAttrs('span', { class: 'engine-warning', text: 'Warning: ' + warning });
    }

    function renderEngineRow(engine, settings) {
      var isDefault = settings.search.defaultEngineId === engine.id;

      if (editingId === engine.id) return renderEditRow(engine);

      /* The label wraps the name, URL and any warning, so the
       * radio's accessible name is stated outright instead of being read
       * off all of that. */
      var radio = elWithAttrs('input', {
        type: 'radio', name: 'default-engine', value: engine.id,
        'aria-label': 'Use ' + engine.name + ' as the default search engine',
        'data-focus-key': 'default:' + engine.id
      });
      radio.checked = isDefault;
      radio.addEventListener('change', function () {
        if (radio.checked) {
          opts.applyChange(function () {
            opts.showNotice('');
            if (!S.setDefaultEngine(engine.id) &&
                !S.loadError()) {
              opts.showNotice('The default search engine ' +
                'could not be saved to storage, so the change ' +
                'stands in this window only.', null, null, true);
            }
          });
        }
      });

      var nameLine = elWithAttrs('span', { class: 'engine-name' }, [elWithAttrs('span', { text: engine.name })]);

      var warning = warningLine(engine.template);
      var mainChildren = [radio, nameLine];
      if (!engine.builtin || warning) {
        var urlLine = elWithAttrs('span', {
          class: 'engine-url',
          text: engine.builtin ? '' : engine.template
        });
        if (warning) urlLine.appendChild(warning);
        mainChildren.push(urlLine);
      }
      var row = elWithAttrs('div', { class: 'engine', 'data-id': engine.id }, [
        elWithAttrs('label', { class: 'engine-main' }, mainChildren)
      ]);

      var actions = elWithAttrs('span', { class: 'engine-actions' });
      if (!engine.builtin) {
        var custom = settings.search.customEngines;
        var customIndex = -1;
        custom.forEach(function (e, i) { if (e.id === engine.id) customIndex = i; });
        [['Move up', -1, 'up'], ['Move down', 1, 'down']].forEach(function (move) {
          var btn = elWithAttrs('button', {
            type: 'button', class: 'btn btn-small', text: move[0].replace('Move ', ''),
            'aria-label': move[0] + ': ' + engine.name,
            'data-focus-key': move[2] + ':' + engine.id
          });
          btn.disabled = customIndex === -1 ||
            customIndex + move[1] < 0 || customIndex + move[1] >= custom.length;
          btn.addEventListener('click', function () {
            if (S.moveEngine(engine.id, move[1])) opts.rerender();
            else if (!S.loadError() && !S.isPersistent()) {
              opts.rerender();
              opts.showNotice('The new order could not be ' +
                'saved to storage, so it stands in this ' +
                'window only.', null, null, true);
            } else if (S.loadError()) {
              opts.showNotice('Saved settings could not be read, ' +
                'so this change was not saved. Copy or discard ' +
                'the unreadable value from the warning banner ' +
                'first.', null, null, true);
            }
          });
          actions.appendChild(btn);
        });
        var edit = elWithAttrs('button', {
          type: 'button', class: 'btn btn-small', text: 'Edit',
          'aria-label': 'Edit ' + engine.name, 'data-focus-key': 'edit:' + engine.id
        });
        edit.addEventListener('click', function () {
          /* A typed draft is not thrown away by opening
           * another engine's editor over it, as on the
           * Bookmarks page: it stands, with focus back in
           * it, until saved or cancelled. An untouched
           * draft switches freely. */
          if (editingId && editingId !== engine.id && draft &&
              draft.original &&
              (draft.name !== draft.original.name ||
               draft.template !== draft.original.template)) {
            opts.showNotice('Finish or cancel the current ' +
              'edit first; its draft stands.', null, null, true);
            var standing = opts.listEl.querySelector(
              '[data-focus-key="edit-name"]');
            if (standing) standing.focus();
            return;
          }
          editingId = engine.id;
          draft = { id: engine.id, name: engine.name, template: engine.template, errors: {},
            original: { name: engine.name, template: engine.template } };
          focusEditOnRender = true;
          opts.rerender();
        });
        var del = elWithAttrs('button', {
          type: 'button', class: 'btn btn-small btn-danger', text: 'Delete',
          'aria-label': 'Delete ' + engine.name, 'data-focus-key': 'delete:' + engine.id
        });
        del.addEventListener('click', function () {
          var wasDefault = S.load().search.defaultEngineId === engine.id;
          var res = S.deleteEngine(engine.id);
          if (res.ok && opts.onDeleted) {
            opts.onDeleted(engine, wasDefault, customIndex);
          }
          var notice = '';
          if (!res.ok && S.loadError()) {
            notice = 'Saved settings could not be read, so this ' +
              'change was not saved. Copy or discard the ' +
              'unreadable value from the warning banner first.';
          }
          if (res.ok && res.persisted === false) {
            notice = 'The deletion could not be saved to ' +
              'storage, so the engine may return when this ' +
              'window closes.';
          }
          if (res.resetDefault) {
            /* Name the engine that is default now, from the saved settings. */
            var current = S.load();
            var fallback = S.getEngines(current).filter(function (e) {
              return e.id === current.search.defaultEngineId;
            })[0];
            notice = (notice ? notice + ' ' : '') +
              'The default search engine was reset to ' + (fallback ? fallback.name : 'the default') + '.';
          }
          opts.showNotice(notice, null, null,
            !res.ok || res.persisted === false);
        });
        actions.appendChild(edit);
        actions.appendChild(del);
      }
      row.appendChild(actions);
      return row;
    }

    function focusEditButton(id) {
      /* The Edit button itself, by its focus key: the first
       * action button in the row is Move up. */
      var button = opts.listEl.querySelector(
        '[data-focus-key="edit:' + id + '"]');
      if (button) button.focus();
    }

    function renderEditRow(engine) {
      if (!draft || draft.id !== engine.id) {
        draft = { id: engine.id, name: engine.name, template: engine.template, errors: {},
          original: { name: engine.name, template: engine.template } };
      }
      var nameInput = elWithAttrs('input', { type: 'text', id: 'edit-name', value: draft.name, maxlength: String(C.MAX_ENGINE_NAME), autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'edit-name-error', 'data-focus-key': 'edit-name' });
      var urlInput = elWithAttrs('input', { type: 'text', id: 'edit-url', value: draft.template, maxlength: String(C.MAX_ENGINE_TEMPLATE), autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'edit-url-warning edit-url-error', 'data-focus-key': 'edit-url' });
      var nameError = elWithAttrs('p', { class: 'field-error', id: 'edit-name-error', role: 'alert', hidden: true });
      var urlError = elWithAttrs('p', { class: 'field-error', id: 'edit-url-error', role: 'alert', hidden: true });
      var urlWarning = elWithAttrs('p', { class: 'field-warning', id: 'edit-url-warning', role: 'status', hidden: true });
      var generalError = elWithAttrs('p', { class: 'field-error', role: 'alert', tabindex: '-1', hidden: true, 'data-focus-key': 'edit-general' });

      function refreshWarning() {
        var warning = S.templateWarning(urlInput.value);
        urlWarning.textContent = warning ? 'Warning: ' + warning : '';
        urlWarning.hidden = !warning;
      }
      if (!draft.touched) draft.touched = {};
      function applyErrors() {
        showError(nameError, draft.errors.name);
        showError(urlError, draft.errors.template);
        showError(generalError, draft.errors.general);
        setInvalid(nameInput, !!draft.errors.name);
        setInvalid(urlInput, !!draft.errors.template);
      }
      /* Any field's change takes the refusal down, as in the
       * bookmark editors: an error and its aria-invalid must
       * not stand over the corrected field until the next
       * save re-judges it. */
      function clearErrors() {
        if (!draft.errors.name && !draft.errors.template &&
            !draft.errors.general) return;
        draft.errors = {};
        applyErrors();
      }
      nameInput.addEventListener('input', function () {
        draft.touched.name = true;
        draft.name = nameInput.value;
        clearErrors();
      });
      urlInput.addEventListener('input', function () {
        draft.touched.template = true;
        draft.template = urlInput.value;
        clearErrors();
        refreshWarning();
      });
      applyErrors();
      refreshWarning();

      var form = elWithAttrs('form', { class: 'engine-edit', novalidate: true }, [
        elWithAttrs('div', { class: 'field' }, [elWithAttrs('label', { for: 'edit-name', text: 'Name' }), nameInput, nameError]),
        elWithAttrs('div', { class: 'field' }, [
          elWithAttrs('label', { for: 'edit-url', text: 'Search URL' }),
          urlInput,
          urlWarning,
          urlError
        ]),
        generalError,
        elWithAttrs('div', { class: 'actions' }, [
          elWithAttrs('button', { type: 'submit', class: 'btn btn-primary btn-small', text: 'Save', 'data-focus-key': 'edit-save' }),
          elWithAttrs('button', { type: 'button', class: 'btn btn-small', text: 'Cancel', 'data-action': 'cancel', 'data-focus-key': 'edit-cancel' })
        ])
      ]);

      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        /* An untouched form saves nothing, and a field the
         * user did not change takes the engine's standing
         * value: writing the values the form opened with
         * back would undo a change made elsewhere while
         * it stood, as in the bookmark editors. */
        var original = draft.original;
        if (!draft.touched.name && !draft.touched.template &&
            nameInput.value === original.name &&
            urlInput.value === original.template &&
            !draft.errors.name && !draft.errors.template &&
            !draft.errors.general) {
          stopEditing();
          opts.rerender();
          focusEditButton(engine.id);
          return;
        }
        var fresh = S.getEngines(S.load()).find(function (e) {
          return e.id === engine.id;
        });
        var res = S.updateEngine(engine.id, {
          name: draft.touched.name ||
            nameInput.value !== original.name || !fresh
            ? nameInput.value : fresh.name,
          template: draft.touched.template ||
            urlInput.value !== original.template || !fresh
            ? urlInput.value : fresh.template
        });
        if (res.ok) {
          stopEditing();
          opts.rerender();
          opts.showNotice('Search engine "' +
            (res.engine ? res.engine.name : engine.name) +
            '" saved.' + (res.persisted === false
              ? ' The change could not be saved to storage, ' +
                'so it stands in this window only.'
              : ''), null, null, res.persisted === false);
          focusEditButton(engine.id);
          return;
        }
        draft.errors = res.errors || {};
        applyErrors();
        if (draft.errors.name) nameInput.focus();
        else if (draft.errors.template) urlInput.focus();
        else generalError.focus();
      });
      function cancelEdit() {
        stopEditing();
        opts.rerender();
        focusEditButton(engine.id);
      }
      form.querySelector('[data-action="cancel"]')
        .addEventListener('click', cancelEdit);
      /* Plain Escape cancels, as the Bookmarks page's edit
       * form does; a modified Escape, and an IME
       * composition's, are not this form's. */
      form.addEventListener('keydown', function (ev) {
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey &&
            !ev.metaKey && !ev.shiftKey) {
          ev.preventDefault();
          ev.stopPropagation();
          cancelEdit();
        }
      });

      return elWithAttrs('div', { class: 'engine', 'data-id': engine.id }, [form]);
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
      /* A disabled control cannot take focus (Move up on the row
       * that just reached the top, say): every candidate below
       * is the nearest enabled one, never a disabled stand-in
       * that would drop focus to the page body. */
      function nearestEnabled(list, index) {
        for (var step = 0; step < list.length; step++) {
          var after = list[index + step];
          if (after && !after.disabled) return after;
          var before = list[index - step];
          if (step && before && !before.disabled) return before;
        }
        return null;
      }
      var target = opts.listEl.querySelector('[data-focus-key="' + captured.key + '"]');
      if (target && target.disabled) target = null;
      if (!target && captured.index >= 0 &&
          (captured.kind === 'default' || captured.kind === 'edit' || captured.kind === 'delete' ||
          captured.kind === 'up' || captured.kind === 'down')) {
        var sameKind = opts.listEl.querySelectorAll('[data-focus-key^="' + captured.kind + ':"]');
        target = nearestEnabled(sameKind,
          Math.min(captured.index, sameKind.length - 1));
      }
      /* The control itself is gone (the engine being edited was deleted
       * elsewhere, say): hand focus to the nearest surviving control in
       * the list rather than dropping it to the page body. */
      if (!target && captured.allIndex >= 0) {
        var all = opts.listEl.querySelectorAll('[data-focus-key]');
        target = nearestEnabled(all,
          Math.min(captured.allIndex, all.length - 1));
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
       * rather than keep a draft nothing can save. A typed draft
       * thrown away with it is named, as a bookmark gone under
       * its popup is; an untouched form closes silently. */
      if (editingId && !engines.some(function (e) { return e.id === editingId; })) {
        var discarded = draft && draft.original &&
          (draft.name !== draft.original.name ||
           draft.template !== draft.original.template)
          ? draft.original.name : null;
        stopEditing();
        if (discarded !== null) {
          opts.showNotice('Search engine "' + discarded +
            '" is no longer saved, so its edit draft was ' +
            'discarded.', null, null, true);
        }
      }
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
