/*
 * Yoroxy URL helpers, shared by the shell and the New Tab page.
 * common/url-codec.js loads before this file in both bundles:
 * proxyPath(), decodeProxyPath(), the proxied branch of
 * fromLocation() and the error branch of internalPath() encode and
 * decode through it, with no plain fallback.
 *
 *   resolve()          address-bar input -> navigation descriptor
 *   internalPath()     descriptor -> real path of an internal page
 *   fromLocation()     iframe location -> { kind, url } for display
 *   proxyPath()        real URL + frame prefix -> proxied path
 *   decodeProxyPath()  proxied path -> the real URL, or null
 *   stripPassword()    URL -> the form that may be shown (no password)
 *   stripCredentials() URL -> the form that may be stored or shared
 *   hasCredentials()   whether a URL carries a user name or password
 *   hostOf()           URL -> its host name, or ''
 *   abs()              site-relative path -> absolute URL
 *   appOrigin()        this app's origin (correct inside about:blank too)
 *   SETTINGS_SECTIONS  the Settings sub-page names
 *
 * Note: the shell may run inside an about:blank document. Such a
 * document inherits its creator's origin (an opaque origin, serialised
 * as "null", is a different thing - a sandboxed frame's), but its own
 * URL names no origin, so this app's origin is derived from the base
 * URL the launcher sets, via document.baseURI.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  /* The internal pages, by name; a page's path is its name under
   * /internal/, derived where it is needed rather than tabulated
   * beside the name. */
  var INTERNAL_PAGE_NAMES = Object.freeze([
    'newtab', 'history', 'bookmarks', 'downloads', 'settings',
    'version', 'error'
  ]);

  function internalPagePath(name) {
    return '/internal/' + name + '.html';
  }

  /* The Settings sub-pages, named as a browser names them
   * (yoroxy://settings/content and kin). The page itself is the one
   * Settings document; the sub-page names the section it opens at. */
  var SETTINGS_SECTIONS = Object.freeze([
    'appearance', 'search', 'content', 'shortcuts', 'reset'
  ]);

  /*
   * Schemes that name something this shell cannot open: script and local
   * schemes, other applications' handlers (mailto:, tel:, ...), socket
   * and file-transfer schemes, and browser-internal pages. Input in one
   * of these shapes is an error naming the scheme, never a search: a
   * search for "mailto:someone@example.com" would send the address to
   * the search engine, and "ws://host" is an address the user meant,
   * not words they meant to search for. The same holds for any other
   * scheme-shaped input (resolve() below): "foo://host" and a bare
   * "foo:bar" are addresses in a scheme this shell cannot open, not
   * search terms. What keeps its host / search reading is a host with
   * a port ("localhost:8080", "nas:5000"), credential-shaped input
   * ("user:password@host"), and the search operators a search engine
   * itself understands ("site:example.com" and its kin).
   */
  var UNSUPPORTED_SCHEME_RE = /^(javascript|data|file|ftp|ftps|blob|vbscript|view-source|chrome|chrome-extension|moz-extension|safari-extension|edge|brave|opera|vivaldi|arc|devtools|about|mailto|tel|sms|callto|skype|facetime|im|geo|magnet|bitcoin|urn|mid|cid|news|nntp|gopher|dict|dns|ipfs|ipns|webcal|ws|wss|ssh|git|svn|hg|irc|ircs|xmpp|sip|sips|ldap|ldaps|smb|afp|nfs|pop|imap|smtp|telnet|filesystem|intent):/i;
  /*
   * Host-like input: a dotted domain (internationalised labels and a trailing
   * dot included), an IPv4 address, a bracketed IPv6 address, or localhost
   * (with subdomains), each with an optional port and path/query/fragment.
   * The URL constructor has the final say, so a shape that merely looks like
   * a host but is not one falls through to search.
   *
   * A dot is any of the spellings the URL parser reads as one
   * (U+3002, U+FF0E and U+FF61 beside '.'), so "evil。example"
   * is the host it parses as, not a search, with a port or
   * without. An IPv4 address is the dotted numeric form the
   * parser reads: two to four parts, each decimal, octal or
   * hex, so "127.1", "0177.0.0.1" and "0x7f.1" are the
   * address they parse as too. A single numeric label has no
   * dot and stays a search, as a bare name does ("2130706433"
   * is a number typed, and "12:30" a time, not a host and
   * port); a hex label with a port is a single-label host
   * with a port, as "nas:5000" is, and the parser reads it
   * as the address it names. The path may start with a
   * backslash, which the parser reads as a slash in a
   * special scheme, so "example.com\path" and
   * "localhost:8080\path" are the addresses they parse as,
   * not searches carrying the host to a search engine.
   */
  var LABEL = '[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]*[\\p{L}\\p{N}])?';
  var DOT = '[.\\u3002\\uFF0E\\uFF61]';
  var IPV4_PART = '(?:0[xX][0-9a-fA-F]+|\\d+)';
  /* The authority shapes HOST_RE and CREDENTIALS_RE share. */
  var HOST_SOURCE =
    IPV4_PART + '(?:' + DOT + IPV4_PART + '){1,3}' + DOT + '?' +
    '|\\[[0-9a-fA-F:]+\\]' +
    '|(?:' + LABEL + DOT + ')*localhost' + DOT + '?' +
    /* A dotted domain's last label is letters, or a punycode label
     * (xn--...), which is how an internationalised TLD is written. */
    '|(?:' + LABEL + DOT + ')+(?:[\\p{L}]{2,}|xn--[a-z0-9-]+)' + DOT + '?';
  var HOST_RE = new RegExp('^(?:' + HOST_SOURCE + ')(:\\d+)?([/?#\\\\].*)?$', 'iu');
  /*
   * Loopback hosts are served over plain http in practice.
   * The judgement is on the parsed host name, so every
   * spelling of the same address ("127.1", "0x7f.1",
   * "[0:0:0:0:0:0:0:1]", "sub。localhost") is read the same
   * way; a spelling list here would drift from the parser's.
   */
  function isLoopbackHostname(hostname) {
    return hostname === '[::1]' ||
      /^127\./.test(hostname) ||
      /(?:^|\.)localhost\.?$/.test(hostname);
  }
  /*
   * Credential-shaped input without a scheme: user:password@host. It must
   * never fall through to search, which would send the password to the
   * search engine; it is read as the address it looks like instead. The
   * host part may also be a single label (an intranet name), with the same
   * optional port and path/query/fragment as HOST_RE.
   */
  var CREDENTIALS_RE = new RegExp(
    '^[^\\s/@:?#]+:[^\\s/@?#]*@(?:' + HOST_SOURCE + '|' + LABEL + ')(:\\d+)?([/?#\\\\].*)?$',
    'iu'
  );
  /*
   * The wider credential shape the search fallback must never receive:
   * a single token of the form user:password@... whose host, port or
   * password characters keep it from matching CREDENTIALS_RE (a password
   * containing @, / ? or #, an underscore or otherwise invalid host, a
   * non-numeric port, an empty user or host), and the same userinfo in
   * the authority of a scheme or scheme-relative address that did not
   * parse as a URL. Input containing whitespace is a search phrase, not
   * this shape: "email: foo@example.com" stays a search, as do an
   * address without a password ("foo@example.com", "git@host:path") and
   * a URL whose @ sits in the path ("https://example.com/@user").
   */
  var SCHEME_AUTHORITY_RE = /^(?:[a-z][a-z0-9+.-]*:[\\/]{2}|[\\/]{2}|https?:[\\/]{0,2})(.*)$/i;
  function looksLikeCredentials(text) {
    if (/\s/.test(text)) return false;
    var scheme = SCHEME_AUTHORITY_RE.exec(text);
    if (scheme) {
      var authority = scheme[1].split(/[/?#\\]/)[0];
      var at = authority.lastIndexOf('@');
      return at !== -1 && authority.slice(0, at).indexOf(':') !== -1;
    }
    return /^[^/@:?#]+:[^@]*@/.test(text) || /^:[^@]+@/.test(text);
  }

  /* Absolute URL for a site-relative path (works inside about:blank + <base>). */
  function abs(path) {
    return new URL(path, document.baseURI).href;
  }

  /*
   * This app's origin, also inside an about:blank document (whose URL
   * names no origin, though the document inherits its creator's): the
   * origin of the base URL.
   */
  function appOrigin() {
    return new URL('/', document.baseURI).origin;
  }

  function isInternalName(name) {
    return INTERNAL_PAGE_NAMES.indexOf(name) !== -1;
  }

  function isSettingsSection(name) {
    return SETTINGS_SECTIONS.indexOf(name) !== -1;
  }

  /* ------------------------------------------------------------ resolving */

  /*
   * Returns one of
   *   { kind: 'none' }
   *   { kind: 'internal', name, search, hash }
   *   { kind: 'error', type: 'not-found' | 'unsupported-scheme' | 'credentials', name?, scheme? }
   *   { kind: 'blank' }
   *   { kind: 'web', url, via: 'url' | 'host' | 'search' }
   */
  function resolve(input, settings) {
    var text = String(input == null ? '' : input).trim();

    /* 1. empty */
    if (!text) return { kind: 'none' };

    /*
     * The URL parser removes tab, LF and CR wherever they stand,
     * so an address pasted with one inside it - a credential
     * token split by a line wrap, say - is that address, not a
     * search phrase carrying its password to the search engine.
     * When removing them leaves a single address-shaped token,
     * and no fragment either side of one was already a complete
     * credential token (there the tab separated words, as in
     * "user:password@host some", and joining would send the
     * credentials to a host nobody named), the joined form is
     * what is resolved. A phrase keeps its tabs: "hello\tworld"
     * is not address-shaped joined, and a phrase with spaces is
     * left to the credential check at 7b, which reads the
     * joined tokens as well as the typed ones.
     */
    var joined = text.replace(/[\t\n\r]/g, '');
    if (joined !== text && !/\s/.test(joined) &&
        !text.split(/[\t\n\r]+/).some(looksLikeCredentials) &&
        (looksLikeCredentials(joined) || HOST_RE.test(joined) ||
         /^[a-z][a-z0-9+-]*:\S/i.test(joined) ||
         /^[\\/]{2}/.test(joined) ||
         new RegExp('^' + LABEL + ':\\d{1,5}([/?#\\\\].*)?$', 'iu')
           .test(joined) ||
         /^[^\s/:?#@]+\.[^\s/:?#@]+:\S/.test(joined))) {
      text = joined;
    }

    /* 2-3. yoroxy://, and yoroxy: with no slashes naming the
     * same page (yoroxy:settings), as a browser reads its own
     * scheme either way. The bare form is read as the slashed
     * form it abbreviates, so an unknown page is the not-found
     * error, never an unsupported scheme belonging to another
     * app. */
    if (/^yoroxy:/i.test(text) && !/\s/.test(text)) {
      var name;
      var search;
      var hash;
      var path;
      try {
        var iu = new URL(/^yoroxy:\/\//i.test(text)
          ? text
          : 'yoroxy://' + text.slice('yoroxy:'.length).replace(/^\/+/, ''));
        name = iu.hostname.toLowerCase();
        search = iu.search;
        hash = iu.hash;
        path = iu.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
      } catch (err) {
        return { kind: 'error', type: 'not-found', name: '' };
      }
      if (isInternalName(name)) {
        if (!path) {
          return { kind: 'internal', name: name, search: search, hash: hash };
        }
        if (name === 'settings' && isSettingsSection(path)) {
          return { kind: 'internal', name: name, path: path,
            search: search, hash: hash };
        }
        return { kind: 'error', type: 'not-found',
          name: name + '/' + path };
      }
      return { kind: 'error', type: 'not-found',
        name: path ? name + '/' + path : name };
    }

    /* 4. about:blank */
    if (/^about:blank$/i.test(text)) return { kind: 'blank' };

    /* 5. http(s) in any of its shapes ("https://host", "https:host",
     * backslash spellings): the URL constructor has the final say, and
     * one it cannot parse - or that names no host - is an invalid
     * address, never a search: searching for it would hand the whole
     * address, credentials included, to the search engine. */
    if (!/\s/.test(text) && /^https?:/i.test(text)) {
      try {
        var httpUrl = new URL(text);
        if (httpUrl.hostname) {
          /* This shell's own proxied address, as the browser's
           * context menu copies it from a proxied page (Copy link
           * address): pasted back into this shell's address bar
           * it opens the page it names, decoded here rather than
           * proxied a second time. Only this app's origin is
           * read this way: another site's /sj/ path is that
           * site's address as written. */
          var ownOrigin = null;
          try { ownOrigin = appOrigin(); } catch (err) { /* no base */ }
          if (ownOrigin && httpUrl.origin === ownOrigin) {
            var decoded = decodeProxyPath(
              httpUrl.pathname, httpUrl.search, httpUrl.hash);
            if (decoded) {
              return { kind: 'web', url: decoded, via: 'url' };
            }
          }
          return { kind: 'web', url: httpUrl.href, via: 'url' };
        }
      } catch (err) { /* the error below */ }
      return looksLikeCredentials(text)
        ? { kind: 'error', type: 'credentials' }
        : { kind: 'error', type: 'invalid-address' };
    }
    /* A scheme-relative address ("//host/path", and the
     * backslash spellings the parser reads the same way)
     * names a host the same way; it opens over https
     * (loopback over http), or is invalid. */
    if (!/\s/.test(text) && /^[\\/]{2}/.test(text)) {
      try {
        var relUrl = new URL('https:' + text);
        if (relUrl.hostname) {
          if (isLoopbackHostname(relUrl.hostname)) relUrl.protocol = 'http:';
          return { kind: 'web', url: relUrl.href, via: 'url' };
        }
      } catch (err) { /* the error below */ }
      return looksLikeCredentials(text)
        ? { kind: 'error', type: 'credentials' }
        : { kind: 'error', type: 'invalid-address' };
    }
    {
      /* An address-shaped first token followed by more words is still
       * an address that cannot be opened as typed, not a search
       * phrase carrying it to the search engine. */
      if (/\s/.test(text)) {
        var firstToken = text.split(/\s+/)[0];
        var tokenScheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(firstToken);
        if (tokenScheme && !looksLikeCredentials(firstToken)) {
          return /^https?$/i.test(tokenScheme[1])
            ? { kind: 'error', type: 'invalid-address' }
            : { kind: 'error', type: 'unsupported-scheme',
                scheme: tokenScheme[1].toLowerCase() };
        }
      }
      /* 6. known unsupported schemes */
      var sm = UNSUPPORTED_SCHEME_RE.exec(text);
      if (sm) return { kind: 'error', type: 'unsupported-scheme', scheme: sm[1].toLowerCase() };

      /* Any other scheme with an authority ("foo://host") is an
       * address in a scheme this shell cannot open. */
      if (!/\s/.test(text)) {
        var authorityScheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text);
        if (authorityScheme) {
          return { kind: 'error', type: 'unsupported-scheme',
            scheme: authorityScheme[1].toLowerCase() };
        }
      }

      /* 7. credential-shaped input (user:password@host): an address, never
       * a search, so the password cannot leak to the search engine. */
      if (!/\s/.test(text) && CREDENTIALS_RE.test(text)) {
        try {
          var credUrl = new URL('https://' + text);
          if (credUrl.username && credUrl.hostname) {
            if (isLoopbackHostname(credUrl.hostname)) {
              credUrl.protocol = 'http:';
            }
            return { kind: 'web', url: credUrl.href, via: 'host' };
          }
        } catch (err) { /* fall through to the error below */ }
        return { kind: 'error', type: 'credentials' };
      }

      /*
       * 7b. A credential-shaped token anywhere in a phrase
       * ("user:password@host some words", "some words
       * user:password@host", "https://user:password@host words"):
       * the whole input is not an address that can be opened as
       * typed, and searching for it would send the password to the
       * search engine wherever in the phrase it sits. It is the
       * credentials error, like the single-token shape that cannot
       * be opened. A token split by a tab or newline inside the
       * phrase ("words user:pass<TAB>word@host") is read joined,
       * as the URL parser would join it, and is the same error.
       * A phrase whose tokens carry no password
       * ("email: foo@example.com") is not this shape and stays a
       * search.
       */
      if (/\s/.test(text) &&
          (text.split(/\s+/).some(looksLikeCredentials) ||
           joined.split(/\s+/).some(looksLikeCredentials))) {
        return { kind: 'error', type: 'credentials' };
      }

      /* A host shape with an out-of-range port is an address that
       * cannot be opened, not a search: searching would hand the
       * host and port to the search engine. */
      if (!/\s/.test(text)) {
        var portMatch = new RegExp(
          '^(' + HOST_SOURCE + '|' + LABEL + '):(\\d+)(?:[/?#\\\\].*)?$', 'iu')
          .exec(text);
        /* An all-digit single label is not a host name ("12:30" is a
         * time, not 0.0.0.12 port 30): it is left to search below,
         * port in range or not. */
        if (portMatch && !/^\d+$/.test(portMatch[1])) {
          var port = Number(portMatch[2]);
          if (!(port >= 1 && port <= 65535)) {
            return { kind: 'error', type: 'invalid-address' };
          }
        }
      }

      /* 8. host-like input */
      if (!/\s/.test(text) && HOST_RE.test(text)) {
        try {
          var hostUrl = new URL('https://' + text);
          if (isLoopbackHostname(hostUrl.hostname)) {
            hostUrl.protocol = 'http:';
          }
          return { kind: 'web', url: hostUrl.href, via: 'host' };
        } catch (err) { /* fall through to search */ }
      }

      /* 8b. a single-label host with a port ("nas:5000", "printer:631/ipp"):
       * an intranet name, read as the address it is over plain http -
       * a bare name without a port stays a search, and searching for
       * "nas:5000" would hand the name and port to the search engine.
       * The label is one DNS label; the URL constructor has the final
       * say on the port. */
      if (!/\s/.test(text) && !/^\d+:\d/.test(text) &&
          new RegExp('^' + LABEL + ':\\d{1,5}([/?#\\\\].*)?$', 'iu').test(text)) {
        try {
          var single = new URL('http://' + text);
          if (single.hostname && single.port) {
            return { kind: 'web', url: single.href, via: 'host' };
          }
        } catch (err) { /* fall through to search */ }
      }

      /* A bare scheme-shaped token ("foo:bar") that reached here is
       * not a host with a port, not credentials, and not a search
       * operator: it is an address in an unknown scheme. A dotted
       * word before the colon ("example.com:abc") is a host shape
       * with a bad port instead. */
      if (!/\s/.test(text) && !looksLikeCredentials(text)) {
        var bareScheme = /^([a-z][a-z0-9+-]*):\S/i.exec(text);
        var SEARCH_OPERATORS = ['site', 'inurl', 'intitle', 'intext',
          'filetype', 'cache', 'related', 'link', 'define', 'weather',
          'stocks', 'map', 'source', 'author', 'before', 'after'];
        if (bareScheme &&
            SEARCH_OPERATORS.indexOf(bareScheme[1].toLowerCase()) === -1) {
          return { kind: 'error', type: 'unsupported-scheme',
            scheme: bareScheme[1].toLowerCase() };
        }
        if (/^[^\s/:?#@]+\.[^\s/:?#@]+:\S/.test(text)) {
          return { kind: 'error', type: 'invalid-address' };
        }
      }
    }

    /* 9. credential-shaped input that no earlier step could open as an
     * address: an error, never a search carrying the password. */
    if (looksLikeCredentials(text)) return { kind: 'error', type: 'credentials' };

    /* 10. search */
    var engine = Y.settings.getDefaultEngine(settings);
    return { kind: 'web', url: Y.settings.buildSearchUrl(engine, text), via: 'search', engine: engine };
  }

  /* ----------------------------------------------------- internal / proxy */

  function internalPath(desc) {
    if (!desc || typeof desc !== 'object') return internalPagePath('newtab');
    if (desc.kind === 'internal' && isInternalName(desc.name)) {
      var search = desc.search || '';
      if (desc.name === 'settings' && desc.path &&
          isSettingsSection(desc.path)) {
        var params = new URLSearchParams(
          search.charAt(0) === '?' ? search.slice(1) : search);
        params.set('section', desc.path);
        search = '?' + params.toString();
      }
      return internalPagePath(desc.name) + search + (desc.hash || '');
    }
    if (desc.kind === 'error') {
      var p = new URLSearchParams();
      p.set('type', desc.type);
      if (desc.name != null) p.set('name', desc.name);
      if (desc.scheme) p.set('scheme', desc.scheme);
      /* The address that failed travels encoded, as a proxied
       * address does: in plain form it would sit in the error
       * page's request address. */
      if (desc.url && /^https?:\/\//i.test(desc.url)) {
        p.set('url', Y.urlCodec.encode(desc.url));
      }
      return internalPagePath('error') + '?' + p.toString();
    }
    return internalPagePath('newtab');
  }

  /*
   * Proxied URLs are {PROXY_PREFIX}{controllerId}/{frameId}/{encoded URL}:
   * the ids name the shell tab that owns the request (see
   * container/container-scramjet.js). The codec is common/url-codec.js
   * over the whole URL without its fragment, and the fragment goes
   * through the same codec after the '#', exactly as Scramjet's own URL
   * rewriting writes it: the codec keeps a fragment in its serialised
   * form, so the browser still scrolls to it. No readable part of the
   * real URL's host, path or query appears in the proxied path.
   */
  function proxyPath(framePrefix, url) {
    var u = new URL(url);
    var hash = u.hash;
    u.hash = '';
    return framePrefix + Y.urlCodec.encode(u.href) +
      (hash ? '#' + Y.urlCodec.encode(hash.slice(1)) : '');
  }

  var PROXY_PATH_RE = null;
  function proxyPathRe() {
    if (!PROXY_PATH_RE) {
      var prefix = Y.config.PROXY_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      PROXY_PATH_RE = new RegExp('^' + prefix + '[^/]+/[^/]+/(.+)$');
    }
    return PROXY_PATH_RE;
  }

  /*
   * The longest encoded part, and the longest fragment, decodeProxyPath
   * will decode. A proxied location is re-read on every poll, so the
   * work one reading can cause is bounded; a part past the cap is not
   * decoded at all (null, as for a malformed one) rather than decoded
   * in part. The cap sits far past the display cap
   * (config.MAX_BRIDGE_URL), so a merely long URL still decodes.
   */
  var MAX_PROXIED_PART = 64 * 1024;

  /* The real URL inside a proxied path, or null when it is not one:
   * not a proxied shape, past the length cap, malformed, or decoding
   * to something that is not an http(s) URL. */
  function decodeProxyPath(pathname, search, hash) {
    if (typeof pathname !== 'string' || pathname.length > MAX_PROXIED_PART ||
        (search && search.length > MAX_PROXIED_PART) ||
        (hash && hash.length > MAX_PROXIED_PART)) return null;
    var m = proxyPathRe().exec(pathname);
    if (!m || m[1].length > MAX_PROXIED_PART) return null;
    try {
      var decoded = Y.urlCodec.decode(m[1]);
      /* What the codec hands back must be the http(s) URL a proxied
       * path carries. A fragment-shaped or otherwise non-URL decoding
       * is not a real URL, and treating it as one would let a crafted
       * proxied path name whatever it decodes to. */
      var parsed = new URL(decoded);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      /* The fragment in a proxied URL went through the codec, as
       * Scramjet writes it; the real fragment is its decoding, in the
       * serialised form the codec keeps. This is fragment position,
       * so only the codec's leading escapes are read back (%7E for
       * '~', and %257E / %25257E ... one level for a fragment that
       * itself started that way - url-codec.js): a literal leading
       * '~' here is fragment text (a page script assigning
       * location.hash writes it unencoded), never the encoded-URL
       * marker, which only appears in the path segment. */
      var frag = hash ? hash.slice(1) : '';
      var realFrag = frag.slice(0, 3) === '%7E' ? '~' + frag.slice(3)
        : /^%25(?:25)*7E/.test(frag) ? '%' + frag.slice(3) : frag;
      var realHash = hash ? '#' + realFrag : '';
      // Scramjet appends its own parameters ($io and friends) to the
      // proxied URL's query; they are not part of the real URL.
      var kept = [];
      if (search) {
        new URLSearchParams(search).forEach(function (value, key) {
          /* Every $-parameter is Scramjet's own ($io, $rfs, $dest
           * and the rest): none of them is part of the real URL, and
           * none may reach the address bar, history or a copied
           * address. */
          if (key.charAt(0) !== '$') kept.push([key, value]);
        });
      }
      if (!kept.length) {
        /* The encoded part carries no fragment of its own in a proxied
         * URL Scramjet wrote; one that decodes with a fragment keeps
         * it only when the proxied URL has none, never two. */
        if (!parsed.hash) return decoded + realHash;
        if (!realHash) return decoded;
        parsed.hash = '';
        return parsed.href + realHash;
      }
      /*
       * The decoded URL may already carry a query of its own: the kept
       * parameters merge into it (never a second "?"), and a parameter that
       * is already there is not repeated.
       */
      var u = parsed;
      var present = Object.create(null);
      u.searchParams.forEach(function (value, key) {
        var pair = key + '\0' + value;
        present[pair] = (present[pair] || 0) + 1;
      });
      kept.forEach(function (pair) {
        var key = pair[0] + '\0' + pair[1];
        if (present[key]) {
          present[key] -= 1;
        } else {
          u.searchParams.append(pair[0], pair[1]);
        }
      });
      var decodedHash = u.hash;
      u.hash = '';
      return u.href + (realHash || decodedHash);
    } catch (err) {
      return null;
    }
  }

  /*
   * Maps the real location of a tab's iframe to what the user should see.
   * Returns { kind: 'blank' | 'internal' | 'web', url, name? }. A
   * location in proxied form whose decoding fails (malformed, past the
   * length cap, or not an http(s) URL) is { kind: 'web', url: href,
   * undecodable: true }: the href is this app's own URL, so it must
   * never be read as the page's real URL or origin - a caller deriving
   * an origin from it would attribute the page to this app. Callers
   * that need the real origin derive it from decodeProxyPath() and
   * treat null as no origin.
   */
  function fromLocation(href) {
    if (!href || href === 'about:blank') return { kind: 'blank', url: 'about:blank' };
    var u;
    try {
      u = new URL(href);
    } catch (err) {
      return { kind: 'web', url: String(href) };
    }
    /*
     * Only this app's own origin can be an internal page or a proxied page:
     * another origin serving the same paths is just a web page.
     */
    if (u.origin === appOrigin()) {
      for (var i = 0; i < INTERNAL_PAGE_NAMES.length; i++) {
        var name = INTERNAL_PAGE_NAMES[i];
        if (u.pathname === internalPagePath(name)) {
          var section = name === 'settings'
            ? u.searchParams.get('section') : null;
          if (section && isSettingsSection(section)) {
            var rest = new URLSearchParams(u.search);
            rest.delete('section');
            var restSearch = rest.toString();
            return {
              kind: 'internal',
              name: name,
              path: section,
              url: 'yoroxy://settings/' + section +
                (restSearch ? '?' + restSearch : '') + u.hash
            };
          }
          /* The query stands as typed or as the page left it:
           * dropping it would show an address other than the
           * one the tab is on (yoroxy://settings?x=1). */
          return {
            kind: 'internal',
            name: name,
            url: 'yoroxy://' + name + u.search + u.hash
          };
        }
      }
      var decoded = decodeProxyPath(u.pathname, u.search, u.hash);
      if (decoded) return { kind: 'web', url: decoded };
      if (proxyPathRe().test(u.pathname)) {
        return { kind: 'web', url: href, undecodable: true };
      }
    }
    return { kind: 'web', url: href };
  }

  /*
   * The form of a URL that may be shown: a password in the authority is
   * removed (the user name stays, as in a browser's address bar), so a
   * credential the user typed or a site redirected through is not
   * displayed, copied out of the address bar, or kept in a view of the
   * tab. The URL that is loaded and recorded in history keeps it.
   * A URL without a password is returned as given. One that does
   * not parse is returned as '' rather than as given: its text may
   * still carry a password this could not take out, and the form
   * that may be shown must not be the one that leaks it.
   */
  function stripPassword(url) {
    try {
      var u = new URL(url);
      if (!u.password) return url;
      u.password = '';
      return u.href;
    } catch (err) {
      return '';
    }
  }

  /* The form of a URL that may be stored (bookmarks, closed tabs, a
   * saved session) or shared (a #goto= link): http(s) with no user
   * name and no password, or null when the URL is not that. A stored
   * or shared credential would outlive the visit that typed it. */
  function stripCredentials(url) {
    try {
      var u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      u.username = '';
      u.password = '';
      return u.href;
    } catch (err) {
      return null;
    }
  }

  /* Whether a URL carries a user name or password. One that
   * does not parse answers true, as stripPassword() and
   * stripCredentials() refuse it rather than pass it on: every
   * caller uses this as a guard (exclude, skip, warn), and a
   * guard that cannot read its input must not wave it through
   * on the chance it carries no credential. */
  function hasCredentials(url) {
    try {
      var u = new URL(url);
      return !!(u.username || u.password);
    } catch (err) {
      return true;
    }
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname;
    } catch (err) {
      return '';
    }
  }

  Y.url = {
    SETTINGS_SECTIONS: SETTINGS_SECTIONS,
    abs: abs,
    appOrigin: appOrigin,
    resolve: resolve,
    internalPath: internalPath,
    proxyPath: proxyPath,
    decodeProxyPath: decodeProxyPath,
    fromLocation: fromLocation,
    stripPassword: stripPassword,
    stripCredentials: stripCredentials,
    hasCredentials: hasCredentials,
    hostOf: hostOf
  };
})(window);
