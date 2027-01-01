/*
 * Yoroxy search-engine API: listing, lookup, URL building and custom-engine
 * CRUD. Created with the store's load/save so it never touches storage
 * directly:  Y.settingsEngines.create({ load: fn, save: fn,
 * standingPersisted: fn }) - standingPersisted judges whether
 * the settings as they stand reached storage, for a restore
 * that finds its engine already standing.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var Schema = Y.settingsSchema;

  /* The store refuses a save over an unreadable stored settings
   * value the user has not confirmed replacing (store.js save):
   * the change is reported as not saved, with the way out. */
  var UNREADABLE = 'Saved settings could not be read, so this ' +
    'change was not saved. Copy or discard the unreadable value ' +
    'from the warning banner first.';

  function create(store) {
    function allEngines(settings) {
      return Schema.BUILTIN_ENGINES.concat(settings.search.customEngines.map(function (e) {
        return { id: e.id, name: e.name, template: e.template, builtin: false };
      }));
    }

    function getEngineById(id, settings) {
      var list = allEngines(settings || store.load());
      for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
      return null;
    }

    function getDefaultEngine(settings) {
      var s = settings || store.load();
      return getEngineById(s.search.defaultEngineId, s) || Schema.BUILTIN_ENGINES[0];
    }

    function buildSearchUrl(engine, query) {
      var encoded = encodeURIComponent(query);
      /* split/join: never interpret "$&" and friends in the query */
      return engine.template.split('%s').join(encoded);
    }

    function newCustomId(settings) {
      var id;
      do {
        var buf = new Uint32Array(2);
        global.crypto.getRandomValues(buf);
        id = 'custom-' + (buf[0].toString(36) + buf[1].toString(36) + '00000000').slice(0, 8);
      } while (Schema.engineExists(settings, id));
      return id;
    }

    /* Returns { ok, errors: { name?, template?, general? } } */
    function validateEngine(input, settings, exceptId) {
      var errors = {};
      var name = String(input && input.name != null ? input.name : '').trim();
      var template = String(input && input.template != null ? input.template : '').trim();
      var ne = Schema.nameError(name, Schema.takenNames(settings.search.customEngines, exceptId));
      var te = Schema.templateError(template);
      if (ne) errors.name = ne;
      if (te) errors.template = te;
      return { ok: !ne && !te, errors: errors, name: name, template: template };
    }

    function addEngine(input) {
      var s = store.load();
      if (s.search.customEngines.length >= C.MAX_CUSTOM_ENGINES) {
        return { ok: false, errors: { general: 'You can add up to ' + C.MAX_CUSTOM_ENGINES + ' custom search engines.' } };
      }
      var v = validateEngine(input, s, null);
      if (!v.ok) return { ok: false, errors: v.errors };
      var engine = { id: newCustomId(s), name: v.name, template: v.template };
      s.search.customEngines.push(engine);
      var saved = store.save(s);
      if (saved === null) {
        return { ok: false, errors: { general: UNREADABLE } };
      }
      return { ok: true, engine: engine, persisted: saved.persisted };
    }

    function updateEngine(id, input) {
      var s = store.load();
      var target = null;
      s.search.customEngines.forEach(function (e) { if (e.id === id) target = e; });
      if (!target) return { ok: false, errors: { general: 'Search engine not found.' } };
      var v = validateEngine(input, s, id);
      if (!v.ok) return { ok: false, errors: v.errors };
      target.name = v.name;
      target.template = v.template;
      var saved = store.save(s);
      if (saved === null) {
        return { ok: false, errors: { general: UNREADABLE } };
      }
      return { ok: true, engine: target, persisted: saved.persisted };
    }

    function deleteEngine(id) {
      var s = store.load();
      var before = s.search.customEngines.length;
      s.search.customEngines = s.search.customEngines.filter(function (e) { return e.id !== id; });
      if (s.search.customEngines.length === before) return { ok: false, resetDefault: false };
      var resetDefault = s.search.defaultEngineId === id;
      if (resetDefault) s.search.defaultEngineId = Schema.DEFAULT_ENGINE_ID;
      var saved = store.save(s);
      if (saved === null) return { ok: false, resetDefault: false };
      return { ok: true, resetDefault: resetDefault,
        persisted: saved.persisted };
    }

    /* Puts back a deleted custom engine exactly as it was, id
     * and place included (the undo of a deletion in Settings):
     * at its old index among the custom engines, clamped to the
     * list as it stands now. Without an index it goes last.
     * The outcomes are the store restores' three: 'restored'
     * in storage, 'restored-unsaved' in this window's memory
     * only, null when it could not be put back. An engine
     * already standing under its id is restored only when
     * it is this engine in content - name and template, and
     * the default standing as the undo asks - as every
     * store restore judges a standing entry
     * (store.js restoreBookmark); another engine under the
     * id is not this one restored. */
    function restoreEngine(engine, makeDefault, index) {
      if (!engine || typeof engine.id !== 'string') return null;
      var s = store.load();
      var standing = null;
      s.search.customEngines.forEach(function (e) {
        if (e.id === engine.id) standing = e;
      });
      if (standing) {
        var name = String(engine.name != null ? engine.name : '').trim();
        var template = String(
          engine.template != null ? engine.template : '').trim();
        if (standing.name !== name ||
            standing.template !== template) return null;
        if (makeDefault &&
            s.search.defaultEngineId !== engine.id) {
          s.search.defaultEngineId = engine.id;
          var madeDefault = store.save(s);
          if (!madeDefault) return null;
          return madeDefault.persisted
            ? 'restored' : 'restored-unsaved';
        }
        return store.standingPersisted()
          ? 'restored' : 'restored-unsaved';
      }
      if (Schema.engineExists(s, engine.id)) return null;
      if (s.search.customEngines.length >= C.MAX_CUSTOM_ENGINES) return null;
      var v = validateEngine(engine, s, null);
      if (!v.ok) return null;
      var at = typeof index === 'number' && isFinite(index)
        ? Math.max(0, Math.min(Math.floor(index),
            s.search.customEngines.length))
        : s.search.customEngines.length;
      s.search.customEngines.splice(at, 0,
        { id: engine.id, name: v.name, template: v.template });
      if (makeDefault) s.search.defaultEngineId = engine.id;
      var saved = store.save(s);
      if (!saved) return null;
      return saved.persisted ? 'restored' : 'restored-unsaved';
    }

    /* Moves a custom engine one place among the custom engines. */
    function moveEngine(id, delta) {
      var s = store.load();
      var list = s.search.customEngines;
      var at = -1;
      list.forEach(function (e, i) { if (e.id === id) at = i; });
      var to = at + delta;
      if (at === -1 || to < 0 || to >= list.length) return false;
      var moved = list.splice(at, 1)[0];
      list.splice(to, 0, moved);
      var saved = store.save(s);
      return !!saved && saved.persisted;
    }

    function setDefaultEngine(id) {
      var s = store.load();
      if (!Schema.engineExists(s, id)) return false;
      s.search.defaultEngineId = id;
      var saved = store.save(s);
      return !!saved && saved.persisted;
    }

    return {
      getEngines: function (settings) { return allEngines(settings || store.load()); },
      getDefaultEngine: getDefaultEngine,
      buildSearchUrl: buildSearchUrl,
      addEngine: addEngine,
      updateEngine: updateEngine,
      deleteEngine: deleteEngine,
      restoreEngine: restoreEngine,
      setDefaultEngine: setDefaultEngine,
      moveEngine: moveEngine
    };
  }

  Y.settingsEngines = { create: create };
})(window);
