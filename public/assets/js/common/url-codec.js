/*
 * The codec for proxied URLs: the real URL inside a proxied path.
 *
 * encode: for an http(s) URL, its UTF-8 bytes XORed with a xorshift32
 * keystream seeded from the byte length, written as unpadded base64url
 * behind a '~' marker. Anything else is a fragment, which Scramjet runs
 * through this codec on its own: the fragment arrives in its serialised
 * form (the percent-encoded form a URL's hash carries) and is kept in
 * that form, so the fragment in a proxied URL is the fragment the
 * browser itself scrolls to and reports as location.hash. Only a
 * character that cannot appear in a serialised fragment is escaped, as
 * its UTF-8 percent-encoding, and a leading '~' is escaped as %7E so it
 * cannot be mistaken for the marker above. decode is the inverse of
 * both forms (the marker tells them apart): a fragment form decodes to
 * the serialised fragment, with a leading %7E read back as '~', and a
 * malformed '~' form throws URIError.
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
    if (!/^https?:\/\//i.test(str)) {
      /* A fragment in serialised form, kept as it is: percent-escapes
       * already in it stay single, so an anchor target with a space or
       * non-ASCII id is still the fragment the browser scrolls to. A
       * raw character that cannot appear in a serialised fragment
       * (space, controls, DEL, " < > ` and anything non-ASCII) is
       * escaped as its UTF-8 percent-encoding, a lone surrogate as
       * U+FFFD, and a leading '~' as %7E, clear of the marker. */
      var frag = '';
      for (var n = 0; n < str.length; n++) {
        var fcp = str.codePointAt(n);
        if (fcp > 0xffff) n++;
        if (n === 0 && fcp === 0x7e) {
          frag += '%7E';
        } else if (fcp > 0x20 && fcp < 0x7f && fcp !== 0x22 &&
            fcp !== 0x3c && fcp !== 0x3e && fcp !== 0x60) {
          frag += String.fromCodePoint(fcp);
        } else {
          if (fcp >= 0xd800 && fcp <= 0xdfff) fcp = 0xfffd;
          var fbytes = fcp < 0x80 ? [fcp]
            : fcp < 0x800 ? [0xc0 | (fcp >> 6), 0x80 | (fcp & 0x3f)]
            : fcp < 0x10000
              ? [0xe0 | (fcp >> 12), 0x80 | ((fcp >> 6) & 0x3f), 0x80 | (fcp & 0x3f)]
              : [0xf0 | (fcp >> 18), 0x80 | ((fcp >> 12) & 0x3f),
                0x80 | ((fcp >> 6) & 0x3f), 0x80 | (fcp & 0x3f)];
          for (var m = 0; m < fbytes.length; m++) {
            frag += '%' + (fbytes[m] < 16 ? '0' : '') +
              fbytes[m].toString(16).toUpperCase();
          }
        }
      }
      return frag;
    }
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
    if (str[0] !== '~') {
      /* A fragment form is already the serialised fragment; only the
       * escaped leading '~' is read back. Percent-escapes in it are
       * part of that form and stay as they are. */
      return str.slice(0, 3) === '%7E' ? '~' + str.slice(3) : str;
    }
    str = str.slice(1);
    if (str.length % 4 === 1) throw new URIError('Malformed proxied URL');
    var bytes = new Uint8Array((str.length * 6) >> 3);
    var used = 0;
    var acc = 0;
    var bits = 0;
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      var v = code >= 65 && code <= 90 ? code - 65
        : code >= 97 && code <= 122 ? code - 71
        : code >= 48 && code <= 57 ? code + 4
        : code === 45 ? 62
        : code === 95 ? 63
        : -1;
      if (v < 0) throw new URIError('Malformed proxied URL');
      acc = (acc << 6) | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes[used++] = (acc >> bits) & 0xff;
      }
    }
    /* The bits past the last whole byte are padding: encode writes
     * them as zero, so a form with any of them set is not one encode
     * produced. */
    if (bits && (acc & ((1 << bits) - 1)) !== 0) {
      throw new URIError('Malformed proxied URL');
    }
    var state = (0x9e3779b9 ^ Math.imul(bytes.length, 0x85ebca6b)) >>> 0;
    if (!state) state = 0x9e3779b9;
    for (var j = 0; j < bytes.length; j++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      bytes[j] ^= (state >>> 16) & 0xff;
    }
    try {
      /* fatal: malformed UTF-8 is a malformed proxied URL, reported
       * as the URIError this codec throws. ignoreBOM: a leading
       * U+FEFF is part of the URL text and is kept. */
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch (err) {
      throw new URIError('Malformed proxied URL');
    }
  }

  Y.urlCodec = Object.freeze({ encode: encodeUrl, decode: decodeUrl });
})(window);
