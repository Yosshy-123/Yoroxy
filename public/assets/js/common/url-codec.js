/*
 * The codec for proxied URLs: the real URL inside a proxied path.
 *
 * encode: for an http(s), blob: or data: URL, its UTF-8 bytes XORed
 * with a xorshift32 keystream seeded from the byte length and a
 * random nonce, written as
 * unpadded base64url behind a '~.' marker and the nonce (five bytes,
 * seven base64url characters). The nonce makes two encodings of one
 * URL differ, so an observer cannot tell that two proxied URLs name
 * the same address, nor match a candidate address against one by
 * encoding the candidate. A '~' form without the '.' is the same
 * codec without a nonce (the keystream seeded from the length alone);
 * decode reads both. A blob:/data: address is encoded whole, fragment
 * included, so neither its origin nor a data: document's text sits
 * plain in a proxied path; the service worker decodes it back before
 * use. A fragment that itself starts blob: or data: is encoded the
 * same way and round-trips, at the price of the browser not scrolling
 * to it as written, as with one starting http://.
 * Anything else is a fragment, which Scramjet runs
 * through this codec on its own: the fragment arrives in its serialised
 * form (the percent-encoded form a URL's hash carries) and is kept in
 * that form, so the fragment in a proxied URL is the fragment the
 * browser itself scrolls to and reports as location.hash. Only a
 * character that cannot appear in a serialised fragment is escaped, as
 * its UTF-8 percent-encoding, and a leading '~' is escaped as %7E so it
 * cannot be mistaken for the marker above. A fragment that already
 * starts with %7E (or %257E, %25257E, ... - the forms that escape
 * produces) has its first '%' escaped one level further (%7E becomes
 * %257E), so '~abc', '%7Eabc' and '%257Eabc' encode to three different
 * forms and decode is the inverse of both forms (the marker tells them
 * apart): a fragment form decodes to the serialised fragment, with a
 * leading %7E read back as '~' and a leading %25...7E read back one
 * level, and a malformed '~' form throws URIError.
 *
 * Migration note: proxied URLs written before the fragment
 * escaping above carry their fragment as plain text after the
 * '#'. Read back now, a plain fragment that starts with '~' is
 * taken for the encoded-URL marker (and usually fails to decode,
 * or decodes to something else), and one that starts with %7E /
 * %257E ... loses one level of escaping. Every other plain
 * fragment reads back unchanged. Old proxied links therefore
 * keep working except for those leading forms, whose fragment
 * (never the page itself) may be lost or altered; there is no
 * marker distinguishing an old fragment from a new one, so no
 * read-back can tell them apart.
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
 * state, and any helper sits inside the function itself: the Scramjet
 * controller serialises them with
 * toString() into the service worker and the injected client, and the
 * page patch receives them through its boot object. Keep them that way.
 * The alphabet and the keystream therefore appear in both. The one
 * piece of state encode keeps, its nonce pool, sits on the function
 * itself, so the serialised form carries the mechanism with it and
 * each serialised copy pools its own bytes.
 *
 * isEncodedGoto(value) is the one reading of the codec form a
 * #goto= hand-off carries - '~' (the nonce-less form) or '~.'
 * (the current form) and base64url behind it - for the places
 * that must tell that form from a plain address standing in a
 * link: the launcher stripping a plain value, the container
 * deciding what to decode, the share section deciding what to
 * show. It is not serialised with encode/decode and needs no
 * self-containment.
 *
 * gotoTarget(url) is the one hand-off target a saved or refused
 * address is linked or navigated to outside the shell: an internal
 * page's own path for a yoroxy:// address, otherwise the container's
 * #goto= hand-off with an http(s) address encoded as above (a
 * form naming no site, about:blank, rides in the hand-off value
 * as written, not codec-encoded). A real
 * address is never the target itself, in plain form or otherwise:
 * a right-click "open in new tab", a drag or a copied link would
 * otherwise take the browser straight to the real site, outside
 * the proxy. Every bundle that hands an address over loads this
 * file first (scripts/build-assets.mjs), so there is no plain
 * fallback for a missing codec.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  function encodeUrl(str) {
    if (!str) return str;
    if (!/^(?:https?:\/\/|blob:|data:)/i.test(str)) {
      /* A fragment in serialised form, kept as it is: percent-escapes
       * already in it stay single, so an anchor target with a space or
       * non-ASCII id is still the fragment the browser scrolls to. A
       * raw character that cannot appear in a serialised fragment
       * (space, controls, DEL, " < > ` and anything non-ASCII) is
       * escaped as its UTF-8 percent-encoding, a lone surrogate as
       * U+FFFD, and a leading '~' as %7E, clear of the marker. A
       * fragment already starting %7E / %257E / %25257E ... would
       * collide with that escape (or with the escape of the next
       * form), so its first '%' is escaped one level (%25...); decode
       * takes exactly that one level back off. */
      if (/^%(?:25)*7E/.test(str)) str = '%25' + str.slice(1);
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
    /* The nonce: five random bytes, written ahead of the payload.
     * They are consumed five at a time from a refilled random pool
     * kept on this function: each nonce is still five fresh random
     * bytes, never reused, but a bulk DOM write rewriting thousands
     * of addresses does not pay a getRandomValues call per address. */
    var nonce = [0, 0, 0, 0, 0];
    try {
      var pool = encodeUrl.noncePool;
      if (!pool || pool.at + 5 > pool.bytes.length) {
        pool = encodeUrl.noncePool =
          { bytes: new Uint8Array(5100), at: 0 };
        crypto.getRandomValues(pool.bytes);
      }
      for (var r = 0; r < 5; r++) nonce[r] = pool.bytes[pool.at + r];
      pool.at += 5;
    } catch (err) {
      encodeUrl.noncePool = null;
      var seed = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
      for (var q = 0; q < 5; q++) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        seed >>>= 0;
        nonce[q] = (seed >>> 16) & 0xff;
      }
    }
    /* The seed mixes in the length and the nonce, so two URLs sharing
     * a prefix do not share a keystream prefix or an encoded prefix,
     * and one URL encoded twice shares neither. */
    var state = (0x9e3779b9 ^ Math.imul(bytes.length, 0x85ebca6b)) >>> 0;
    for (var s2 = 0; s2 < 5; s2++) {
      state = Math.imul(state ^ nonce[s2], 0x01000193) >>> 0;
    }
    if (!state) state = 0x9e3779b9;
    for (var j = 0; j < bytes.length; j++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      bytes[j] ^= (state >>> 16) & 0xff;
    }
    function base64(list) {
      var text = '';
      for (var k = 0; k < list.length; k += 3) {
        var a = list[k];
        var b = k + 1 < list.length ? list[k + 1] : 0;
        var c = k + 2 < list.length ? list[k + 2] : 0;
        text += alphabet[a >> 2] + alphabet[((a & 3) << 4) | (b >> 4)];
        if (k + 1 < list.length) text += alphabet[((b & 15) << 2) | (c >> 6)];
        if (k + 2 < list.length) text += alphabet[c & 63];
      }
      return text;
    }
    return '~.' + base64(nonce) + base64(bytes);
  }

  function decodeUrl(str) {
    if (!str) return str;
    if (str[0] !== '~') {
      /* A fragment form is already the serialised fragment; only the
       * escaped leading '~' (%7E) and the one-level escape of a
       * fragment that itself started %7E / %257E ... (%257E,
       * %25257E, ...) are read back. Other percent-escapes in it are
       * part of that form and stay as they are. */
      if (str.slice(0, 3) === '%7E') return '~' + str.slice(3);
      return /^%25(?:25)*7E/.test(str) ? '%' + str.slice(3) : str;
    }
    /* Reads unpadded base64url into out, a Uint8Array sized for it.
     * The bits past the last whole byte are padding:
     * encode writes them as zero, so a form with any of them set is
     * not one encode produced. */
    function unbase64(text, out) {
      var used = 0;
      var acc = 0;
      var bits = 0;
      for (var i = 0; i < text.length; i++) {
        var code = text.charCodeAt(i);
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
          out[used++] = (acc >> bits) & 0xff;
        }
      }
      if (bits && (acc & ((1 << bits) - 1)) !== 0) {
        throw new URIError('Malformed proxied URL');
      }
    }
    var nonce = null;
    if (str[1] === '.') {
      /* '~.' plus the seven-character nonce, then the payload. */
      var nonceText = str.slice(2, 9);
      if (nonceText.length !== 7) throw new URIError('Malformed proxied URL');
      /* Seven characters are five bytes and two padding bits. */
      nonce = new Uint8Array(5);
      unbase64(nonceText, nonce);
      str = str.slice(9);
    } else {
      str = str.slice(1);
    }
    if (str.length % 4 === 1) throw new URIError('Malformed proxied URL');
    var bytes = new Uint8Array((str.length * 6) >> 3);
    unbase64(str, bytes);
    var state = (0x9e3779b9 ^ Math.imul(bytes.length, 0x85ebca6b)) >>> 0;
    if (nonce) {
      for (var s2 = 0; s2 < 5; s2++) {
        state = Math.imul(state ^ nonce[s2], 0x01000193) >>> 0;
      }
    }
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
      throw new URIError('Malformed proxied URL', { cause: err });
    }
  }

  function gotoTarget(url) {
    var internal = /^yoroxy:\/\/([a-z]+)(\/[a-z]+)?([?#].*)?$/.exec(url);
    if (internal) {
      /* The section path and the address's own search and hash
       * all stand: the search joins the section in the query,
       * the hash follows it. */
      var suffix = internal[3] || '';
      var hashAt = suffix.indexOf('#');
      var search = hashAt === -1 ? suffix : suffix.slice(0, hashAt);
      var hash = hashAt === -1 ? '' : suffix.slice(hashAt);
      var query = [];
      if (internal[2]) query.push('section=' + internal[2].slice(1));
      if (search.length > 1) query.push(search.slice(1));
      return '/internal/' + internal[1] + '.html' +
        (query.length ? '?' + query.join('&') : '') + hash;
    }
    return '/container.html#goto=' + encodeURIComponent(
      /^https?:\/\//i.test(url) ? encodeUrl(url) : url);
  }

  function isEncodedGoto(value) {
    return typeof value === 'string' &&
      /^~\.?[A-Za-z0-9_-]+$/.test(value);
  }

  Y.urlCodec = Object.freeze({
    encode: encodeUrl, decode: decodeUrl, gotoTarget: gotoTarget,
    isEncodedGoto: isEncodedGoto
  });
})(window);
