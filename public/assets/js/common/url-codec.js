/*
 * The codec for proxied URLs: the real URL inside a proxied path.
 *
 * encode: for an http(s) URL, its UTF-8 bytes XORed with a xorshift32
 * keystream seeded from the byte length, written as unpadded base64url
 * behind a '~' marker. Anything else - Scramjet also runs the fragment
 * through this codec on its own - is encodeURIComponent, unchanged from
 * a plain percent-encoding: the fragment in a proxied URL must stay the
 * fragment the browser itself scrolls to and reports as location.hash,
 * so it is not obfuscated. decode is the inverse of both forms (the
 * marker tells them apart) and throws URIError on anything malformed.
 *
 * The point is that no part of the real URL - scheme, host, path, query
 * keywords - appears in the proxied URL as readable text, and the encoded
 * form does not decode back to readable text with a plain base64 decode
 * either: the XOR layer means a filter scanning request URLs for keywords
 * (or base64-decoding path segments and scanning those) finds neither.
 * This is obfuscation, not encryption: the keystream is fixed and ships
 * in this file, so anyone who reads it can decode. Nothing stronger is
 * possible for a codec that must run synchronously in the page, the
 * controller and the service worker with no secret to key on.
 *
 * Both functions are deliberately self-contained - no closure over module
 * state, no helpers: the Scramjet controller serialises them with
 * toString() into the service worker and the injected client, and the
 * page patch receives them through its boot object. Keep them that way.
 * The alphabet and the keystream therefore appear in both.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  function encodeUrl(str) {
    if (!str) return str;
    if (!/^https?:\/\//i.test(str)) return encodeURIComponent(str);
    var alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    /* UTF-8 bytes; a lone surrogate becomes U+FFFD, as TextEncoder does. */
    var bytes = [];
    for (var i = 0; i < str.length; i++) {
      var cp = str.codePointAt(i);
      if (cp > 0xffff) i++;
      if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
      if (cp < 0x80) {
        bytes.push(cp);
      } else if (cp < 0x800) {
        bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
      } else if (cp < 0x10000) {
        bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else {
        bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      }
    }
    /* The seed mixes in the length, so two URLs sharing a prefix do not
     * share a keystream prefix or an encoded prefix. */
    var state = (0x9e3779b9 ^ Math.imul(bytes.length, 0x85ebca6b)) >>> 0;
    if (!state) state = 0x9e3779b9;
    for (var j = 0; j < bytes.length; j++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      bytes[j] ^= (state >>> 16) & 0xff;
    }
    var out = '~';
    for (var k = 0; k < bytes.length; k += 3) {
      var a = bytes[k];
      var b = k + 1 < bytes.length ? bytes[k + 1] : 0;
      var c = k + 2 < bytes.length ? bytes[k + 2] : 0;
      out += alphabet[a >> 2] + alphabet[((a & 3) << 4) | (b >> 4)];
      if (k + 1 < bytes.length) out += alphabet[((b & 15) << 2) | (c >> 6)];
      if (k + 2 < bytes.length) out += alphabet[c & 63];
    }
    return out;
  }

  function decodeUrl(str) {
    if (!str) return str;
    if (str[0] !== '~') return decodeURIComponent(str);
    str = str.slice(1);
    var alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    if (str.length % 4 === 1) throw new URIError('Malformed proxied URL');
    var bytes = [];
    var acc = 0;
    var bits = 0;
    for (var i = 0; i < str.length; i++) {
      var v = alphabet.indexOf(str[i]);
      if (v < 0) throw new URIError('Malformed proxied URL');
      acc = (acc << 6) | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes.push((acc >> bits) & 0xff);
      }
    }
    var state = (0x9e3779b9 ^ Math.imul(bytes.length, 0x85ebca6b)) >>> 0;
    if (!state) state = 0x9e3779b9;
    var pct = '';
    for (var j = 0; j < bytes.length; j++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      var byte = bytes[j] ^ ((state >>> 16) & 0xff);
      pct += '%' + (byte < 16 ? '0' : '') + byte.toString(16);
    }
    /* decodeURIComponent validates the UTF-8 and throws URIError on
     * anything malformed, which is the failure this codec reports. */
    return decodeURIComponent(pct);
  }

  Y.urlCodec = Object.freeze({ encode: encodeUrl, decode: decodeUrl });
})(window);
