/*
 * Yoroxy settings schema: default values, the built-in search engines and
 * the validation / sanitising rules. Pure functions only - no storage, no
 * events - so it is safe to use from any other settings module.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

  var DEFAULT_ENGINE_ID = 'startpage';
  var LAYOUTS = ['horizontal', 'vertical'];
  var CUSTOM_ID_RE = /^custom-[a-z0-9]{8}$/;

  /* Built-in engines live in code (not in storage) so that a corrected
   * template reaches existing users too. Order matters: it is the UI order. */
  var BUILTIN_ENGINES = Object.freeze([
    Object.freeze({ id: 'startpage', name: 'Startpage', template: 'https://www.startpage.com/sp/search?query=%s', builtin: true }),
    Object.freeze({ id: 'ddg', name: 'DuckDuckGo', template: 'https://duckduckgo.com/?q=%s', builtin: true }),
    Object.freeze({ id: 'bing', name: 'Bing', template: 'https://www.bing.com/search?q=%s', builtin: true }),
    Object.freeze({ id: 'google', name: 'Google', template: 'https://www.google.com/search?q=%s', builtin: true }),
    Object.freeze({ id: 'yahoo', name: 'Yahoo', template: 'https://search.yahoo.com/search?p=%s', builtin: true }),
    Object.freeze({ id: 'brave', name: 'Brave', template: 'https://search.brave.com/search?q=%s', builtin: true })
  ]);

  function nameError(name, takenLower) {
    if (!name) return 'Name is required.';
    if (name.length > C.MAX_ENGINE_NAME) return 'Name must be ' + C.MAX_ENGINE_NAME + ' characters or fewer.';
    if (takenLower[name.toLowerCase()]) return 'A search engine with this name already exists.';
    return null;
  }

  function templateError(template) {
    if (!/^https?:\/\//i.test(template)) return 'URL must start with http:// or https://.';
    if (template.indexOf('%s') === -1) return 'URL must contain %s where the search terms go.';
    if (/\s/.test(template) || template.length > C.MAX_ENGINE_TEMPLATE) return 'URL is not valid.';
    /* The terms belong in the path, query or fragment: a %s in the host part
     * (or in the credentials / port before the path) would let whatever is
     * typed choose which site is contacted. */
    var authority = template.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0];
    if (authority.indexOf('%s') !== -1) return 'The search terms cannot be part of the host name.';
    try {
      var u = new URL(template.split('%s').join('test'));
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'URL is not valid.';
    } catch (err) {
      return 'URL is not valid.';
    }
    return null;
  }

  function takenNames(customEngines, exceptId) {
    /* No prototype: "Constructor" and "__proto__" are ordinary engine names. */
    var taken = Object.create(null);
    BUILTIN_ENGINES.forEach(function (e) { taken[e.name.toLowerCase()] = true; });
    customEngines.forEach(function (e) {
      if (e.id !== exceptId) taken[e.name.toLowerCase()] = true;
    });
    return taken;
  }

  function defaults() {
    return {
      tabLayout: 'horizontal',
      search: { defaultEngineId: DEFAULT_ENGINE_ID, customEngines: [] }
    };
  }

  function engineExists(settings, id) {
    var i;
    for (i = 0; i < BUILTIN_ENGINES.length; i++) if (BUILTIN_ENGINES[i].id === id) return true;
    var list = settings.search.customEngines;
    for (i = 0; i < list.length; i++) if (list[i].id === id) return true;
    return false;
  }

  /*
   * Fields this schema does not know are kept as they are, so saving never
   * discards data written by another version. The copy is bounded (depth,
   * breadth, string length, total nodes) and prototype-mutating keys are
   * dropped, so a crafted settings value cannot bloat storage or pollute
   * Object.prototype through a later merge.
   */
  var UNKNOWN_BUDGET = 500;

  function copyUnknown(value, depth, budget) {
    if (budget.left-- <= 0) return undefined;
    if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
    if (typeof value === 'string') return value.length <= 4096 ? value : undefined;
    if (depth <= 0 || typeof value !== 'object') return undefined;
    var i;
    if (Array.isArray(value)) {
      if (value.length > 100) return undefined;
      var arr = [];
      for (i = 0; i < value.length; i++) {
        var item = copyUnknown(value[i], depth - 1, budget);
        if (item === undefined && value[i] !== undefined) return undefined;
        arr.push(item);
      }
      return arr;
    }
    var keys = Object.keys(value);
    if (keys.length > 50) return undefined;
    var obj = {};
    for (i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      var copied = copyUnknown(value[key], depth - 1, budget);
      if (copied !== undefined) obj[key] = copied;
    }
    return obj;
  }

  function keepUnknown(from, into, known, budget) {
    Object.keys(from).forEach(function (key) {
      if (known.indexOf(key) !== -1) return;
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') return;
      var copied = copyUnknown(from[key], 5, budget);
      if (copied !== undefined) into[key] = copied;
    });
  }

  /* How many stored engine entries are examined at most. */
  var MAX_SCANNED_ENGINES = 200;

  /* Fills gaps and drops invalid values; never throws. */
  function sanitize(raw) {
    var out = defaults();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    var budget = { left: UNKNOWN_BUDGET };

    if (LAYOUTS.indexOf(raw.tabLayout) !== -1) out.tabLayout = raw.tabLayout;
    keepUnknown(raw, out, ['tabLayout', 'search'], budget);

    var search = raw.search;
    if (search && typeof search === 'object' && !Array.isArray(search)) {
      keepUnknown(search, out.search, ['defaultEngineId', 'customEngines'], budget);
      var list = Array.isArray(search.customEngines) ? search.customEngines : [];
      var ids = Object.create(null);
      var taken = takenNames([], null);
      var scanned = Math.min(list.length, MAX_SCANNED_ENGINES);
      for (var i = 0; i < scanned && out.search.customEngines.length < C.MAX_CUSTOM_ENGINES; i++) {
        var item = list[i];
        if (!item || typeof item !== 'object') continue;
        var id = typeof item.id === 'string' && CUSTOM_ID_RE.test(item.id) ? item.id : null;
        var name = typeof item.name === 'string' ? item.name.trim() : '';
        var template = typeof item.template === 'string' ? item.template : '';
        if (!id || ids[id] || nameError(name, taken) || templateError(template)) continue;
        ids[id] = true;
        taken[name.toLowerCase()] = true;
        var engine = { id: id, name: name, template: template };
        keepUnknown(item, engine, ['id', 'name', 'template'], budget);
        out.search.customEngines.push(engine);
      }
      if (typeof search.defaultEngineId === 'string' && engineExists(out, search.defaultEngineId)) {
        out.search.defaultEngineId = search.defaultEngineId;
      }
    }
    return out;
  }

  Y.settingsSchema = {
    BUILTIN_ENGINES: BUILTIN_ENGINES,
    DEFAULT_ENGINE_ID: DEFAULT_ENGINE_ID,
    LAYOUTS: LAYOUTS,
    defaults: defaults,
    sanitize: sanitize,
    engineExists: engineExists,
    nameError: nameError,
    templateError: templateError,
    takenNames: takenNames
  };
})(window);
