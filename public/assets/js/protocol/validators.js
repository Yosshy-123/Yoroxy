/*
 * Validators for messages that cross a trust boundary (container <-> sandboxed
 * interface, internal pages -> container). Pure functions: no DOM, no state.
 *
 *   A validator is function (value) -> { ok: true, value } | { ok: false }.
 *
 *   Y.validators.V.*                  building blocks: str, bool, int, num,
 *                                     oneOf, nullable, optional, obj, list
 *   Y.validators.validate(table, data)
 *                                     -> clean copy of the message, or null.
 *                                     table: { 'type': shape | entry }
 *   Y.validators.entry(shape, check)  a table entry whose clean message must
 *                                     also pass check(clean) -> boolean, for
 *                                     rules spanning several fields
 *   Y.validators.isPlainObject / hasOwn / ok / NO
 *
 * A message is accepted only if it is a plain object whose `type` is a key of
 * the table, whose fields are exactly the declared ones, each of the declared
 * kind and within its length limit. The result is a fresh object built from
 * the validated fields, never the received one.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  function isPlainObject(v) {
    if (Object.prototype.toString.call(v) !== '[object Object]') return false;
    var proto = Object.getPrototypeOf(v);
    return proto === null || Object.getPrototypeOf(proto) === null; // Object.prototype of any realm
  }

  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  function ok(value) { return { ok: true, value: value }; }
  var NO = { ok: false };

  var V = {
    str: function (max) {
      return function (v) { return typeof v === 'string' && v.length <= max ? ok(v) : NO; };
    },
    bool: function (v) { return typeof v === 'boolean' ? ok(v) : NO; },
    int: function (min, max) {
      return function (v) {
        return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= min && v <= max ? ok(v) : NO;
      };
    },
    num: function (min, max) {
      return function (v) { return typeof v === 'number' && isFinite(v) && v >= min && v <= max ? ok(v) : NO; };
    },
    oneOf: function (list) {
      return function (v) { return list.indexOf(v) !== -1 ? ok(v) : NO; };
    },
    nullable: function (inner) {
      return function (v) { return v === null ? ok(null) : inner(v); };
    },
    /* A field that may be absent; present, it must match `inner`.
     * Only meaningful as a field of a shape (checkShape below). */
    optional: function (inner) {
      var validator = function (v) { return inner(v); };
      validator.optional = true;
      return validator;
    },
    /* object with exactly these keys (all required); the optional check
     * sees the clean object and may reject it on cross-field rules */
    obj: function (shape, check) {
      return function (v) {
        if (!isPlainObject(v)) return NO;
        var r = checkShape(shape, v);
        if (!r.ok || (check && !check(r.value))) return NO;
        return r;
      };
    },
    list: function (inner, max) {
      return function (v) {
        if (!Array.isArray(v) || v.length > max) return NO;
        var out = [];
        for (var i = 0; i < v.length; i++) {
          var r = inner(v[i]);
          if (!r.ok) return NO;
          out.push(r.value);
        }
        return ok(out);
      };
    }
  };

  /*
   * data's own keys are shape's keys - every required one present, no
   * others, an optional field (V.optional) present or not - each value
   * valid. `ignore` is a key allowed in addition (the message's
   * "type"). The received object's own keys are compared directly:
   * copying them into another object first would let a key such as
   * "__proto__" disappear on the way and pass unnoticed.
   */
  var shapeKeys = new WeakMap();

  function checkShape(shape, data, ignore) {
    var keys = Object.keys(data).filter(function (k) { return k !== ignore; });
    var wanted = shapeKeys.get(shape);
    if (!wanted) {
      wanted = Object.keys(shape);
      shapeKeys.set(shape, wanted);
    }
    for (var j = 0; j < keys.length; j++) {
      if (wanted.indexOf(keys[j]) === -1) return NO;
    }
    var out = {};
    for (var i = 0; i < wanted.length; i++) {
      var k = wanted[i];
      if (!hasOwn(data, k)) {
        if (shape[k].optional) continue;
        return NO;
      }
      var r = shape[k](data[k]);
      if (!r.ok) return NO;
      out[k] = r.value;
    }
    return ok(out);
  }

  function entry(shape, check) {
    return { shape: shape, check: check };
  }

  /* -> clean copy of the message, or null */
  function validate(table, data) {
    if (!isPlainObject(data) || typeof data.type !== 'string' || !hasOwn(table, data.type)) return null;
    var spec = table[data.type];
    var isEntry = spec && typeof spec === 'object' && typeof spec.check === 'function' &&
      spec.shape && typeof spec.shape === 'object';
    var r = checkShape(isEntry ? spec.shape : spec, data, 'type');
    if (!r.ok) return null;
    if (isEntry && !spec.check(r.value)) return null;
    r.value.type = data.type;
    return r.value;
  }

  Y.validators = Object.freeze({
    V: V,
    ok: ok,
    NO: NO,
    isPlainObject: isPlainObject,
    hasOwn: hasOwn,
    entry: entry,
    validate: validate
  });
})(window);
