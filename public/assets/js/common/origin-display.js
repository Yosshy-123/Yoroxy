/*
 * Origin display for the interface and the settings pages.
 *
 *   Y.originDisplay.displayOrigin(origin) -> string
 *   Y.originDisplay.displayHost(host, port?) -> string
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  /*
   * How an origin is shown, wherever one is shown (the permission
   * prompt, the stored-grant list): an internationalised host
   * arrives in punycode ("xn--..."), so the decoded name is shown
   * for recognition with the exact origin after it, and a
   * look-alike decoded name never stands alone. A label whose
   * decoding carries a control, bidi-override or zero-width
   * character (common/text.js stripControlBidi's set, which a
   * page title is filtered by) or a dot-equivalent separator
   * stands in punycode instead: a subdomain label is its owner's
   * to choose, and a direction override decoded into the prompt
   * would reorder the exact origin beside it.
   */
  function punycodeDecode(input) {
    var output = [];
    var n = 128;
    var i = 0;
    var bias = 72;
    var index = input.lastIndexOf('-');
    var pos;
    if (index > 0) {
      for (pos = 0; pos < index; pos++) output.push(input.charCodeAt(pos));
      index++;
    } else {
      index = 0;
    }
    function digitValue(ch) {
      var code = ch.charCodeAt(0);
      if (code >= 48 && code <= 57) return code - 22; // 0-9 -> 26-35
      if (code >= 97 && code <= 122) return code - 97; // a-z -> 0-25
      if (code >= 65 && code <= 90) return code - 65; // A-Z -> 0-25
      return -1;
    }
    function adapt(delta, numPoints, first) {
      delta = first ? Math.floor(delta / 700) : Math.floor(delta / 2);
      delta += Math.floor(delta / numPoints);
      var k = 0;
      while (delta > 455) { // ((36 - 1) * 26) / 2
        delta = Math.floor(delta / 35);
        k += 36;
      }
      return k + Math.floor(36 * delta / (delta + 38));
    }
    while (index < input.length) {
      var oldI = i;
      var w = 1;
      for (var k = 36; ; k += 36) {
        if (index >= input.length) return null;
        var digit = digitValue(input.charAt(index++));
        if (digit < 0) return null;
        i += digit * w;
        if (i > 0x7fffffff) return null;
        var t = k <= bias ? 1 : (k >= bias + 26 ? 26 : k - bias);
        if (digit < t) break;
        w *= 36 - t;
        if (w > 0x7fffffff) return null;
      }
      var outLength = output.length + 1;
      bias = adapt(i - oldI, outLength, oldI === 0);
      n += Math.floor(i / outLength);
      i %= outLength;
      if (n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return null;
      output.splice(i, 0, n);
      i++;
    }
    return String.fromCodePoint.apply(null, output);
  }

  /* A host as shown, by the same label rule: decoded for
   * recognition with the exact host after it, a label whose
   * decoding would reorder or re-split it standing in
   * punycode. The sites-with-data list names hosts, not
   * origins - its deletion is the host's, every scheme and
   * port - so it shows the host this way rather than
   * spelling an origin the data may never have stood under.
   * A port, where the caller names one (a history entry's
   * site), stands on both spellings as it stands on both
   * in displayOrigin's form: appended after the parenthesis
   * it would read as the exact host's alone, and the
   * decoded name would name a different site. */
  function displayHost(host, port) {
    var suffix = port ? ':' + port : '';
    if (typeof host !== 'string') return host;
    if (host.indexOf('xn--') === -1) return host + suffix;
    var strip = Y.text && Y.text.stripControlBidi;
    var labels = host.split('.').map(function (label) {
      if (label.indexOf('xn--') !== 0) return label;
      var decoded = punycodeDecode(label.slice(4));
      if (decoded === null || decoded === '' || !strip ||
          strip(decoded) !== decoded ||
          /[\u3002\uff0e\uff61]/.test(decoded)) return label;
      return decoded;
    });
    var shown = labels.join('.');
    return shown === host ? host + suffix
      : shown + suffix + ' (' + host + suffix + ')';
  }

  function displayOrigin(origin) {
    var url;
    try { url = new URL(origin); } catch (err) { return origin; }
    if (url.hostname.indexOf('xn--') === -1) return origin;
    var shownHost = displayHost(url.hostname);
    /* displayHost appends the exact host where it decoded;
     * the origin form carries the exact origin instead. */
    var decoded = shownHost.replace(
      ' (' + url.hostname + ')', '');
    var shown = url.protocol + '//' + decoded +
      (url.port ? ':' + url.port : '');
    return shown === origin ? origin : shown + ' (' + origin + ')';
  }

  Y.originDisplay = Object.freeze({
    displayOrigin: displayOrigin, displayHost: displayHost
  });
})(window);
