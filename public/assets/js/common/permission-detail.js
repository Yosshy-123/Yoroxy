/*
 * The detail of a permission request: the granularity inside one
 * feature that the prompt shows and an always-allow entry is stored
 * at, so a grant for the narrower form never covers the wider one
 * (MIDI without sysex, a file system handle for reading, ...). The
 * caps it enforces are in common/config.js, loaded before this file
 * in every bundle that carries it.
 *
 * One definition, read by every boundary the detail crosses: the bridge
 * (container/bridge-proxy.js), the container's prompt queue
 * (container/container.js), the wire validator
 * (protocol/ui-messages.js), the prompt (ui/permission-dialog.js)
 * and the stored grants (common/settings/schema.js, shown by
 * pages/settings.js). The patch (container/scramjet-patch.js) runs
 * in the page realm and cannot read this; it sends only the keys
 * below, as strings, booleans and short string lists.
 *
 *   sysex              boolean        midi
 *   xrMode             'inline' | 'immersive-vr' | 'immersive-ar'
 *   xrRequiredFeatures string list    xr-spatial-tracking
 *   xrOptionalFeatures string list
 *   storageAccessFor   origin or ''   storage-access
 *   all                boolean        storage-access
 *   keyboardLock       true           window-management
 *   fileSystemAccess   'read' | 'readwrite'   persistent-storage
 *   filePickerAccess   'read' | 'readwrite'   file-system-access
 *   applePay           true           payment
 *   paymentMethods     origin list    payment
 *   identityProviders  origin list    identity-credentials-get
 *
 * paymentMethods names the origins of the URL-form payment
 * methods a PaymentRequest carries: checking or showing one makes
 * the browser fetch that origin's payment method manifest itself,
 * outside the proxy, so the prompt names it and a grant covers
 * exactly those origins. identityProviders names the origins of
 * the identity providers a federated sign-in names, for the same
 * reason: the browser connects to the provider itself once the
 * request is allowed. An empty identityProviders list is a
 * request whose providers named no readable http(s) config URL;
 * the native call refuses those itself. An empty
 * paymentMethods list names no method host at all, which the
 * unnamed form (no detail) already says, so it is not a shape
 * here. Every entry of either list is an origin within the
 * origin cap, judged by isOrigin below, not a short string:
 * the prompt names these hosts as the ones the browser
 * contacts, so anything but an origin there would name a
 * contact that is not the one made.
 *
 * normalize(detail, features) -> the canonical detail (fixed key
 * order, XR lists deduplicated and sorted, a missing XR list filled
 * with []), null for no detail, or undefined for a detail that is
 * not exactly this shape: an unknown key, a value of the wrong kind,
 * a key naming a feature the request does not ask for, or a detail
 * beside more than one feature. Callers deny on undefined rather
 * than drop the part they do not understand, which would show and
 * store a narrower request than the one being made.
 * key(detail) -> a string naming the canonical detail exactly (''
 * for none), for joining identical requests and matching a stored
 * grant: a grant covers a request only when the keys are equal.
 * identityKey(origin, feature, detail) -> the one name of a grant
 * or a request for one feature: every place that decides whether
 * two of them are the same grant (the stored list, its dedupe,
 * the prompt queue's coverage check, the block cooldown) compares
 * these, so the identity cannot drift between them.
 * findGrant(entries, origin, feature, detail) -> the entry in a
 * stored list that is that grant, or null: the lookup every
 * coverage, renewal and restore check shares.
 * hasForbiddenChars(text) -> whether text carries a control, bidi,
 * zero-width or unpaired-surrogate character (below).
 * isOrigin(text) -> whether text is an http(s) origin exactly as a
 * URL serialises it (scheme, host and port, nothing else), within
 * the origin cap: the one judgement the wire validator, the stored
 * grants and a detail's storageAccessFor all make.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

  var DETAIL_FEATURE = {
    sysex: 'midi',
    xrMode: 'xr-spatial-tracking',
    xrRequiredFeatures: 'xr-spatial-tracking',
    xrOptionalFeatures: 'xr-spatial-tracking',
    storageAccessFor: 'storage-access',
    all: 'storage-access',
    keyboardLock: 'window-management',
    fileSystemAccess: 'persistent-storage',
    filePickerAccess: 'file-system-access',
    applePay: 'payment',
    paymentMethods: 'payment',
    identityProviders: 'identity-credentials-get'
  };
  var DETAIL_KEYS = Object.keys(DETAIL_FEATURE);

  /* Control, bidi and zero-width characters and unpaired surrogates
   * have no place in a string the prompt displays or a grant stores:
   * they are invisible or reorder what is shown. The set is the one
   * a page title is filtered by (common/text.js stripControlBidi,
   * which states it in full), the zero-width joiner and non-joiner
   * standing as they stand there: they shape the text around them,
   * and a detail naming a joined-script or emoji-sequence feature
   * is the request it looks like. The same set is refused in a
   * search engine's name and template (settings/schema.js), so the
   * set is stated once, here. */
  function hasForbiddenChars(text) {
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code < 0x20 || (code >= 0x7f && code <= 0x9f) ||
          code === 0x00ad || code === 0x061c || code === 0x180e ||
          code === 0x200b || code === 0x200e || code === 0x200f ||
          (code >= 0x2028 && code <= 0x202e) ||
          (code >= 0x2060 && code <= 0x2064) ||
          (code >= 0x2066 && code <= 0x206f) ||
          (code >= 0xfff9 && code <= 0xfffb) || code === 0xfeff) {
        return true;
      }
      if (code >= 0xd800 && code <= 0xdbff) {
        var next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) return true;
        /* A tag character (U+E0001, U+E0020-U+E007F). */
        if (code === 0xdb40 &&
            (next === 0xdc01 ||
             (next >= 0xdc20 && next <= 0xdc7f))) return true;
        i++;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return true;
      }
    }
    return false;
  }

  function isOrigin(value) {
    if (typeof value !== 'string' ||
        value.length > C.MAX_PERMISSION_ORIGIN) return false;
    try {
      var u = new URL(value);
      return (u.protocol === 'http:' || u.protocol === 'https:') &&
        u.origin === value;
    } catch (err) {
      return false;
    }
  }

  function detailItemOk(text) {
    return !!text && text.length <= C.MAX_PERMISSION_DETAIL_ITEM &&
      !hasForbiddenChars(text);
  }

  function detailList(value, itemOk) {
    if (!Array.isArray(value) ||
        value.length > C.MAX_PERMISSION_DETAIL_LIST) return undefined;
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < value.length; i++) {
      if (typeof value[i] !== 'string' || !itemOk(value[i])) return undefined;
      if (!seen[value[i]]) {
        seen[value[i]] = true;
        out.push(value[i]);
      }
    }
    return out.sort();
  }

  function normalizeDetail(detail, features) {
    if (detail === null || detail === undefined) return null;
    if (typeof detail !== 'object' || Array.isArray(detail)) return undefined;
    var keys = Object.keys(detail);
    if (!keys.length) return null;
    if (!Array.isArray(features) || features.length !== 1) return undefined;
    for (var i = 0; i < keys.length; i++) {
      if (DETAIL_KEYS.indexOf(keys[i]) === -1 ||
          DETAIL_FEATURE[keys[i]] !== features[0]) return undefined;
    }
    var has = function (key) {
      return Object.prototype.hasOwnProperty.call(detail, key);
    };
    var out = {};
    /* Built in DETAIL_KEYS order, whatever order the keys arrived in,
     * so the JSON form is the canonical name of the detail. */
    for (var k = 0; k < DETAIL_KEYS.length; k++) {
      var key = DETAIL_KEYS[k];
      if (!has(key)) continue;
      var value = detail[key];
      if (key === 'sysex' || key === 'all') {
        if (typeof value !== 'boolean') return undefined;
        out[key] = value;
      } else if (key === 'keyboardLock' || key === 'applePay') {
        if (value !== true) return undefined;
        out[key] = true;
      } else if (key === 'xrMode') {
        if (value !== 'inline' && value !== 'immersive-vr' &&
            value !== 'immersive-ar') return undefined;
        out[key] = value;
      } else if (key === 'xrRequiredFeatures' ||
          key === 'xrOptionalFeatures') {
        var list = detailList(value, detailItemOk);
        if (list === undefined) return undefined;
        out[key] = list;
      } else if (key === 'paymentMethods' ||
          key === 'identityProviders') {
        var origins = detailList(value, isOrigin);
        if (origins === undefined ||
            (key === 'paymentMethods' && !origins.length)) {
          return undefined;
        }
        out[key] = origins;
      } else if (key === 'storageAccessFor') {
        if (typeof value !== 'string' ||
            value.length > C.MAX_PERMISSION_ORIGIN) return undefined;
        if (value !== '' && !isOrigin(value)) return undefined;
        out[key] = value;
      } else if (key === 'fileSystemAccess' ||
          key === 'filePickerAccess') {
        if (value !== 'read' && value !== 'readwrite') return undefined;
        out[key] = value;
      }
    }
    /* The XR lists name features of a session whose mode is part of
     * the request, and the two storage-access forms are different
     * requests: neither shape is read as the other. */
    var xr = has('xrMode') || has('xrRequiredFeatures') ||
      has('xrOptionalFeatures');
    if (xr && !has('xrMode')) return undefined;
    if (xr) {
      if (!has('xrRequiredFeatures')) out.xrRequiredFeatures = [];
      if (!has('xrOptionalFeatures')) out.xrOptionalFeatures = [];
      /* The fills above may have appended out of order; rebuild. */
      var ordered = {};
      DETAIL_KEYS.forEach(function (key) {
        if (Object.prototype.hasOwnProperty.call(out, key)) ordered[key] = out[key];
      });
      out = ordered;
    }
    if (has('storageAccessFor') && has('all')) return undefined;
    return out;
  }

  function detailKey(detail) {
    return detail ? JSON.stringify(detail) : '';
  }

  function identityKey(origin, feature, detail) {
    return origin + '\n' + feature + '\n' + detailKey(detail);
  }

  function findGrant(entries, origin, feature, detail) {
    var wantedKey = identityKey(origin, feature, detail);
    var found = null;
    entries.forEach(function (g) {
      if (identityKey(g.origin, g.feature, g.detail || null) === wantedKey) {
        found = g;
      }
    });
    return found;
  }

  Y.permissionDetail = Object.freeze({
    keys: Object.freeze(DETAIL_KEYS.slice()),
    normalize: normalizeDetail,
    key: detailKey,
    identityKey: identityKey,
    findGrant: findGrant,
    hasForbiddenChars: hasForbiddenChars,
    isOrigin: isOrigin
  });
})(window);
